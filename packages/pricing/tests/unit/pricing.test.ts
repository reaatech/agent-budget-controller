import { beforeEach, describe, expect, it } from 'vitest';
import { ModelNormalizer, type PriceEntry, PricingEngine } from '../../src/index.js';

describe('ModelNormalizer', () => {
  it('normalizes known aliases', () => {
    const n = new ModelNormalizer();
    expect(n.normalize('claude-3-opus', 'anthropic')).toBe('claude-opus-4-1');
    expect(n.normalize('claude-3-sonnet', 'anthropic')).toBe('claude-sonnet-4');
  });

  it('normalizes dated OpenAI snapshots to their current pricing aliases', () => {
    const n = new ModelNormalizer();
    expect(n.normalize('gpt-4o', 'openai')).toBe('gpt-4o');
    expect(n.normalize('gpt-4o-mini', 'openai')).toBe('gpt-4o-mini');
    expect(n.normalize('gpt-4.1-2025-04-14', 'openai')).toBe('gpt-4.1');
    expect(n.normalize('gpt-4.1-mini-2025-04-14', 'openai')).toBe('gpt-4.1-mini');
    expect(n.normalize('gpt-4o-2024-08-06', 'openai')).toBe('gpt-4o');
    expect(n.normalize('gpt-4o-2024-11-20', 'openai')).toBe('gpt-4o');
    expect(n.normalize('gpt-4o-mini-2024-07-18', 'openai')).toBe('gpt-4o-mini');
  });

  it('returns original modelId when no alias found', () => {
    const n = new ModelNormalizer();
    expect(n.normalize('unknown-model')).toBe('unknown-model');
  });

  it('tries all providers when provider not specified', () => {
    const n = new ModelNormalizer();
    expect(n.normalize('claude-3-opus')).toBe('claude-opus-4-1');
  });

  it('supports custom aliases', () => {
    const n = new ModelNormalizer();
    n.registerAlias('custom', 'my-model', 'canonical-model');
    expect(n.normalize('my-model', 'custom')).toBe('canonical-model');
  });
});

