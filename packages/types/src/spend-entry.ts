import { z } from 'zod';
import { type BudgetScope, BudgetScopeSchema } from './budget-scope.js';
import {
  identifierSchema,
  nonNegativeCostSchema,
  nonNegativeIntegerSchema,
  validDateSchema,
} from './validation.js';

export interface SpendEntry {
  requestId: string;
  scopeType: BudgetScope;
  scopeKey: string;
  cost: number;
  inputTokens: number;
  outputTokens: number;
  modelId: string;
  provider: string;
  timestamp: Date;
  metadata?: Record<string, unknown>;
  reservationId?: string;
}

export const SpendEntrySchema = z.object({
  requestId: identifierSchema,
  scopeType: BudgetScopeSchema,
  scopeKey: identifierSchema,
  cost: nonNegativeCostSchema,
  inputTokens: nonNegativeIntegerSchema,
  outputTokens: nonNegativeIntegerSchema,
  modelId: identifierSchema,
  provider: identifierSchema,
  timestamp: validDateSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
  reservationId: identifierSchema.optional(),
});

export interface SpendQuery {
  scopeType?: BudgetScope;
  scopeKey?: string;
  modelId?: string;
  startTime?: Date;
  endTime?: Date;
}

export const SpendQuerySchema = z.object({
  scopeType: BudgetScopeSchema.optional(),
  scopeKey: identifierSchema.optional(),
  modelId: identifierSchema.optional(),
  startTime: validDateSchema.optional(),
  endTime: validDateSchema.optional(),
});
