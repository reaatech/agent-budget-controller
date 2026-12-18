import {
  type AsyncSpendStore,
  type SpendReservation,
  SpendStore,
} from '@reaatech/agent-budget-spend-tracker';
import {
  BudgetError,
  BudgetScope,
  BudgetStateEnum,
  EnforcementAction,
  type SpendEntry,
} from '@reaatech/agent-budget-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BudgetController,
  type BudgetResetEvent,
  DowngradeEngine,
  type HardStopEvent,
  PolicyEvaluator,
  type StateChangeEvent,
  type ThresholdBreachEvent,
  ToolFilter,
} from '../../src/index.js';

class AsyncMemorySpendStore implements AsyncSpendStore {
  constructor(readonly inner = new SpendStore({ maxEntries: 1000 })) {}

  record(entry: SpendEntry): Promise<string> {
    return Promise.resolve(String(this.inner.record(entry)));
  }

  reserve(reservation: SpendReservation): Promise<SpendReservation> {
    return Promise.resolve(this.inner.reserve(reservation));
  }

  release(reservationId: string): Promise<boolean> {
    return Promise.resolve(this.inner.release(reservationId));
  }

  settle(reservationId: string, entry: SpendEntry): Promise<string> {
    return Promise.resolve(String(this.inner.settle(reservationId, entry)));
  }

  reset(scopeType?: BudgetScope, scopeKey?: string): Promise<void> {
    this.inner.reset(scopeType, scopeKey);
    return Promise.resolve();
  }

  getSpend(scopeType: BudgetScope, scopeKey: string): Promise<number> {
    return Promise.resolve(this.inner.getSpend(scopeType, scopeKey));
  }

