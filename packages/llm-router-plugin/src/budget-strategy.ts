import type { BudgetController } from '@reaatech/agent-budget-engine';
import { BudgetScope, BudgetScopeSchema } from '@reaatech/agent-budget-types';

export interface RoutingModel {
  id: string;
  estimatedCost?: number;
}

export interface RoutingRequest {
  scopeType?: BudgetScope | string;
  scopeKey?: string;
  models: RoutingModel[];
}

export interface RoutingResult {
  models: RoutingModel[];
  blocked: boolean;
  reason?: string;
}

export interface BudgetStrategyOptions {
  controller: BudgetController;
  defaultScopeType?: BudgetScope;
}

function blocked(reason: string): RoutingResult {
  return { models: [], blocked: true, reason };
}

function isValidRemaining(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    !Number.isNaN(value) &&
    value !== Number.NEGATIVE_INFINITY &&
    value >= 0
  );
}

export class BudgetAwareStrategy {
  readonly name = 'budget-aware';
  readonly priority = 1;

  constructor(private options: BudgetStrategyOptions) {}

  applies(): boolean {
    return true;
  }

  select(request: RoutingRequest): RoutingResult {
    try {
      const requestedScopeType =
        request.scopeType === undefined
          ? (this.options.defaultScopeType ?? BudgetScope.User)
          : request.scopeType;
      const scopeType = BudgetScopeSchema.safeParse(requestedScopeType);
      const scopeKey = request.scopeKey === undefined ? 'default' : request.scopeKey;
      if (!scopeType.success) return blocked('Invalid budget scope type');
      if (typeof scopeKey !== 'string' || scopeKey.trim().length === 0) {
        return blocked('Invalid budget scope key');
      }
      if (!Array.isArray(request.models) || request.models.length === 0) {
        return blocked('No models available');
      }

      for (const model of request.models) {
        if (!model || typeof model.id !== 'string' || model.id.trim().length === 0) {
          return blocked('Invalid routing model');
        }
        if (
          model.estimatedCost !== undefined &&
          (typeof model.estimatedCost !== 'number' ||
            !Number.isFinite(model.estimatedCost) ||
            model.estimatedCost < 0)
        ) {
          return blocked('Model estimatedCost must be a finite, non-negative number');
        }
      }

      const checkResult = this.options.controller.check({
        scopeType: scopeType.data,
        scopeKey,
        estimatedCost: 0,
        modelId: request.models[0].id,
        tools: [],
      });

      if (checkResult.allowed !== true || !isValidRemaining(checkResult.remaining)) {
        return blocked(checkResult.reason ?? 'Budget check did not allow routing');
      }

      const filtered = request.models.filter(
        (model) => (model.estimatedCost ?? 0) <= checkResult.remaining,
      );
      if (filtered.length === 0) {
        return blocked('No affordable models within the remaining budget');
      }

      return { models: filtered, blocked: false };
    } catch {
      return blocked('Budget check failed');
    }
  }
}
