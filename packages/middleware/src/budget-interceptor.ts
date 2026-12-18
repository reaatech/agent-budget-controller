import type { BudgetController } from '@reaatech/agent-budget-engine';
import {
  type BudgetCheckResult,
  BudgetExceededError,
  BudgetValidationError,
  type ScopeIdentifier,
  ScopeIdentifierSchema,
  type SpendEntry,
} from '@reaatech/agent-budget-types';

export interface InterceptorContext {
  scope: ScopeIdentifier;
  allowed: boolean;
  modelId: string;
  tools: string[];
  originalModelId: string;
  originalTools: string[];
  requestId: string;
  reservationId?: string;
  reason?: string;
  warning?: string;
}

export interface InterceptorBeforeParams {
  scope: ScopeIdentifier;
  requestId: string;
  modelId: string;
  tools: string[];
  estimatedCost?: number;
}

export interface InterceptorAfterContext extends InterceptorContext {
  actualCost: number;
  inputTokens: number;
  outputTokens: number;
  provider?: string;
}

export interface BudgetInterceptorOptions {
  controller: BudgetController;
}

export interface BudgetRequest {
  headers: Record<string, string | string[] | undefined>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
}

export interface BudgetMiddlewareOptions extends BudgetInterceptorOptions {
  scopeResolver: (request: BudgetRequest) => ScopeIdentifier | null | undefined;
}

export interface MiddlewareBeforeParams {
  requestId: string;
  modelId: string;
  tools: string[];
  estimatedCost?: number;
}

export interface MiddlewareAfterParams {
  actualCost: number;
  inputTokens: number;
  outputTokens: number;
  requestId?: string;
  provider?: string;
}

export interface BudgetMiddlewareHooks {
  beforeStep(params: MiddlewareBeforeParams): InterceptorContext;
  afterStep(params: MiddlewareAfterParams): void;
  cancelStep(): boolean;
  beforeStepAsync(params: MiddlewareBeforeParams): Promise<InterceptorContext>;
  afterStepAsync(params: MiddlewareAfterParams): Promise<void>;
  cancelStepAsync(): Promise<boolean>;
}

function validateScope(value: unknown): ScopeIdentifier {
  const result = ScopeIdentifierSchema.safeParse(value);
  if (!result.success || result.data.scopeKey.trim().length === 0) {
    throw new BudgetValidationError('A valid trusted budget scope is required', 'scopeResolver');
  }
  return result.data;
}

function validateString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new BudgetValidationError(`${field} must be a non-empty string`, field);
  }
  return value;
}

function validateNonnegative(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new BudgetValidationError(`${field} must be a finite, non-negative number`, field);
  }
  return value;
}

function validateTokenCount(value: unknown, field: string): number {
  const count = validateNonnegative(value, field);
  if (!Number.isInteger(count)) {
    throw new BudgetValidationError(`${field} must be an integer`, field);
  }
  return count;
}

function validateBeforeParams(params: InterceptorBeforeParams): {
  scope: ScopeIdentifier;
  requestId: string;
  modelId: string;
  tools: string[];
  estimatedCost: number;
} {
  const scope = validateScope(params.scope);
  const requestId = validateString(params.requestId, 'requestId');
  const modelId = validateString(params.modelId, 'modelId');
  if (!Array.isArray(params.tools) || params.tools.some((tool) => typeof tool !== 'string')) {
    throw new BudgetValidationError('tools must be an array of strings', 'tools');
  }
  return {
    scope,
    requestId,
    modelId,
    tools: params.tools,
    estimatedCost: validateNonnegative(params.estimatedCost ?? 0, 'estimatedCost'),
  };
}

function contextFromResult(
  params: ReturnType<typeof validateBeforeParams>,
  result: BudgetCheckResult,
): InterceptorContext {
  const context: InterceptorContext = {
    scope: params.scope,
    allowed: result.allowed,
    modelId: result.suggestedModel ?? params.modelId,
    tools: params.tools.filter((tool) => !result.disabledTools.includes(tool)),
    originalModelId: params.modelId,
    originalTools: [...params.tools],
    requestId: params.requestId,
    reservationId: result.reservationId,
    reason: result.reason,
    warning: result.warning,
  };
  if (!result.allowed) {
    throw new BudgetExceededError(
      result.reason ?? 'Budget exceeded',
      params.scope,
      result.limit - result.remaining,
      result.limit,
      result.remaining,
      'hard-stop',
    );
  }
  return context;
}

function afterRequestId(context: InterceptorContext, requestId: string | undefined): string {
  if (requestId !== undefined && validateString(requestId, 'requestId') !== context.requestId) {
    throw new BudgetValidationError(
      'afterStep requestId must match the beforeStep requestId',
      'requestId',
    );
  }
  return context.requestId;
}

export class BudgetInterceptor {
  constructor(private options: BudgetInterceptorOptions) {}

