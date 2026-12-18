import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, describe, it } from 'vitest';
import { PostgresSpendStore } from '../../src/postgres-spend-store.js';
import { describeDurableStoreContract } from './durable-contract.js';

const connectionString = process.env.TEST_DATABASE_URL;

if (connectionString) {
  const tablePrefix = `abc_test_${randomUUID().replace(/-/g, '')}`;

  afterAll(async () => {
    const pool = new Pool({ connectionString });
    await pool.query(`
      DROP TABLE IF EXISTS "${tablePrefix}_reservations" CASCADE;
      DROP TABLE IF EXISTS "${tablePrefix}_requests" CASCADE;
      DROP TABLE IF EXISTS "${tablePrefix}_totals" CASCADE;
    `);
    await pool.end();
  });

  describeDurableStoreContract(
    'PostgresSpendStore live contract',
    () => new PostgresSpendStore({ connectionString, tablePrefix }),
  );
} else {
  describe.skip('PostgresSpendStore live contract (set TEST_DATABASE_URL to enable)', () => {
    it('requires a real PostgreSQL server', () => {});
  });
}