describe('PricingEngine', () => {
  let engine: PricingEngine;

  beforeEach(() => {
    engine = new PricingEngine({ cacheTtlMs: 1000 });
  });

  it('looks up exact match with provider', () => {
    const price = engine.lookup('claude-opus-4-1', 'anthropic');
    expect(price.inputPricePerMillion).toBe(15.0);
    expect(price.outputPricePerMillion).toBe(75.0);
  });

  it('looks up across providers when provider omitted', () => {
    const price = engine.lookup('gpt-4');
    expect(price.inputPricePerMillion).toBe(30.0);
  });

  it('normalizes model names before lookup', () => {
    const price = engine.lookup('claude-3-opus', 'anthropic');
    expect(price.inputPricePerMillion).toBe(15.0);
  });

  it('throws when model not found for known provider', () => {
    expect(() => engine.lookup('unknown-model', 'anthropic')).toThrow('Price not found');
  });

  it('throws when model not found for unknown provider', () => {
    expect(() => engine.lookup('unknown-model', 'unknown-provider')).toThrow('Price not found');
  });

  it('throws when absolutely nothing found', () => {
    const emptyEngine = new PricingEngine();
    emptyEngine.clearCache();
    // Clear tables manually
    (emptyEngine as unknown as { tables: Map<string, Map<string, unknown>> }).tables.clear();
    expect(() => emptyEngine.lookup('any')).toThrow('Price not found');
  });

  it('caches lookups', () => {
    const price1 = engine.lookup('claude-sonnet-4', 'anthropic');
    const price2 = engine.lookup('claude-sonnet-4', 'anthropic');
    expect(price1).toBe(price2); // same reference due to cache
  });

  it('clears cache', () => {
    engine.lookup('claude-sonnet-4', 'anthropic');
    engine.clearCache();
    const cache = (engine as unknown as { cache: Map<string, unknown> }).cache;
    expect(cache.size).toBe(0);
  });

  it('loads custom pricing tables', () => {
    engine.loadTable('custom', {
      'my-model': { inputPricePerMillion: 1.0, outputPricePerMillion: 2.0 },
    });
    const price = engine.lookup('my-model', 'custom');
    expect(price.inputPricePerMillion).toBe(1.0);
  });

  it('computes cost correctly', () => {
    const cost = engine.computeCost(1_000_000, 500_000, 'claude-sonnet-4', 'anthropic');
    // input: 1M * $3/M = $3, output: 0.5M * $15/M = $7.5
    expect(cost).toBe(10.5);
  });

  it('computes cache read and write tokens with separate rates', () => {
    engine.loadTable('custom', {
      'cached-model': {
        inputPricePerMillion: 10,
        outputPricePerMillion: 20,
        cacheReadPricePerMillion: 1,
        cacheWritePricePerMillion: 12.5,
      },
    });

    const cost = engine.computeCost(1_000_000, 500_000, 'cached-model', 'custom', {
      cacheReadTokens: 250_000,
      cacheWriteTokens: 100_000,
    });

    // uncached input: 650k * $10/M = $6.5
    // cache read: 250k * $1/M = $0.25
    // cache write: 100k * $12.5/M = $1.25
    // output: 500k * $20/M = $10
    expect(cost).toBe(18);
  });

  it('defaults cache token pricing to input pricing for backward-compatible tables', () => {
    engine.loadTable('custom', {
      'legacy-model': { inputPricePerMillion: 10, outputPricePerMillion: 20 },
    });

    const cost = engine.computeCost(1_000_000, 500_000, 'legacy-model', 'custom', {
      cacheReadTokens: 250_000,
      cacheWriteTokens: 100_000,
    });

    expect(cost).toBe(20);
  });

  it('estimates cost with default output ratio', () => {
    const cost = engine.estimateCost('claude-sonnet-4', 1_000_000, 'anthropic');
    // input: 1M * $3/M = $3, output: 0.5M * $15/M = $7.5
    expect(cost).toBe(10.5);
  });

  it('supports the no-argument constructor and positional cost calculation', () => {
    const defaultEngine = new PricingEngine();
    expect(defaultEngine.computeCost(1_000_000, 500_000, 'claude-sonnet-4', 'anthropic')).toBe(
      10.5,
    );
  });

  it('computes the Postmill GPT-4.1 positional call with official pricing', () => {
    expect(engine.computeCost(1000, 500, 'gpt-4.1', 'openai')).toBe(0.006);
    expect(
      engine.computeCost(1_000_000, 0, 'gpt-4.1', 'openai', {
        cacheReadTokens: 1_000_000,
      }),
    ).toBe(0.5);
  });

  it('uses GPT-4o pricing for base models and dated variants', () => {
    expect(engine.computeCost(1_000_000, 0, 'gpt-4o', 'openai')).toBe(2.5);
    expect(engine.computeCost(1_000_000, 0, 'gpt-4o-2024-11-20', 'openai')).toBe(2.5);
    expect(engine.computeCost(1_000_000, 0, 'gpt-4o-mini', 'openai')).toBe(0.15);
    expect(engine.lookup('gpt-4o-mini', 'openai').cacheReadPricePerMillion).toBe(0.075);
  });

  it.each([
    {
      modelId: 'gpt-6.2-sol',
      provider: 'openai',
      expected: {
        inputPricePerMillion: 2,
        outputPricePerMillion: 10,
        cacheReadPricePerMillion: 0.1,
        cacheWritePricePerMillion: 2.5,
      },
    },
    {
      modelId: 'claude-sonnet-5-5',
      provider: 'anthropic',
      expected: {
        inputPricePerMillion: 2,
        outputPricePerMillion: 10,
        cacheReadPricePerMillion: 0.1,
        cacheWritePricePerMillion: 2.5,
      },
    },
    {
      modelId: 'claude-haiku-4-5',
      provider: 'anthropic',
      expected: {
        inputPricePerMillion: 1,
        outputPricePerMillion: 5,
        cacheReadPricePerMillion: 0.1,
        cacheWritePricePerMillion: 1.25,
      },
    },
    {
      modelId: 'gemini-4-carbon',
      provider: 'google',
      expected: {
        inputPricePerMillion: 4,
        outputPricePerMillion: 20,
        cacheReadPricePerMillion: 0.2,
      },
    },
    {
      modelId: 'gemini-2.5-flash-lite',
      provider: 'google',
      expected: {
        inputPricePerMillion: 0.1,
        outputPricePerMillion: 0.4,
        cacheReadPricePerMillion: 0.01,
      },
    },
  ])('loads current official pricing for $modelId', ({ modelId, provider, expected }) => {
    expect(engine.lookup(modelId, provider)).toEqual(expected);
  });

  it('applies Anthropic cache read and five-minute cache write rates', () => {
    expect(
      engine.computeCost(1_000_000, 500_000, 'claude-sonnet-5-5', 'anthropic', {
        cacheReadTokens: 250_000,
        cacheWriteTokens: 100_000,
      }),
    ).toBe(6.575);
  });

  it('applies Google context-cache read pricing', () => {
    expect(
      engine.computeCost(1_000_000, 0, 'gemini-4-carbon', 'google', {
        cacheReadTokens: 1_000_000,
      }),
    ).toBe(0.2);
  });

  it('applies AWS Nova 2 Lite global rates and free cache writes', () => {
    expect(engine.lookup('global.amazon.nova-2-lite-v1:0', 'aws-bedrock')).toEqual({
      inputPricePerMillion: 0.3,
      outputPricePerMillion: 2.5,
      cacheReadPricePerMillion: 0.075,
      cacheWritePricePerMillion: 0,
    });
    expect(
      engine.computeCost(1_000_000, 500_000, 'global.amazon.nova-2-lite-v1:0', 'aws-bedrock', {
        cacheReadTokens: 250_000,
        cacheWriteTokens: 100_000,
      }),
    ).toBe(1.46375);
  });

  it('rejects cache token counts that exceed total input tokens', () => {
    expect(() =>
      engine.computeCost(100, 0, 'claude-sonnet-4', 'anthropic', {
        cacheReadTokens: 75,
        cacheWriteTokens: 26,
      }),
    ).toThrow('cacheReadTokens + cacheWriteTokens must not exceed inputTokens');
  });

  it('rejects the legacy object form of loadTable with a validation error', () => {
    expect(() =>
      Reflect.apply(engine.loadTable, engine, [
        {
          provider: 'custom',
          models: {
            'my-model': { inputPricePerMillion: 1, outputPricePerMillion: 2 },
          },
        },
      ]),
    ).toThrow('provider must be a non-empty string');
  });

  it('rejects the legacy object form of computeCost with a validation error', () => {
    expect(() =>
      Reflect.apply(engine.computeCost, engine, [
        {
          inputTokens: 100,
          outputTokens: 50,
          model: 'claude-sonnet-4',
          provider: 'anthropic',
        },
      ]),
    ).toThrow('inputTokens must be a non-negative finite number');
  });

  describe.each(['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const)(
    '%s validation',
    (tokenField) => {
      it.each([NaN, Infinity, -Infinity, -1, '100', null])('rejects %s', (value) => {
        const options = {
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          [tokenField]: value as number,
        };
        const inputTokens = tokenField === 'inputTokens' ? (value as number) : 100;
        const outputTokens = tokenField === 'outputTokens' ? (value as number) : 0;

        expect(() =>
          engine.computeCost(inputTokens, outputTokens, 'claude-sonnet-4', 'anthropic', options),
        ).toThrow(`${tokenField} must be a non-negative finite number`);
      });
    },
  );

  it.each([NaN, Infinity, -Infinity, -1, '100', null, undefined])(
    'rejects invalid estimatedInputTokens %s',
    (value) => {
      expect(() => engine.estimateCost('claude-sonnet-4', value as number, 'anthropic')).toThrow(
        'estimatedInputTokens must be a non-negative finite number',
      );
    },
  );

  it.each([NaN, Infinity, -Infinity, -1, '0.5', null])(
    'rejects invalid outputRatio %s',
    (value) => {
      expect(() =>
        engine.estimateCost('claude-sonnet-4', 100, 'anthropic', value as number),
      ).toThrow('outputRatio must be a non-negative finite number');
    },
  );

  describe.each([
    'inputPricePerMillion',
    'outputPricePerMillion',
    'cacheReadPricePerMillion',
    'cacheWritePricePerMillion',
  ] as const)('%s validation', (priceField) => {
    it.each([NaN, Infinity, -Infinity, -1, '1', null])('rejects %s', (value) => {
      const entry: PriceEntry = { inputPricePerMillion: 1, outputPricePerMillion: 2 };
      entry[priceField] = value as number;

      expect(() => engine.loadTable('custom', { 'my-model': entry })).toThrow(
        `my-model.${priceField} must be a non-negative finite number`,
      );
    });
  });

  it.each(['inputTokens', 'outputTokens'] as const)('rejects undefined %s', (tokenField) => {
    const inputTokens = tokenField === 'inputTokens' ? (undefined as unknown as number) : 100;
    const outputTokens = tokenField === 'outputTokens' ? (undefined as unknown as number) : 0;

    expect(() =>
      engine.computeCost(inputTokens, outputTokens, 'claude-sonnet-4', 'anthropic'),
    ).toThrow(`${tokenField} must be a non-negative finite number`);
  });

  it.each(['inputPricePerMillion', 'outputPricePerMillion'] as const)(
    'rejects an undefined required price %s',
    (priceField) => {
      const entry: PriceEntry = { inputPricePerMillion: 1, outputPricePerMillion: 2 };
      entry[priceField] = undefined as unknown as number;

      expect(() => engine.loadTable('custom', { 'my-model': entry })).toThrow(
        `my-model.${priceField} must be a non-negative finite number`,
      );
    },
  );

  it('accepts zero token counts and zero prices', () => {
    engine.loadTable('custom', {
      'free-model': {
        inputPricePerMillion: 0,
        outputPricePerMillion: 0,
        cacheReadPricePerMillion: 0,
        cacheWritePricePerMillion: 0,
      },
    });

    expect(
      engine.computeCost(0, 0, 'free-model', 'custom', {
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ).toBe(0);
    expect(engine.estimateCost('free-model', 0, 'custom', 0)).toBe(0);
  });
});
