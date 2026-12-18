# Architecture

## System Overview

The Agent Budget Controller is a real-time cost enforcement layer for LLM agent systems. It sits between the agent orchestration layer and the LLM provider APIs, intercepting every request to check spend against configurable budgets and applying enforcement actions when thresholds are breached.

```
┌─────────────────┐    ┌──────────────────────┐    ┌─────────────────────┐
│   Agent App     │───▶│  Budget Controller   │───▶│   LLM Router        │
│                 │    │  (enforcement layer) │    │   (model selection) │
└─────────────────┘    └──────────────────────┘    └─────────────────────┘
                                │                            │
                                ▼                            ▼
                       ┌─────────────────┐         ┌─────────────────────┐
                       │  Spend Tracker  │         │   LLM Provider APIs │
                       │  (real-time)    │         │                     │
                       └─────────────────┘         └─────────────────────┘
                                │
                                ▼
                       ┌─────────────────┐
                       │ OTel Cost       │
                       │ Exporter        │
                       │ (cost metrics)  │
                       └─────────────────┘
```

## Packages

### `@reaatech/agent-budget-types`

Core domain types and Zod schemas. No external dependencies beyond Zod.

**Key types:**

- `BudgetScope` — `task` | `user` | `session` | `org`
- `BudgetError` — base error class with `code` and `scope` properties
- `BudgetExceededError` — extends `BudgetError`, thrown on hard cap breach
- `BudgetValidationError` — extends `BudgetError`, thrown on invalid config
- `BudgetPolicy` — `{ softCap: number; hardCap: number; autoDowngrade: DowngradeRule[]; disableTools: string[] }`
- `EnforcementAction` — `allow` | `warn` | `degrade` | `disable-tools` | `hard-stop`
- `SpendEntry` — `{ requestId, scopeType, scopeKey, cost, inputTokens, outputTokens, modelId, provider, timestamp, metadata }`
- `BudgetState` — running state per scope: `{ scopeType, scopeKey, limit, spent, remaining, policy, state: 'active'|'warned'|'degraded'|'stopped', lastThreshold, breachCount }`
- `DowngradeRule` — `{ from: string[]; to: string }` (e.g., `from: ['claude-opus-4-1'], to: 'claude-sonnet-4' }`)
- `ToolCostConfig` — `{ toolName: string; costWeight: number }` — expensive tools cost more against budget
- `BudgetError` / `BudgetExceededError` / `BudgetValidationError` — structured error types for all packages

### `@reaatech/agent-budget-pricing`

Pricing table management for major providers, with programmatic table replacement through the pricing engine.

**Key classes:**

- `PricingEngine` — resolves provider/model prices, computes validated costs, and maintains a private TTL cache (one hour by default)
- `ModelNormalizer` — maps provider-specific model names to canonical forms

Loading a table replaces that provider's prices and clears cached lookups. Prices, token counts, cache-token counts, and estimate ratios are validated as finite, non-negative values; cache-token counts must also fit within the input-token total. There is no file-based override loader or LRU eviction policy.

**Pricing tables included:**

- Anthropic (Claude Opus, Sonnet, Haiku)
- OpenAI (GPT-4, GPT-4 Mini, O1, O3)
- Google (Gemini Pro, Flash)
- AWS Bedrock (Claude, Llama, Mistral via Bedrock)

### `@reaatech/agent-budget-spend-tracker`

Spend accounting separates durable lifetime totals from bounded detail history and active reservations.

**Store implementations:**

- `SpendStore` — synchronous, single-process storage with O(1) settled-total lookup, bounded detail retention, time/model indexes, rate and spike queries, and active reservations
- `RedisSpendStore` — asynchronous shared storage using Lua scripts for atomic mutations, persistent scope totals, request identity records, and expiring reservation keys
- `PostgresSpendStore` — asynchronous shared storage using transactions, unique constraints, row locks, persistent scope totals, and database-time reservation expiry

