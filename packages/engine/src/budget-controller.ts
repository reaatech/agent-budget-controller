import type {
  AsyncSpendStore,
  SpendReservation,
  SpendStore,
} from '@reaatech/agent-budget-spend-tracker';
import {
  type BudgetCheckRequest,
  BudgetCheckRequestSchema,
  type BudgetCheckResult,
  type BudgetDefinition,
  BudgetDefinitionSchema,
  BudgetError,
  BudgetErrorCode,
  BudgetScope,
  type BudgetState,
  BudgetStateEnum,
  BudgetValidationError,
  EnforcementAction,
  type SpendEntry,
  SpendEntrySchema,
} from '@reaatech/agent-budget-types';
import { DowngradeEngine } from './downgrade-engine.js';
import { PolicyEvaluator } from './policy-evaluator.js';
import { ToolFilter } from './tool-filter.js';

export interface PricingProvider {
  estimateCost(modelId: string, estimatedInputTokens: number, provider?: string): number;
}

export interface BudgetControllerOptions {
  spendTracker: SpendStore | AsyncSpendStore;
  pricing?: PricingProvider;
  defaultEstimateTokens?: number;
  /** Allow requests with no matching budget. Defaults to false (fail closed). */
  allowUnbudgeted?: boolean;
  /** Reservation lifetime in milliseconds. Defaults to 60,000 and cannot exceed 300,000. */
  reservationTtlMs?: number;
}

export type BudgetReservationRequest = BudgetCheckRequest & { requestId: string };

export interface BudgetEvent {
  scopeType: BudgetScope;
  scopeKey: string;
  timestamp: Date;
}

export interface ThresholdBreachEvent extends BudgetEvent {
  threshold: number;
  spent: number;
  limit: number;
  action: EnforcementAction;
}

export interface StateChangeEvent extends BudgetEvent {
  from: BudgetStateEnum;
  to: BudgetStateEnum;
  reason: string;
}

export interface HardStopEvent extends BudgetEvent {
  spent: number;
  limit: number;
}

export type BudgetResetEvent = BudgetEvent;

export interface BudgetEventMap {
  'state-change': StateChangeEvent;
  'threshold-breach': ThresholdBreachEvent;
  'hard-stop': HardStopEvent;
  'budget-reset': BudgetResetEvent;
}

const WILDCARD_KEY = '*';

function isAsyncSpendStore(store: SpendStore | AsyncSpendStore): store is AsyncSpendStore {
  return 'close' in store && typeof store.close === 'function';
}
const DEFAULT_RESERVATION_TTL_MS = 60_000;
const MAX_RESERVATION_TTL_MS = 300_000;

type EventListeners = {
  [K in keyof BudgetEventMap]: Set<(event: BudgetEventMap[K]) => void>;
};

export class BudgetController {
  private budgets = new Map<string, BudgetDefinition>();
  private states = new Map<string, BudgetState>();
  private evaluator = new PolicyEvaluator();
  private downgradeEngine = new DowngradeEngine();
  private toolFilter = new ToolFilter();
  private listeners: Partial<EventListeners> = {};
  private readonly reservationTtlMs: number;

  constructor(private options: BudgetControllerOptions) {
    this.reservationTtlMs = options.reservationTtlMs ?? DEFAULT_RESERVATION_TTL_MS;
    if (
      !Number.isFinite(this.reservationTtlMs) ||
      this.reservationTtlMs <= 0 ||
      this.reservationTtlMs > MAX_RESERVATION_TTL_MS
    ) {
      throw new BudgetValidationError(
        `reservationTtlMs must be finite, positive, and at most ${MAX_RESERVATION_TTL_MS}`,
        'reservationTtlMs',
      );
    }
  }

