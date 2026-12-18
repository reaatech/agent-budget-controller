import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, describe, it } from 'vitest';
import { RedisSpendStore } from '../../src/redis-spend-store.js';
import { describeDurableStoreContract } from './durable-contract.js';

const url = process.env.TEST_REDIS_URL;

if (url) {
  const keyPrefix = `agent-budget:test:{${randomUUID()}}`;

  afterAll(async () => {
    const client = new Redis(url);
    const keys = await client.keys(`${keyPrefix}:*`);
    if (keys.length > 0) await client.del(...keys);
    await client.quit();
  });

  describeDurableStoreContract(
    'RedisSpendStore live contract',
    () => new RedisSpendStore({ url, keyPrefix }),
  );
} else {
  describe.skip('RedisSpendStore live contract (set TEST_REDIS_URL to enable)', () => {
    it('requires a real Redis server', () => {});
  });
}
