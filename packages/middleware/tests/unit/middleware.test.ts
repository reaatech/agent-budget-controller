import { BudgetController } from '@reaatech/agent-budget-engine';
import {
  type AsyncSpendStore,
  type SpendReservation,
  SpendStore,
} from '@reaatech/agent-budget-spend-tracker';
import {
  BudgetExceededError,
  BudgetScope,
  BudgetValidationError,
  type SpendEntry,
} from '@reaatech/agent-budget-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BudgetInterceptor, createBudgetMiddleware } from '../../src/index.js';

const resolveUser = (scopeKey: string) => () => ({
  scopeType: BudgetScope.User,
  scopeKey,
});

class AsyncMemorySpendStore implements AsyncSpendStore {
  readonly inner = new SpendStore({ maxEntries: 100 });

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

describe('BudgetInterceptor', () => {
  let controller: BudgetController;
  let interceptor: BudgetInterceptor;
  let spendTracker: SpendStore;

  beforeEach(() => {
    spendTracker = new SpendStore({ maxEntries: 100 });
    controller = new BudgetController({ spendTracker });
    controller.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      limit: 10,
      policy: {
        softCap: 0.8,
        hardCap: 1.0,
        autoDowngrade: [{ from: ['claude-opus-4-1'], to: 'claude-sonnet-4' }],
        disableTools: ['web-search'],
      },
    });
    interceptor = new BudgetInterceptor({ controller });
  });

  it('allows request within budget', () => {
    const ctx = interceptor.beforeStep({
      scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
      requestId: 'req-before',
      modelId: 'claude-opus-4-1',
      tools: ['file-read'],
      estimatedCost: 1,
    });
    expect(ctx.allowed).toBe(true);
    expect(ctx.modelId).toBe('claude-opus-4-1');
    expect(ctx.requestId).toBe('req-before');
    expect(ctx.reservationId).toBe('req-before');
    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-123')).toBe(1);
  });

  it('downgrades model when soft cap reached', () => {
    controller.record({
      requestId: 'r1',
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      cost: 8.5,
      inputTokens: 100,
      outputTokens: 50,
      modelId: 'claude-sonnet-4',
      provider: 'anthropic',
      timestamp: new Date(),
    });
    const ctx = interceptor.beforeStep({
      scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
      requestId: 'req-before',
      modelId: 'claude-opus-4-1',
      tools: [],
      estimatedCost: 0.5,
    });
    expect(ctx.modelId).toBe('claude-sonnet-4');
    expect(ctx.originalModelId).toBe('claude-opus-4-1');
  });

  it('filters tools when soft cap reached', () => {
    controller.record({
      requestId: 'r1',
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      cost: 8.5,
      inputTokens: 100,
      outputTokens: 50,
      modelId: 'claude-sonnet-4',
      provider: 'anthropic',
      timestamp: new Date(),
    });
    const ctx = interceptor.beforeStep({
      scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
      requestId: 'req-before',
      modelId: 'claude-sonnet-4',
      tools: ['web-search', 'file-read'],
      estimatedCost: 0.5,
    });
    expect(ctx.tools).toEqual(['file-read']);
    expect(ctx.originalTools).toEqual(['web-search', 'file-read']);
  });

  it('throws BudgetExceededError on hard stop', () => {
    controller.record({
      requestId: 'r1',
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      cost: 10,
      inputTokens: 100,
      outputTokens: 50,
      modelId: 'claude-sonnet-4',
      provider: 'anthropic',
      timestamp: new Date(),
    });
    expect(() =>
      interceptor.beforeStep({
        scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
        requestId: 'req-before',
        modelId: 'claude-opus-4-1',
        tools: [],
        estimatedCost: 0.1,
      }),
    ).toThrow(BudgetExceededError);
  });

