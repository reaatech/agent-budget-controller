import type { BudgetController } from '@reaatech/agent-budget-engine';
import {
  type ScopeIdentifier,
  ScopeIdentifierSchema,
  type SpendEntry,
} from '@reaatech/agent-budget-types';

export interface SpanOverrides {
  requestId?: string;
  cost?: number;
  inputTokens?: number;
  outputTokens?: number;
  modelId?: string;
  provider?: string;
  timestamp?: Date;
}

export interface SpanListenerOptions {
  controller: BudgetController;
  scopeExtractor?: (attributes: Record<string, unknown>) => ScopeIdentifier | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateScope(value: unknown): ScopeIdentifier | null {
  const result = ScopeIdentifierSchema.safeParse(value);
  if (!result.success || result.data.scopeKey.trim().length === 0) return null;
  return result.data;
}

function readString(override: unknown, attribute: unknown, fallback: string): string | null {
  const value = override !== undefined ? override : attribute !== undefined ? attribute : fallback;
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function readNonnegative(value: unknown, integer = false): number | null {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    (integer && !Number.isInteger(value))
  ) {
    return null;
  }
  return value;
}

export class SpanListener {
  constructor(private options: SpanListenerOptions) {}

  onSpanEnd(attributes: Record<string, unknown>, overrides: SpanOverrides = {}): void {
    if (!isRecord(attributes) || !isRecord(overrides)) return;

    let extractedScope: unknown;
    try {
      const extractor = this.options.scopeExtractor ?? this.defaultScopeExtractor;
      extractedScope = extractor(attributes);
    } catch {
      return;
    }
    const scope = validateScope(extractedScope);
    if (!scope) return;

    const hasRequestId =
      overrides.requestId !== undefined || attributes['request.id'] !== undefined;
    const requestId = readString(overrides.requestId, attributes['request.id'], 'unknown');
    const inputTokens = readNonnegative(
      overrides.inputTokens !== undefined
        ? overrides.inputTokens
        : attributes['gen_ai.usage.input_tokens'] !== undefined
          ? attributes['gen_ai.usage.input_tokens']
          : 0,
      true,
    );
    const outputTokens = readNonnegative(
      overrides.outputTokens !== undefined
        ? overrides.outputTokens
        : attributes['gen_ai.usage.output_tokens'] !== undefined
          ? attributes['gen_ai.usage.output_tokens']
          : 0,
      true,
    );
    const modelId = readString(overrides.modelId, attributes['gen_ai.request.model'], 'unknown');
    const provider = readString(overrides.provider, attributes['gen_ai.system'], 'unknown');
    if (!requestId || inputTokens === null || outputTokens === null || !modelId || !provider) {
      return;
    }

    const cost = this.extractCost(attributes, overrides.cost);
    if (cost === null) return;
    const timestamp = overrides.timestamp ?? new Date();
    if (!(timestamp instanceof Date) || !Number.isFinite(timestamp.getTime())) return;

    const entry: SpendEntry = {
      requestId,
      scopeType: scope.scopeType,
      scopeKey: scope.scopeKey,
      cost,
      inputTokens,
      outputTokens,
      modelId,
      provider,
      timestamp,
    };

    const settleReservation: unknown = Reflect.get(this.options.controller, 'settleReservation');
    if (hasRequestId && typeof settleReservation === 'function') {
      Reflect.apply(settleReservation, this.options.controller, [entry.requestId, entry]);
      return;
    }
    this.options.controller.record(entry);
  }

  private defaultScopeExtractor(attributes: Record<string, unknown>): unknown {
    return {
      scopeType: attributes['budget.scope_type'],
      scopeKey: attributes['budget.scope_key'],
    };
  }

  private extractCost(attributes: Record<string, unknown>, override: unknown): number | null {
    if (override !== undefined) return readNonnegative(override);
    const total = attributes['llm.cost.total_usd'];
    if (total !== undefined) return readNonnegative(total);

    const inputCost = readNonnegative(
      attributes['llm.cost.input_tokens_usd'] !== undefined
        ? attributes['llm.cost.input_tokens_usd']
        : 0,
    );
    const outputCost = readNonnegative(
      attributes['llm.cost.output_tokens_usd'] !== undefined
        ? attributes['llm.cost.output_tokens_usd']
        : 0,
    );
    if (inputCost === null || outputCost === null) return null;
    return readNonnegative(inputCost + outputCost);
  }
}