  defineBudget(definition: BudgetDefinition): void {
    const validated = this.validateDefinition(definition);
    const key = this.scopeKey(validated.scopeType, validated.scopeKey);
    if (this.budgets.has(key) && validated.scopeKey !== WILDCARD_KEY) {
      throw new BudgetError(
        `Budget already defined for scope ${validated.scopeType}:${validated.scopeKey}`,
        BudgetErrorCode.Validation,
        { scopeType: validated.scopeType, scopeKey: validated.scopeKey },
      );
    }
    this.budgets.set(key, validated);
    this.states.set(key, this.createInitialState(validated));
  }

  undefineBudget(scopeType: BudgetScope, scopeKey: string): void {
    const key = this.scopeKey(scopeType, scopeKey);
    this.budgets.delete(key);
    this.states.delete(key);
  }

  getBudget(scopeType: BudgetScope, scopeKey: string): BudgetDefinition | undefined {
    const resolved = this.resolveBudget(scopeType, scopeKey);
    if (!resolved) return undefined;
    return {
      ...resolved,
      policy: {
        ...resolved.policy,
        autoDowngrade: (resolved.policy.autoDowngrade ?? []).map((rule) => ({ ...rule })),
      },
    };
  }

  check(request: BudgetCheckRequest): BudgetCheckResult {
    const store = this.requireSyncStore('check');
    const validated = this.validateCheckRequest(request);
    const budget = this.resolveBudget(validated.scopeType, validated.scopeKey);
    if (!budget) return this.unbudgetedResult(validated);

    this.getOrCreateState(budget, validated.scopeKey);
    return this.evaluateRequest(
      validated,
      budget,
      store.getSpend(validated.scopeType, validated.scopeKey),
      store.getReservedSpend(validated.scopeType, validated.scopeKey),
      true,
    );
  }

  async checkAsync(request: BudgetCheckRequest): Promise<BudgetCheckResult> {
    const store = this.requireAsyncStore('checkAsync', 'check');
    const validated = this.validateCheckRequest(request);
    const budget = this.resolveBudget(validated.scopeType, validated.scopeKey);
    if (!budget) return this.unbudgetedResult(validated);

    this.getOrCreateState(budget, validated.scopeKey);
    const [settled, reserved] = await Promise.all([
      store.getSpend(validated.scopeType, validated.scopeKey),
      store.getReservedSpend(validated.scopeType, validated.scopeKey),
    ]);
    return this.evaluateRequest(validated, budget, settled, reserved, true);
  }

  checkAndReserve(request: BudgetReservationRequest): BudgetCheckResult {
    const store = this.requireSyncStore('checkAndReserve');
    const validated = this.validateReservationRequest(request);
    const preliminary = this.check(validated);
    if (!preliminary.allowed) return preliminary;

    const budget = this.resolveBudget(validated.scopeType, validated.scopeKey);
    if (!budget) return preliminary;

    const requestId = validated.requestId;
    store.reserve(this.createReservation(validated, preliminary.estimatedCost));

    let result: BudgetCheckResult;
    try {
      result = this.evaluateRequest(
        { ...validated, estimatedCost: preliminary.estimatedCost },
        budget,
        store.getSpend(validated.scopeType, validated.scopeKey),
        store.getReservedSpend(validated.scopeType, validated.scopeKey),
        false,
      );
    } catch (error) {
      this.releaseAfterFailedAdmission(store, requestId, error);
    }

    result.reservationId = requestId;
    if (!result.allowed) store.release(requestId);
    return result;
  }

