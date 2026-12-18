# Agent Development Guide: agent-budget-controller

## Overview

This guide defines the workflows and project conventions for developing `agent-budget-controller`, a real-time LLM cost enforcement library for agent systems.

- **Repository:** `github.com/reaatech/agent-budget-controller`
- **GitHub User:** `reaatech`

## Toolchain

- Node.js 22.18.0 or newer; `.nvmrc` selects 22.18.0.
- pnpm 12.29.0 or newer; the root `packageManager` field and CI use 12.29.0.
- Strict TypeScript with ES2022 and NodeNext settings.
- Biome 2.6.11 for linting, formatting, and import organization.
- Vitest 5.1.2 for tests and V8 coverage.
- Changesets for package versioning, changelogs, and releases.

Install dependencies with `pnpm install`. CI installs with `pnpm install --frozen-lockfile`; update `pnpm-lock.yaml` when intentionally changing dependencies.

## Repository Map

The pnpm workspace includes publishable packages under `packages/` and examples under `examples/`.

| Package                                    | Responsibility                                                       |
| ------------------------------------------ | -------------------------------------------------------------------- |
| `@reaatech/agent-budget-types`             | Domain types, structured errors, and Zod validation                  |
| `@reaatech/agent-budget-pricing`           | Provider pricing tables, model normalization, and TTL-cached lookups |
| `@reaatech/agent-budget-spend-tracker`     | In-memory, Redis, and PostgreSQL spend accounting and reservations   |
| `@reaatech/agent-budget-engine`            | Budget admission, policy enforcement, state transitions, and events  |
| `@reaatech/agent-budget-middleware`        | SDK interception and HTTP integration with trusted scope resolvers   |
| `@reaatech/agent-budget-otel-bridge`       | Validated OpenTelemetry GenAI span ingestion                         |
| `@reaatech/agent-budget-llm-router-plugin` | Fail-closed, budget-aware model filtering                            |
| `@reaatech/agent-budget-cli`               | Budget management, reporting, simulation, and validation commands    |

Specialized development notes remain in `skills/`:

- `project-setup` — workspace, TypeScript, and package setup
- `types-development` — domain types and runtime schemas
- `pricing-engine` — pricing tables and lookup behavior
- `spend-tracker` — spend totals, detail queries, reservations, and durable stores
- `budget-engine` — policy evaluation and enforcement
- `middleware` — SDK and HTTP integration
- `otel-bridge` — OpenTelemetry cost ingestion
- `llm-router-plugin` — LLM Router integration
- `cli` — command-line behavior
- `testing-qa` — unit, integration, contract, and live backend tests
- `documentation` — user and architecture documentation
- `ci-cd` — required CI checks and security scanning
- `release-management` — Changesets and automated npm publication

Update the relevant skill notes when changing the behavior or workflow they describe.

## Security and Accounting Invariants

Preserve these behaviors when changing public APIs or integrations:

1. **Fail closed for missing budgets.** Requests without an exact or wildcard budget are denied by default. Any unbudgeted access must be an explicit, documented operator choice.
2. **Resolve scopes from trusted identity.** Applications must derive task, user, session, or organization scope from authenticated server-side context. Never treat request-supplied scope headers as authoritative. HTTP integration requires a trusted scope resolver; telemetry ingestion is also a trust boundary.
3. **Validate external values.** Budget limits, estimates, costs, token counts, thresholds, windows, capacities, identifiers, and dates must be validated before state changes. Costs and other numeric inputs must be finite and within their documented ranges; reject `NaN` and infinities.
4. **Account for in-flight work.** Admission considers settled spend, active reservations, and the incoming estimate. Reservations expire after a bounded TTL so abandoned work releases its hold. Settlement converts a hold into actual spend, while cancellation releases it. Keep reservation documentation high-level until its public API stabilizes.
5. **Separate totals from retained details.** In-memory detail eviction bounds query history without reducing lifetime per-scope totals. Rate, range, model, and anomaly queries can only use retained details.
6. **Use appropriate persistence.** The in-memory store serves one process. Redis and PostgreSQL stores provide shared, durable accounting options with atomic backend operations: Lua scripts for Redis and transactions, constraints, and row locks for PostgreSQL. Backend availability, persistence, authentication, encryption, and network access remain deployment responsibilities.
7. **Make resets explicit.** A scoped reset clears that scope's settled spend, active reservations, and controller enforcement state without deleting its budget definition; the in-memory store also clears retained scope details. Store-wide reset clears spend and active reservations for every scope. Request and reservation identity history is retained so identifiers cannot be reused after settlement, release, expiry, or reset.

