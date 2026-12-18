import { randomUUID } from 'node:crypto';
import { RedisSpendStore } from '@reaatech/agent-budget-spend-tracker/redis';
import { Redis } from 'ioredis';
import { afterAll, describe, it } from 'vitest';
import { exerciseControllerReservations } from './controller-reservations.contract.js';

const url = process.env.TEST_REDIS_URL;

if (url) {
  const keyPrefix = `agent-budget:engine-test:{${randomUUID()}}`;

  afterAll(async () => {
    const client = new Redis(url);
    try {
      const keys = await client.keys(`${keyPrefix}:*`);
      if (keys.length > 0) await client.del(...keys);
    } finally {
      await client.quit();
    }
  });

  describe('BudgetController with RedisSpendStore', () => {
    it('enforces concurrent admissions and shares settlement and reset state', async () => {
      await exerciseControllerReservations(() => new RedisSpendStore({ url, keyPrefix }));
    }, 30_000);
  });
} else {
  describe.skip('BudgetController with RedisSpendStore (set TEST_REDIS_URL to enable)', () => {
    it('requires a real Redis server', () => {});
  });
}
