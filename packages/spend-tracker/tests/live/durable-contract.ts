import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { BudgetScope, type SpendEntry } from '@reaatech/agent-budget-types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AsyncSpendStore, SpendReservation } from '../../src/index.js';

export function describeDurableStoreContract(
  name: string,
  createStore: () => AsyncSpendStore,
): void {
  describe(name, () => {
    let first: AsyncSpendStore;
    let second: AsyncSpendStore;
    let stores: AsyncSpendStore[];
    let scopeKey: string;

    beforeEach(() => {
      stores = [];
      first = track(createStore());
      second = track(createStore());
      scopeKey = `user-${randomUUID()}`;
    });

    afterEach(async () => {
      await Promise.all(stores.map((store) => store.close()));
    });

    function track<T extends AsyncSpendStore>(store: T): T {
      stores.push(store);
      return store;
    }

    function entry(overrides: Partial<SpendEntry> = {}): SpendEntry {
      return {
        requestId: `request-${randomUUID()}`,
        scopeType: BudgetScope.User,
        scopeKey,
        cost: 1.25,
        inputTokens: 10,
        outputTokens: 5,
        modelId: 'model-1',
        provider: 'provider-1',
        timestamp: new Date(),
        ...overrides,
      };
    }

    function reservation(overrides: Partial<SpendReservation> = {}): SpendReservation {
      return {
        reservationId: `reservation-${randomUUID()}`,
        requestId: `request-${randomUUID()}`,
        scopeType: BudgetScope.User,
        scopeKey,
        estimatedCost: 2.5,
        expiresAt: new Date(Date.now() + 30_000),
        ...overrides,
      };
    }

    it('shares durable totals and direct-record idempotency across clients', async () => {
      const spendEntry = entry();
      expect(await first.record(spendEntry)).toBe(spendEntry.requestId);
      expect(await second.getSpend(BudgetScope.User, scopeKey)).toBeCloseTo(1.25);

      const third = track(createStore());
      expect(await third.record(spendEntry)).toBe(spendEntry.requestId);
      expect(await third.getSpend(BudgetScope.User, scopeKey)).toBeCloseTo(1.25);
    });

    it('allows only one client to claim a reservation or request ID', async () => {
      const claimed = reservation();
      const results = await Promise.allSettled([first.reserve(claimed), second.reserve(claimed)]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
      expect(await second.getReservedSpend(BudgetScope.User, scopeKey)).toBeCloseTo(2.5);

      const sameRequest = reservation({ requestId: claimed.requestId });
      await expect(second.reserve(sameRequest)).rejects.toThrow();
      await expect(
        second.reserve(reservation({ reservationId: claimed.reservationId })),
      ).rejects.toThrow();
    });

    it('sums many concurrent reservations exactly once', async () => {
      const reservations = Array.from({ length: 40 }, () => reservation());
      await Promise.all(
        reservations.map((item, index) => (index % 2 === 0 ? first : second).reserve(item)),
      );
      expect(await first.getReservedSpend(BudgetScope.User, scopeKey)).toBeCloseTo(100);
    });

    it('settles concurrently with idempotent request accounting', async () => {
      const claimed = reservation();
      const spendEntry = entry({ requestId: claimed.requestId, cost: 3.75 });
      await first.reserve(claimed);

      const results = await Promise.all([
        first.settle(claimed.reservationId, spendEntry),
        second.settle(claimed.reservationId, spendEntry),
      ]);
      expect(results).toEqual([spendEntry.requestId, spendEntry.requestId]);
      expect(await second.getSpend(BudgetScope.User, scopeKey)).toBeCloseTo(3.75);
      expect(await first.getReservedSpend(BudgetScope.User, scopeKey)).toBe(0);
      await expect(second.settle(claimed.reservationId, spendEntry)).resolves.toBe(
        spendEntry.requestId,
      );
      expect(await first.getSpend(BudgetScope.User, scopeKey)).toBeCloseTo(3.75);
    });

    it('preserves reservations after mismatched settlement attempts', async () => {
      const claimed = reservation();
      await first.reserve(claimed);
      await expect(
        second.settle(
          claimed.reservationId,
          entry({ requestId: claimed.requestId, scopeKey: 'other' }),
        ),
      ).rejects.toThrow();
      await expect(
        second.settle(claimed.reservationId, entry({ requestId: 'wrong-request' })),
      ).rejects.toThrow();
      expect(await first.getReservedSpend(BudgetScope.User, scopeKey)).toBeCloseTo(2.5);
      expect(await second.release(claimed.reservationId)).toBe(true);
      expect(await first.getReservedSpend(BudgetScope.User, scopeKey)).toBe(0);
      await expect(
        first.settle(claimed.reservationId, entry({ requestId: claimed.requestId })),
      ).rejects.toThrow();
    });

    it('expires reservations using backend time', async () => {
      const claimed = reservation({ expiresAt: new Date(Date.now() + 100) });
      await first.reserve(claimed);
      await expect
        .poll(async () => second.getReservedSpend(BudgetScope.User, scopeKey), {
          timeout: 3_000,
          interval: 25,
        })
        .toBe(0);
      expect(await second.release(claimed.reservationId)).toBe(false);
      await expect(
        first.settle(claimed.reservationId, entry({ requestId: claimed.requestId })),
      ).rejects.toThrow();
      await delay(25);
      expect(await first.getSpend(BudgetScope.User, scopeKey)).toBe(0);
    });

    it('resets spend and active holds globally or for one scope', async () => {
      const otherScope = `user-${randomUUID()}`;
      const firstEntry = entry();
      const otherEntry = entry({ scopeKey: otherScope, cost: 4 });
      await first.record(firstEntry);
      await second.record(otherEntry);
      await first.reserve(reservation());
      await second.reserve(reservation({ scopeKey: otherScope }));

      await second.reset(BudgetScope.User, scopeKey);
      expect(await first.getSpend(BudgetScope.User, scopeKey)).toBe(0);
      expect(await first.getReservedSpend(BudgetScope.User, scopeKey)).toBe(0);
      expect(await first.getSpend(BudgetScope.User, otherScope)).toBeCloseTo(4);
      expect(await first.getReservedSpend(BudgetScope.User, otherScope)).toBeCloseTo(2.5);

      await first.reset();
      expect(await second.getSpend(BudgetScope.User, otherScope)).toBe(0);
      expect(await second.getReservedSpend(BudgetScope.User, otherScope)).toBe(0);
      await expect(first.record(firstEntry)).resolves.toBe(firstEntry.requestId);
      expect(await second.getSpend(BudgetScope.User, scopeKey)).toBe(0);
    });

    it('serializes release/settle races without negative or duplicate spend', async () => {
      for (let index = 0; index < 12; index++) {
        const claimed = reservation();
        const spendEntry = entry({ requestId: claimed.requestId });
        await first.reserve(claimed);
        const results = await Promise.allSettled([
          first.release(claimed.reservationId),
          second.settle(claimed.reservationId, spendEntry),
        ]);
        const released = results[0].status === 'fulfilled' && results[0].value === true;
        const settled = results[1].status === 'fulfilled';
        expect(Number(released) + Number(settled)).toBe(1);
        expect(await first.getReservedSpend(BudgetScope.User, scopeKey)).toBe(0);
      }
      const spend = await second.getSpend(BudgetScope.User, scopeKey);
      expect(Number.isFinite(spend)).toBe(true);
      expect(spend).toBeGreaterThanOrEqual(0);
      expect(spend).toBeLessThanOrEqual(15);
    });

    it('makes direct recording and reservation mutually exclusive per request', async () => {
      const requestId = `request-${randomUUID()}`;
      const results = await Promise.allSettled([
        first.record(entry({ requestId })),
        second.reserve(reservation({ requestId })),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const spend = await first.getSpend(BudgetScope.User, scopeKey);
      const reserved = await second.getReservedSpend(BudgetScope.User, scopeKey);
      expect(spend === 1.25 || reserved === 2.5).toBe(true);
      expect(spend === 0 || reserved === 0).toBe(true);
    });

    it('rejects non-finite costs and invalid reservation dates before mutation', async () => {
      for (const cost of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
        await expect(first.record(entry({ cost }))).rejects.toThrow();
      }
      await expect(first.reserve(reservation({ estimatedCost: Number.NaN }))).rejects.toThrow();
      await expect(
        first.reserve(reservation({ expiresAt: new Date('invalid') })),
      ).rejects.toThrow();
      await expect(
        first.reserve(reservation({ expiresAt: new Date(Date.now() - 10_000) })),
      ).rejects.toThrow();
      await expect(first.reset(BudgetScope.User)).rejects.toThrow('provided together');
      expect(await second.getSpend(BudgetScope.User, scopeKey)).toBe(0);
      expect(await second.getReservedSpend(BudgetScope.User, scopeKey)).toBe(0);
    });
  });
}