## Development Workflow

1. Create a focused branch from an up-to-date `main`.
2. Read the relevant package documentation and skill notes.
3. Add or update tests for behavior changes, including failure and boundary cases.
4. Update affected public documentation and examples.
5. Add a Changeset for every user-facing package change.
6. Run the checks below and review the complete diff.

### Common Commands

```bash
pnpm build         # Build all workspace packages
pnpm typecheck     # Strict workspace typecheck
pnpm lint          # Biome lint and formatting checks
pnpm lint:fix      # Apply safe Biome fixes
pnpm format        # Format with Biome
pnpm test          # Run all Vitest suites
pnpm test:coverage # Run package coverage checks
pnpm changeset     # Record a user-facing package change
```

Biome uses two-space indentation, a 100-character line width, single quotes, semicolons, and trailing commas. Avoid `any` and non-null assertions; use `unknown` with type guards for untrusted input. Keep runtime Zod validation at external boundaries.

## Testing

Use Vitest tests named `*.test.ts`. Keep unit tests near each package and place integration, contract, and live backend tests in their established test directories.

Every package coverage configuration enforces a **90% statement coverage threshold**. Run `pnpm test:coverage` before submitting changes that affect package code.

CI runs tests on Node.js 22.18.0, 24, and 26. Test and coverage jobs start Redis 8 and PostgreSQL 15 and provide:

```bash
TEST_REDIS_URL=redis://127.0.0.1:6379
TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/agent_budget_test
```

Use disposable local instances when exercising live tests. Live tests isolate and clean up their own key or table prefixes. Mock external LLM APIs, but use real Redis and PostgreSQL services for durable-store integration coverage.

For changes affecting sibling integrations, coordinate contract tests and examples with local checkouts conventionally located at `../otel-cost-exporter` and `../llm-router`.

## CI and Release Conventions

CI requires all of the following to succeed:

- Build, strict typecheck, and Biome lint/format checks
- Tests on Node.js 22.18.0, 24, and 26
- Package coverage at the 90% statement threshold, with uploaded reports
- `pnpm audit --audit-level low`
- Trivy filesystem scanning for unknown, low, medium, high, and critical findings
- CodeQL analysis for JavaScript/TypeScript and GitHub Actions
- `pnpm changeset status --since=origin/main` (except generated `changeset-release/main` version PRs, where changesets are already consumed)

The aggregate `All checks passed` job fails if any required job does not succeed.

Use `pnpm changeset` to select affected packages and semantic-version bumps. Documentation-only, test-only, and repository-tooling changes usually do not need a Changeset unless they alter a published artifact. Do not manually edit package versions or generated changelogs.

The release workflow on `main` calls the complete CI workflow before running Changesets. It creates or updates the release pull request when changesets are pending and publishes changed public packages with `pnpm release` after version changes are merged. GitHub-hosted publication uses native pnpm OIDC and provenance attestations without npm token setup or verification. Configure each package for repository `reaatech/agent-budget-controller`, workflow `release.yml`, and a blank environment with `npm trust github <package> --repo reaatech/agent-budget-controller --file release.yml --allow-publish`, omitting `--env`. See `RELEASING.md` for maintainer procedures.

## Documentation and Security

Keep `README.md`, `ARCHITECTURE.md`, package READMEs, examples, and relevant skill notes aligned with implemented behavior. Document stable public behavior without speculating about unfinished APIs.

Never commit credentials, production connection strings, personal data, or real spend records. Protect Redis and PostgreSQL as sensitive data stores. Report suspected vulnerabilities privately through GitHub Security Advisories as described in `SECURITY.md`.