  it('records spend in afterStep for trusted SDK callers', () => {
    const ctx = interceptor.beforeStep({
      scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
      requestId: 'req-after',
      modelId: 'claude-sonnet-4',
      tools: [],
      estimatedCost: 1,
    });
    interceptor.afterStep({
      ...ctx,
      actualCost: 1.5,
      inputTokens: 200,
      outputTokens: 100,
      requestId: 'req-after',
    });
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(1.5);
    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-123')).toBe(0);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
    'rejects invalid estimatedCost %s',
    (estimatedCost) => {
      expect(() =>
        interceptor.beforeStep({
          scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
          requestId: 'req-invalid-estimate',
          modelId: 'claude-sonnet-4',
          tools: [],
          estimatedCost,
        }),
      ).toThrow(BudgetValidationError);
    },
  );

  it.each([
    ['actualCost', Number.NaN],
    ['actualCost', -0.01],
    ['inputTokens', Number.POSITIVE_INFINITY],
    ['inputTokens', 1.5],
    ['outputTokens', -1],
  ])('rejects invalid spend field %s', (field, value) => {
    const ctx = interceptor.beforeStep({
      scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
      requestId: 'req-invalid',
      modelId: 'claude-sonnet-4',
      tools: [],
    });
    expect(() =>
      interceptor.afterStep({
        ...ctx,
        actualCost: 1,
        inputTokens: 10,
        outputTokens: 5,
        requestId: 'req-invalid',
        [field]: value,
      }),
    ).toThrow(BudgetValidationError);
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
  });

  it.each([null, ['file-read', 42]])('rejects malformed tools %j without reserving', (tools) => {
    const reserve = vi.spyOn(controller, 'checkAndReserve');
    expect(() =>
      interceptor.beforeStep({
        scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
        requestId: 'req-invalid-tools',
        modelId: 'claude-sonnet-4',
        tools: tools as never,
      }),
    ).toThrow('tools must be an array of strings');
    expect(reserve).not.toHaveBeenCalled();
    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-123')).toBe(0);
  });

  it('requires requestId before admission', () => {
    expect(() =>
      Reflect.apply(interceptor.beforeStep, interceptor, [
        {
          scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
          modelId: 'claude-sonnet-4',
          tools: [],
          estimatedCost: 1,
        },
      ]),
    ).toThrow('requestId');
    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-123')).toBe(0);
  });

  it('releases reservations for canceled requests', () => {
    const context = interceptor.beforeStep({
      scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
      requestId: 'canceled-request',
      modelId: 'claude-sonnet-4',
      tools: [],
      estimatedCost: 2,
    });
    expect(interceptor.cancelStep(context)).toBe(true);
    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-123')).toBe(0);
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
  });

  it('rejects an invalid direct SDK scope', () => {
    expect(() =>
      interceptor.beforeStep({
        scope: { scopeType: 'invalid', scopeKey: 'user-123' } as never,
        requestId: 'req-invalid-scope',
        modelId: 'claude-sonnet-4',
        tools: [],
      }),
    ).toThrow(BudgetValidationError);
  });

  it('supports async admission, idempotent settlement, and cancellation', async () => {
    const asyncStore = new AsyncMemorySpendStore();
    const asyncController = new BudgetController({ spendTracker: asyncStore });
    asyncController.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      limit: 10,
      policy: { softCap: 0.8, hardCap: 1 },
    });
    const asyncInterceptor = new BudgetInterceptor({ controller: asyncController });
    const context = await asyncInterceptor.beforeStepAsync({
      scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
      requestId: 'async-request',
      modelId: 'claude-sonnet-4',
      tools: [],
      estimatedCost: 2,
    });
    expect(context.reservationId).toBe('async-request');

    const actual = {
      ...context,
      actualCost: 1.25,
      inputTokens: 20,
      outputTokens: 10,
      provider: 'anthropic',
    };
    await asyncInterceptor.afterStepAsync(actual);
    await asyncInterceptor.afterStepAsync(actual);
    expect((await asyncController.getStateAsync(BudgetScope.User, 'user-123'))?.spent).toBe(1.25);
    expect(await asyncStore.getReservedSpend(BudgetScope.User, 'user-123')).toBe(0);
    expect(asyncStore.inner.size).toBe(1);

    const canceled = await asyncInterceptor.beforeStepAsync({
      scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
      requestId: 'async-canceled',
      modelId: 'claude-sonnet-4',
      tools: [],
      estimatedCost: 3,
    });
    expect(await asyncInterceptor.cancelStepAsync(canceled)).toBe(true);
    expect(await asyncStore.getReservedSpend(BudgetScope.User, 'user-123')).toBe(0);
  });
});

