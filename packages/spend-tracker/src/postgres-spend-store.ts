import type { BudgetScope, SpendEntry } from '@reaatech/agent-budget-types';
import { Pool, type PoolClient } from 'pg';
import type { AsyncSpendStore, SpendReservation } from './contracts.js';
import {
  assertNonEmptyString,
  validateReservation,
  validateResetScope,
  validateSpendEntry,
} from './validation.js';

export interface PostgresSpendStoreOptions {
  pool?: Pool;
  connectionString?: string;
  tablePrefix?: string;
}

export class PostgresSpendStore implements AsyncSpendStore {
  private readonly pool: Pool;
  private readonly ownsPool: boolean;
  private readonly totalsTable: string;
  private readonly requestsTable: string;
  private readonly reservationsTable: string;
  private readonly schemaLockKey: string;
  private initialization?: Promise<void>;

  constructor(options: PostgresSpendStoreOptions | string = {}) {
    const resolved = typeof options === 'string' ? { connectionString: options } : options;
    const tablePrefix = resolved.tablePrefix ?? 'agent_budget_spend';
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,47}$/.test(tablePrefix)) {
      throw new TypeError('tablePrefix must be a valid SQL identifier of at most 48 characters');
    }
    this.ownsPool = !resolved.pool;
    this.pool = resolved.pool ?? new Pool({ connectionString: resolved.connectionString });
    this.totalsTable = `"${tablePrefix}_totals"`;
    this.requestsTable = `"${tablePrefix}_requests"`;
    this.reservationsTable = `"${tablePrefix}_reservations"`;
    this.schemaLockKey = `${tablePrefix}:schema`;
  }

  async record(entry: SpendEntry): Promise<string> {
    validateSpendEntry(entry);
    return this.transaction(async (client) => {
      const inserted = await client.query(
        `INSERT INTO ${this.requestsTable} (request_id, state, entry_id, entry)
         VALUES ($1, 'settled', $1, $2::jsonb)
         ON CONFLICT (request_id) DO NOTHING
         RETURNING request_id`,
        [entry.requestId, JSON.stringify(entry)],
      );
      if ((inserted.rowCount ?? 0) === 1) {
        await this.addSpend(client, entry.scopeType, entry.scopeKey, entry.cost);
        return entry.requestId;
      }

      const existing = await client.query<{
        state: string;
        entry_id: string | null;
      }>(`SELECT state, entry_id FROM ${this.requestsTable} WHERE request_id = $1`, [
        entry.requestId,
      ]);
      if (existing.rows[0]?.state === 'settled' && existing.rows[0].entry_id !== null) {
        return existing.rows[0].entry_id;
      }
      throw new Error(`Request ID is already reserved: ${entry.requestId}`);
    });
  }

  async reserve(reservation: SpendReservation): Promise<SpendReservation> {
    validateReservation(reservation);
    await this.transaction(async (client) => {
      await client.query(`DELETE FROM ${this.reservationsTable} WHERE expires_at <= now()`);
      const expired = await client.query<{ expired: boolean }>(
        'SELECT $1::timestamptz <= now() AS expired',
        [reservation.expiresAt],
      );
      if (expired.rows[0]?.expired) throw new RangeError('Reservation has already expired');

      try {
        await client.query(
          `INSERT INTO ${this.requestsTable} (request_id, reservation_id, state)
           VALUES ($1, $2, 'reserved')`,
          [reservation.requestId, reservation.reservationId],
        );
        await client.query(
          `INSERT INTO ${this.reservationsTable}
             (reservation_id, request_id, scope_type, scope_key, estimated_cost, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            reservation.reservationId,
            reservation.requestId,
            reservation.scopeType,
            reservation.scopeKey,
            reservation.estimatedCost,
            reservation.expiresAt,
          ],
        );
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new Error('Reservation ID or request ID has already been used');
        }
        throw error;
      }
    });
    return this.copyReservation(reservation);
  }

  async release(reservationId: string): Promise<boolean> {
    assertNonEmptyString(reservationId, 'reservationId');
    await this.initialize();
    const result = await this.pool.query(
      `DELETE FROM ${this.reservationsTable}
       WHERE reservation_id = $1 AND expires_at > now()
       RETURNING reservation_id`,
      [reservationId],
    );
    return (result.rowCount ?? 0) === 1;
  }

  async settle(reservationId: string, entry: SpendEntry): Promise<string> {
    assertNonEmptyString(reservationId, 'reservationId');
    validateSpendEntry(entry);
    return this.transaction(async (client) => {
      const request = await client.query<{
        state: string;
        reservation_id: string | null;
        entry_id: string | null;
      }>(
        `SELECT state, reservation_id, entry_id FROM ${this.requestsTable}
         WHERE request_id = $1 FOR UPDATE`,
        [entry.requestId],
      );
      const requestRow = request.rows[0];
      if (!requestRow) throw new Error(`Request has not been reserved: ${entry.requestId}`);
      if (requestRow.state === 'settled' && requestRow.entry_id !== null) {
        return requestRow.entry_id;
      }
      if (requestRow.reservation_id !== reservationId) {
        throw new Error('Reservation ID does not match the request');
      }

      const reserved = await client.query<{
        scope_type: BudgetScope;
        scope_key: string;
        expires_at: Date;
        expired: boolean;
      }>(
        `SELECT scope_type, scope_key, expires_at, expires_at <= now() AS expired
         FROM ${this.reservationsTable}
         WHERE reservation_id = $1 AND request_id = $2
         FOR UPDATE`,
        [reservationId, entry.requestId],
      );
      const reservedRow = reserved.rows[0];
      if (!reservedRow || reservedRow.expired) {
        throw new Error(`Active reservation not found: ${reservationId}`);
      }
      if (reservedRow.scope_type !== entry.scopeType || reservedRow.scope_key !== entry.scopeKey) {
        throw new Error('Settlement scope must match the reservation scope');
      }

      await this.addSpend(client, entry.scopeType, entry.scopeKey, entry.cost);
      await client.query(
        `UPDATE ${this.requestsTable}
         SET state = 'settled', entry_id = $2, entry = $3::jsonb
         WHERE request_id = $1`,
        [entry.requestId, entry.requestId, JSON.stringify(entry)],
      );
      await client.query(`DELETE FROM ${this.reservationsTable} WHERE reservation_id = $1`, [
        reservationId,
      ]);
      return entry.requestId;
    });
  }

  async reset(scopeType?: BudgetScope, scopeKey?: string): Promise<void> {
    validateResetScope(scopeType, scopeKey);
    await this.transaction(async (client) => {
      if (scopeType === undefined) {
        await client.query(`DELETE FROM ${this.reservationsTable}`);
        await client.query(`DELETE FROM ${this.totalsTable}`);
      } else {
        await client.query(
          `DELETE FROM ${this.reservationsTable} WHERE scope_type = $1 AND scope_key = $2`,
          [scopeType, scopeKey],
        );
        await client.query(
          `DELETE FROM ${this.totalsTable} WHERE scope_type = $1 AND scope_key = $2`,
          [scopeType, scopeKey],
        );
      }
    });
  }

  async getSpend(scopeType: BudgetScope, scopeKey: string): Promise<number> {
    assertNonEmptyString(scopeKey, 'scopeKey');
    await this.initialize();
    const result = await this.pool.query<{ spend: number | string }>(
      `SELECT spend FROM ${this.totalsTable} WHERE scope_type = $1 AND scope_key = $2`,
      [scopeType, scopeKey],
    );
    return result.rows[0] === undefined ? 0 : Number(result.rows[0].spend);
  }

  async getReservedSpend(scopeType: BudgetScope, scopeKey: string): Promise<number> {
    assertNonEmptyString(scopeKey, 'scopeKey');
    await this.initialize();
    const result = await this.pool.query<{ total: number | string | null }>(
      `SELECT sum(estimated_cost) AS total FROM ${this.reservationsTable}
       WHERE scope_type = $1 AND scope_key = $2 AND expires_at > now()`,
      [scopeType, scopeKey],
    );
    return Number(result.rows[0]?.total ?? 0);
  }

  async close(): Promise<void> {
    if (this.ownsPool) await this.pool.end();
  }

  private async initialize(): Promise<void> {
    this.initialization ??= this.createSchema();
    await this.initialization;
  }

  private async createSchema(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [this.schemaLockKey]);
      await client.query(`
        CREATE TABLE IF NOT EXISTS ${this.totalsTable} (
          scope_type text NOT NULL,
          scope_key text NOT NULL,
          spend double precision NOT NULL DEFAULT 0,
          PRIMARY KEY (scope_type, scope_key)
        );
        CREATE TABLE IF NOT EXISTS ${this.requestsTable} (
          request_id text PRIMARY KEY,
          reservation_id text UNIQUE,
          state text NOT NULL CHECK (state IN ('reserved', 'settled')),
          entry_id text,
          entry jsonb,
          created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS ${this.reservationsTable} (
          reservation_id text PRIMARY KEY,
          request_id text NOT NULL REFERENCES ${this.requestsTable} (request_id),
          scope_type text NOT NULL,
          scope_key text NOT NULL,
          estimated_cost double precision NOT NULL CHECK (estimated_cost >= 0),
          expires_at timestamptz NOT NULL
        );
        CREATE INDEX IF NOT EXISTS "${this.schemaLockKey.replace(':schema', '_res_scope')}"
          ON ${this.reservationsTable} (scope_type, scope_key, expires_at);
      `);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    await this.initialize();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async addSpend(
    client: PoolClient,
    scopeType: BudgetScope,
    scopeKey: string,
    cost: number,
  ): Promise<void> {
    await client.query(
      `INSERT INTO ${this.totalsTable} (scope_type, scope_key, spend)
       VALUES ($1, $2, $3)
       ON CONFLICT (scope_type, scope_key)
       DO UPDATE SET spend = ${this.totalsTable}.spend + EXCLUDED.spend`,
      [scopeType, scopeKey, cost],
    );
  }

  private copyReservation(reservation: SpendReservation): SpendReservation {
    return { ...reservation, expiresAt: new Date(reservation.expiresAt.getTime()) };
  }
}