  async checkAndReserveAsync(request: BudgetReservationRequest): Promise<BudgetCheckResult> {
    const store = this.requireAsyncStore('checkAndReserveAsync', 'checkAndReserve');
    const validated = this.validateReservationRequest(request);
    const preliminary = await this.checkAsync(validated);
    if (!preliminary.allowed) return preliminary;

    const budget = this.resolveBudget(validated.scopeType, validated.scopeKey);
    if (!budget) return preliminary;

    const requestId = validated.requestId;
    await store.reserve(this.createReservation(validated, preliminary.estimatedCost));

    let result: BudgetCheckResult;
    try {
      const [settled, reserved] = await Promise.all([
        store.getSpend(validated.scopeType, validated.scopeKey),
        store.getReservedSpend(validated.scopeType, validated.scopeKey),
      ]);
      result = this.evaluateRequest(
        { ...validated, estimatedCost: preliminary.estimatedCost },
        budget,
        settled,
        reserved,
        false,
      );
    } catch (error) {
      return this.releaseAfterFailedAdmissionAsync(store, requestId, error);
    }

    result.reservationId = requestId;
    if (!result.allowed) await store.release(requestId);
    return result;
  }

  releaseReservation(requestId: string): boolean {
    const store = this.requireSyncStore('releaseReservation');
    return store.release(this.validateRequestId(requestId));
  }

  async releaseReservationAsync(requestId: string): Promise<boolean> {
    const store = this.requireAsyncStore('releaseReservationAsync', 'releaseReservation');
    return store.release(this.validateRequestId(requestId));
  }

  record(entry: SpendEntry): void {
    const store = this.requireSyncStore('record');
    const validated = this.validateSpendEntry(entry);
    if (validated.reservationId === undefined) store.record(validated);
    else store.settle(validated.reservationId, validated);
    this.updateStateAfterRecord(validated, store.getSpend(validated.scopeType, validated.scopeKey));
  }

  async recordAsync(entry: SpendEntry): Promise<void> {
    const store = this.requireAsyncStore('recordAsync', 'record');
    const validated = this.validateSpendEntry(entry);
    if (validated.reservationId === undefined) await store.record(validated);
    else await store.settle(validated.reservationId, validated);
    this.updateStateAfterRecord(
      validated,
      await store.getSpend(validated.scopeType, validated.scopeKey),
    );
  }

  settleReservation(requestId: string, entry: SpendEntry): void {
    const store = this.requireSyncStore('settleReservation');
    const reservationId = this.validateRequestId(requestId);
    const validated = this.validateSettlementEntry(reservationId, entry);
    try {
      store.settle(reservationId, validated);
    } catch (error) {
      if (!this.isUnreservedSettlementError(error, reservationId)) throw error;
      store.record({ ...validated, reservationId: undefined });
    }
    this.updateStateAfterRecord(validated, store.getSpend(validated.scopeType, validated.scopeKey));
  }

  async settleReservationAsync(requestId: string, entry: SpendEntry): Promise<void> {
    const store = this.requireAsyncStore('settleReservationAsync', 'settleReservation');
    const reservationId = this.validateRequestId(requestId);
    const validated = this.validateSettlementEntry(reservationId, entry);
    try {
      await store.settle(reservationId, validated);
    } catch (error) {
      if (!this.isUnreservedSettlementError(error, reservationId)) throw error;
      await store.record({ ...validated, reservationId: undefined });
    }
    this.updateStateAfterRecord(
      validated,
      await store.getSpend(validated.scopeType, validated.scopeKey),
    );
  }

  getState(scopeType: BudgetScope, scopeKey: string): BudgetState | undefined {
    const store = this.requireSyncStore('getState');
    const budget = this.resolveBudget(scopeType, scopeKey);
    if (!budget) return undefined;
    const state = this.getOrCreateState(budget, scopeKey);
    this.refreshStateSpend(budget, state, store.getSpend(state.scopeType, state.scopeKey));
    return { ...state };
  }

  async getStateAsync(scopeType: BudgetScope, scopeKey: string): Promise<BudgetState | undefined> {
    const store = this.requireAsyncStore('getStateAsync', 'getState');
    const budget = this.resolveBudget(scopeType, scopeKey);
    if (!budget) return undefined;
    const state = this.getOrCreateState(budget, scopeKey);
    this.refreshStateSpend(budget, state, await store.getSpend(state.scopeType, state.scopeKey));
    return { ...state };
  }

