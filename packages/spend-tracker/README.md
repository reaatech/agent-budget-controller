# @reaatech/agent-budget-spend-tracker

Real-time spend tracking with bounded entry details, durable per-scope lifetime totals, sliding-window queries, anomaly detection, and budget reservations.

## Installation

```bash
pnpm add @reaatech/agent-budget-spend-tracker
```

The synchronous `SpendStore` has no runtime database dependency. Install the optional peer for a durable backend:

```bash
pnpm add ioredis@6.2.0       # RedisSpendStore
pnpm add pg@8.23.1           # PostgresSpendStore
```

## Synchronous store

```typescript
import { SpendStore } from '@reaatech/agent-budget-spend-tracker';
import { BudgetScope } from '@reaatech/agent-budget-types';

const store = new SpendStore({ maxEntries: 100_000 });
store.record({
  requestId: 'req-abc123',
  scopeType: BudgetScope.User,
  scopeKey: 'user-42',
  cost: 0.045,
  inputTokens: 1500,
  outputTokens: 300,
  modelId: 'claude-sonnet-4',
  provider: 'anthropic',
  timestamp: new Date(),
});

store.getSpend(BudgetScope.User, 'user-42'); // 0.045
store.getRate(BudgetScope.User, 'user-42', 5); // spend per minute
```

`maxEntries` bounds retained details only. Eviction removes entries from range, model, rate, and spike queries but never reduces `getSpend()` lifetime totals. Use `reset()` to clear all spend and active reservations, or `reset(scopeType, scopeKey)` for one scope.

### Synchronous reservations

```typescript
const reservation = store.reserve({
  reservationId: 'hold-abc123',
  requestId: 'req-abc123',
  scopeType: BudgetScope.User,
  scopeKey: 'user-42',
  estimatedCost: 0.1,
  expiresAt: new Date(Date.now() + 30_000),
});

store.getReservedSpend(BudgetScope.User, 'user-42'); // 0.10
const entryId = store.settle('hold-abc123', completedSpendEntry);
// Repeating settlement for req-abc123 returns entryId without recording spend again.

// Alternatively, cancel an active hold:
store.release('hold-abc123'); // true; subsequent releases return false
```

Reservation and request IDs are unique for the lifetime of the store, including after release, expiry, settlement, or reset. Retries need fresh IDs. Settlement must match the reservation's request ID and scope. Expired reservations contribute nothing to `getReservedSpend()` and cannot be settled. `getSpend()` reports settled spend only; budget checks should add `getReservedSpend()` when accounting for in-flight work.

### Synchronous API

| Method                                                                    | Contract                                                                                               |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `record(entry)`                                                           | Record spend and return a numeric entry ID.                                                            |
| `reserve(reservation)`                                                    | Create an active hold and return a defensive copy.                                                     |
| `release(reservationId)`                                                  | Release an active hold; returns whether a hold was released.                                           |
| `settle(reservationId, entry)`                                            | Atomically settle a hold; idempotent by `entry.requestId`; returns a numeric entry ID.                 |
| `reset(scopeType?, scopeKey?)`                                            | Clear all state, or one scope when both arguments are supplied. Request/reservation tombstones remain. |
| `getSpend(scopeType, scopeKey)`                                           | Return settled lifetime spend in O(1).                                                                 |
| `getReservedSpend(scopeType, scopeKey)`                                   | Return unexpired active holds.                                                                         |
| `getAllScopes(scopeType)`                                                 | List scope keys and lifetime totals.                                                                   |
| `getRate(scopeType, scopeKey, windowMinutes = 5)`                         | Spend per minute using retained details.                                                               |
| `projectTotal(scopeType, scopeKey, windowHours = 1)`                      | Lifetime spend plus the current five-minute rate projected over the requested hours.                   |
| `detectSpikes(scopeType, scopeKey, windowSize = 20, thresholdStdDev = 3)` | Detect high-cost retained entries.                                                                     |
| `getEntriesInRange(startTime, endTime, scopeType?, scopeKey?)`            | Query retained details in an inclusive time range.                                                     |
| `getRecentEntries(count)`                                                 | Return the newest retained details; zero returns an empty array.                                       |
| `getEntriesByModel(modelId, startTime?, endTime?)`                        | Query retained details by model and optional inclusive range.                                          |
| `size`                                                                    | Number of retained details.                                                                            |

All public costs, token counts, windows, counts, capacities, thresholds, and dates are validated. Negative/non-finite costs, invalid dates, reversed ranges, non-positive windows, invalid capacities, and non-integer counts throw before state changes. Zero cost and zero-hour projection are valid.

## Asynchronous durable stores

The backends implement `AsyncSpendStore`. Every operation returns a `Promise`; they do not satisfy the synchronous `SpendStore` API. Durable entry IDs are the request ID strings.

```typescript
import { RedisSpendStore } from '@reaatech/agent-budget-spend-tracker/redis';
import { PostgresSpendStore } from '@reaatech/agent-budget-spend-tracker/postgres';

const redis = new RedisSpendStore({
  url: process.env.REDIS_URL,
  keyPrefix: 'my-agent:spend',
});

const postgres = new PostgresSpendStore({
  connectionString: process.env.DATABASE_URL,
  tablePrefix: 'my_agent_spend',
});

const spend = await redis.getSpend(BudgetScope.User, 'user-42');
const reserved = await redis.getReservedSpend(BudgetScope.User, 'user-42');
const entryId = await redis.settle('hold-abc123', completedSpendEntry);

await redis.close();
await postgres.close();
```

Both backends provide:

- Atomic reservation, settlement, release, direct recording, and reset across store instances.
- Durable settled totals and idempotent request settlement.
- Unique request/reservation tombstones and backend-clock TTL expiry.
- Independent `getSpend()` and `getReservedSpend()` totals.

Redis uses Lua scripts and expiring active-reservation keys. PostgreSQL creates its schema lazily and uses transactions, unique constraints, row locks, and `now()` expiry checks. An injected `client`/`pool` remains caller-owned; `close()` shuts down only internally created connections.

## Tests

```bash
pnpm test
pnpm typecheck
pnpm build
```

Live tests skip only their own files unless explicitly enabled:

```bash
TEST_REDIS_URL=redis://127.0.0.1:6379 \
TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres \
pnpm test
```

The live suite uses isolated key/table prefixes and removes them after the run.

## License

[MIT](https://github.com/reaatech/agent-budget-controller/blob/main/LICENSE)