The in-memory store retains 500,000 detail entries by default. Evicting an old detail removes it from rate, range, model, and anomaly queries but does not subtract its cost from the scope's lifetime total. Only an explicit reset lowers settled totals.

The durable backends expose the same asynchronous accounting contract. Redis and PostgreSQL make record, reserve, release, settle, and reset operations atomic across store instances. Request settlement is idempotent, and request/reservation identity records prevent identifier reuse. Redis durability requires an appropriately configured persistent Redis deployment; PostgreSQL durability follows the database's transaction and deployment configuration. Optional `ioredis` and `pg` peers are loaded only by their respective entry points.

All stores validate identifiers, finite non-negative costs and estimates, non-negative integer token counts, valid dates, and reset scope arguments before mutation. Backend-returned totals are validated again by the controller before admission decisions.

### `@reaatech/agent-budget-engine`

The core enforcement engine. Evaluates budgets, applies policies, and emits enforcement decisions.

**Key classes:**

- `BudgetController` — central orchestrator
- `PolicyEvaluator` — evaluates a scope against its policy
- `DowngradeEngine` — selects downgrade targets
- `ToolFilter` — determines which tools to disable

**Admission model:**

- Exact scope budgets take precedence over wildcard budgets. A missing budget produces a hard stop by default; allowing unbudgeted work requires an explicit controller option.
- Admission evaluates settled spend plus active reserved spend plus the incoming estimate. A reservation holds estimated capacity for in-flight work and expires after a bounded TTL (60 seconds by default, at most five minutes).
- Settlement replaces reserved capacity with actual spend; cancellation releases the hold. Expiry removes the hold without erasing actual usage reported later. Request and reservation identity history prevents reuse.
- Synchronous operations use the in-memory store. Redis and PostgreSQL use asynchronous controller operations so backend failures propagate to the integration, which must deny the request when enforcement cannot complete.
- Budget definitions and event/controller state are process-local. Shared stores persist accounting, not policy configuration; applications initialize each controller with the intended policies.

**State machine per scope:**

```
                    ┌──────────┐
             ┌─────▶│  active  │◀──────┐
             │      └────┬─────┘       │
             │           │             │
             │     soft cap reached    │
             │           │             │
             │      ┌────▼─────┐       │
             │      │  warned  │       │
             │      └────┬─────┘       │
             │           │             │
             │   auto-downgrade        │  budget reset
             │   triggered             │  (explicit / manual)
             │           │             │
             │      ┌────▼──────┐      │
             │      │  degraded │──────┘
             │      └────┬──────┘
             │           │
             │     hard cap reached
             │           │
             │      ┌────▼──────┐
             └──────│  stopped  │
                    └───────────┘
```

**Key methods:**

```typescript
// Define a budget
controller.defineBudget({
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  limit: 10.0, // USD
  policy: {
    softCap: 0.8, // warn at 80%
    hardCap: 1.0, // stop at 100%
    autoDowngrade: [
      { from: ['claude-opus-4-1'], to: 'claude-sonnet-4' },
      { from: ['claude-sonnet-4'], to: 'claude-haiku-3-5' },
    ],
    disableTools: ['web-search', 'file-read'],
  },
});

// Check before a request
const result = controller.check({
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  estimatedCost: 0.05,
  modelId: 'claude-opus-4-1',
  tools: ['web-search', 'code-exec'],
});
// → {
//   allowed: true,
//   action: 'degrade',
//   suggestedModel: 'claude-sonnet-4',
//   disabledTools: ['web-search'],
//   remaining: 1.95,
//   warning: 'Approaching soft cap (82% spent)',
// }

// Record actual spend after request
controller.record({
  requestId: 'req-abc123',
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  cost: 0.042,
  inputTokens: 2500,
  outputTokens: 800,
  modelId: 'claude-sonnet-4',
  provider: 'anthropic',
  timestamp: new Date(),
});
```

**Event emitter:**

```typescript
controller.on('threshold-breach', (event) => {
  // { scope, threshold, spent, limit, action, timestamp }
});
controller.on('state-change', (event) => {
  // { scope, from: 'warned', to: 'degraded', reason, timestamp }
});
controller.on('hard-stop', (event) => {
  // { scopeType, scopeKey, spent, limit, timestamp }
});
```

