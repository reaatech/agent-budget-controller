import { BudgetScope, BudgetStateEnum } from '@reaatech/agent-budget-types';
import { describe, expect, it } from 'vitest';
import {
  parseBudgetCap,
  parseBudgetDefinitions,
  parseBudgetLimit,
  parseBudgetSnapshots,
  parseBudgetState,
  parseEstimatedCost,
  parseJson,
  parseTokenCount,
} from '../../src/validation.js';

const validDefinition = {
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  limit: 10,
  policy: {
    softCap: 0.8,
    hardCap: 1,
    autoDowngrade: [],
    disableTools: [],
  },
};

const validSnapshot = {
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  limit: 10,
  spent: 2,
  remaining: 8,
  utilization: 0.2,
  state: BudgetStateEnum.Active,
  lastUpdated: '2026-01-01T00:00:00.000Z',
};

const validState = {
  ...validSnapshot,
  policy: validDefinition.policy,
  breachCount: 0,
};

describe('numeric CLI inputs', () => {
  it.each(['NaN', 'Infinity', '-Infinity', '1e999', '', '0x10', '1,000'])(
    'rejects invalid estimated cost %j',
    (value) => {
      expect(() => parseEstimatedCost(value)).toThrow();
    },
  );

  it('rejects negative estimated cost', () => {
    expect(() => parseEstimatedCost('-0.01')).toThrow('non-negative');
  });

  it('accepts a finite non-negative estimated cost', () => {
    expect(parseEstimatedCost('1.25')).toBe(1.25);
  });

  it.each(['NaN', 'Infinity', '1e999', '-1', '1.5'])('rejects token count %j', (value) => {
    expect(() => parseTokenCount(value, 'inputTokens')).toThrow();
  });

  it('accepts integer token counts', () => {
    expect(parseTokenCount('1e3', 'inputTokens')).toBe(1000);
    expect(parseTokenCount('0', 'outputTokens')).toBe(0);
  });

  it.each(['0', '-1', 'NaN', 'Infinity', '1e999'])('rejects budget limit %j', (value) => {
    expect(() => parseBudgetLimit(value)).toThrow();
  });

  it.each(['-0.1', '1.1', 'NaN', 'Infinity'])('rejects budget cap %j', (value) => {
    expect(() => parseBudgetCap(value, 'softCap')).toThrow();
  });
});

describe('JSON and schema validation', () => {
  it('parses one budget definition or an array', () => {
    expect(parseBudgetDefinitions(validDefinition)).toHaveLength(1);
    expect(parseBudgetDefinitions([validDefinition, validDefinition])).toHaveLength(2);
  });

  it.each([null, [], {}, [null], [validDefinition, null]])(
    'rejects malformed budget configuration %j',
    (input) => {
      expect(() => parseBudgetDefinitions(input)).toThrow();
    },
  );

  it('rejects non-finite limits and inverted caps', () => {
    expect(() =>
      parseBudgetDefinitions({ ...validDefinition, limit: Number.POSITIVE_INFINITY }),
    ).toThrow();
    expect(() =>
      parseBudgetDefinitions({
        ...validDefinition,
        policy: { ...validDefinition.policy, softCap: 0.9, hardCap: 0.8 },
      }),
    ).toThrow('softCap must not exceed hardCap');
  });

  it('does not include malformed JSON content in errors', () => {
    const input = '{"apiKey":"super-secret",}';
    expect(() => parseJson(input, 'configuration')).toThrowError(
      expect.not.stringContaining('super-secret'),
    );
  });

  it('parses JSON snapshot dates for formatting', () => {
    const snapshots = parseBudgetSnapshots([validSnapshot]);
    expect(snapshots[0]?.lastUpdated).toEqual(new Date('2026-01-01T00:00:00.000Z'));
  });

  it.each([
    null,
    {},
    [{ ...validSnapshot, spent: -1 }],
    [{ ...validSnapshot, limit: Number.POSITIVE_INFINITY }],
    [{ ...validSnapshot, lastUpdated: 'not-a-date' }],
  ])('rejects invalid snapshots %j', (input) => {
    expect(() => parseBudgetSnapshots(input)).toThrow();
  });

  it('parses budget state dates', () => {
    const state = parseBudgetState({
      ...validState,
      lastReset: '2026-01-01T00:00:00.000Z',
    });
    expect(state.lastUpdated).toEqual(new Date('2026-01-01T00:00:00.000Z'));
    expect(state.lastReset).toEqual(new Date('2026-01-01T00:00:00.000Z'));
  });

  it.each([
    null,
    [],
    { ...validState, spent: -1 },
    { ...validState, breachCount: 1.5 },
    { ...validState, lastUpdated: 'not-a-date' },
  ])('rejects invalid budget state %j', (input) => {
    expect(() => parseBudgetState(input)).toThrow();
  });
});
