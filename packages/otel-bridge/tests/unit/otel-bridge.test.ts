import { BudgetController } from '@reaatech/agent-budget-engine';
import { SpendStore } from '@reaatech/agent-budget-spend-tracker';
import { BudgetScope } from '@reaatech/agent-budget-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SpanListener } from '../../src/index.js';

const validAttributes = () => ({
  'budget.scope_type': 'user',
  'budget.scope_key': 'user-123',
  'llm.cost.total_usd': 2.5,
  'gen_ai.usage.input_tokens': 1000,
  'gen_ai.usage.output_tokens': 500,
  'gen_ai.request.model': 'claude-sonnet-4',
  'gen_ai.system': 'anthropic',
});

describe('SpanListener', () => {
  let controller: BudgetController;
  let listener: SpanListener;

  beforeEach(() => {
    const spendTracker = new SpendStore({ maxEntries: 100 });
    controller = new BudgetController({ spendTracker });
    controller.defineBudget({
      scopeType: BudgetScope.User,
      scopeKey: 'user-123',
      limit: 10,
      policy: { softCap: 0.8, hardCap: 1.0, autoDowngrade: [], disableTools: [] },
    });
    listener = new SpanListener({ controller });
  });

  it('records spend from span attributes with existing overrides compatibility', () => {
    listener.onSpanEnd(validAttributes(), { requestId: 'span-1' });
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(2.5);
  });

  it('computes cost from input + output when total missing', () => {
    listener.onSpanEnd(
      {
        'budget.scope_type': 'user',
        'budget.scope_key': 'user-123',
        'llm.cost.input_tokens_usd': 1.0,
        'llm.cost.output_tokens_usd': 2.0,
      },
      { requestId: 'span-2' },
    );
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(3.0);
  });

  it('skips when scope extraction fails', () => {
    listener.onSpanEnd({ 'llm.cost.total_usd': 5.0 });
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
  });

  it('uses custom scope extractor', () => {
    const customListener = new SpanListener({
      controller,
      scopeExtractor: () => ({ scopeType: BudgetScope.Org, scopeKey: 'acme' }),
    });
    controller.defineBudget({
      scopeType: BudgetScope.Org,
      scopeKey: 'acme',
      limit: 100,
      policy: { softCap: 0.8, hardCap: 1.0, autoDowngrade: [], disableTools: [] },
    });
    customListener.onSpanEnd({ 'llm.cost.total_usd': 10.0 });
    expect(controller.getState(BudgetScope.Org, 'acme')?.spent).toBe(10.0);
  });

  it('skips spans with invalid budget scope type', () => {
    listener.onSpanEnd({
      'budget.scope_type': 'invalid-scope',
      'budget.scope_key': 'user-123',
      'llm.cost.total_usd': 5.0,
    });
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
  });

  it('validates a custom extractor result', () => {
    const customListener = new SpanListener({
      controller,
      scopeExtractor: () => ({ scopeType: 'invalid', scopeKey: '' }) as never,
    });
    customListener.onSpanEnd({ 'llm.cost.total_usd': 10.0 });
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
  });

  it('skips spans when a custom extractor throws', () => {
    const customListener = new SpanListener({
      controller,
      scopeExtractor: () => {
        throw new Error('invalid identity');
      },
    });
    customListener.onSpanEnd(validAttributes());
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
  });

  it('records zero cost when no cost attributes present', () => {
    listener.onSpanEnd({
      'budget.scope_type': 'user',
      'budget.scope_key': 'user-123',
      'gen_ai.usage.input_tokens': 100,
      'gen_ai.usage.output_tokens': 50,
    });
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, '2.5', null])(
    'skips invalid total cost %s',
    (cost) => {
      listener.onSpanEnd({ ...validAttributes(), 'llm.cost.total_usd': cost });
      expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
    },
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, '2.5', null])(
    'skips invalid override cost %s',
    (cost) => {
      listener.onSpanEnd(validAttributes(), { cost: cost as never });
      expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
    },
  );

  it.each([
    ['gen_ai.usage.input_tokens', Number.NaN],
    ['gen_ai.usage.input_tokens', 1.5],
    ['gen_ai.usage.output_tokens', Number.POSITIVE_INFINITY],
    ['gen_ai.usage.output_tokens', -1],
    ['gen_ai.usage.output_tokens', '100'],
    ['gen_ai.usage.input_tokens', null],
  ])('skips invalid token attribute %s', (field, value) => {
    listener.onSpanEnd({ ...validAttributes(), [field]: value });
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
  });

  it.each([
    ['inputTokens', 1.5],
    ['inputTokens', Number.NaN],
    ['outputTokens', -1],
    ['outputTokens', Number.POSITIVE_INFINITY],
  ])('skips invalid token override %s', (field, value) => {
    listener.onSpanEnd(validAttributes(), { [field]: value });
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
  });

  it.each([
    ['request.id', 123],
    ['gen_ai.request.model', { name: 'model' }],
    ['gen_ai.system', ['anthropic']],
  ])('skips invalid string attribute %s', (field, value) => {
    listener.onSpanEnd({ ...validAttributes(), [field]: value });
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
  });

  it('skips a nonfinite summed component cost', () => {
    listener.onSpanEnd({
      'budget.scope_type': 'user',
      'budget.scope_key': 'user-123',
      'llm.cost.input_tokens_usd': Number.MAX_VALUE,
      'llm.cost.output_tokens_usd': Number.MAX_VALUE,
    });
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
  });

  it('skips an invalid timestamp override', () => {
    listener.onSpanEnd(validAttributes(), { timestamp: new Date(Number.NaN) });
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
  });

  it('ignores malformed runtime attributes and overrides', () => {
    listener.onSpanEnd(null as never);
    listener.onSpanEnd(validAttributes(), null as never);
    expect(controller.getState(BudgetScope.User, 'user-123')?.spent).toBe(0);
  });

  it('records normally without a requestId on a reservation-capable engine', () => {
    const settleReservation = vi.fn();
    Object.assign(controller, { settleReservation });
    const record = vi.spyOn(controller, 'record');

    listener.onSpanEnd(validAttributes());

    expect(settleReservation).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'unknown' }));
  });

  it('uses requestId for reservation settlement when supported by the engine', () => {
    const settleReservation = vi.fn();
    Object.assign(controller, { settleReservation });
    const record = vi.spyOn(controller, 'record');

    listener.onSpanEnd(validAttributes(), { requestId: 'reservation-1', cost: 1.25 });

    expect(settleReservation).toHaveBeenCalledWith(
      'reservation-1',
      expect.objectContaining({ requestId: 'reservation-1', cost: 1.25 }),
    );
    expect(record).not.toHaveBeenCalled();
  });
});
