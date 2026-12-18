# @reaatech/agent-budget-engine

## 0.2.0

### Minor Changes

- [#121](https://github.com/reaatech/agent-budget-controller/pull/121) [`c93d9d9`](https://github.com/reaatech/agent-budget-controller/commit/c93d9d981ee226a695a9e44ca95c4c4674b96807) Thanks [@reaatech](https://github.com/reaatech)! - Strengthen budget enforcement with fail-closed policy defaults, trusted scope resolution, atomic reservations, and durable Redis/PostgreSQL spend-accounting options. Preserve lifetime totals during detail eviction, clear spend and reservations on reset, and validate public numeric, date, and scope inputs.

  Add cache-aware pricing validation, fail-closed model filtering, and safer OpenTelemetry spend recording. Update the supported Node.js and development toolchains, live integration coverage, security scanning, and release automation.

### Patch Changes

- [#36](https://github.com/reaatech/agent-budget-controller/pull/36) [`a5e545b`](https://github.com/reaatech/agent-budget-controller/commit/a5e545bc08b772159c1dd1ea6ceaef299886d5a5) Thanks [@reaatech](https://github.com/reaatech)! - Fix: CI failing on main: All Checks Passed, Security Audit

  Closes [#35](https://github.com/reaatech/agent-budget-controller/issues/35)
- Updated dependencies [[`a5e545b`](https://github.com/reaatech/agent-budget-controller/commit/a5e545bc08b772159c1dd1ea6ceaef299886d5a5), [`c93d9d9`](https://github.com/reaatech/agent-budget-controller/commit/c93d9d981ee226a695a9e44ca95c4c4674b96807)]:
  - @reaatech/agent-budget-spend-tracker@0.2.0
  - @reaatech/agent-budget-types@0.2.0

## 0.1.1

### Patch Changes

- [`1dc4bb4`](https://github.com/reaatech/agent-budget-controller/commit/1dc4bb4f51f5cb4c50818f781409c0050baa981c) Thanks [@reaatech](https://github.com/reaatech)! - - **@reaatech/agent-budget-engine** (patch): Fixes a TypeError in PolicyEvaluator (and BudgetController.suggestDowngrade) that crashed when a minimal policy omitted autoDowngrade or disableTools. Backwards-compatible null-guard addition with a regression test.
  - **@reaatech/agent-budget-pricing** (patch): Adds optional cache read/write token pricing to PriceEntry and a new options parameter on PricingEngine.computeCost, plus provider table updates. Additive, backwards-compatible feature for prompt-caching cost accuracy.
  - **@reaatech/agent-budget-types** (patch): Upgrades the runtime zod dependency from v3 to v4 and migrates schemas (z.nativeEnum → z.enum, z.record key type made explicit). Public schema names and shapes are preserved.
- Updated dependencies [[`1dc4bb4`](https://github.com/reaatech/agent-budget-controller/commit/1dc4bb4f51f5cb4c50818f781409c0050baa981c)]:
  - @reaatech/agent-budget-types@0.1.1
  - @reaatech/agent-budget-spend-tracker@0.1.1
