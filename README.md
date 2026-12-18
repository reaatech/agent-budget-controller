# Agent Budget Controller

**Real-time LLM cost enforcement for agent systems.** Define per-task, per-user, per-session, or per-organization spend budgets. The controller intercepts every request, tracks spend in real time, and — as thresholds are reached — warns, downgrades models, disables expensive tools, or halts execution before costs spiral.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js >= 22.18](https://img.shields.io/badge/node-%3E%3D22.18-brightgreen.svg)](https://nodejs.org/)
[![pnpm 12.29](https://img.shields.io/badge/pnpm-12.29-orange.svg)](https://pnpm.io/)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-blue.svg)](https://www.typescriptlang.org/)
[![ESM + CJS](https://img.shields.io/badge/ESM%2BCJS-ff69b4.svg)]()

---

## Table of Contents

- [Why Agent Budget Controller?](#why-agent-budget-controller)
- [Features](#features)
- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [Core Concepts](#core-concepts)
  - [Scopes & Wildcards](#scopes--wildcards)
  - [Admission & Reservations](#admission--reservations)
  - [Policies & Enforcement Actions](#policies--enforcement-actions)
  - [State Machine](#state-machine)
- [Packages](#packages)
- [Integration Options](#integration-options)
  - [Standalone (SDK Wrapper)](#standalone-sdk-wrapper)
  - [With LLM Router](#with-llm-router)
  - [With OpenTelemetry](#with-opentelemetry)
- [CLI](#cli)
- [Events & Observability](#events--observability)
- [Deployment Modes](#deployment-modes)
- [Performance](#performance)
- [Documentation](#documentation)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [CI & Releases](#ci--releases)
- [Security](#security)
- [License](#license)

---

## Why Agent Budget Controller?

Autonomous agents can loop — retrying, searching, calling expensive models — and each step costs money. Without a budgeting layer, a single runaway agent can exhaust your LLM spend in minutes.

The **Agent Budget Controller** provides:

- **Pre-request gate:** Every LLM call is checked against a budget before it executes.
- **Real-time tracking:** Settled spend and active reservations are accounted for per scope.
- **Graceful degradation:** Warn first, downgrade models second, disable tools third — only hard-stop as a last resort.
- **Provider agnostic:** Works with Anthropic, OpenAI, Google, AWS Bedrock, and any provider you add to the pricing table.

---

## Features

- **Multi-scope budgets** — define budgets per task, user, session, or organization
- **Fail-closed admission** — requests without an exact or wildcard budget are denied by default
- **Trusted scope resolution** — derive scopes from authenticated application context, never request-supplied scope headers
- **Configurable enforcement** — soft cap warnings, model auto-downgrade, tool filtering, hard cap blocking
- **In-flight reservations** — include estimated spend in admission, then settle or release the hold; bounded TTLs reclaim abandoned reservations
- **Durable spend tracking** — choose an in-memory store or shared Redis/PostgreSQL backends with atomic accounting operations
- **Reliable lifetime totals** — bounded detail eviction does not reduce per-scope settled totals
- **Validated inputs** — reject invalid identifiers, dates, negative values, non-integer token counts, `NaN`, and infinities before mutation
- **Built-in pricing tables** — Anthropic, OpenAI, Google, and AWS Bedrock with programmatic table overrides and TTL-cached lookups
- **Event-driven observability** — emit events on state changes, threshold breaches, and hard stops
- **SDK wrapper** — `BudgetInterceptor` for wrapping non-HTTP agent loops
- **LLM Router plugin** — fail-closed, budget-aware routing with model filtering
- **OpenTelemetry bridge** — validate trusted GenAI telemetry and record costs automatically
- **CLI tool** — check budgets, generate reports, validate configs from the command line
- **Dual ESM/CJS** — published as both ES modules and CommonJS for maximum compatibility

---

## Prerequisites

| Requirement | Version           |
| ----------- | ----------------- |
| Node.js     | 22.18.0 or newer  |
| pnpm        | 12.29.0 (current) |

The project publishes dual ESM/CJS. Both `import` and `require()` are supported.

---

## Installation

The project is organized as a pnpm monorepo. Install individual packages as needed:

```bash
# Core packages (most users need these three)
pnpm add @reaatech/agent-budget-engine
pnpm add @reaatech/agent-budget-spend-tracker
pnpm add @reaatech/agent-budget-types

# Optional packages
pnpm add @reaatech/agent-budget-pricing          # Built-in pricing tables
pnpm add @reaatech/agent-budget-middleware       # SDK interceptor & HTTP utils
pnpm add @reaatech/agent-budget-otel-bridge      # OpenTelemetry integration
pnpm add @reaatech/agent-budget-llm-router-plugin # LLM Router strategy
pnpm add @reaatech/agent-budget-cli              # Command-line interface
```

---

## Quick Start

```typescript
import { BudgetController } from '@reaatech/agent-budget-engine';
import { SpendStore } from '@reaatech/agent-budget-spend-tracker';
import { BudgetScope, BudgetExceededError } from '@reaatech/agent-budget-types';

// 1. Create the spend tracker and controller
const spendTracker = new SpendStore({ maxEntries: 500_000 });
const controller = new BudgetController({ spendTracker });

// 2. Define a per-user budget
controller.defineBudget({
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  limit: 10.0,
  policy: {
    softCap: 0.8,
    hardCap: 1.0,
    autoDowngrade: [{ from: ['claude-opus-4-1'], to: 'claude-sonnet-4' }],
    disableTools: ['web-search', 'code-exec'],
  },
});

// 3. Listen for enforcement events (optional but recommended)
controller.on('threshold-breach', (event) => {
  console.warn(`Budget ${event.scopeKey} at ${(event.threshold * 100).toFixed(0)}%`);
});
controller.on('hard-stop', (event) => {
  console.error(`Budget ${event.scopeKey} exhausted: $${event.spent.toFixed(2)}`);
});

// 4. Check budget before each agent step
const result = controller.check({
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  estimatedCost: 0.05,
  modelId: 'claude-opus-4-1',
  tools: ['web-search', 'file-read'],
});

if (!result.allowed) {
  throw new BudgetExceededError(
    result.reason ?? 'Budget exceeded',
    { scopeType: BudgetScope.User, scopeKey: 'user-123' },
    result.limit - result.remaining,
    result.limit,
    result.remaining,
    result.action,
  );
}

// Apply downgrade and tool filtering
const modelId = result.suggestedModel ?? 'claude-opus-4-1';
const tools =
  result.disabledTools.length > 0
    ? ['web-search', 'file-read'].filter((t) => !result.disabledTools.includes(t))
    : ['web-search', 'file-read'];

// 5. Record actual spend after the LLM call
controller.record({
  requestId: 'req-abc123',
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  cost: 0.042,
  inputTokens: 2500,
  outputTokens: 800,
  modelId,
  provider: 'anthropic',
  timestamp: new Date(),
});
```

---

## Core Concepts

### Scopes & Wildcards

Budgets are isolated by scope — a combination of a dimension type and a unique key:

| Scope     | Description                  | Example Key    |
| --------- | ---------------------------- | -------------- |
| `task`    | Budget per individual task   | `"task-456"`   |
| `user`    | Budget per end-user          | `"user-123"`   |
| `session` | Budget per conversation      | `"sess-abc"`   |
| `org`     | Budget per organization/team | `"team-alpha"` |

Use `scopeKey: '*'` to define a catch-all wildcard budget. Exact matches take priority over wildcards:

```typescript
// Catch-all: all users capped at $10
controller.defineBudget({
  scopeType: BudgetScope.User,
  scopeKey: '*',
  limit: 10.0,
  policy: { softCap: 0.8, hardCap: 1.0, autoDowngrade: [], disableTools: [] },
});

// Override: VIP users get $100
controller.defineBudget({
  scopeType: BudgetScope.User,
  scopeKey: 'vip-user-001',
  limit: 100.0,
  policy: { softCap: 0.8, hardCap: 1.0, autoDowngrade: [], disableTools: [] },
});
```

A scope without an exact or applicable wildcard budget is rejected by default. Allowing unbudgeted work requires an explicit controller option and should be a deliberate operator decision.

Scope identity must come from trusted application state, such as an authenticated user or server-created task. HTTP integrations require a scope resolver; do not let callers choose their budget by sending scope headers.

### Admission & Reservations

A budget check considers settled lifetime spend, active reserved spend, and the estimated cost of the incoming request. For concurrent or long-running work, use the controller's reservation flow so approved estimates hold capacity before the provider call. Reservations have a bounded TTL (60 seconds by default, configurable up to five minutes); expiration releases capacity held by abandoned work.

Settle a reservation with actual usage after the call, or release it when the work is canceled. Actual spend is still recorded if completion arrives after its reservation expires. Reservation and request identifiers cannot be reused, including after release, expiry, settlement, or reset. The synchronous in-memory store and asynchronous durable stores use different controller paths; see `ARCHITECTURE.md` for the high-level lifecycle while the reservation API evolves.

Budget definitions, spend accounting, pricing cost calculations, middleware, and telemetry validate their inputs. Costs and estimates must be finite and non-negative, token counts must be non-negative integers, and dates and identifiers must be valid. Invalid accounting values are rejected before mutation.

### Policies & Enforcement Actions

Each budget has a policy that defines how enforcement behaves:

| Policy field    | Type              | Description                                     |
| --------------- | ----------------- | ----------------------------------------------- |
| `softCap`       | `number` (0–1)    | Ratio at which warnings and downgrades begin    |
| `hardCap`       | `number` (0–1)    | Ratio at which requests are rejected            |
| `autoDowngrade` | `DowngradeRule[]` | Model swap chains (e.g., Opus → Sonnet → Haiku) |
| `disableTools`  | `string[]`        | Tool names to remove when soft cap is reached   |

When a budget check runs, one of these actions is returned:

| Action          | Effect                                   |
| --------------- | ---------------------------------------- |
| `allow`         | Request proceeds normally                |
| `warn`          | Request proceeds, warning event emitted  |
| `degrade`       | Model swapped to a cheaper alternative   |
| `disable-tools` | Expensive tools removed from the request |
| `hard-stop`     | Request rejected entirely                |

### State Machine

Each scope transitions through states automatically as spend accumulates:

```
 active ──(soft cap reached)──▶ warned ──(downgrade triggered)──▶ degraded ──(hard cap reached)──▶ stopped
    ▲                                                                              │
    └───────────────────────────(budget reset)──────────────────────────────────────┘
```

Reset a budget back to `active` manually via `controller.reset(BudgetScope.User, 'user-123')`. A scoped reset clears that scope's settled spend and active reservations, then resets its enforcement state; it leaves the budget definition and other scopes intact. The in-memory store also removes the scope's retained detail history. Durable stores support an operator-level store-wide reset and intentionally retain request/reservation identity records, so retries after a reset need fresh identifiers. Automatic scheduled resets are not currently implemented.

---

## Packages

| Package                                    | Description                                                                | Dependencies                            |
| ------------------------------------------ | -------------------------------------------------------------------------- | --------------------------------------- |
| `@reaatech/agent-budget-types`             | Domain types, structured errors, and Zod schemas                           | `zod`                                   |
| `@reaatech/agent-budget-pricing`           | Pricing tables, model normalization, TTL cache, and programmatic overrides | `types`                                 |
| `@reaatech/agent-budget-spend-tracker`     | In-memory accounting plus durable Redis/PostgreSQL stores and reservations | `types`; optional `ioredis`, `pg` peers |
| `@reaatech/agent-budget-engine`            | Fail-closed enforcement, reservations, state machine, and events           | `types`, `spend-tracker`                |
| `@reaatech/agent-budget-middleware`        | `BudgetInterceptor` SDK wrapper and trusted-scope HTTP utilities           | `types`, `engine`                       |
| `@reaatech/agent-budget-otel-bridge`       | Validated OpenTelemetry GenAI span → spend recording bridge                | `types`, `engine`                       |
| `@reaatech/agent-budget-llm-router-plugin` | Fail-closed, budget-aware routing strategy for LLM Router                  | `types`, `engine`                       |
| `@reaatech/agent-budget-cli`               | CLI for check, list, report, set, reset, validate, and simulate            | `types`, `engine`                       |

---

## Integration Options

### Standalone (SDK Wrapper)

Wrap your agent loop with `BudgetInterceptor` for a minimal integration with zero HTTP overhead:

```typescript
import { BudgetInterceptor } from '@reaatech/agent-budget-middleware';
import { BudgetScope } from '@reaatech/agent-budget-types';

const interceptor = new BudgetInterceptor({ controller });

// Before each step
const ctx = interceptor.beforeStep({
  scope: { scopeType: BudgetScope.User, scopeKey: 'user-123' },
  modelId: 'claude-opus-4-1',
  tools: ['web-search', 'file-read'],
});

if (!ctx.allowed) {
  // Budget exhausted — skip or abort the loop
  return;
}

// Use ctx.modelId (may be downgraded) and ctx.tools (may be filtered)
const response = await callLLM(ctx.modelId, ctx.tools);

// After each step
interceptor.afterStep({
  ...ctx,
  actualCost: response.cost,
  inputTokens: response.usage.input_tokens,
  outputTokens: response.usage.output_tokens,
  requestId: response.id,
});
```

### With LLM Router

Register the budget-aware strategy at priority 1 to filter models before routing:

```typescript
import { BudgetAwareStrategy } from '@reaatech/agent-budget-llm-router-plugin';
import { BudgetScope } from '@reaatech/agent-budget-types';

const strategy = new BudgetAwareStrategy({
  controller,
  defaultScopeType: BudgetScope.User,
});

// In your LLM Router config, register this strategy at priority 1.
// It will:
//   1. Check remaining budget for the trusted scope
//   2. Block when the scope is invalid, unbudgeted, or cannot be checked
//   3. Filter out models whose estimated cost exceeds the remaining budget
//   4. Pass the surviving models to lower-priority strategies
```

### With OpenTelemetry

If you already have OpenTelemetry GenAI instrumentation, bridge span attributes into the budget system:

```typescript
import { SpanListener } from '@reaatech/agent-budget-otel-bridge';

const listener = new SpanListener({ controller });

// When a GenAI span ends, pass its attributes:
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

> Requires `@opentelemetry/api` as an optional peer dependency.

---

## CLI

```bash
# Define a budget
agent-budget set --scope user:user-123 --limit 10.00 --soft-cap 0.80

# Check remaining budget for a scope
agent-budget check user:user-123 --estimated-cost 0.05

# List all active budgets (table or JSON)
agent-budget list --format table < budgets.json

# Generate a spend report
agent-budget report --scope user:user-123 --period 24h --format json

# Reset a budget back to active
agent-budget reset user:user-123

# Validate a JSON config
agent-budget validate-config < config.json

# Simulate whether an estimated request fits the budget
agent-budget simulate --scope user:user-123 --model claude-opus-4-1 --input-tokens 1000
```

---

## Events & Observability

`BudgetController` provides typed event subscriptions for state transitions:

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

Listener errors are isolated — one failing listener does not block others.

---

## Deployment Modes

### In-Process (Single Node.js Process)

The default `SpendStore` keeps settled totals, a bounded set of spend details, and active reservations in one process. It has no database dependency and suits single-instance deployments. Detail eviction removes old entries from rate, range, model, and anomaly queries without reducing lifetime per-scope totals. Process restart or replacement loses this state.

### Multi-Process / Containerized

`RedisSpendStore` and `PostgresSpendStore` provide shared asynchronous accounting for multiple workers or containers. Redis uses Lua scripts and expiring reservation keys; PostgreSQL uses transactions, unique constraints, row locks, and database-time expiry checks. Their record, reservation, release, settlement, and reset operations are atomic across store instances, and settled request handling is idempotent.

Install the corresponding optional peer (`ioredis` or `pg`) and configure the backend's persistence, authentication, encryption in transit, and network restrictions. Redis durability depends on its deployment configuration. Budget definitions and controller state remain application-managed and must be initialized consistently in each process; durable stores share accounting state, not policy configuration.

---

## Performance

The in-memory store provides O(1) settled-total lookups. Reserved-spend calculation depends on the number of active reservations, and detail queries depend on retained history. The default detail capacity is 500,000 entries; this bounds history rather than lifetime spend totals.

Redis and PostgreSQL checks add network and backend latency. Benchmark the selected backend, reservation volume, and retention settings under the expected workload instead of relying on a universal latency target.

---

## Documentation

| Document          | Description                                          |
| ----------------- | ---------------------------------------------------- |
| [ARCHITECTURE.md] | System design, data flow, state machines             |
| [DEV_PLAN.md]     | Development roadmap and phase breakdown              |
| [AGENTS.md]       | AI agent skill definitions for automated development |
| [CONTRIBUTING.md] | Setup, coding standards, and PR guidelines           |
| [RELEASING.md]    | Changesets and automated npm release procedures      |
| [SECURITY.md]     | Vulnerability reporting and security considerations  |

[ARCHITECTURE.md]: ARCHITECTURE.md
[DEV_PLAN.md]: DEV_PLAN.md
[AGENTS.md]: AGENTS.md
[CONTRIBUTING.md]: CONTRIBUTING.md
[RELEASING.md]: RELEASING.md
[SECURITY.md]: SECURITY.md

---

## Roadmap

- [ ] Express/Fastify middleware with response header injection (`X-Budget-*`)
- [ ] OTLP metric receiver (HTTP/gRPC) for the OTel bridge
- [ ] Auto-downgrade integration with LLM Router fallback chains
- [ ] Cron-based automatic budget resets (daily/weekly/monthly)
- [ ] Contract tests for otel-cost-exporter and llm-router integrations
- [ ] API reference documentation (TSDoc)
- [ ] npm publication

---

## Contributing

Contributions are welcome. See [CONTRIBUTING.md] for setup instructions, coding standards, and the pull request process.

Before submitting a PR, ensure:

```bash
pnpm build       # TypeScript compilation (dual ESM + CJS)
pnpm test          # All tests pass
pnpm test:coverage # 90% statement coverage threshold per package
pnpm lint          # Biome lint and formatting checks pass
pnpm typecheck   # Strict type checking
pnpm format      # Biome formatting
```

---

## CI & Releases

CI uses Node.js 22.18.0 and pnpm 12.29.0 for build, typecheck, lint, coverage, audit, and release verification. Tests run on Node.js 22.18.0, 24, and 26 with live Redis 8 and PostgreSQL 15 services. Coverage enforces 90% statements in every package and uploads the reports.

Required checks also include `pnpm audit --audit-level low`, Trivy filesystem scanning across all severities, CodeQL for JavaScript/TypeScript and GitHub Actions, and Changesets status validation. The aggregate `All checks passed` job fails when any required job is unsuccessful.

User-facing package changes include a Changeset. The release workflow reruns the complete CI workflow before Changesets creates a release pull request or publishes changed public packages. Publication runs on GitHub-hosted Actions, where pnpm uses native OIDC trusted publishing and emits npm provenance attestations without a long-lived registry token.

Each package's npm trusted publisher must name repository `reaatech/agent-budget-controller`, workflow `release.yml`, and a blank GitHub environment. A maintainer grants direct publish permission per package with `npm trust github <package> --repo reaatech/agent-budget-controller --file release.yml --allow-publish`, omitting `--env` to keep the environment blank. See [RELEASING.md] for setup and the release process.

---

## Security

Report vulnerabilities via [GitHub Security Advisories](https://github.com/reaatech/agent-budget-controller/security/advisories). Do not use the public issue tracker. See [SECURITY.md] for the full policy.

Missing budgets fail closed by default. Scope resolvers must derive identity from authenticated server-side context; request scope headers and untrusted telemetry attributes are not authority. Validation rejects malformed, negative, non-finite, and otherwise invalid accounting inputs before mutation.

Spend data remains in the process or in the Redis/PostgreSQL backend explicitly configured by the operator. Treat budget policies, scope identifiers, usage records, and model metadata as sensitive operational data. Protect durable backends with appropriate authentication, authorization, encryption, network restrictions, backups, and persistence settings. OpenTelemetry export occurs only through the integrations configured by the application.

---

## License

MIT — see [LICENSE](LICENSE).