A controller reset targets one scope: it clears settled spend and active reservations for that scope, restores its state to `active`, and emits reset/state events when applicable. The in-memory store also removes the scope's retained detail history. Reset preserves the budget definition and other scopes. The stores support a store-wide reset for operational maintenance. Neither form clears request or reservation identity history, so a new operation after reset needs fresh identifiers. Automatic time-based reset scheduling is not built in.

### `@reaatech/agent-budget-middleware`

HTTP middleware and SDK wrapper for integrating budget enforcement into agent applications.

**SDK wrapper (for agent loops):**

```typescript
import { BudgetInterceptor } from '@reaatech/agent-budget-middleware';
import { BudgetScope } from '@reaatech/agent-budget-types';

const interceptor = new BudgetInterceptor({ controller });

// Before agent step
const context = interceptor.beforeStep({
  scope: { scopeType: BudgetScope.Task, scopeKey: taskId },
  modelId: 'claude-opus-4-1',
  tools,
});

// After agent step
interceptor.afterStep({
  ...context,
  actualCost,
  inputTokens,
  outputTokens,
  requestId: 'req-abc123',
});
```

**HTTP middleware utility (`createBudgetMiddleware`):**

The application supplies a required trusted scope resolver. The resolver receives the request adapter and returns a scope derived from authenticated server-side identity, such as a verified user, session, organization, or task. The middleware validates the resolved scope once and reuses it for the request's before/after steps.

A missing resolver, resolver failure, missing scope, or invalid scope is rejected. Request headers named `x-budget-scope-type`, `x-budget-scope-key`, `x-user-id`, or similar are caller-controlled input and must never be used as budget identity directly. Authenticate the request first, then map the authenticated principal to a scope.

Full Express/Fastify middleware with response header injection is planned for a future release.

### `@reaatech/agent-budget-otel-bridge`

Bridges OpenTelemetry GenAI spans to budget spend recording. Supports direct
span attribute ingestion and custom scope extraction.

```typescript
import { SpanListener } from '@reaatech/agent-budget-otel-bridge';

const listener = new SpanListener({
  controller: budgetController,
});

// When a GenAI span completes
listener.onSpanEnd({
  'budget.scope_type': 'user',
  'budget.scope_key': 'user-123',
  'llm.cost.total_usd': 0.05,
  'gen_ai.usage.input_tokens': 1000,
  'gen_ai.usage.output_tokens': 500,
  'gen_ai.request.model': 'claude-sonnet-4',
  'gen_ai.system': 'anthropic',
});
```

Uses `@opentelemetry/api` as an optional peer dependency for OTel attribute conventions. Scope attributes or a custom scope extractor must originate from trusted instrumentation; do not ingest caller-supplied telemetry as identity. Invalid scopes, costs, token counts, timestamps, and other malformed values are discarded rather than recorded.

### `@reaatech/agent-budget-llm-router-plugin`

Integrates with the `llm-router` package as a pluggable routing strategy.

```typescript
import { BudgetAwareStrategy } from '@reaatech/agent-budget-llm-router-plugin';

const strategy = new BudgetAwareStrategy({
  controller: budgetController,
  defaultScopeType: BudgetScope.User,
});

const result = strategy.select({
  scopeKey: 'user-123',
  models: [
    { id: 'claude-opus-4-1', estimatedCost: 0.1 },
    { id: 'claude-sonnet-4', estimatedCost: 0.03 },
  ],
});
```

**How it works:**

1. Before routing, queries the budget controller for remaining budget
2. Filters available models to those whose estimated cost fits within remaining budget
3. Blocks routing if no models fit
4. Passes the filtered model list to the next strategy in the priority chain

Invalid scopes or model estimates, missing budgets, controller failures, and an empty affordable model set all produce a blocked routing result. The host application must supply a trusted scope key; a caller-selected header is not a trusted source.

