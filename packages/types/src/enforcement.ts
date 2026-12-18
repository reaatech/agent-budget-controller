import { z } from 'zod';
import type { ScopeIdentifier } from './budget-scope.js';
import { ScopeIdentifierSchema } from './budget-scope.js';
import { identifierSchema, messageSchema, validDateSchema } from './validation.js';

export enum EnforcementAction {
  Allow = 'allow',
  Warn = 'warn',
  Degrade = 'degrade',
  DisableTools = 'disable-tools',
  HardStop = 'hard-stop',
}

export const EnforcementActionSchema = z.enum(EnforcementAction);

export enum BudgetStateEnum {
  Active = 'active',
  Warned = 'warned',
  Degraded = 'degraded',
  Stopped = 'stopped',
}

export const BudgetStateEnumSchema = z.enum(BudgetStateEnum);

export interface StateTransition {
  scope: ScopeIdentifier;
  from: BudgetStateEnum;
  to: BudgetStateEnum;
  reason: string;
  timestamp: Date;
}

export const StateTransitionSchema = z.object({
  scope: ScopeIdentifierSchema,
  from: BudgetStateEnumSchema,
  to: BudgetStateEnumSchema,
  reason: messageSchema,
  timestamp: validDateSchema,
});

export interface EnforcementResult {
  action: EnforcementAction;
  allowed: boolean;
  suggestedModel?: string;
  disabledTools: string[];
  warning?: string;
  reason?: string;
}

export const EnforcementResultSchema = z.object({
  action: EnforcementActionSchema,
  allowed: z.boolean(),
  suggestedModel: identifierSchema.optional(),
  disabledTools: z.array(identifierSchema).default([]),
  warning: messageSchema.optional(),
  reason: messageSchema.optional(),
});
