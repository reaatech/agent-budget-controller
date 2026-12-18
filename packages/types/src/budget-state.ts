import { z } from 'zod';
import type { BudgetPolicy } from './budget-policy.js';
import { BudgetPolicySchema } from './budget-policy.js';
import { type BudgetScope, BudgetScopeSchema } from './budget-scope.js';
import { type BudgetStateEnum, BudgetStateEnumSchema } from './enforcement.js';
import {
  finiteNumberSchema,
  identifierSchema,
  nonNegativeCostSchema,
  nonNegativeIntegerSchema,
  positiveBudgetLimitSchema,
  validDateSchema,
} from './validation.js';

export interface BudgetState {
  scopeType: BudgetScope;
  scopeKey: string;
  limit: number;
  spent: number;
  remaining: number;
  policy: BudgetPolicy;
  state: BudgetStateEnum;
  lastThreshold?: number;
  breachCount: number;
  lastReset?: Date;
  lastUpdated: Date;
}

export const BudgetStateSchema = z.object({
  scopeType: BudgetScopeSchema,
  scopeKey: identifierSchema,
  limit: positiveBudgetLimitSchema,
  spent: nonNegativeCostSchema,
  remaining: finiteNumberSchema,
  policy: BudgetPolicySchema,
  state: BudgetStateEnumSchema,
  lastThreshold: finiteNumberSchema.min(0).max(1).optional(),
  breachCount: nonNegativeIntegerSchema,
  lastReset: validDateSchema.optional(),
  lastUpdated: validDateSchema,
});

export interface BudgetSnapshot {
  scopeType: BudgetScope;
  scopeKey: string;
  limit: number;
  spent: number;
  remaining: number;
  utilization: number;
  state: BudgetStateEnum;
  lastUpdated: Date;
}

export const BudgetSnapshotSchema = z.object({
  scopeType: BudgetScopeSchema,
  scopeKey: identifierSchema,
  limit: positiveBudgetLimitSchema,
  spent: nonNegativeCostSchema,
  remaining: finiteNumberSchema,
  utilization: nonNegativeCostSchema,
  state: BudgetStateEnumSchema,
  lastUpdated: validDateSchema,
});
