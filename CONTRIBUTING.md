# Contributing to agent-budget-controller

Thank you for contributing. This guide covers local development, testing, and pull requests. Maintainers can find publishing instructions in [RELEASING.md](RELEASING.md).

## Code of conduct

Be respectful and inclusive, give constructive feedback, and keep discussions professional and on topic.

## Prerequisites

- Git
- Node.js 22.18.0 or newer (`.nvmrc` selects 22.18.0)
- pnpm 12.29.0 or newer

Install pnpm directly with your preferred installation method; Corepack is not required. The root `packageManager` field records the version used by CI.

## Setup and checks

```bash
git clone https://github.com/reaatech/agent-budget-controller.git
cd agent-budget-controller
pnpm install
```

Run the same root checks used by CI:

```bash
pnpm build
pnpm typecheck
pnpm lint
pnpm test
pnpm test:coverage
```

`pnpm lint` checks formatting as well as lint rules. Use `pnpm lint:fix` for safe fixes and `pnpm format` when formatting only. CI installs with `pnpm install --frozen-lockfile`, so include an updated `pnpm-lock.yaml` whenever you intentionally change dependencies.

### Live integration tests

CI starts Redis 8 and PostgreSQL 15 and passes these connection settings to test and coverage jobs:

```bash
export TEST_REDIS_URL=redis://127.0.0.1:6379
export TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/agent_budget_test
```

To exercise the live spend-tracker tests locally, start Redis 8 and PostgreSQL 15, create the `agent_budget_test` database, and set both variables before running `pnpm test` or `pnpm test:coverage`. Use disposable databases and credentials.

## Project structure

The pnpm workspace contains these publishable packages:

| Package                                    | Description                        |
| ------------------------------------------ | ---------------------------------- |
| `@reaatech/agent-budget-types`             | Domain types and Zod schemas       |
| `@reaatech/agent-budget-pricing`           | LLM pricing table management       |
| `@reaatech/agent-budget-spend-tracker`     | Real-time spend tracking           |
| `@reaatech/agent-budget-engine`            | Budget enforcement engine          |
| `@reaatech/agent-budget-middleware`        | Express/Fastify middleware and SDK |
| `@reaatech/agent-budget-otel-bridge`       | OpenTelemetry cost exporter bridge |
| `@reaatech/agent-budget-llm-router-plugin` | LLM Router integration plugin      |
| `@reaatech/agent-budget-cli`               | Command-line interface             |

Examples are under `examples/`. Root TypeScript settings are in `tsconfig.json` and `tsconfig.typecheck.json`; package build settings remain with each package.

## Development workflow

1. Create a feature branch from an up-to-date `main`.
2. Make focused changes and add or update tests for behavior changes.
3. Update documentation and examples affected by the change.
4. Add a changeset for each user-facing package change:

   ```bash
   pnpm changeset
   ```

   Choose the appropriate semantic-version bump and describe the impact for users. Documentation-only, test-only, and repository-tooling changes usually do not need a changeset unless they affect a published artifact.

5. Run the checks above and review `git diff` before submitting a pull request.

## Coding standards

- Use strict TypeScript and preserve runtime validation at external boundaries with Zod.
- Avoid `any`; prefer `unknown` with type guards when the input shape is unknown.
- Follow Biome's two-space indentation, single quotes, semicolons, and trailing-comma formatting.
- Write Vitest tests named `*.test.ts`. Keep unit tests focused and place integration and contract tests in their corresponding test directories.
- Update TSDoc and examples when exported behavior changes.
- Never commit credentials, production connection strings, personal data, or real spend records.

Report security vulnerabilities privately using [SECURITY.md](SECURITY.md), not in pull requests or public issues.

## Pull requests

Use a conventional-commit-style title where practical, such as `feat: add tool filtering middleware` or `fix: correct soft cap threshold calculation`. In the description, include:

- What changed and why.
- Any breaking behavior or migration steps.
- Links to related issues.
- The checks and scenarios used to verify the change.

Before requesting review, confirm that build, typecheck, lint, tests, and coverage pass and that any necessary changeset validates with:

```bash
pnpm changeset status --since=origin/main
```

The CI aggregate check also runs pnpm audit at low severity, a Trivy filesystem scan, CodeQL for JavaScript/TypeScript and Actions, and Node.js 22.18.0/24/26 tests.

## Sibling project integrations

Changes affecting `otel-cost-exporter` or `llm-router` should include relevant contract tests and coordinated updates to integration examples. Local checkouts conventionally live at `../otel-cost-exporter` and `../llm-router`.

## License

Contributions are licensed under the MIT License; see [LICENSE](LICENSE).