**Integration with fallback chains:**

Automatic downgrade and fallback-chain truncation are planned integration work; the current strategy filters the supplied model list.

### `@reaatech/agent-budget-cli`

Command-line interface for budget management and diagnostics.

```bash
# Check remaining budget
agent-budget check --scope user:user-123

# List all active budgets
agent-budget list

# Generate spend report
agent-budget report --scope user:user-123 --period 24h --format json

# Set a budget
agent-budget set --scope user:user-456 --limit 5.00 --soft-cap 0.80 --hard-cap 1.00

# Reset a budget
agent-budget reset --scope user:user-123

# Validate config
agent-budget validate-config --config agent-budget.yaml

# Simulate a request
agent-budget simulate --scope user:user-123 --model claude-opus-4-1 --input-tokens 5000 --output-tokens 2000
```

## Data Flow

### Request Flow

1. **Authenticate and resolve scope.** The host application derives task, user, session, or organization identity from trusted server-side context. Request scope headers are never authoritative. Invalid or unresolved identity is rejected.
2. **Validate and estimate.** Validate the model, tools, scope, identifiers, and finite non-negative estimate. Estimate provider cost from expected token usage when possible. An unknown estimate is represented as zero, so it cannot by itself prove that a request fits.
3. **Resolve policy.** Select the exact scope budget or an applicable wildcard. If none exists, deny by default. An explicit operator option is required to permit unbudgeted work.
4. **Evaluate admission.** Project settled lifetime spend + unexpired reservations + the incoming estimate. Apply warning, downgrade, tool-filtering, or hard-stop policy. Invalid or non-finite store totals and backend failures prevent an allow decision.
5. **Reserve capacity for in-flight work.** For reservation-based admission, an allowed estimate creates a hold with a bounded TTL. Active holds constrain competing requests. Abandoned holds expire; canceled work releases them. Reservation API details remain intentionally high-level while that work evolves.
6. **Execute the provider call.** Use any downgraded model and filtered tools returned by enforcement. A rejected request does not reach the provider.
7. **Record actual usage.** Settle the reservation with finite, validated actual cost and token usage, or record unreserved actual spend directly. Settlement is idempotent by request identity and removes the active hold. If the hold expired before completion, the controller still records the actual spend so late completions cannot hide cost.
8. **Update enforcement state.** Refresh settled totals and remaining budget, transition scope state, and emit threshold, hard-stop, and state-change events. Detail eviction never reduces lifetime totals; only an explicit reset does.

### OTel Integration Flow

```
LLM App → OTel SDK → Span Exporter
                        │
                        ▼
              @otel-cost-exporter/core
                        │
                        ▼
         [Cost calculated from GenAI span]
                        │
                        ▼
        agent-budget-controller/otel-bridge
                        │
                        ▼
              SpendTracker.record()
                        │
                        ▼
              BudgetController.check thresholds
                        │
                        ▼
              Emit events / enforce actions
```

### LLM Router Integration Flow

```
Agent Request
      │
      ▼
llm-router (entry point)
      │
      ▼
budget-aware strategy (priority 1)
      │
      ├─ Query BudgetController
      │
      ├─ Filter models by budget
      │
      ├─ Block invalid/unbudgeted requests
      │
      └─ Pass filtered models to next strategy
              │
              ▼
      cost-optimized strategy (priority 5)
              │
              ▼
      Selected model
              │
              ▼
      Execute with fallback chain
              │
              ▼
      Record cost back to BudgetController
```

## Configuration

### Budget Definition (JSON)

```json
{
  "scopeType": "user",
  "scopeKey": "*",
  "limit": 10.0,
  "policy": {
    "softCap": 0.8,
    "hardCap": 1.0,
    "autoDowngrade": [
      { "from": ["claude-opus-4-1"], "to": "claude-sonnet-4" },
      { "from": ["claude-sonnet-4"], "to": "claude-haiku-3-5" }
    ],
    "disableTools": ["web-search", "code-exec"]
  }
}
```