  suggestDowngrade(
    currentModel: string,
    scopeType: BudgetScope,
    scopeKey: string,
  ): string | undefined {
    const budget = this.resolveBudget(scopeType, scopeKey);
    if (!budget) return undefined;
    return this.downgradeEngine.suggestDowngrade(currentModel, budget.policy.autoDowngrade ?? []);
  }

  getDisabledTools(scopeType: BudgetScope, scopeKey: string): string[] {
    const budget = this.resolveBudget(scopeType, scopeKey);
    return budget?.policy.disableTools ?? [];
  }

  reset(scopeType: BudgetScope, scopeKey: string): void {
    const store = this.requireSyncStore('reset');
    store.reset(scopeType, scopeKey);
    const budget = this.resolveBudget(scopeType, scopeKey);
    if (budget) this.resetState(budget, scopeKey);
  }

  async resetAsync(scopeType: BudgetScope, scopeKey: string): Promise<void> {
    const store = this.requireAsyncStore('resetAsync', 'reset');
    await store.reset(scopeType, scopeKey);
    const budget = this.resolveBudget(scopeType, scopeKey);
    if (budget) this.resetState(budget, scopeKey);
  }

  listAll(): Array<{ definition: BudgetDefinition; state: BudgetState | undefined }> {
    const store = this.requireSyncStore('listAll');
    const results: Array<{ definition: BudgetDefinition; state: BudgetState | undefined }> = [];
    for (const [key, definition] of this.budgets) {
      const state = this.states.get(key);
      if (state) {
        this.refreshStateSpend(definition, state, store.getSpend(state.scopeType, state.scopeKey));
      }
      results.push({
        definition: { ...definition },
        state: state ? { ...state } : undefined,
      });
    }
    return results;
  }

  async listAllAsync(): Promise<
    Array<{ definition: BudgetDefinition; state: BudgetState | undefined }>
  > {
    const store = this.requireAsyncStore('listAllAsync', 'listAll');
    const results: Array<{ definition: BudgetDefinition; state: BudgetState | undefined }> = [];
    for (const [key, definition] of this.budgets) {
      const state = this.states.get(key);
      if (state) {
        this.refreshStateSpend(
          definition,
          state,
          await store.getSpend(state.scopeType, state.scopeKey),
        );
      }
      results.push({
        definition: { ...definition },
        state: state ? { ...state } : undefined,
      });
    }
    return results;
  }

  on<K extends keyof BudgetEventMap>(event: K, callback: (event: BudgetEventMap[K]) => void): void {
    if (!this.listeners[event]) {
      this.listeners[event] = new Set() as EventListeners[K];
    }
    this.listeners[event]?.add(callback);
  }

  off<K extends keyof BudgetEventMap>(
    event: K,
    callback: (event: BudgetEventMap[K]) => void,
  ): void {
    this.listeners[event]?.delete(callback);
  }

  private emit<K extends keyof BudgetEventMap>(event: K, data: BudgetEventMap[K]): void {
    const callbacks = this.listeners[event];
    if (!callbacks) return;
    for (const callback of callbacks) {
      try {
        callback(data);
      } catch (error) {
        console.error(`[BudgetController] listener error for event "${event}":`, error);
      }
    }
  }

