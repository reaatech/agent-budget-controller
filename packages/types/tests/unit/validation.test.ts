import { describe, expect, it } from 'vitest';
import {
  BudgetCheckRequestSchema,
  BudgetCheckResultSchema,
  BudgetDefinitionSchema,
  BudgetPolicySchema,
  BudgetScope,
  BudgetSnapshotSchema,
  BudgetStateEnum,
  BudgetStateSchema,
  DowngradeRuleSchema,
  EnforcementAction,
  EnforcementResultSchema,
  ScopeIdentifierSchema,
  SpendEntrySchema,
  SpendQuerySchema,
  StateTransitionSchema,
  ToolCostConfigSchema,
  ToolFilterResultSchema,
} from '../../src/index.js';

interface TestSchema {
  safeParse(input: unknown): { success: boolean };
}

type TestInput = Record<string, unknown>;

const validPolicy = {
  softCap: 0.8,
  hardCap: 1,
  autoDowngrade: [{ from: ['premium-model'], to: 'standard-model' }],
  disableTools: ['expensive-tool'],
};

const validDefinition = {
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  limit: 10,
  policy: validPolicy,
};

const validSpendEntry = {
  requestId: 'request-123',
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  cost: 0.05,
  inputTokens: 100,
  outputTokens: 50,
  modelId: 'standard-model',
  provider: 'example-provider',
  timestamp: new Date('2026-01-01T00:00:00.000Z'),
  metadata: { region: 'us-east-1' },
};

const validSpendQuery = {
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  modelId: 'standard-model',
  startTime: new Date('2026-01-01T00:00:00.000Z'),
  endTime: new Date('2026-01-02T00:00:00.000Z'),
};

const validState = {
  ...validDefinition,
  spent: 2.5,
  remaining: 7.5,
  state: BudgetStateEnum.Active,
  lastThreshold: 0.8,
  breachCount: 0,
  lastReset: new Date('2026-01-01T00:00:00.000Z'),
  lastUpdated: new Date('2026-01-01T00:00:00.000Z'),
};

const validSnapshot = {
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  limit: 10,
  spent: 2.5,
  remaining: 7.5,
  utilization: 0.25,
  state: BudgetStateEnum.Active,
  lastUpdated: new Date('2026-01-01T00:00:00.000Z'),
};

const validCheckRequest = {
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  estimatedCost: 0.05,
  modelId: 'standard-model',
  tools: ['expensive-tool'],
};

const validCheckResult = {
  allowed: true,
  action: EnforcementAction.Allow,
  remaining: 9.95,
  limit: 10,
  estimatedCost: 0.05,
  suggestedModel: 'standard-model',
  disabledTools: ['expensive-tool'],
  warning: 'Approaching the budget limit',
  reason: 'Soft cap reached',
};

const validStateTransition = {
  scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
  from: BudgetStateEnum.Active,
  to: BudgetStateEnum.Warned,
  reason: 'Soft cap reached',
  timestamp: new Date('2026-01-01T00:00:00.000Z'),
};

const validEnforcementResult = {
  action: EnforcementAction.Degrade,
  allowed: true,
  suggestedModel: 'standard-model',
  disabledTools: ['expensive-tool'],
  warning: 'Approaching the budget limit',
  reason: 'Soft cap reached',
};

const nonFiniteValues = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
const nonFiniteCases: Array<{
  name: string;
  schema: TestSchema;
  input: TestInput;
  fields: string[];
}> = [
  {
    name: 'BudgetPolicy',
    schema: BudgetPolicySchema,
    input: validPolicy,
    fields: ['softCap', 'hardCap'],
  },
  {
    name: 'BudgetDefinition',
    schema: BudgetDefinitionSchema,
    input: validDefinition,
    fields: ['limit'],
  },
  {
    name: 'SpendEntry',
    schema: SpendEntrySchema,
    input: validSpendEntry,
    fields: ['cost', 'inputTokens', 'outputTokens'],
  },
  {
    name: 'BudgetState',
    schema: BudgetStateSchema,
    input: validState,
    fields: ['limit', 'spent', 'remaining', 'lastThreshold', 'breachCount'],
  },
  {
    name: 'BudgetSnapshot',
    schema: BudgetSnapshotSchema,
    input: validSnapshot,
    fields: ['limit', 'spent', 'remaining', 'utilization'],
  },
  {
    name: 'BudgetCheckRequest',
    schema: BudgetCheckRequestSchema,
    input: validCheckRequest,
    fields: ['estimatedCost'],
  },
  {
    name: 'BudgetCheckResult',
    schema: BudgetCheckResultSchema,
    input: validCheckResult,
    fields: ['remaining', 'limit', 'estimatedCost'],
  },
  {
    name: 'ToolCostConfig',
    schema: ToolCostConfigSchema,
    input: { toolName: 'expensive-tool', costWeight: 2 },
    fields: ['costWeight'],
  },
];

