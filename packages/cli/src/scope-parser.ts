import {
  type BudgetScope,
  BudgetScopeSchema,
  ScopeIdentifierSchema,
} from '@reaatech/agent-budget-types';
import { CliInputError } from './validation.js';

export interface ParsedScope {
  scopeType: BudgetScope;
  scopeKey: string;
}

export function parseScope(input: string): ParsedScope {
  if (typeof input !== 'string' || !input.includes(':')) {
    throw new CliInputError('Invalid scope format. Expected "type:key"');
  }
  const parts = input.split(':');
  const scopeType = parts[0];
  const scopeKey = parts.slice(1).join(':');
  if (!BudgetScopeSchema.safeParse(scopeType).success) {
    throw new CliInputError('Invalid scope type. Expected one of: task, user, session, org');
  }
  const result = ScopeIdentifierSchema.safeParse({ scopeType, scopeKey });
  if (!result.success) {
    throw new CliInputError('Invalid scope. Key must be non-empty and at most 256 characters');
  }
  return result.data;
}
