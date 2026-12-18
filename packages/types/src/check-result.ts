import { z } from 'zod';
import { type BudgetScope, BudgetScopeSchema } from './budget-scope.js';
import { type EnforcementAction, EnforcementActionSchema } from './enforcement.js';
import {
  finiteNumberSchema,
  identifierSchema,
  messageSchema,
  nonNegativeCostSchema,
} from './validation.js';

export interface BudgetCheckRequest {
  scopeType: BudgetScope;
  scopeKey: string;
  estimatedCost: number;
  modelId: string;
  tools: string[];
  requestId?: string;
}

export const BudgetCheckRequestSchema = z.object({
  scopeType: BudgetScopeSchema,
  scopeKey: identifierSchema,
  estimatedCost: nonNegativeCostSchema,
  modelId: identifierSchema,
  tools: z.array(identifierSchema).default([]),
  requestId: identifierSchema.optional(),
});

export interface BudgetCheckResult {
  allowed: boolean;
  action: EnforcementAction;
  remaining: number;
  limit: number;
  estimatedCost: number;
  suggestedModel?: string;
  disabledTools: string[];
  warning?: string;
  reason?: string;
  reservationId?: string;
}

export const BudgetCheckResultSchema = z.object({
  allowed: z.boolean(),
  action: EnforcementActionSchema,
  remaining: finiteNumberSchema,
  limit: nonNegativeCostSchema,
  estimatedCost: nonNegativeCostSchema,
  suggestedModel: identifierSchema.optional(),
  disabledTools: z.array(identifierSchema).default([]),
  warning: messageSchema.optional(),
  reason: messageSchema.optional(),
  reservationId: identifierSchema.optional(),
});
