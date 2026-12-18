import { BudgetScope, type SpendEntry } from '@reaatech/agent-budget-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type SpendReservation, SpendStore } from '../../src/index.js';

function makeEntry(overrides: Partial<SpendEntry> = {}): SpendEntry {
  return {
    requestId: 'request-1',
    scopeType: BudgetScope.User,
    scopeKey: 'user-1',
    cost: 2,
    inputTokens: 10,
    outputTokens: 5,
    modelId: 'model-1',
    provider: 'provider-1',
    timestamp: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function makeReservation(overrides: Partial<SpendReservation> = {}): SpendReservation {
  return {
    reservationId: 'reservation-1',
    requestId: 'request-1',
    scopeType: BudgetScope.User,
    scopeKey: 'user-1',
    estimatedCost: 3,
    expiresAt: new Date('2026-01-01T00:01:00.000Z'),
    ...overrides,
  };
}

describe('SpendStore reservations', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('tracks reservations independently by scope', () => {
    const store = new SpendStore();
    store.reserve(makeReservation());
    store.reserve(
      makeReservation({
        reservationId: 'reservation-2',
        requestId: 'request-2',
        scopeKey: 'user-2',
        estimatedCost: 4,
      }),
    );

    expect(store.getReservedSpend(BudgetScope.User, 'user-1')).toBe(3);
    expect(store.getReservedSpend(BudgetScope.User, 'user-2')).toBe(4);
    expect(store.getSpend(BudgetScope.User, 'user-1')).toBe(0);
  });

  it('rejects reused reservation and request IDs, including after release', () => {
    const store = new SpendStore();
    store.reserve(makeReservation());
    expect(() => store.reserve(makeReservation())).toThrow('Reservation ID already used');
    expect(() => store.reserve(makeReservation({ reservationId: 'reservation-2' }))).toThrow(
      'Request ID already used',
    );

    expect(store.release('reservation-1')).toBe(true);
    expect(store.release('reservation-1')).toBe(false);
    expect(store.getReservedSpend(BudgetScope.User, 'user-1')).toBe(0);
    expect(() => store.reserve(makeReservation())).toThrow('Reservation ID already used');
  });

  it('expires reservations without settling them', () => {
    const store = new SpendStore();
    store.reserve(makeReservation());
    vi.advanceTimersByTime(60_000);

    expect(store.getReservedSpend(BudgetScope.User, 'user-1')).toBe(0);
    expect(store.release('reservation-1')).toBe(false);
    expect(() => store.settle('reservation-1', makeEntry())).toThrow(
      'Active reservation not found',
    );
  });

  it('settles atomically and returns the original entry ID on retries', () => {
    const store = new SpendStore();
    store.reserve(makeReservation());

    const id = store.settle('reservation-1', makeEntry({ cost: 2.5 }));
    expect(store.settle('reservation-1', makeEntry({ cost: 2.5 }))).toBe(id);
    expect(store.getSpend(BudgetScope.User, 'user-1')).toBe(2.5);
    expect(store.getReservedSpend(BudgetScope.User, 'user-1')).toBe(0);
    expect(store.size).toBe(1);
    expect(store.release('reservation-1')).toBe(false);
  });

  it('rejects mismatched requests and scopes without consuming a reservation', () => {
    const store = new SpendStore();
    store.reserve(makeReservation());

    expect(() => store.settle('reservation-1', makeEntry({ requestId: 'other-request' }))).toThrow(
      'entry.requestId must match',
    );
    expect(() => store.settle('reservation-1', makeEntry({ scopeKey: 'other-user' }))).toThrow(
      'Settlement scope must match',
    );
    expect(store.getReservedSpend(BudgetScope.User, 'user-1')).toBe(3);
  });

  it('resets one scope while retaining other scope details and spend', () => {
    const store = new SpendStore();
    store.record(makeEntry());
    store.record(makeEntry({ requestId: 'request-2', scopeKey: 'user-2', cost: 4 }));
    store.reserve(makeReservation({ reservationId: 'reservation-1', requestId: 'request-3' }));
    store.reserve(
      makeReservation({
        reservationId: 'reservation-2',
        requestId: 'request-4',
        scopeKey: 'user-2',
      }),
    );

    store.reset(BudgetScope.User, 'user-1');
    expect(store.getSpend(BudgetScope.User, 'user-1')).toBe(0);
    expect(store.getSpend(BudgetScope.User, 'user-2')).toBe(4);
    expect(store.getReservedSpend(BudgetScope.User, 'user-1')).toBe(0);
    expect(store.getReservedSpend(BudgetScope.User, 'user-2')).toBe(3);
    expect(store.size).toBe(1);

    store.reset();
    expect(store.size).toBe(0);
    expect(store.getAllScopes(BudgetScope.User)).toEqual([]);
    expect(store.getReservedSpend(BudgetScope.User, 'user-2')).toBe(0);
  });
});

describe('SpendStore input validation', () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid maxEntries %s',
    (maxEntries) => {
      expect(() => new SpendStore({ maxEntries })).toThrow();
    },
  );

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'rejects invalid cost %s without changing state',
    (cost) => {
      const store = new SpendStore();
      expect(() => store.record(makeEntry({ cost }))).toThrow();
      expect(store.size).toBe(0);
      expect(store.getSpend(BudgetScope.User, 'user-1')).toBe(0);
    },
  );

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid token counts %s',
    (inputTokens) => {
      const store = new SpendStore();
      expect(() => store.record(makeEntry({ inputTokens }))).toThrow();
      expect(() => store.record(makeEntry({ outputTokens: inputTokens }))).toThrow();
    },
  );

  it('rejects invalid entry timestamps', () => {
    const store = new SpendStore();
    expect(() => store.record(makeEntry({ timestamp: new Date('invalid') }))).toThrow(
      'entry.timestamp must be a valid Date',
    );
    expect(() => store.record(makeEntry({ timestamp: '2026-01-01' as unknown as Date }))).toThrow();
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid rate windows %s',
    (windowMinutes) => {
      const store = new SpendStore();
      expect(() => store.getRate(BudgetScope.User, 'user-1', windowMinutes)).toThrow();
    },
  );

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid projection windows %s',
    (windowHours) => {
      const store = new SpendStore();
      expect(() => store.projectTotal(BudgetScope.User, 'user-1', windowHours)).toThrow();
    },
  );

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid spike windows %s',
    (windowSize) => {
      const store = new SpendStore();
      expect(() => store.detectSpikes(BudgetScope.User, 'user-1', windowSize)).toThrow();
    },
  );

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid spike thresholds %s',
    (threshold) => {
      const store = new SpendStore();
      expect(() => store.detectSpikes(BudgetScope.User, 'user-1', 20, threshold)).toThrow();
    },
  );

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid recent-entry counts %s',
    (count) => {
      const store = new SpendStore();
      expect(() => store.getRecentEntries(count)).toThrow();
    },
  );

  it('accepts a zero recent-entry count', () => {
    expect(new SpendStore().getRecentEntries(0)).toEqual([]);
  });

  it('validates every public date range', () => {
    const store = new SpendStore();
    const invalid = new Date('invalid');
    const start = new Date('2026-01-02');
    const end = new Date('2026-01-01');

    expect(() => store.getEntriesInRange(invalid, end)).toThrow();
    expect(() => store.getEntriesInRange(end, invalid)).toThrow();
    expect(() => store.getEntriesInRange(start, end)).toThrow();
    expect(() => store.getEntriesByModel('model-1', invalid)).toThrow();
    expect(() => store.getEntriesByModel('model-1', undefined, invalid)).toThrow();
    expect(() => store.getEntriesByModel('model-1', start, end)).toThrow();
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid reservation costs %s',
    (estimatedCost) => {
      const store = new SpendStore();
      expect(() => store.reserve(makeReservation({ estimatedCost }))).toThrow();
    },
  );

  it('rejects invalid or elapsed reservation expiry dates', () => {
    const store = new SpendStore();
    expect(() => store.reserve(makeReservation({ expiresAt: new Date('invalid') }))).toThrow();
    expect(() => store.reserve(makeReservation({ expiresAt: new Date(Date.now() - 1) }))).toThrow();
  });

  it('rejects incomplete reset scopes', () => {
    const store = new SpendStore();
    expect(() => store.reset(BudgetScope.User)).toThrow('provided together');
    expect(() => store.reset(undefined, 'user-1')).toThrow('provided together');
  });
});