  private evaluateRequest(
    request: BudgetCheckRequest,
    budget: BudgetDefinition,
    settledSpend: number,
    reservedSpend: number,
    includeEstimatedCost: boolean,
  ): BudgetCheckResult {
    this.assertSpendAmount(settledSpend, 'settled spend');
    this.assertSpendAmount(reservedSpend, 'reserved spend');
    const estimatedCost = this.estimatedCost(request);
    const projectedSpend =
      settledSpend + reservedSpend + (includeEstimatedCost ? estimatedCost : 0);
    this.assertSpendAmount(projectedSpend, 'projected spend');

    const evaluation = this.evaluator.evaluate(
      projectedSpend,
      budget.limit,
      budget.policy,
      request.modelId,
      request.tools,
    );
    const remaining = Math.max(0, budget.limit - projectedSpend);

    if (evaluation.action === EnforcementAction.HardStop) {
      return {
        allowed: false,
        action: evaluation.action,
        remaining,
        limit: budget.limit,
        estimatedCost,
        disabledTools: evaluation.disabledTools,
        warning: evaluation.warning,
        reason: 'Hard cap exceeded',
      };
    }

    const filtered = this.toolFilter.filter(request.tools, evaluation.disabledTools);
    return {
      allowed: true,
      action: evaluation.action,
      remaining,
      limit: budget.limit,
      estimatedCost,
      suggestedModel: evaluation.suggestedModel,
      disabledTools: filtered.disabled,
      warning: evaluation.warning,
    };
  }

  private unbudgetedResult(request: BudgetCheckRequest): BudgetCheckResult {
    if (this.options.allowUnbudgeted === true) {
      return {
        allowed: true,
        action: EnforcementAction.Allow,
        remaining: Number.POSITIVE_INFINITY,
        limit: Number.POSITIVE_INFINITY,
        estimatedCost: request.estimatedCost,
        disabledTools: [],
      };
    }
    return {
      allowed: false,
      action: EnforcementAction.HardStop,
      remaining: 0,
      limit: 0,
      estimatedCost: request.estimatedCost,
      disabledTools: [],
      reason: 'No budget defined for scope',
    };
  }

  private createReservation(
    request: BudgetReservationRequest,
    estimatedCost: number,
  ): SpendReservation {
    return {
      reservationId: request.requestId,
      requestId: request.requestId,
      scopeType: request.scopeType,
      scopeKey: request.scopeKey,
      estimatedCost,
      expiresAt: new Date(Date.now() + this.reservationTtlMs),
    };
  }

  private releaseAfterFailedAdmission(store: SpendStore, requestId: string, error: unknown): never {
    try {
      store.release(requestId);
    } catch (releaseError) {
      throw new AggregateError(
        [error, releaseError],
        'Reservation admission failed and cleanup also failed',
      );
    }
    throw error;
  }

  private async releaseAfterFailedAdmissionAsync(
    store: AsyncSpendStore,
    requestId: string,
    error: unknown,
  ): Promise<never> {
    try {
      await store.release(requestId);
    } catch (releaseError) {
      throw new AggregateError(
        [error, releaseError],
        'Reservation admission failed and cleanup also failed',
      );
    }
    throw error;
  }

  private estimatedCost(request: BudgetCheckRequest): number {
    let estimatedCost = request.estimatedCost;
    if (estimatedCost === 0 && this.options.pricing) {
      estimatedCost = this.options.pricing.estimateCost(
        request.modelId,
        this.options.defaultEstimateTokens ?? 1000,
      );
    }
    this.assertSpendAmount(estimatedCost, 'estimated cost');
    return estimatedCost;
  }

  private assertSpendAmount(value: number, field: string): void {
    if (!Number.isFinite(value) || value < 0) {
      throw new BudgetError(`Store returned invalid ${field}: ${value}`, BudgetErrorCode.Internal);
    }
  }

  private validateCheckRequest(request: BudgetCheckRequest): BudgetCheckRequest {
    const validation = BudgetCheckRequestSchema.safeParse(request);
    if (!validation.success) {
      throw new BudgetValidationError(
        `Invalid budget check request: ${validation.error.issues
          .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
          .join('; ')}`,
      );
    }
    return validation.data;
  }

  private validateReservationRequest(request: BudgetReservationRequest): BudgetReservationRequest {
    const validated = this.validateCheckRequest(request);
    if (validated.requestId === undefined || validated.requestId.trim().length === 0) {
      throw new BudgetValidationError('checkAndReserve requires a valid requestId', 'requestId');
    }
    return { ...validated, requestId: validated.requestId };
  }

