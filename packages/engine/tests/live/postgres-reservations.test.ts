import { randomUUID } from 'node:crypto';
import { PostgresSpendStore } from '@reaatech/agent-budget-spend-tracker/postgres';
import { Pool } from 'pg';
import { afterAll, describe, it } from 'vitest';
import { exerciseControllerReservations } from './controller-reservations.contract.js';

const connectionString = process.env.TEST_DATABASE_URL;

if (connectionString) {
  const tablePrefix = `abc_engine_${randomUUID().replace(/-/g, '')}`;

  afterAll(async () => {
    const pool = new Pool({ connectionString });
    try {
      await pool.query(`
        DROP TABLE IF EXISTS "${tablePrefix}_reservations" CASCADE;
        DROP TABLE IF EXISTS "${tablePrefix}_requests" CASCADE;
        DROP TABLE IF EXISTS "${tablePrefix}_totals" CASCADE;
      `);
    } finally {
      await pool.end();
    }
  });

  describe('BudgetController with PostgresSpendStore', () => {
    it('enforces concurrent admissions and shares settlement and reset state', async () => {
      await exerciseControllerReservations(
        () => new PostgresSpendStore({ connectionString, tablePrefix }),
      );
    }, 30_000);
  });
} else {
  describe.skip('BudgetController with PostgresSpendStore (set TEST_DATABASE_URL to enable)', () => {
    it('requires a real PostgreSQL server', () => {});
  });
}
