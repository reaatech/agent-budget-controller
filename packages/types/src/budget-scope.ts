import { z } from 'zod';
import { identifierSchema } from './validation.js';

export enum BudgetScope {
  Task = 'task',
  User = 'user',
  Session = 'session',
  Org = 'org',
}

export const BudgetScopeSchema = z.enum(BudgetScope);

export interface ScopeIdentifier {
  scopeType: BudgetScope;
  scopeKey: string;
}

export const ScopeIdentifierSchema = z.object({
  scopeType: BudgetScopeSchema,
  scopeKey: identifierSchema,
});

export type ScopeResolver<TContext = unknown> = (context: TContext) => ScopeIdentifier | null;