  beforeStep(params: InterceptorBeforeParams): InterceptorContext {
    const validated = validateBeforeParams(params);
    const result = this.options.controller.checkAndReserve({
      scopeType: validated.scope.scopeType,
      scopeKey: validated.scope.scopeKey,
      requestId: validated.requestId,
      estimatedCost: validated.estimatedCost,
      modelId: validated.modelId,
      tools: validated.tools,
    });
    return contextFromResult(validated, result);
  }

  async beforeStepAsync(params: InterceptorBeforeParams): Promise<InterceptorContext> {
    const validated = validateBeforeParams(params);
    const result = await this.options.controller.checkAndReserveAsync({
      scopeType: validated.scope.scopeType,
      scopeKey: validated.scope.scopeKey,
      requestId: validated.requestId,
      estimatedCost: validated.estimatedCost,
      modelId: validated.modelId,
      tools: validated.tools,
    });
    return contextFromResult(validated, result);
  }

  afterStep(params: InterceptorAfterContext): void {
    const entry = this.createSpendEntry(params);
    if (params.reservationId === undefined) this.options.controller.record(entry);
    else this.options.controller.settleReservation(params.requestId, entry);
  }

  async afterStepAsync(params: InterceptorAfterContext): Promise<void> {
    const entry = this.createSpendEntry(params);
    if (params.reservationId === undefined) await this.options.controller.recordAsync(entry);
    else await this.options.controller.settleReservationAsync(params.requestId, entry);
  }

  cancelStep(context: InterceptorContext): boolean {
    if (context.reservationId === undefined) return false;
    return this.options.controller.releaseReservation(context.requestId);
  }

  async cancelStepAsync(context: InterceptorContext): Promise<boolean> {
    if (context.reservationId === undefined) return false;
    return this.options.controller.releaseReservationAsync(context.requestId);
  }

  private createSpendEntry(params: InterceptorAfterContext): SpendEntry {
    const scope = validateScope(params.scope);
    return {
      requestId: validateString(params.requestId, 'requestId'),
      reservationId: params.reservationId,
      scopeType: scope.scopeType,
      scopeKey: scope.scopeKey,
      cost: validateNonnegative(params.actualCost, 'actualCost'),
      inputTokens: validateTokenCount(params.inputTokens, 'inputTokens'),
      outputTokens: validateTokenCount(params.outputTokens, 'outputTokens'),
      modelId: validateString(params.modelId, 'modelId'),
      provider: validateString(params.provider ?? 'unknown', 'provider'),
      timestamp: new Date(),
    };
  }
}

export function createBudgetMiddleware(options: BudgetMiddlewareOptions) {
  if (typeof options.scopeResolver !== 'function') {
    throw new BudgetValidationError('A trusted scopeResolver is required', 'scopeResolver');
  }
  const interceptor = new BudgetInterceptor(options);

  return function budgetMiddleware(req: BudgetRequest): BudgetMiddlewareHooks {
    let resolvedScope: unknown;
    try {
      resolvedScope = options.scopeResolver(req);
    } catch {
      throw new BudgetValidationError('Trusted budget scope resolution failed', 'scopeResolver');
    }
    const scope = validateScope(resolvedScope);
    let beforeContext: InterceptorContext | null = null;

    const requireBeforeContext = (): InterceptorContext => {
      if (!beforeContext?.allowed) {
        throw new BudgetValidationError(
          'This operation requires a successful beforeStep for this request',
          'beforeStep',
        );
      }
      return beforeContext;
    };

    return {
      beforeStep: (params) => {
        if (beforeContext) interceptor.cancelStep(beforeContext);
        beforeContext = null;
        const context = interceptor.beforeStep({ ...params, scope });
        beforeContext = context;
        return context;
      },
      afterStep: (params) => {
        const context = requireBeforeContext();
        interceptor.afterStep({
          ...context,
          actualCost: params.actualCost,
          inputTokens: params.inputTokens,
          outputTokens: params.outputTokens,
          requestId: afterRequestId(context, params.requestId),
          provider: params.provider,
        });
        beforeContext = null;
      },
      cancelStep: () => {
        if (!beforeContext) return false;
        const released = interceptor.cancelStep(beforeContext);
        beforeContext = null;
        return released;
      },
      beforeStepAsync: async (params) => {
        if (beforeContext) await interceptor.cancelStepAsync(beforeContext);
        beforeContext = null;
        const context = await interceptor.beforeStepAsync({ ...params, scope });
        beforeContext = context;
        return context;
      },
      afterStepAsync: async (params) => {
        const context = requireBeforeContext();
        await interceptor.afterStepAsync({
          ...context,
          actualCost: params.actualCost,
          inputTokens: params.inputTokens,
          outputTokens: params.outputTokens,
          requestId: afterRequestId(context, params.requestId),
          provider: params.provider,
        });
        beforeContext = null;
      },
      cancelStepAsync: async () => {
        if (!beforeContext) return false;
        const released = await interceptor.cancelStepAsync(beforeContext);
        beforeContext = null;
        return released;
      },
    };
  };
}