describe('createBudgetMiddleware', () => {
  let controller: BudgetController;
  let spendTracker: SpendStore;

  beforeEach(() => {
    spendTracker = new SpendStore({ maxEntries: 100 });
    controller = new BudgetController({ spendTracker });
    controller.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-456',
      limit: 5,
      policy: {
        softCap: 0.8,
        hardCap: 1.0,
        autoDowngrade: [],
        disableTools: [],
      },
    });
  });

  it('uses the trusted resolver instead of caller-controlled headers', () => {
    const middleware = createBudgetMiddleware({
      controller,
      scopeResolver: resolveUser('user-456'),
    });
    const req = {
      headers: {
        'x-budget-scope-type': 'org',
        'x-budget-scope-key': 'attacker-selected',
      },
    };
    const mw = middleware(req);
    const ctx = mw.beforeStep({ requestId: 'req-wrapper', modelId: 'claude-sonnet-4', tools: [] });
    expect(ctx.scope).toEqual({ scopeType: BudgetScope.User, scopeKey: 'user-456' });
  });

  it('records spend with modelId and tools from beforeStep context', () => {
    controller.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-789',
      limit: 10,
      policy: {
        softCap: 0.8,
        hardCap: 1.0,
        autoDowngrade: [{ from: ['premium-model'], to: 'cheap-model' }],
        disableTools: ['web-search'],
      },
    });

    const middleware = createBudgetMiddleware({
      controller,
      scopeResolver: resolveUser('user-789'),
    });
    const mw = middleware({ headers: {} });

    controller.record({
      requestId: 'r1',
      scopeType: BudgetScope.User,
      scopeKey: 'user-789',
      cost: 8.5,
      inputTokens: 100,
      outputTokens: 50,
      modelId: 'premium-model',
      provider: 'test',
      timestamp: new Date(),
    });

    const ctx = mw.beforeStep({
      requestId: 'req-after',
      modelId: 'premium-model',
      tools: ['web-search', 'file-read'],
      estimatedCost: 0.5,
    });

    expect(ctx.modelId).toBe('cheap-model');
    expect(ctx.tools).toEqual(['file-read']);

    mw.afterStep({
      actualCost: 1.2,
      inputTokens: 300,
      outputTokens: 150,
      requestId: 'req-after',
    });

    expect(controller.getState(BudgetScope.User, 'user-789')?.spent).toBe(9.7);
  });

  it('requires a scopeResolver', () => {
    expect(() => createBudgetMiddleware({ controller } as never)).toThrow(BudgetValidationError);
  });

  it('rejects an invalid resolved scope without checking a default budget', () => {
    const check = vi.spyOn(controller, 'checkAndReserve');
    const middleware = createBudgetMiddleware({
      controller,
      scopeResolver: () => ({ scopeType: 'invalid', scopeKey: 'default' }) as never,
    });
    expect(() => middleware({ headers: {} })).toThrow(BudgetValidationError);
    expect(check).not.toHaveBeenCalled();
  });

  it('fails closed when the trusted resolver throws', () => {
    const check = vi.spyOn(controller, 'checkAndReserve');
    const middleware = createBudgetMiddleware({
      controller,
      scopeResolver: () => {
        throw new Error('identity unavailable');
      },
    });
    expect(() => middleware({ headers: {} })).toThrow(BudgetValidationError);
    expect(check).not.toHaveBeenCalled();
  });

  it('does not record through a request wrapper without beforeStep', () => {
    const middleware = createBudgetMiddleware({
      controller,
      scopeResolver: resolveUser('user-456'),
    });
    const mw = middleware({ headers: {} });
    expect(() =>
      mw.afterStep({ actualCost: 1, inputTokens: 10, outputTokens: 5, requestId: 'orphan' }),
    ).toThrow(BudgetValidationError);
    expect(controller.getState(BudgetScope.User, 'user-456')?.spent).toBe(0);
  });

  it('clears a previous context when a later beforeStep check fails', () => {
    const middleware = createBudgetMiddleware({
      controller,
      scopeResolver: resolveUser('user-456'),
    });
    const mw = middleware({ headers: {} });
    mw.beforeStep({ requestId: 'req-wrapper', modelId: 'claude-sonnet-4', tools: [] });
    vi.spyOn(controller, 'checkAndReserve').mockImplementationOnce(() => {
      throw new Error('store unavailable');
    });
    expect(() =>
      mw.beforeStep({ requestId: 'req-wrapper', modelId: 'claude-sonnet-4', tools: [] }),
    ).toThrow('store unavailable');
    expect(() =>
      mw.afterStep({ actualCost: 1, inputTokens: 10, outputTokens: 5, requestId: 'stale' }),
    ).toThrow(BudgetValidationError);
    expect(controller.getState(BudgetScope.User, 'user-456')?.spent).toBe(0);
  });

  it('rejects invalid request spend without recording it', () => {
    const middleware = createBudgetMiddleware({
      controller,
      scopeResolver: resolveUser('user-456'),
    });
    const mw = middleware({ headers: {} });
    mw.beforeStep({ requestId: 'invalid-cost', modelId: 'claude-sonnet-4', tools: [] });
    expect(() =>
      mw.afterStep({
        actualCost: Number.NaN,
        inputTokens: 10,
        outputTokens: 5,
        requestId: 'invalid-cost',
      }),
    ).toThrow(BudgetValidationError);
    expect(controller.getState(BudgetScope.User, 'user-456')?.spent).toBe(0);
  });

  it('does not allow duplicate recording through a request wrapper', () => {
    const middleware = createBudgetMiddleware({
      controller,
      scopeResolver: resolveUser('user-456'),
    });
    const mw = middleware({ headers: {} });
    mw.beforeStep({ requestId: 'once', modelId: 'claude-sonnet-4', tools: [] });
    const spend = { actualCost: 1, inputTokens: 10, outputTokens: 5, requestId: 'once' };
    mw.afterStep(spend);
    expect(() => mw.afterStep(spend)).toThrow(BudgetValidationError);
    expect(controller.getState(BudgetScope.User, 'user-456')?.spent).toBe(1);
  });

  it('cancels an active sync step and clears its request context', () => {
    const middleware = createBudgetMiddleware({
      controller,
      scopeResolver: resolveUser('user-456'),
    });
    const mw = middleware({ headers: {} });

    expect(mw.cancelStep()).toBe(false);
    mw.beforeStep({
      requestId: 'sync-cancel',
      modelId: 'claude-sonnet-4',
      tools: [],
      estimatedCost: 2,
    });
    expect(mw.cancelStep()).toBe(true);
    expect(mw.cancelStep()).toBe(false);
    expect(() => mw.afterStep({ actualCost: 1, inputTokens: 10, outputTokens: 5 })).toThrow(
      BudgetValidationError,
    );
    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-456')).toBe(0);
    expect(controller.getState(BudgetScope.User, 'user-456')?.spent).toBe(0);
  });

  it('releases the previous sync reservation when replacing an active step', () => {
    const middleware = createBudgetMiddleware({
      controller,
      scopeResolver: resolveUser('user-456'),
    });
    const mw = middleware({ headers: {} });
    const release = vi.spyOn(controller, 'releaseReservation');

    mw.beforeStep({
      requestId: 'sync-original',
      modelId: 'claude-sonnet-4',
      tools: [],
      estimatedCost: 2,
    });
    mw.beforeStep({
      requestId: 'sync-replacement',
      modelId: 'claude-sonnet-4',
      tools: [],
      estimatedCost: 0.75,
    });

    expect(release).toHaveBeenCalledWith('sync-original');
    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-456')).toBe(0.75);
    mw.afterStep({
      actualCost: 0.5,
      inputTokens: 10,
      outputTokens: 5,
      requestId: 'sync-replacement',
    });
    expect(controller.getState(BudgetScope.User, 'user-456')?.spent).toBe(0.5);
    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-456')).toBe(0);
  });

  it('rejects a mismatched sync requestId without settling the reservation', () => {
    const middleware = createBudgetMiddleware({
      controller,
      scopeResolver: resolveUser('user-456'),
    });
    const mw = middleware({ headers: {} });
    mw.beforeStep({
      requestId: 'sync-expected',
      modelId: 'claude-sonnet-4',
      tools: [],
      estimatedCost: 2,
    });

    expect(() =>
      mw.afterStep({
        actualCost: 1,
        inputTokens: 10,
        outputTokens: 5,
        requestId: 'sync-other',
      }),
    ).toThrow('afterStep requestId must match the beforeStep requestId');
    expect(controller.getState(BudgetScope.User, 'user-456')?.spent).toBe(0);
    expect(spendTracker.getReservedSpend(BudgetScope.User, 'user-456')).toBe(2);

    mw.afterStep({
      actualCost: 1,
      inputTokens: 10,
      outputTokens: 5,
      requestId: 'sync-expected',
    });
    expect(controller.getState(BudgetScope.User, 'user-456')?.spent).toBe(1);
  });

  it('releases the previous async reservation when replacing an active step', async () => {
    const asyncStore = new AsyncMemorySpendStore();
    const asyncController = new BudgetController({ spendTracker: asyncStore });
    asyncController.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-456',
      limit: 5,
      policy: { softCap: 0.8, hardCap: 1 },
    });
    const middleware = createBudgetMiddleware({
      controller: asyncController,
      scopeResolver: resolveUser('user-456'),
    });
    const mw = middleware({ headers: {} });
    const release = vi.spyOn(asyncController, 'releaseReservationAsync');

    await mw.beforeStepAsync({
      requestId: 'async-original',
      modelId: 'claude-sonnet-4',
      tools: [],
      estimatedCost: 2,
    });
    await mw.beforeStepAsync({
      requestId: 'async-replacement',
      modelId: 'claude-sonnet-4',
      tools: [],
      estimatedCost: 0.75,
    });

    expect(release).toHaveBeenCalledWith('async-original');
    expect(await asyncStore.getReservedSpend(BudgetScope.User, 'user-456')).toBe(0.75);
    await mw.afterStepAsync({ actualCost: 0.5, inputTokens: 10, outputTokens: 5 });
    expect((await asyncController.getStateAsync(BudgetScope.User, 'user-456'))?.spent).toBe(0.5);
  });

  it('clears the async context when replacing a step fails', async () => {
    const asyncStore = new AsyncMemorySpendStore();
    const asyncController = new BudgetController({ spendTracker: asyncStore });
    asyncController.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-456',
      limit: 5,
      policy: { softCap: 0.8, hardCap: 1 },
    });
    const middleware = createBudgetMiddleware({
      controller: asyncController,
      scopeResolver: resolveUser('user-456'),
    });
    const mw = middleware({ headers: {} });
    await mw.beforeStepAsync({
      requestId: 'async-before-failure',
      modelId: 'claude-sonnet-4',
      tools: [],
      estimatedCost: 2,
    });
    vi.spyOn(asyncController, 'checkAndReserveAsync').mockRejectedValueOnce(
      new Error('store unavailable'),
    );

    await expect(
      mw.beforeStepAsync({
        requestId: 'async-failed-replacement',
        modelId: 'claude-sonnet-4',
        tools: [],
      }),
    ).rejects.toThrow('store unavailable');
    await expect(
      mw.afterStepAsync({ actualCost: 1, inputTokens: 10, outputTokens: 5 }),
    ).rejects.toThrow(BudgetValidationError);
    expect(await asyncStore.getReservedSpend(BudgetScope.User, 'user-456')).toBe(0);
  });

  it('rejects a mismatched async requestId and still allows cancellation', async () => {
    const asyncStore = new AsyncMemorySpendStore();
    const asyncController = new BudgetController({ spendTracker: asyncStore });
    asyncController.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-456',
      limit: 5,
      policy: { softCap: 0.8, hardCap: 1 },
    });
    const middleware = createBudgetMiddleware({
      controller: asyncController,
      scopeResolver: resolveUser('user-456'),
    });
    const mw = middleware({ headers: {} });
    await mw.beforeStepAsync({
      requestId: 'async-expected',
      modelId: 'claude-sonnet-4',
      tools: [],
      estimatedCost: 2,
    });

    await expect(
      mw.afterStepAsync({
        actualCost: 1,
        inputTokens: 10,
        outputTokens: 5,
        requestId: 'async-other',
      }),
    ).rejects.toThrow('afterStep requestId must match the beforeStep requestId');
    expect((await asyncController.getStateAsync(BudgetScope.User, 'user-456'))?.spent).toBe(0);
    expect(await asyncStore.getReservedSpend(BudgetScope.User, 'user-456')).toBe(2);
    expect(await mw.cancelStepAsync()).toBe(true);
    expect(await mw.cancelStepAsync()).toBe(false);
  });

  it('provides async wrapper admission, carried request IDs, and cancellation', async () => {
    const asyncStore = new AsyncMemorySpendStore();
    const asyncController = new BudgetController({ spendTracker: asyncStore });
    asyncController.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-456',
      limit: 5,
      policy: { softCap: 0.8, hardCap: 1 },
    });
    const middleware = createBudgetMiddleware({
      controller: asyncController,
      scopeResolver: resolveUser('user-456'),
    });
    const mw = middleware({ headers: {} });
    await mw.beforeStepAsync({
      requestId: 'async-wrapper',
      modelId: 'claude-sonnet-4',
      tools: [],
      estimatedCost: 2,
    });
    await mw.afterStepAsync({ actualCost: 1, inputTokens: 10, outputTokens: 5 });
    expect((await asyncController.getStateAsync(BudgetScope.User, 'user-456'))?.spent).toBe(1);

    await mw.beforeStepAsync({
      requestId: 'async-wrapper-canceled',
      modelId: 'claude-sonnet-4',
      tools: [],
      estimatedCost: 2,
    });
    expect(await mw.cancelStepAsync()).toBe(true);
    expect(await asyncStore.getReservedSpend(BudgetScope.User, 'user-456')).toBe(0);
  });
});
