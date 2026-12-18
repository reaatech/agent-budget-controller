import { BudgetController } from '@reaatech/agent-budget-engine';
import { SpendStore } from '@reaatech/agent-budget-spend-tracker';
import { BudgetScope } from '@reaatech/agent-budget-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BudgetAwareStrategy } from '../../src/index.js';

describe('BudgetAwareStrategy', () => {
  let controller: BudgetController;
  let strategy: BudgetAwareStrategy;

  beforeEach(() => {
    const spendTracker = new SpendStore({ maxEntries: 100 });
    controller = new BudgetController({ spendTracker });
    controller.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      limit: 10,
      policy: { softCap: 0.8, hardCap: 1.0, autoDowngrade: [], disableTools: [] },
    });
    strategy = new BudgetAwareStrategy({ controller, defaultScopeType: BudgetScope.User });
  });

  it('always applies', () => {
    expect(strategy.applies()).toBe(true);
  });

  it('has highest priority', () => {
    expect(strategy.priority).toBe(1);
  });

  it('filters models exceeding remaining budget', () => {
    controller.record({
      requestId: 'r1',
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      cost: 7,
      inputTokens: 100,
      outputTokens: 50,
      modelId: 'm',
      provider: 'p',
      timestamp: new Date(),
    });
    const result = strategy.select({
      scopeKey: 'user-123',
      models: [
        { id: 'cheap', estimatedCost: 1 },
        { id: 'expensive', estimatedCost: 5 },
      ],
    });
    expect(result.blocked).toBe(false);
    expect(result.models.map((m) => m.id)).toEqual(['cheap']);
  });

  it('blocks when hard cap reached', () => {
    controller.record({
      requestId: 'r1',
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      cost: 10,
      inputTokens: 100,
      outputTokens: 50,
      modelId: 'm',
      provider: 'p',
      timestamp: new Date(),
    });
    const result = strategy.select({
      scopeKey: 'user-123',
      models: [{ id: 'm', estimatedCost: 1 }],
    });
    expect(result).toMatchObject({ blocked: true, models: [] });
  });

  it('allows all models if no estimated cost', () => {
    const result = strategy.select({
      scopeKey: 'user-123',
      models: [{ id: 'a' }, { id: 'b' }],
    });
    expect(result.models).toHaveLength(2);
  });

  it('blocks instead of restoring models when none fit budget', () => {
    controller.record({
      requestId: 'r1',
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      cost: 9,
      inputTokens: 100,
      outputTokens: 50,
      modelId: 'm',
      provider: 'p',
      timestamp: new Date(),
    });
    const result = strategy.select({
      scopeKey: 'user-123',
      models: [
        { id: 'a', estimatedCost: 5 },
        { id: 'b', estimatedCost: 2 },
      ],
    });
    expect(result).toMatchObject({ blocked: true, models: [] });
  });

  it('uses BudgetScope type for scopeType', () => {
    controller.defineBudget({
      scopeType: BudgetScope.Org,
      scopeKey: 'org-1',
      limit: 10,
      policy: { softCap: 0.8, hardCap: 1.0, autoDowngrade: [], disableTools: [] },
    });
    const result = strategy.select({
      scopeType: BudgetScope.Org,
      scopeKey: 'org-1',
      models: [{ id: 'a' }],
    });
    expect(result.blocked).toBe(false);
  });

  it('blocks an invalid scopeType instead of using the default scope', () => {
    const check = vi.spyOn(controller, 'check');
    const result = strategy.select({
      scopeType: 'invalid',
      scopeKey: 'user-123',
      models: [{ id: 'a' }],
    });
    expect(result).toMatchObject({ blocked: true, models: [] });
    expect(check).not.toHaveBeenCalled();
  });

  it.each(['', '   '])('blocks invalid scopeKey %j', (scopeKey) => {
    const result = strategy.select({ scopeKey, models: [{ id: 'a' }] });
    expect(result).toMatchObject({ blocked: true, models: [] });
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
    'blocks invalid estimatedCost %s',
    (estimatedCost) => {
      const check = vi.spyOn(controller, 'check');
      const result = strategy.select({
        scopeKey: 'user-123',
        models: [{ id: 'a', estimatedCost }],
      });
      expect(result).toMatchObject({ blocked: true, models: [] });
      expect(check).not.toHaveBeenCalled();
    },
  );

  it('blocks non-numeric model costs from untyped callers', () => {
    const result = strategy.select({
      scopeKey: 'user-123',
      models: [{ id: 'a', estimatedCost: '0.01' as never }],
    });
    expect(result).toMatchObject({ blocked: true, models: [] });
  });

  it('fails closed when the budget check throws', () => {
    vi.spyOn(controller, 'check').mockImplementation(() => {
      throw new Error('store unavailable');
    });
    const result = strategy.select({
      scopeKey: 'user-123',
      models: [{ id: 'a', estimatedCost: 1 }],
    });
    expect(result).toMatchObject({ blocked: true, models: [] });
  });

  it('fails closed when the budget check returns an invalid remaining amount', () => {
    vi.spyOn(controller, 'check').mockReturnValue({
      allowed: true,
      remaining: Number.NaN,
    } as never);
    const result = strategy.select({
      scopeKey: 'user-123',
      models: [{ id: 'a', estimatedCost: 1 }],
    });
    expect(result).toMatchObject({ blocked: true, models: [] });
  });

  it('blocks an empty model list', () => {
    expect(strategy.select({ scopeKey: 'user-123', models: [] })).toMatchObject({
      blocked: true,
      models: [],
    });
  });
});