Configuration is done programmatically via `controller.defineBudget()` or via JSON piped to the CLI. YAML configuration file support and cron-based automatic budget resets are planned for a future release.

### Scope Resolution

Scopes are resolved by application-owned trusted resolvers. A resolver should map an authenticated principal or server-created execution context to the appropriate task, user, session, or organization scope. It must not copy a scope type or key directly from request headers, query parameters, or other caller-controlled fields.

The middleware requires this resolver and validates its result. Resolution failure, an absent result, or an invalid scope is rejected before admission. The LLM Router host must likewise supply trusted scope identity, and OpenTelemetry scope attributes are accepted only from trusted instrumentation. These controls prevent a caller from selecting a different tenant's budget or escaping enforcement by changing its claimed scope.

## Deployment Modes

### In-Process (Single Node.js Process)

The default `SpendStore` is synchronous and process-local, with no network overhead or database dependency. It retains bounded details for historical queries while keeping independent lifetime totals. Restarting the process loses totals, details, reservations, and identity history.

### Multi-Process / Containerized

Use `RedisSpendStore` or `PostgresSpendStore` when workers must share spend and reservation accounting. These stores implement asynchronous controller paths and atomic backend mutations:

- Redis uses Lua scripts, backend time, and expiring active-reservation keys.
- PostgreSQL lazily creates its schema, then uses transactions, unique constraints, row locks, and `now()` expiry checks.
- Both maintain settled scope totals independently of active holds and retain request identity records for idempotent settlement and replay protection.

Provision backend persistence and high availability according to the required recovery objectives. Secure database URLs and credentials as secrets, restrict network access, and encrypt traffic. Each application instance must still load the same budget definitions; the durable stores do not distribute policy configuration. Treat connection, timeout, and query failures as enforcement failures and deny affected provider calls.

## Observability

The `BudgetController` emits typed events for all state transitions and threshold breaches:

```typescript
controller.on('state-change', (event) => {
  // { scopeType, scopeKey, from, to, reason, timestamp }
});
controller.on('threshold-breach', (event) => {
  // { scopeType, scopeKey, threshold, spent, limit, action, timestamp }
});
controller.on('hard-stop', (event) => {
  // { scopeType, scopeKey, spent, limit, timestamp }
});
controller.on('budget-reset', (event) => {
  // { scopeType, scopeKey, timestamp }
});
```

OpenTelemetry metrics emission and structured logging (pino) are planned for a future release.

## Security

1. **Fail-closed policy resolution** — no exact or wildcard budget means denial unless the operator explicitly enables unbudgeted work.
2. **Trusted scope identity** — derive scope from authenticated server-side context; never trust request scope headers or untrusted telemetry identity.
3. **Validated state transitions** — reject malformed identifiers, invalid dates, negative values, fractional token counts, `NaN`, and infinities before accounting mutations. Check computed totals for overflow and backend-returned values before admission.
4. **Tenant separation** — key accounting by validated scope type and key, and require settlement to match the reservation's request and scope. Application authorization must still prevent one tenant from administering or reading another tenant's budgets.
5. **Replay-resistant reservations** — unique request/reservation identities, TTL expiry, and idempotent settlement prevent duplicate settlement and abandoned holds.
6. **Protected operational data** — budget policies, scope identifiers, usage details, and model metadata can be sensitive. Restrict access to configured Redis/PostgreSQL systems and keep credentials in a secrets manager or environment variables.
7. **Explicit telemetry boundaries** — data stays in-process or goes only to operator-configured storage and OpenTelemetry integrations.

## Failure Modes