  getReservedSpend(scopeType: BudgetScope, scopeKey: string): Promise<number> {
    return Promise.resolve(this.inner.getReservedSpend(scopeType, scopeKey));
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

describe('BudgetController', () => {
  let spendTracker: SpendStore;
  let controller: BudgetController;

  beforeEach(() => {
    spendTracker = new SpendStore({ maxEntries: 1000 });
    controller = new BudgetController({ spendTracker });
  });

  function defineUserBudget(limit = 10, softCap = 0.8): void {
    controller.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      limit,
      policy: {
        softCap,
        hardCap: 1.0,
        autoDowngrade: [{ from: ['claude-opus-4-1'], to: 'claude-sonnet-4' }],
        disableTools: ['web-search'],
      },
    });
  }

  function spendEntry(cost: number, overrides: Partial<SpendEntry> = {}): SpendEntry {
    return {
      requestId: 'req-1',
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      cost,
      inputTokens: 100,
      outputTokens: 50,
      modelId: 'claude-sonnet-4',
      provider: 'anthropic',
      timestamp: new Date(),
      ...overrides,
    };
  }

  it('denies request when no budget is defined by default', () => {
    const result = controller.check({
      scopeType: BudgetScope.User,
      scopeKey: 'unknown',
      estimatedCost: 5,
      modelId: 'm',
      tools: [],
    });
    expect(result.allowed).toBe(false);
    expect(result.action).toBe(EnforcementAction.HardStop);
    expect(result.remaining).toBe(0);
    expect(result.reason).toBe('No budget defined for scope');
  });

  it('allows unbudgeted requests only with the explicit compatibility option', () => {
    const unbudgetedController = new BudgetController({ spendTracker, allowUnbudgeted: true });
    const result = unbudgetedController.check({
      scopeType: BudgetScope.User,
      scopeKey: 'unknown',
      estimatedCost: 5,
      modelId: 'm',
      tools: [],
    });
    expect(result.allowed).toBe(true);
    expect(result.action).toBe(EnforcementAction.Allow);
  });

  it('allows request within budget', () => {
    defineUserBudget();
    const result = controller.check({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      estimatedCost: 1,
      modelId: 'claude-opus-4-1',
      tools: [],
    });
    expect(result.allowed).toBe(true);
    expect(result.action).toBe(EnforcementAction.Allow);
    expect(result.remaining).toBe(9);
  });

  it('degrades when soft cap reached with matching rule', () => {
    defineUserBudget(10, 0.5);
    controller.record(spendEntry(5.1));
    const result = controller.check({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      estimatedCost: 0.5,
      modelId: 'claude-opus-4-1',
      tools: [],
    });
    expect(result.action).toBe(EnforcementAction.Degrade);
    expect(result.warning).toContain('Soft cap reached');
  });

  it('suggests downgraded model when soft cap reached', () => {
    defineUserBudget(10, 0.5);
    controller.record(spendEntry(5.1));
    const result = controller.check({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      estimatedCost: 0.5,
      modelId: 'claude-opus-4-1',
      tools: [],
    });
    expect(result.action).toBe(EnforcementAction.Degrade);
    expect(result.suggestedModel).toBe('claude-sonnet-4');
  });

  it('hard-stops when hard cap reached', () => {
    defineUserBudget();
    controller.record(spendEntry(10));
    const result = controller.check({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      estimatedCost: 0.1,
      modelId: 'claude-opus-4-1',
      tools: [],
    });
    expect(result.allowed).toBe(false);
    expect(result.action).toBe(EnforcementAction.HardStop);
    expect(result.reason).toBe('Hard cap exceeded');
  });

  it('does not crash when policy omits autoDowngrade and disableTools', () => {
    // Reproduction for issue #20: softCap reached, autoDowngrade omitted
    controller.defineBudget({
      scopeType: BudgetScope.Task,
      scopeKey: 't',
      limit: 1.0,
      policy: { softCap: 0.8, hardCap: 1.0 },
    });
    controller.record({
      requestId: 'r',
      scopeType: BudgetScope.Task,
      scopeKey: 't',
      cost: 0.85,
      inputTokens: 1,
      outputTokens: 1,
      modelId: 'x',
      provider: 'y',
      timestamp: new Date(),
    });
    const state = controller.getState(BudgetScope.Task, 't');
    expect(state?.spent).toBe(0.85);
    expect(state?.state).toBe(BudgetStateEnum.Warned);
  });

  it('disables expensive tools at soft cap', () => {
    defineUserBudget(10, 0.5);
    controller.record(spendEntry(5.1));
    const result = controller.check({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      estimatedCost: 0.5,
      modelId: 'claude-sonnet-4',
      tools: ['web-search', 'file-read'],
    });
    expect(result.disabledTools).toContain('web-search');
  });

  it('records spend and updates state', () => {
    defineUserBudget();
    controller.record(spendEntry(3));
    const state = controller.getState(BudgetScope.User, 'user-123');
    expect(state?.spent).toBe(3);
    expect(state?.remaining).toBe(7);
  });

  it('refreshes getState and listAll from externally modified store spend', () => {
    defineUserBudget();
    controller.record(spendEntry(2));
    spendTracker.record(spendEntry(3, { requestId: 'external-request' }));

    expect(controller.listAll()[0]?.state).toMatchObject({ spent: 5, remaining: 5 });

    spendTracker.record(spendEntry(1, { requestId: 'second-external-request' }));
    expect(controller.getState(BudgetScope.User, 'user-123')).toMatchObject({
      spent: 6,
      remaining: 4,
    });
  });

  it('transitions state active → warned → degraded → stopped', () => {
    defineUserBudget(10, 0.5);
    expect(controller.getState(BudgetScope.User, 'user-123')?.state).toBe(BudgetStateEnum.Active);

    controller.record(spendEntry(5.1));
    expect(controller.getState(BudgetScope.User, 'user-123')?.state).toBe(BudgetStateEnum.Warned);

    controller.record(spendEntry(4.9));
    expect(controller.getState(BudgetScope.User, 'user-123')?.state).toBe(BudgetStateEnum.Stopped);
  });

  it('emits events on state change', () => {
    defineUserBudget(10, 0.5);
    const stateChanges: StateChangeEvent[] = [];
    controller.on('state-change', (e) => stateChanges.push(e));

    controller.record(spendEntry(5.1));
    expect(stateChanges).toHaveLength(1);
  });

  it('emits threshold-breach events', () => {
    defineUserBudget(10, 0.5);
    const breaches: ThresholdBreachEvent[] = [];
    controller.on('threshold-breach', (e) => breaches.push(e));

    controller.record(spendEntry(5.1));
    expect(breaches.length).toBeGreaterThan(0);
  });

  it('emits hard-stop event', () => {
    defineUserBudget();
    const hardStops: HardStopEvent[] = [];
    controller.on('hard-stop', (e) => hardStops.push(e));

    controller.record(spendEntry(10));
    expect(hardStops).toHaveLength(1);
  });

  it('resets stored spend, reservations, and budget state', () => {
    defineUserBudget();
    controller.record(spendEntry(10));
    spendTracker.reserve({
      reservationId: 'reservation-1',
      requestId: 'reservation-request-1',
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      estimatedCost: 2,
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(controller.getState(BudgetScope.User, 'user-123')?.state).toBe(BudgetStateEnum.Stopped);

    controller.reset(BudgetScope.User, 'user-123');
    const state = controller.getState(BudgetScope.User, 'user-123');
    if (!state) throw new Error('Expected state to exist');
    expect(state.state).toBe(BudgetStateEnum.Active);
    expect(state.spent).toBe(0);
    expect(state.remaining).toBe(10);
    expect(spendTracker.getSpend(BudgetScope.User, 'user-123')).toBe(0);
    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-123')).toBe(0);
  });

  it('emits budget-reset event', () => {
    defineUserBudget();
    const resets: BudgetResetEvent[] = [];
    controller.on('budget-reset', (e) => resets.push(e));

    controller.reset(BudgetScope.User, 'user-123');
    expect(resets).toHaveLength(1);
  });

  it('suggests downgrade for a model', () => {
    defineUserBudget();
    const suggestion = controller.suggestDowngrade('claude-opus-4-1', BudgetScope.User, 'user-123');
    expect(suggestion).toBe('claude-sonnet-4');
  });

  it('returns undefined downgrade when no budget', () => {
    expect(controller.suggestDowngrade('m', BudgetScope.User, 'unknown')).toBeUndefined();
  });

  it('returns disabled tools for scope', () => {
    defineUserBudget();
    expect(controller.getDisabledTools(BudgetScope.User, 'user-123')).toEqual(['web-search']);
  });

  it('returns empty disabled tools when no budget', () => {
    expect(controller.getDisabledTools(BudgetScope.User, 'unknown')).toEqual([]);
  });

  it('undefines budget and removes state', () => {
    defineUserBudget();
    controller.undefineBudget(BudgetScope.User, 'user-123');
    expect(controller.getBudget(BudgetScope.User, 'user-123')).toBeUndefined();
    expect(controller.getState(BudgetScope.User, 'user-123')).toBeUndefined();
  });

  it('supports wildcard downgrade rules', () => {
    controller.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-wild',
      limit: 10,
      policy: {
        softCap: 0.8,
        hardCap: 1.0,
        autoDowngrade: [{ from: ['*'], to: 'cheap-model' }],
        disableTools: [],
      },
    });
    const result = controller.check({
      scopeType: BudgetScope.User,
      scopeKey: 'user-wild',
      estimatedCost: 9,
      modelId: 'any-model',
      tools: [],
    });
    expect(result.suggestedModel).toBe('cheap-model');
  });

  it('resolves wildcard scope budgets', () => {
    controller.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: '*',
      limit: 50,
      policy: {
        softCap: 0.8,
        hardCap: 1.0,
        autoDowngrade: [],
        disableTools: [],
      },
    });
    const result = controller.check({
      scopeType: BudgetScope.User,
      scopeKey: 'any-user',
      estimatedCost: 10,
      modelId: 'm',
      tools: [],
    });
    expect(result.allowed).toBe(true);
    expect(result.limit).toBe(50);
    expect(result.remaining).toBe(40);
  });

  it('exact scope takes priority over wildcard', () => {
    controller.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: '*',
      limit: 100,
      policy: { softCap: 0.8, hardCap: 1.0, autoDowngrade: [], disableTools: [] },
    });
    controller.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'vip',
      limit: 500,
      policy: { softCap: 0.8, hardCap: 1.0, autoDowngrade: [], disableTools: [] },
    });
    const result = controller.check({
      scopeType: BudgetScope.User,
      scopeKey: 'vip',
      estimatedCost: 0,
      modelId: 'm',
      tools: [],
    });
    expect(result.limit).toBe(500);
  });

  it('throws on duplicate budget definition', () => {
    defineUserBudget();
    expect(() =>
      controller.defineBudget({
        scopeType: BudgetScope.User,
        scopeKey: 'user-123',
        limit: 20,
        policy: { softCap: 0.8, hardCap: 1.0, autoDowngrade: [], disableTools: [] },
      }),
    ).toThrow(BudgetError);
  });

  it('throws on invalid scope type in definition', () => {
    expect(() =>
      controller.defineBudget({
        scopeType: 'invalid' as BudgetScope,
        scopeKey: 'test',
        limit: 10,
        policy: { softCap: 0.8, hardCap: 1.0, autoDowngrade: [], disableTools: [] },
      }),
    ).toThrow(BudgetError);
  });

  it('throws on empty scopeKey', () => {
    expect(() =>
      controller.defineBudget({
        scopeType: BudgetScope.User,
        scopeKey: '',
        limit: 10,
        policy: { softCap: 0.8, hardCap: 1.0, autoDowngrade: [], disableTools: [] },
      }),
    ).toThrow('scopeKey must not be empty');
  });

  it('rejects malformed definition fields with a validation error', () => {
    expect(() =>
      Reflect.apply(controller.defineBudget, controller, [
        {
          scopeType: BudgetScope.User,
          scopeKey: null,
          limit: 10,
          policy: { softCap: 0.8, hardCap: 1 },
        },
      ]),
    ).toThrow(BudgetError);
  });

  it('throws on non-positive limit', () => {
    expect(() =>
      controller.defineBudget({
        scopeType: BudgetScope.User,
        scopeKey: 'test',
        limit: 0,
        policy: { softCap: 0.8, hardCap: 1.0, autoDowngrade: [], disableTools: [] },
      }),
    ).toThrow('limit must be positive');
  });

  it('throws on softCap exceeding hardCap', () => {
    expect(() =>
      controller.defineBudget({
        scopeType: BudgetScope.User,
        scopeKey: 'test',
        limit: 10,
        policy: { softCap: 0.9, hardCap: 0.5, autoDowngrade: [], disableTools: [] },
      }),
    ).toThrow('softCap must not exceed hardCap');
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'rejects non-finite budget limit %s',
    (limit) => {
      expect(() => defineUserBudget(limit)).toThrow(BudgetError);
    },
  );

  it.each([
    { softCap: Number.NaN, hardCap: 1 },
    { softCap: 0.8, hardCap: Number.POSITIVE_INFINITY },
  ])('rejects non-finite policy caps', (policy) => {
    expect(() =>
      controller.defineBudget({
        scopeType: BudgetScope.User,
        scopeKey: 'invalid-cap',
        limit: 10,
        policy,
      }),
    ).toThrow(BudgetError);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'rejects non-finite estimated cost %s',
    (estimatedCost) => {
      expect(() =>
        controller.check({
          scopeType: BudgetScope.User,
          scopeKey: 'user-123',
          estimatedCost,
          modelId: 'model',
          tools: [],
        }),
      ).toThrow(BudgetError);
    },
  );

  it('rejects an invalid scope in check requests', () => {
    expect(() =>
      controller.check({
        scopeType: 'invalid' as BudgetScope,
        scopeKey: 'user-123',
        estimatedCost: 1,
        modelId: 'model',
        tools: [],
      }),
    ).toThrow(BudgetError);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'rejects non-finite recorded cost %s without writing to the store',
    (cost) => {
      expect(() => controller.record(spendEntry(cost))).toThrow(BudgetError);
      expect(spendTracker.size).toBe(0);
    },
  );

  it('rejects an invalid scope in spend entries', () => {
    expect(() => controller.record(spendEntry(1, { scopeType: 'invalid' as BudgetScope }))).toThrow(
      BudgetError,
    );
    expect(spendTracker.size).toBe(0);
  });

  it('rejects invalid spend dates without writing to the store', () => {
    expect(() => controller.record(spendEntry(1, { timestamp: new Date('not-a-date') }))).toThrow(
      BudgetError,
    );
    expect(spendTracker.size).toBe(0);
  });

  it.each([
    { inputTokens: Number.NaN },
    { outputTokens: Number.POSITIVE_INFINITY },
    { inputTokens: 1.5 },
  ])('rejects invalid recorded token counts', (overrides) => {
    expect(() => controller.record(spendEntry(1, overrides))).toThrow(BudgetError);
    expect(spendTracker.size).toBe(0);
  });

  it('transitions to degraded state on degrade action via record', () => {
    controller.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'degrade-test',
      limit: 10,
      policy: {
        softCap: 0.5,
        hardCap: 1.0,
        autoDowngrade: [{ from: ['*'], to: 'cheap-model' }],
        disableTools: [],
      },
    });
    controller.record(spendEntry(6, { scopeKey: 'degrade-test' }));
    expect(controller.getState(BudgetScope.User, 'degrade-test')?.state).toBe(
      BudgetStateEnum.Degraded,
    );
  });

  it('returns disable-tools action from check when tools match', () => {
    controller.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'tools-test',
      limit: 10,
      policy: {
        softCap: 0.5,
        hardCap: 1.0,
        autoDowngrade: [],
        disableTools: ['expensive-tool'],
      },
    });
    controller.record(spendEntry(6, { scopeKey: 'tools-test' }));
    const result = controller.check({
      scopeType: BudgetScope.User,
      scopeKey: 'tools-test',
      estimatedCost: 0,
      modelId: 'some-model',
      tools: ['expensive-tool'],
    });
    expect(result.action).toBe('disable-tools');
  });

  it('emitter isolates listener errors', () => {
    defineUserBudget(10, 0.5);
    const goodCalls: StateChangeEvent[] = [];
    controller.on('state-change', () => {
      throw new Error('bad listener');
    });
    controller.on('state-change', (e) => goodCalls.push(e));

    controller.record(spendEntry(5.1));
    expect(goodCalls).toHaveLength(1);
  });

  it('removes event listeners with off()', () => {
    defineUserBudget(10, 0.5);
    const calls: StateChangeEvent[] = [];
    const listener = (e: StateChangeEvent) => calls.push(e);
    controller.on('state-change', listener);
    controller.off('state-change', listener);
    controller.record(spendEntry(5.1));
    expect(calls).toHaveLength(0);
  });

  it('getState returns a defensive copy', () => {
    defineUserBudget();
    const state1 = controller.getState(BudgetScope.User, 'user-123');
    const state2 = controller.getState(BudgetScope.User, 'user-123');
    if (!state1 || !state2) throw new Error('Expected states to exist');
    state1.spent = 999;
    expect(state2.spent).not.toBe(999);
  });

  it('getBudget returns a defensive copy', () => {
    defineUserBudget();
    const budget1 = controller.getBudget(BudgetScope.User, 'user-123');
    const budget2 = controller.getBudget(BudgetScope.User, 'user-123');
    if (!budget1 || !budget2) throw new Error('Expected budgets to exist');
    budget1.policy.softCap = 0.1;
    budget1.policy.autoDowngrade = [{ from: ['x'], to: 'y' }];
    expect(budget2.policy.softCap).toBe(0.8);
    expect(budget2.policy.autoDowngrade?.[0].to).toBe('claude-sonnet-4');
  });

  it('estimates cost from pricing provider when estimatedCost is zero', () => {
    const pricing = { estimateCost: () => 0.25 };
    const ctrl = new BudgetController({ spendTracker, pricing });
    ctrl.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'pricing-test',
      limit: 10,
      policy: { softCap: 0.8, hardCap: 1.0, autoDowngrade: [], disableTools: [] },
    });
    const result = ctrl.check({
      scopeType: BudgetScope.User,
      scopeKey: 'pricing-test',
      estimatedCost: 0,
      modelId: 'some-model',
      tools: [],
    });
    expect(result.remaining).toBe(9.75);
  });

  it('includes settled and active reserved spend in checks', () => {
    defineUserBudget();
    controller.record(spendEntry(2));
    spendTracker.reserve({
      reservationId: 'existing-reservation',
      requestId: 'existing-reservation',
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      estimatedCost: 3,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const result = controller.check({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      estimatedCost: 1,
      modelId: 'model',
      tools: [],
    });
    expect(result.remaining).toBe(4);
  });

  it('settles a reservation exactly once through settleReservation', () => {
    defineUserBudget();
    const admission = controller.checkAndReserve({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      requestId: 'reservation-request',
      estimatedCost: 4,
      modelId: 'model',
      tools: [],
    });
    expect(admission).toMatchObject({
      allowed: true,
      reservationId: 'reservation-request',
      remaining: 6,
    });
    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-123')).toBe(4);

    const entry = spendEntry(3, {
      requestId: 'reservation-request',
      reservationId: 'reservation-request',
    });
    controller.settleReservation('reservation-request', entry);
    controller.settleReservation('reservation-request', entry);

    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(3);
    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-123')).toBe(0);
    expect(spendTracker.size).toBe(1);
  });

  it('record settles entries carrying reservationId without double counting', () => {
    defineUserBudget();
    controller.checkAndReserve({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      requestId: 'record-reservation',
      estimatedCost: 2,
      modelId: 'model',
      tools: [],
    });
    const entry = spendEntry(1.5, {
      requestId: 'record-reservation',
      reservationId: 'record-reservation',
    });
    controller.record(entry);
    controller.record(entry);

    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(1.5);
    expect(spendTracker.size).toBe(1);
  });

  it('settles legacy unreserved entries without hiding scope errors', () => {
    defineUserBudget();
    controller.settleReservation('legacy-request', spendEntry(1, { requestId: 'legacy-request' }));
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(1);

    controller.checkAndReserve({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      requestId: 'scoped-reservation',
      estimatedCost: 1,
      modelId: 'model',
      tools: [],
    });
    expect(() =>
      controller.settleReservation(
        'scoped-reservation',
        spendEntry(1, { requestId: 'scoped-reservation', scopeKey: 'other-user' }),
      ),
    ).toThrow('Settlement scope must match');
    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-123')).toBe(1);
  });

  it('does not fall back to recording when reservation settlement has a backend error', () => {
    defineUserBudget();
    const settle = vi.spyOn(spendTracker, 'settle').mockImplementation(() => {
      throw new Error('store unavailable');
    });
    const record = vi.spyOn(spendTracker, 'record');

    expect(() =>
      controller.settleReservation(
        'backend-request',
        spendEntry(1, { requestId: 'backend-request' }),
      ),
    ).toThrow('store unavailable');
    expect(settle).toHaveBeenCalledOnce();
    expect(record).not.toHaveBeenCalled();
  });

  it('prevents reentrant synchronous admissions from both overspending', () => {
    class ContendedSpendStore extends SpendStore {
      controller?: BudgetController;
      competingAllowed = false;

      override reserve(reservation: SpendReservation): SpendReservation {
        if (reservation.reservationId === 'admitted-request' && this.controller) {
          this.competingAllowed = this.controller.checkAndReserve({
            scopeType: BudgetScope.User,
            scopeKey: 'user-123',
            requestId: 'competing-request',
            estimatedCost: 6,
            modelId: 'model',
            tools: [],
          }).allowed;
        }
        return super.reserve(reservation);
      }
    }

    const contendedStore = new ContendedSpendStore();
    const contendedController = new BudgetController({ spendTracker: contendedStore });
    contendedStore.controller = contendedController;
    contendedController.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      limit: 10,
      policy: { softCap: 0.8, hardCap: 1 },
    });

    const result = contendedController.checkAndReserve({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      requestId: 'admitted-request',
      estimatedCost: 6,
      modelId: 'model',
      tools: [],
    });
    expect(contendedStore.competingAllowed).toBe(true);
    expect(result.allowed).toBe(false);
    expect(result.reservationId).toBe('admitted-request');
    expect(contendedStore.release('admitted-request')).toBe(false);
    expect(contendedStore.getReservedSpend(BudgetScope.User, 'user-123')).toBe(6);
  });

  it('releases a new reservation when the post-reservation read fails', () => {
    class FailingReadSpendStore extends SpendStore {
      private reads = 0;

      override getReservedSpend(scopeType: BudgetScope, scopeKey: string): number {
        this.reads += 1;
        if (this.reads === 2) throw new Error('reserved spend read failed');
        return super.getReservedSpend(scopeType, scopeKey);
      }
    }

    const failingStore = new FailingReadSpendStore();
    const failingController = new BudgetController({ spendTracker: failingStore });
    failingController.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      limit: 10,
      policy: { softCap: 0.8, hardCap: 1 },
    });
    expect(() =>
      failingController.checkAndReserve({
        scopeType: BudgetScope.User,
        scopeKey: 'user-123',
        requestId: 'failed-read',
        estimatedCost: 2,
        modelId: 'model',
        tools: [],
      }),
    ).toThrow('reserved spend read failed');
    expect(failingStore.getReservedSpend(BudgetScope.User, 'user-123')).toBe(0);
  });

  it('requires requestId and enforces a bounded reservation TTL', () => {
    defineUserBudget();
    expect(() =>
      Reflect.apply(controller.checkAndReserve, controller, [
        {
          scopeType: BudgetScope.User,
          scopeKey: 'user-123',
          estimatedCost: 1,
          modelId: 'model',
          tools: [],
        },
      ]),
    ).toThrow('requestId');
    expect(() => new BudgetController({ spendTracker, reservationTtlMs: 0 })).toThrow(
      'reservationTtlMs',
    );
    expect(() => new BudgetController({ spendTracker, reservationTtlMs: 300_001 })).toThrow(
      'reservationTtlMs',
    );

    const ttlStore = new SpendStore();
    const ttlController = new BudgetController({ spendTracker: ttlStore, reservationTtlMs: 1000 });
    ttlController.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      limit: 10,
      policy: { softCap: 0.8, hardCap: 1 },
    });
    const reserve = vi.spyOn(ttlStore, 'reserve');
    ttlController.checkAndReserve({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      requestId: 'ttl-request',
      estimatedCost: 1,
      modelId: 'model',
      tools: [],
    });
    const expiresAt = reserve.mock.calls[0]?.[0].expiresAt;
    if (!expiresAt) throw new Error('Expected reservation expiration');
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(0);
    expect(expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(1000);
  });

  it('keeps wildcard reservations in their actual scopes', () => {
    controller.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: '*',
      limit: 10,
      policy: { softCap: 0.8, hardCap: 1 },
    });
    for (const [requestId, scopeKey, estimatedCost] of [
      ['wildcard-a', 'user-a', 4],
      ['wildcard-b', 'user-b', 6],
    ] as const) {
      expect(
        controller.checkAndReserve({
          scopeType: BudgetScope.User,
          scopeKey,
          requestId,
          estimatedCost,
          modelId: 'model',
          tools: [],
        }).allowed,
      ).toBe(true);
    }

    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-a')).toBe(4);
    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-b')).toBe(6);
    expect(
      controller.check({
        scopeType: BudgetScope.User,
        scopeKey: 'user-a',
        estimatedCost: 7,
        modelId: 'model',
        tools: [],
      }).allowed,
    ).toBe(false);
    expect(
      controller.check({
        scopeType: BudgetScope.User,
        scopeKey: 'user-b',
        estimatedCost: 3.9,
        modelId: 'model',
        tools: [],
      }).allowed,
    ).toBe(true);
  });

  it('supports async admission, settlement, legacy fallback, state, and reset', async () => {
    const asyncStore = new AsyncMemorySpendStore();
    const asyncController = new BudgetController({ spendTracker: asyncStore });
    asyncController.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      limit: 10,
      policy: { softCap: 0.8, hardCap: 1 },
    });

    const admission = await asyncController.checkAndReserveAsync({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      requestId: 'async-reservation',
      estimatedCost: 2,
      modelId: 'model',
      tools: [],
    });
    expect(admission.reservationId).toBe('async-reservation');
    expect(
      (
        await asyncController.checkAsync({
          scopeType: BudgetScope.User,
          scopeKey: 'user-123',
          estimatedCost: 1,
          modelId: 'model',
          tools: [],
        })
      ).remaining,
    ).toBe(7);

    const entry = spendEntry(1.25, {
      requestId: 'async-reservation',
      reservationId: 'async-reservation',
    });
    await asyncController.settleReservationAsync('async-reservation', entry);
    await asyncController.settleReservationAsync('async-reservation', entry);
    await asyncController.settleReservationAsync(
      'async-legacy',
      spendEntry(0.75, { requestId: 'async-legacy' }),
    );
    expect((await asyncController.getStateAsync(BudgetScope.User, 'user-123'))?.spent).toBe(2);
    expect(await asyncStore.getReservedSpend(BudgetScope.User, 'user-123')).toBe(0);
    expect(asyncStore.inner.size).toBe(2);

    await asyncController.resetAsync(BudgetScope.User, 'user-123');
    expect((await asyncController.getStateAsync(BudgetScope.User, 'user-123'))?.spent).toBe(0);
  });

  it('recordAsync settles reservation entries exactly once', async () => {
    const asyncStore = new AsyncMemorySpendStore();
    const asyncController = new BudgetController({ spendTracker: asyncStore });
    asyncController.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      limit: 10,
      policy: { softCap: 0.8, hardCap: 1 },
    });
    await asyncController.checkAndReserveAsync({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      requestId: 'async-record',
      estimatedCost: 2,
      modelId: 'model',
      tools: [],
    });
    const entry = spendEntry(1.5, {
      requestId: 'async-record',
      reservationId: 'async-record',
    });
    await asyncController.recordAsync(entry);
    await asyncController.recordAsync(entry);

    expect((await asyncController.getStateAsync(BudgetScope.User, 'user-123'))?.spent).toBe(1.5);
    expect(asyncStore.inner.size).toBe(1);
  });

  it('prevents concurrent async admissions from both overspending', async () => {
    const asyncStore = new AsyncMemorySpendStore();
    const asyncController = new BudgetController({ spendTracker: asyncStore });
    asyncController.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      limit: 10,
      policy: { softCap: 0.8, hardCap: 1 },
    });

    const results = await Promise.all(
      ['concurrent-a', 'concurrent-b'].map((requestId) =>
        asyncController.checkAndReserveAsync({
          scopeType: BudgetScope.User,
          scopeKey: 'user-123',
          requestId,
          estimatedCost: 6,
          modelId: 'model',
          tools: [],
        }),
      ),
    );
    expect(results.filter((result) => result.allowed)).toHaveLength(0);
    expect(await asyncStore.getSpend(BudgetScope.User, 'user-123')).toBe(0);
    expect(await asyncStore.getReservedSpend(BudgetScope.User, 'user-123')).toBe(0);
  });

  it('releases async reservations after authorization read failures', async () => {
    class AsyncFailingReadSpendStore extends AsyncMemorySpendStore {
      private reads = 0;

      override getReservedSpend(scopeType: BudgetScope, scopeKey: string): Promise<number> {
        this.reads += 1;
        if (this.reads === 2) return Promise.reject(new Error('async read failed'));
        return super.getReservedSpend(scopeType, scopeKey);
      }
    }

    const asyncStore = new AsyncFailingReadSpendStore();
    const asyncController = new BudgetController({ spendTracker: asyncStore });
    asyncController.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      limit: 10,
      policy: { softCap: 0.8, hardCap: 1 },
    });
    await expect(
      asyncController.checkAndReserveAsync({
        scopeType: BudgetScope.User,
        scopeKey: 'user-123',
        requestId: 'async-failed-read',
        estimatedCost: 2,
        modelId: 'model',
        tools: [],
      }),
    ).rejects.toThrow('async read failed');
    expect(await asyncStore.getReservedSpend(BudgetScope.User, 'user-123')).toBe(0);
  });

  it('directs callers to the matching sync or async store APIs', async () => {
    const asyncController = new BudgetController({ spendTracker: new AsyncMemorySpendStore() });
    expect(() =>
      asyncController.check({
        scopeType: BudgetScope.User,
        scopeKey: 'user-123',
        estimatedCost: 1,
        modelId: 'model',
        tools: [],
      }),
    ).toThrow('checkAsync');
    expect(() => asyncController.record(spendEntry(1))).toThrow('recordAsync');
    expect(() => asyncController.getState(BudgetScope.User, 'user-123')).toThrow('getStateAsync');
    expect(() => asyncController.reset(BudgetScope.User, 'user-123')).toThrow('resetAsync');
    expect(() => asyncController.listAll()).toThrow('listAllAsync');
    await expect(
      controller.checkAsync({
        scopeType: BudgetScope.User,
        scopeKey: 'user-123',
        estimatedCost: 1,
        modelId: 'model',
        tools: [],
      }),
    ).rejects.toThrow('use check with SpendStore');
  });

  it('listAll returns all budgets', () => {
    defineUserBudget();
    controller.defineBudget({
      scopeType: BudgetScope.Org,
      scopeKey: 'org-1',
      limit: 100,
      policy: { softCap: 0.8, hardCap: 1.0, autoDowngrade: [], disableTools: [] },
    });
    const all = controller.listAll();
    expect(all).toHaveLength(2);
  });
});

