import { z } from 'zod';
import { type BudgetScope, BudgetScopeSchema } from './budget-scope.js';
import type { DowngradeRule } from './downgrade-rule.js';
import { DowngradeRuleSchema } from './downgrade-rule.js';
import { finiteNumberSchema, identifierSchema, positiveBudgetLimitSchema } from './validation.js';

export interface BudgetPolicy {
  softCap: number;
  hardCap: number;
  autoDowngrade?: DowngradeRule[];
  disableTools?: string[];
}

export const BudgetPolicySchema = z.object({
  softCap: finiteNumberSchema.min(0).max(1).default(0.8),
  hardCap: finiteNumberSchema.min(0).max(1).default(1.0),
  autoDowngrade: z.array(DowngradeRuleSchema).default([]),
  disableTools: z.array(identifierSchema).default([]),
});

export interface BudgetDefinition {
  scopeType: BudgetScope;
  scopeKey: string;
  limit: number;
  policy: BudgetPolicy;
}

export const BudgetDefinitionSchema = z.object({
  scopeType: BudgetScopeSchema,
  scopeKey: identifierSchema,
  limit: positiveBudgetLimitSchema,
  policy: BudgetPolicySchema,
});