| Failure                            | Behavior and recovery                                                                                                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Detail capacity reached            | Evict the oldest retained detail; preserve lifetime settled totals. Historical rate/range/model/spike queries lose access to the evicted detail.                                                 |
| Reservation abandoned              | TTL expiry releases its estimated capacity. A later completion is still recorded as actual spend by the controller.                                                                              |
| Duplicate or mismatched settlement | Preserve idempotent retries for the same settled request; reject request, reservation, or scope mismatches without adding spend again.                                                           |
| Budget controller restart          | Reinitialize budget definitions. Redis/PostgreSQL retain accounting according to backend configuration; process-local state and in-memory accounting are lost.                                   |
| Redis/PostgreSQL unavailable       | Propagate the asynchronous store error and deny the provider call at the integration boundary until enforcement is available.                                                                    |
| Price missing or invalid           | Reject the lookup/estimate with a validation or not-found error; do not invent a fallback price. A valid unexpired cached lookup can be used until its TTL expires.                              |
| Scoped reset                       | Clear the target's settled spend, reservations, and enforcement state; also clear its in-memory detail history. Preserve its definition, other scopes, and request/reservation identity records. |
| Store-wide reset                   | Clear all spend and active reservations, plus all in-memory detail history, while retaining request/reservation identity records. Use as an explicit administrative operation.                   |

## Verification and Release Architecture

The project requires Node.js 22.18.0 or newer and currently uses pnpm 12.29.0. CI builds and typechecks the workspace, runs Biome lint/format checks, and tests Node.js 22.18.0, 24, and 26. Redis 8 and PostgreSQL 15 services exercise the durable stores in both test and coverage jobs. Every package enforces 90% statement coverage through Vitest.

Security and supply-chain gates include a low-severity pnpm audit threshold, Trivy filesystem scanning for all severities, CodeQL for JavaScript/TypeScript and GitHub Actions, frozen-lockfile installs, and Changesets validation. The aggregate CI job requires every gate to succeed.

Releases use Changesets rather than manual package-version edits. The release workflow invokes the full CI workflow before creating a version pull request or publishing changed public packages. Publication builds all packages on GitHub-hosted Actions; pnpm authenticates to npm with native OIDC and emits provenance attestations without a long-lived registry token.

Trusted publishing is configured per package for repository `reaatech/agent-budget-controller`, workflow `release.yml`, and a blank GitHub environment. Maintainers grant direct publish permission with `npm trust github <package> --repo reaatech/agent-budget-controller --file release.yml --allow-publish`, omitting `--env`. See `RELEASING.md` for the operational procedure.

## Integration Examples

### Standalone (no otel-cost-exporter, no llm-router)

```typescript
import { BudgetController } from '@reaatech/agent-budget-engine';
import { SpendStore } from '@reaatech/agent-budget-spend-tracker';
import { BudgetInterceptor } from '@reaatech/agent-budget-middleware';
import { BudgetScope } from '@reaatech/agent-budget-types';

const spendTracker = new SpendStore({ maxEntries: 500000 });
const controller = new BudgetController({ spendTracker });

controller.defineBudget({
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  limit: 10.00,
  policy: { softCap: 0.80, hardCap: 1.00, autoDowngrade: [...] },
});

const interceptor = new BudgetInterceptor({ controller });

const ctx = interceptor.beforeStep({
  scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
  modelId: 'claude-opus-4-1',
  tools,
});
const response = await callLLM(ctx.modelId, ctx.tools);
interceptor.afterStep({
  ...ctx,
  actualCost: response.cost,
  inputTokens: response.inputTokens,
  outputTokens: response.outputTokens,
  requestId: 'req-abc123',
});
```

### With otel-cost-exporter

```typescript
import { SpanListener } from '@reaatech/agent-budget-otel-bridge';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { CostSpanProcessor } from '@otel-cost-exporter/core';

const listener = new SpanListener({ controller });

// In your CostSpanProcessor or span exporter callback:
// listener.onSpanEnd(spanAttributes, { requestId: span.spanContext().spanId });
```

### With llm-router

```yaml
# llm-router.config.yaml
strategies:
  - name: budget-aware
    priority: 1
    config:
      default_scope_type: "user"
```

```typescript
import { BudgetAwareStrategy } from '@reaatech/agent-budget-llm-router-plugin';

const strategy = new BudgetAwareStrategy({ controller, defaultScopeType: 'user' });
// Register strategy in your llm-router at priority 1
```