function expectInvalidValues(
  schema: TestSchema,
  input: TestInput,
  field: string,
  values: unknown[],
): void {
  for (const value of values) {
    expect(schema.safeParse({ ...input, [field]: value }).success).toBe(false);
  }
}

describe('external input hardening', () => {
  it.each(nonFiniteCases)(
    '$name rejects NaN and infinite numeric values',
    ({ schema, input, fields }) => {
      for (const field of fields) {
        expectInvalidValues(schema, input, field, nonFiniteValues);
      }
    },
  );

  it.each([
    { name: 'BudgetDefinition', schema: BudgetDefinitionSchema, input: validDefinition },
    { name: 'BudgetState', schema: BudgetStateSchema, input: validState },
    { name: 'BudgetSnapshot', schema: BudgetSnapshotSchema, input: validSnapshot },
  ])('$name requires a positive finite limit', ({ schema, input }) => {
    expectInvalidValues(schema, input, 'limit', [0, -0.01]);
  });

  it('allows a zero result limit for fail-closed requests without a budget', () => {
    expect(
      BudgetCheckResultSchema.safeParse({ ...validCheckResult, limit: 0, remaining: 0 }).success,
    ).toBe(true);
    expectInvalidValues(BudgetCheckResultSchema, validCheckResult, 'limit', [-0.01]);
  });

  it.each([
    { name: 'SpendEntry cost', schema: SpendEntrySchema, input: validSpendEntry, field: 'cost' },
    { name: 'BudgetState spent', schema: BudgetStateSchema, input: validState, field: 'spent' },
    {
      name: 'BudgetSnapshot spent',
      schema: BudgetSnapshotSchema,
      input: validSnapshot,
      field: 'spent',
    },
    {
      name: 'BudgetSnapshot utilization',
      schema: BudgetSnapshotSchema,
      input: validSnapshot,
      field: 'utilization',
    },
    {
      name: 'BudgetCheckRequest estimatedCost',
      schema: BudgetCheckRequestSchema,
      input: validCheckRequest,
      field: 'estimatedCost',
    },
    {
      name: 'BudgetCheckResult estimatedCost',
      schema: BudgetCheckResultSchema,
      input: validCheckResult,
      field: 'estimatedCost',
    },
  ])('$name rejects negative values', ({ schema, input, field }) => {
    expectInvalidValues(schema, input, field, [-0.01]);
  });

  it('requires nonnegative integer token and breach counts', () => {
    for (const field of ['inputTokens', 'outputTokens']) {
      expectInvalidValues(SpendEntrySchema, validSpendEntry, field, [-1, 1.5]);
    }
    expectInvalidValues(BudgetStateSchema, validState, 'breachCount', [-1, 1.5]);

    expect(
      SpendEntrySchema.safeParse({ ...validSpendEntry, inputTokens: 0, outputTokens: 0 }).success,
    ).toBe(true);
  });

  it.each([
    {
      name: 'SpendEntry timestamp',
      schema: SpendEntrySchema,
      input: validSpendEntry,
      field: 'timestamp',
    },
    {
      name: 'SpendQuery startTime',
      schema: SpendQuerySchema,
      input: validSpendQuery,
      field: 'startTime',
    },
    {
      name: 'SpendQuery endTime',
      schema: SpendQuerySchema,
      input: validSpendQuery,
      field: 'endTime',
    },
    {
      name: 'BudgetState lastReset',
      schema: BudgetStateSchema,
      input: validState,
      field: 'lastReset',
    },
    {
      name: 'BudgetState lastUpdated',
      schema: BudgetStateSchema,
      input: validState,
      field: 'lastUpdated',
    },
    {
      name: 'BudgetSnapshot lastUpdated',
      schema: BudgetSnapshotSchema,
      input: validSnapshot,
      field: 'lastUpdated',
    },
    {
      name: 'StateTransition timestamp',
      schema: StateTransitionSchema,
      input: validStateTransition,
      field: 'timestamp',
    },
  ])('$name rejects invalid Date objects', ({ schema, input, field }) => {
    expectInvalidValues(schema, input, field, [new Date(Number.NaN)]);
  });

  const identifierCases: Array<{
    name: string;
    schema: TestSchema;
    input: TestInput;
    fields: string[];
  }> = [
    {
      name: 'ScopeIdentifier',
      schema: ScopeIdentifierSchema,
      input: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
      fields: ['scopeKey'],
    },
    {
      name: 'BudgetDefinition',
      schema: BudgetDefinitionSchema,
      input: validDefinition,
      fields: ['scopeKey'],
    },
    {
      name: 'SpendEntry',
      schema: SpendEntrySchema,
      input: validSpendEntry,
      fields: ['requestId', 'scopeKey', 'modelId', 'provider'],
    },
    {
      name: 'SpendQuery',
      schema: SpendQuerySchema,
      input: validSpendQuery,
      fields: ['scopeKey', 'modelId'],
    },
    { name: 'BudgetState', schema: BudgetStateSchema, input: validState, fields: ['scopeKey'] },
    {
      name: 'BudgetSnapshot',
      schema: BudgetSnapshotSchema,
      input: validSnapshot,
      fields: ['scopeKey'],
    },
    {
      name: 'BudgetCheckRequest',
      schema: BudgetCheckRequestSchema,
      input: validCheckRequest,
      fields: ['scopeKey', 'modelId'],
    },
    {
      name: 'BudgetCheckResult',
      schema: BudgetCheckResultSchema,
      input: validCheckResult,
      fields: ['suggestedModel'],
    },
    {
      name: 'EnforcementResult',
      schema: EnforcementResultSchema,
      input: validEnforcementResult,
      fields: ['suggestedModel'],
    },
    {
      name: 'DowngradeRule',
      schema: DowngradeRuleSchema,
      input: { from: ['premium-model'], to: 'standard-model' },
      fields: ['to'],
    },
    {
      name: 'ToolCostConfig',
      schema: ToolCostConfigSchema,
      input: { toolName: 'expensive-tool', costWeight: 2 },
      fields: ['toolName'],
    },
  ];

  it.each(identifierCases)(
    '$name rejects empty and oversized identifiers',
    ({ schema, input, fields }) => {
      for (const field of fields) {
        expectInvalidValues(schema, input, field, ['', 'x'.repeat(257)]);
      }
    },
  );

  it('accepts identifiers at the configured boundary', () => {
    const result = SpendEntrySchema.safeParse({
      ...validSpendEntry,
      requestId: 'r'.repeat(256),
      scopeKey: 's'.repeat(256),
      modelId: 'm'.repeat(256),
      provider: 'p'.repeat(256),
    });
    expect(result.success).toBe(true);
  });

  it('validates model and tool identifiers nested in arrays', () => {
    for (const value of ['', 'x'.repeat(257)]) {
      expect(DowngradeRuleSchema.safeParse({ from: [value], to: 'standard-model' }).success).toBe(
        false,
      );
      expect(BudgetPolicySchema.safeParse({ ...validPolicy, disableTools: [value] }).success).toBe(
        false,
      );
      expect(
        BudgetCheckRequestSchema.safeParse({ ...validCheckRequest, tools: [value] }).success,
      ).toBe(false);
      expect(
        BudgetCheckResultSchema.safeParse({ ...validCheckResult, disabledTools: [value] }).success,
      ).toBe(false);
      expect(
        EnforcementResultSchema.safeParse({ ...validEnforcementResult, disabledTools: [value] })
          .success,
      ).toBe(false);
      for (const field of ['original', 'filtered', 'disabled']) {
        expect(
          ToolFilterResultSchema.safeParse({
            original: [],
            filtered: [],
            disabled: [],
            [field]: [value],
          }).success,
        ).toBe(false);
      }
    }
  });

  it('bounds diagnostic messages without changing optional fields', () => {
    const oversizedMessage = 'x'.repeat(2049);
    expectInvalidValues(StateTransitionSchema, validStateTransition, 'reason', [oversizedMessage]);
    expectInvalidValues(EnforcementResultSchema, validEnforcementResult, 'warning', [
      oversizedMessage,
    ]);
    expectInvalidValues(EnforcementResultSchema, validEnforcementResult, 'reason', [
      oversizedMessage,
    ]);
    expectInvalidValues(BudgetCheckResultSchema, validCheckResult, 'warning', [oversizedMessage]);
    expectInvalidValues(BudgetCheckResultSchema, validCheckResult, 'reason', [oversizedMessage]);

    const { warning: _warning, reason: _reason, ...withoutMessages } = validCheckResult;
    expect(BudgetCheckResultSchema.safeParse(withoutMessages).success).toBe(true);
  });

  it('keeps finite signed remaining balances and arbitrary metadata values valid', () => {
    expect(BudgetStateSchema.safeParse({ ...validState, remaining: -1 }).success).toBe(true);
    expect(BudgetSnapshotSchema.safeParse({ ...validSnapshot, remaining: -1 }).success).toBe(true);
    expect(BudgetCheckResultSchema.safeParse({ ...validCheckResult, remaining: -1 }).success).toBe(
      true,
    );
    expect(
      SpendEntrySchema.safeParse({
        ...validSpendEntry,
        metadata: { nullable: null, nested: { values: [1, 'two', false] } },
      }).success,
    ).toBe(true);
  });
});