describe('PolicyEvaluator', () => {
  it('evaluates allow when under soft cap', () => {
    const evaluator = new PolicyEvaluator();
    const result = evaluator.evaluate(5, 10, {
      softCap: 0.8,
      hardCap: 1.0,
      autoDowngrade: [],
      disableTools: [],
    });
    expect(result.action).toBe(EnforcementAction.Allow);
  });

  it('evaluates hard stop at hard cap', () => {
    const evaluator = new PolicyEvaluator();
    const result = evaluator.evaluate(10, 10, {
      softCap: 0.8,
      hardCap: 1.0,
      autoDowngrade: [],
      disableTools: [],
    });
    expect(result.action).toBe(EnforcementAction.HardStop);
  });

  it('handles zero limit without divide by zero', () => {
    const evaluator = new PolicyEvaluator();
    const result = evaluator.evaluate(5, 0, {
      softCap: 0.8,
      hardCap: 1.0,
      autoDowngrade: [],
      disableTools: [],
    });
    expect(result.action).toBe(EnforcementAction.HardStop);
  });
});

describe('DowngradeEngine', () => {
  it('suggests downgrade from rules', () => {
    const engine = new DowngradeEngine();
    const result = engine.suggestDowngrade('premium', [{ from: ['premium'], to: 'standard' }]);
    expect(result).toBe('standard');
  });

  it('follows wildcard rules', () => {
    const engine = new DowngradeEngine();
    const result = engine.suggestDowngrade('anything', [{ from: ['*'], to: 'fallback' }]);
    expect(result).toBe('fallback');
  });

  it('computes downgrade chain', () => {
    const engine = new DowngradeEngine();
    const chain = engine.getDowngradeChain('a', [
      { from: ['a'], to: 'b' },
      { from: ['b'], to: 'c' },
    ]);
    expect(chain).toEqual(['b', 'c']);
  });
});

describe('ToolFilter', () => {
  it('filters disabled tools', () => {
    const filter = new ToolFilter();
    const result = filter.filter(['a', 'b', 'c'], ['b']);
    expect(result.filtered).toEqual(['a', 'c']);
    expect(result.disabled).toEqual(['b']);
  });

  it('returns all tools when no disabled tools', () => {
    const filter = new ToolFilter();
    const result = filter.filter(['a', 'b'], []);
    expect(result.filtered).toEqual(['a', 'b']);
    expect(result.disabled).toEqual([]);
  });
});