  private validateSpendEntry(entry: SpendEntry): SpendEntry {
    const validation = SpendEntrySchema.safeParse(entry);
    if (!validation.success) {
      throw new BudgetValidationError(
        `Invalid spend entry: ${validation.error.issues
          .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
          .join('; ')}`,
      );
    }
    return validation.data;
  }

  private validateSettlementEntry(requestId: string, entry: SpendEntry): SpendEntry {
    const validated = this.validateSpendEntry(entry);
    if (validated.requestId !== requestId) {
      throw new BudgetValidationError(
        'Settlement entry requestId must match the reservation requestId',
        'requestId',
      );
    }
    if (validated.reservationId !== undefined && validated.reservationId !== requestId) {
      throw new BudgetValidationError(
        'Settlement entry reservationId must match the reservation requestId',
        'reservationId',
      );
    }
    return validated;
  }

  private validateRequestId(requestId: string): string {
    const validation = SpendEntrySchema.shape.requestId.safeParse(requestId);
    if (!validation.success || validation.data.trim().length === 0) {
      throw new BudgetValidationError('requestId must be a valid identifier', 'requestId');
    }
    return validation.data;
  }

  private isUnreservedSettlementError(error: unknown, reservationId: string): boolean {
    if (!(error instanceof Error)) return false;
    return (
      error.message === `Active reservation not found: ${reservationId}` ||
      error.message === `Request has not been reserved: ${reservationId}` ||
      error.message.includes('REQUEST_NOT_RESERVED')
    );
  }

  private updateStateAfterRecord(entry: SpendEntry, spent: number): void {
    this.assertSpendAmount(spent, 'settled spend');
    const budget = this.resolveBudget(entry.scopeType, entry.scopeKey);
    if (!budget) return;

    const state = this.getOrCreateState(budget, entry.scopeKey);
    const spendChanged = state.spent !== spent;
    state.spent = spent;
    state.remaining = Math.max(0, budget.limit - spent);
    state.lastUpdated = new Date();

    const evaluation = this.evaluator.evaluate(spent, budget.limit, budget.policy, entry.modelId);
    const newState = this.determineState(evaluation.action);
    if (newState !== state.state) {
      const from = state.state;
      state.state = newState;
      this.emit('state-change', {
        scopeType: entry.scopeType,
        scopeKey: entry.scopeKey,
        from,
        to: newState,
        reason: evaluation.warning ?? 'Threshold crossed',
        timestamp: new Date(),
      });
    }

    if (!spendChanged) return;
    for (const threshold of evaluation.triggeredThresholds) {
      this.emit('threshold-breach', {
        scopeType: entry.scopeType,
        scopeKey: entry.scopeKey,
        threshold,
        spent,
        limit: budget.limit,
        action: evaluation.action,
        timestamp: new Date(),
      });
    }
    if (evaluation.action === EnforcementAction.HardStop) {
      this.emit('hard-stop', {
        scopeType: entry.scopeType,
        scopeKey: entry.scopeKey,
        spent,
        limit: budget.limit,
        timestamp: new Date(),
      });
    }
  }

  private resetState(budget: BudgetDefinition, scopeKey: string): void {
    const state = this.getOrCreateState(budget, scopeKey);
    const from = state.state;
    state.spent = 0;
    state.remaining = budget.limit;
    state.state = BudgetStateEnum.Active;
    state.lastThreshold = undefined;
    state.breachCount = 0;
    state.lastReset = new Date();
    state.lastUpdated = new Date();

    this.emit('budget-reset', {
      scopeType: budget.scopeType,
      scopeKey,
      timestamp: new Date(),
    });
    if (from !== BudgetStateEnum.Active) {
      this.emit('state-change', {
        scopeType: budget.scopeType,
        scopeKey,
        from,
        to: BudgetStateEnum.Active,
        reason: 'Budget reset',
        timestamp: new Date(),
      });
    }
  }

