# @reaatech/agent-budget-pricing

[![npm version](https://img.shields.io/npm/v/@reaatech/agent-budget-pricing.svg)](https://www.npmjs.com/package/@reaatech/agent-budget-pricing)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/reaatech/agent-budget-controller/blob/main/LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/reaatech/agent-budget-controller/ci.yml?branch=main&label=CI)](https://github.com/reaatech/agent-budget-controller/actions/workflows/ci.yml)

> **Status:** Pre-1.0 — APIs may change in minor versions. Pin to a specific version in production.

LLM pricing table management with TTL-cached lookups, model name normalization, and cost computation. Ships with built-in pricing for Anthropic, OpenAI, Google, and AWS Bedrock.

## Installation

```bash
npm install @reaatech/agent-budget-pricing
# or
pnpm add @reaatech/agent-budget-pricing
```

## Feature Overview

- **4 providers built in** — Anthropic (Claude), OpenAI (GPT/o-series), Google (Gemini), AWS Bedrock (multi-model)
- **Token cost computation** — `computeCost(inputTokens, outputTokens, modelId)` returns exact dollar cost, with optional cache read/write token accounting
- **Cost estimation** — `estimateCost(modelId, estimatedInputTokens)` for pre-flight budget checks
- **Model name normalization** — `ModelNormalizer` maps provider aliases to canonical model IDs
- **Lookup cache with TTL** — configurable cache TTL (default 1 hour) avoids repeated table lookups
- **Programmatic table loading** — `loadTable(provider, models)` for custom or updated pricing
- **Dual ESM/CJS output** — works with `import` and `require`

## Quick Start

```typescript
import { PricingEngine } from '@reaatech/agent-budget-pricing';

const pricing = new PricingEngine();

const cost = pricing.computeCost(500, 200, 'claude-sonnet-4', 'anthropic');
// → 0.0045  (500/1M × $3 + 200/1M × $15)

const estimate = pricing.estimateCost('claude-sonnet-4', 1000, 'anthropic');
// → 0.0105  (1000/1M × $3 input + 500/1M × $15 output at the default 0.5 ratio)
```

## API Reference

### `PricingEngine`

| Method                                                                 | Description                                                       |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `lookup(modelId, provider?)`                                           | Look up a `PriceEntry`; throws `BudgetError` if no price is found |
| `computeCost(inputTokens, outputTokens, modelId, provider?, options?)` | Calculate dollar cost for actual token usage                      |
| `estimateCost(modelId, estimatedInputTokens, provider?, outputRatio?)` | Estimate cost before the call (default output ratio: 0.5)         |
| `loadTable(provider, models)`                                          | Validate and load or replace pricing data for a provider          |
| `clearCache()`                                                         | Invalidate cached lookups                                         |

#### Constructor

```typescript
new PricingEngine(options?: {
  cacheTtlMs?: number; // default: 3600_000 (1 hour)
})
```

Model name normalization is always enabled.

#### Pricing types

```typescript
interface PriceEntry {
  inputPricePerMillion: number;
  outputPricePerMillion: number;
  cacheReadPricePerMillion?: number; // defaults to inputPricePerMillion
  cacheWritePricePerMillion?: number; // defaults to inputPricePerMillion
}

interface ComputeCostOptions {
  cacheReadTokens?: number; // default: 0
  cacheWriteTokens?: number; // default: 0
}
```

`inputTokens` is the total input count, including cache read and cache write tokens. `computeCost`
subtracts both cache counts before billing uncached input, then bills each cache category at its own
rate. The combined cache counts must not exceed `inputTokens`.

Token counts, output ratios, and prices must be non-negative finite numbers. Invalid values and
cache-token overcount throw a `BudgetError` with code `BUDGET_VALIDATION`. Zero is valid.

`loadTable` and `computeCost` accept the positional arguments shown in this README. Object-form
calls such as `loadTable({ provider, models })` and `computeCost({ inputTokens, ... })` are not part
of the API and throw validation errors at runtime.

### `ModelNormalizer`

```typescript
import { ModelNormalizer } from '@reaatech/agent-budget-pricing';

const normalizer = new ModelNormalizer();
normalizer.registerAlias('anthropic', 'claude-3-opus', 'claude-opus-4-1');
normalizer.normalize('claude-3-opus', 'anthropic'); // → "claude-opus-4-1"
```

### Built-in Pricing Tables

#### Anthropic

| Model             | Input (per 1M tokens) | Output (per 1M tokens) |
| ----------------- | --------------------- | ---------------------- |
| Claude Opus 5.5   | $4.00                 | $20.00                 |
| Claude Sonnet 5.5 | $2.00                 | $10.00                 |
| Claude Opus 4.5   | $5.00                 | $25.00                 |
| Claude Sonnet 4.5 | $3.00                 | $15.00                 |
| Claude Haiku 4.5  | $1.00                 | $5.00                  |
| Claude Opus 4.1   | $15.00                | $75.00                 |
| Claude Sonnet 4   | $3.00                 | $15.00                 |
| Claude Haiku 3.5  | $0.25                 | $1.25                  |

#### OpenAI

| Model         | Input (per 1M tokens) | Cached read (per 1M tokens) | Output (per 1M tokens) |
| ------------- | --------------------- | --------------------------- | ---------------------- |
| GPT-6.3 Astra | $8.00                 | $0.40                       | $40.00                 |
| GPT-6.2 Sol   | $2.00                 | $0.10                       | $10.00                 |
| GPT-6.1 Terra | $1.00                 | $0.05                       | $5.00                  |
| GPT-6 Luna    | $0.10                 | $0.01                       | $0.50                  |
| GPT-4.1       | $2.00                 | $0.50                       | $8.00                  |
| GPT-4.1 Mini  | $0.40                 | $0.10                       | $1.60                  |
| GPT-4o        | $2.50                 | $1.25                       | $10.00                 |
| GPT-4o Mini   | $0.15                 | $0.075                      | $0.60                  |
| GPT-4         | $30.00                | —                           | $60.00                 |
| GPT-4 Turbo   | $10.00                | —                           | $30.00                 |
| GPT-4 Mini    | $0.15                 | —                           | $0.60                  |
| o1            | $15.00                | —                           | $60.00                 |
| o3            | $15.00                | —                           | $60.00                 |

#### Google Gemini

| Model                 | Input (per 1M tokens) | Cached read (per 1M tokens) | Output (per 1M tokens) |
| --------------------- | --------------------- | --------------------------- | ---------------------- |
| Gemini 4 Carbon       | $4.00                 | $0.20                       | $20.00                 |
| Gemini 4 Neon         | $3.00                 | $0.15                       | $15.00                 |
| Gemini 3.5 Flash-Lite | $0.30                 | $0.03                       | $2.50                  |
| Gemini 2.5 Flash-Lite | $0.10                 | $0.01                       | $0.40                  |
| Gemini 2.0 Flash      | $0.10                 | —                           | $0.40                  |
| Gemini 2.0 Pro        | $1.25                 | —                           | $5.00                  |

#### AWS Bedrock

| Model                            | Input (per 1M tokens) | Cached read (per 1M tokens) | Output (per 1M tokens) |
| -------------------------------- | --------------------- | --------------------------- | ---------------------- |
| `amazon.nova-micro-v1:0`         | $0.035                | $0.00875                    | $0.14                  |
| `amazon.nova-lite-v1:0`          | $0.06                 | $0.015                      | $0.24                  |
| `amazon.nova-pro-v1:0`           | $0.80                 | $0.20                       | $3.20                  |
| `global.amazon.nova-2-lite-v1:0` | $0.30                 | $0.075                      | $2.50                  |
| Claude 3 Sonnet                  | $3.00                 | —                           | $15.00                 |
| Claude 3 Haiku                   | $0.25                 | —                           | $1.25                  |
| Llama 3 70B                      | $0.50                 | —                           | $0.70                  |
| Mistral Large                    | $4.00                 | —                           | $12.00                 |

### Official pricing sources

Rates were checked against official provider documentation on December 18, 2026:

- OpenAI: [current API pricing](https://platform.openai.com/docs/pricing),
  [GPT-4.1 family](https://openai.com/index/gpt-4-1/),
  [GPT-4o](https://platform.openai.com/docs/models/gpt-4o), and
  [GPT-4o mini](https://platform.openai.com/docs/models/gpt-4o-mini). GPT-6 cache-write rates are
  for the 30-minute cache. Dated GPT-4.1 and GPT-4o snapshots normalize to the corresponding base
  model pricing.
- Anthropic: [model overview](https://platform.claude.com/docs/en/about-claude/models/overview) and
  [pricing](https://docs.anthropic.com/en/docs/about-claude/pricing). Cache-write rates are for the
  five-minute cache; the one-hour cache has a separate 2x input-price rate.
- Google: [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing). Entries use standard
  paid-tier text/image/video rates. Audio prices, context-cache storage, and time-limited promotional
  rates are outside the single-rate table schema.
- AWS: [Bedrock pricing](https://aws.amazon.com/bedrock/pricing/) and the
  [public US East price list](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/current/us-east-1/index.json).
  Nova Micro, Lite, and Pro use regional on-demand US East rates. Nova 2 Lite uses global
  cross-region on-demand rates and the model ID from the
  [official announcement](https://aws.amazon.com/blogs/aws/introducing-amazon-nova-2-lite-a-fast-cost-effective-reasoning-model/).
  All listed Nova entries have a published cache-write price of $0.

## Usage Patterns

### Custom Pricing Tables

```typescript
import { PricingEngine } from '@reaatech/agent-budget-pricing';

const pricing = new PricingEngine();
pricing.loadTable('my-provider', {
  'my-model-v1': {
    inputPricePerMillion: 1.5,
    outputPricePerMillion: 5.0,
    cacheReadPricePerMillion: 0.15,
    cacheWritePricePerMillion: 1.875,
  },
  'my-model-v2': { inputPricePerMillion: 2.0, outputPricePerMillion: 8.0 },
});

const cost = pricing.computeCost(1000, 500, 'my-model-v1', 'my-provider', {
  cacheReadTokens: 250,
  cacheWriteTokens: 100,
});
// → 0.0037: 650 uncached input + 250 cache read + 100 cache write + 500 output tokens
```

Omitting either cache price uses that model's input price, so existing two-price tables retain the
same total input cost when cache tokens are reported.

### Integration with Budget Check

```typescript
import { PricingEngine } from '@reaatech/agent-budget-pricing';
import { BudgetController } from '@reaatech/agent-budget-engine';

const pricing = new PricingEngine();
const controller = new BudgetController({ spendTracker, pricing });

// BudgetController uses pricing.estimateCost() for pre-flight checks
const result = await controller.check({
  scopeType: BudgetScope.User,
  scopeKey: 'user-42',
  estimatedCost: pricing.estimateCost('claude-opus-4-1', 2000, 'anthropic'),
  modelId: 'claude-opus-4-1',
});
```

## Related Packages

- [`@reaatech/agent-budget-types`](https://www.npmjs.com/package/@reaatech/agent-budget-types) — Core types (BudgetScope, SpendEntry)
- [`@reaatech/agent-budget-engine`](https://www.npmjs.com/package/@reaatech/agent-budget-engine) — Enforcement engine
- [`@reaatech/agent-budget-spend-tracker`](https://www.npmjs.com/package/@reaatech/agent-budget-spend-tracker) — Spend tracking

## License

[MIT](https://github.com/reaatech/agent-budget-controller/blob/main/LICENSE)