  private resolveBudget(scopeType: BudgetScope, scopeKey: string): BudgetDefinition | undefined {
    const exact = this.budgets.get(this.scopeKey(scopeType, scopeKey));
    if (exact) return exact;

    const wildcard = this.budgets.get(this.scopeKey(scopeType, WILDCARD_KEY));
    if (wildcard) return wildcard;

    return this.budgets.get(this.scopeKey(BudgetScope.User, WILDCARD_KEY));
  }

  private validateDefinition(definition: BudgetDefinition): BudgetDefinition {
    const validation = BudgetDefinitionSchema.safeParse(definition);
    if (!validation.success) {
      const issue = validation.error.issues[0];
      let message = `Invalid budget definition: ${validation.error.issues
        .map((item) => `${item.path.join('.')}: ${item.message}`)
        .join('; ')}`;
      if (issue?.path[0] === 'scopeKey' && definition.scopeKey === '') {
        message = 'scopeKey must not be empty';
      } else if (issue?.path[0] === 'limit') {
        message = 'limit must be positive and finite';
      }
      throw new BudgetValidationError(message, issue?.path.join('.'));
    }
    if (validation.data.policy.softCap > validation.data.policy.hardCap) {
      throw new BudgetError('softCap must not exceed hardCap', BudgetErrorCode.Validation);
    }
    return validation.data;
  }

  private createInitialState(definition: BudgetDefinition): BudgetState {
    return {
      scopeType: definition.scopeType,
      scopeKey: definition.scopeKey,
      limit: definition.limit,
      spent: 0,
      remaining: definition.limit,
      policy: definition.policy,
      state: BudgetStateEnum.Active,
      breachCount: 0,
      lastUpdated: new Date(),
    };
  }

  private getOrCreateState(budget: BudgetDefinition, actualScopeKey: string): BudgetState {
    const key = this.scopeKey(budget.scopeType, actualScopeKey);
    let state = this.states.get(key);
    if (!state) {
      state = this.createInitialState({ ...budget, scopeKey: actualScopeKey });
      this.states.set(key, state);
    }
    return state;
  }

  private refreshStateSpend(budget: BudgetDefinition, state: BudgetState, spent: number): void {
    this.assertSpendAmount(spent, 'settled spend');
    if (spent === state.spent) return;
    state.spent = spent;
    state.remaining = Math.max(0, budget.limit - spent);
    state.lastUpdated = new Date();
  }

  private determineState(action: EnforcementAction): BudgetStateEnum {
    switch (action) {
      case EnforcementAction.Allow:
        return BudgetStateEnum.Active;
      case EnforcementAction.Warn:
        return BudgetStateEnum.Warned;
      case EnforcementAction.Degrade:
      case EnforcementAction.DisableTools:
        return BudgetStateEnum.Degraded;
      case EnforcementAction.HardStop:
        return BudgetStateEnum.Stopped;
    }
  }

  private requireSyncStore(operation: string): SpendStore {
    const store = this.options.spendTracker;
    if (isAsyncSpendStore(store)) {
      throw new BudgetError(
        `${operation} requires SpendStore; use ${operation}Async with AsyncSpendStore`,
        BudgetErrorCode.Internal,
      );
    }
    return store;
  }

  private requireAsyncStore(operation: string, syncOperation: string): AsyncSpendStore {
    const store = this.options.spendTracker;
    if (!isAsyncSpendStore(store)) {
      throw new BudgetError(
        `${operation} requires AsyncSpendStore; use ${syncOperation} with SpendStore`,
        BudgetErrorCode.Internal,
      );
    }
    return store;
  }

  private scopeKey(scopeType: BudgetScope, scopeKey: string): string {
    return `${scopeType}:${scopeKey}`;
  }
}
