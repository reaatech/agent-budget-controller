import { randomUUID } from 'node:crypto';
import type { AsyncSpendStore } from '@reaatech/agent-budget-spend-tracker';
import { BudgetScope, type SpendEntry } from '@reaatech/agent-budget-types';
import { expect } from 'vitest';
import { BudgetController } from '../../src/index.js';

export async function exerciseControllerReservations(
  createStore: () => AsyncSpendStore,
): Promise<void> {
  const firstStore = createStore();
  const secondStore = createStore();
  const first = new BudgetController({ spendTracker: firstStore });
  const second = new BudgetController({ spendTracker: secondStore });
  const scopeKey = `live-${randomUUID()}`;
  const definition = {
    scopeType: BudgetScope.User,
    scopeKey,
    limit: 10,
    policy: { softCap: 0.8, hardCap: 1 },
  };
  first.defineBudget(definition);
  second.defineBudget(definition);

  try {
    const requestIds = [`request-${randomUUID()}`, `request-${randomUUID()}`];
    const results = await Promise.all([
      first.checkAndReserveAsync({
        scopeType: BudgetScope.User,
        scopeKey,
        requestId: requestIds[0],
        estimatedCost: 6,
        modelId: 'live-model',
        tools: [],
      }),
      second.checkAndReserveAsync({
        scopeType: BudgetScope.User,
        scopeKey,
        requestId: requestIds[1],
        estimatedCost: 6,
        modelId: 'live-model',
        tools: [],
      }),
    ]);

    const admitted = results.filter((result) => result.allowed);
    expect(admitted.length).toBeLessThanOrEqual(1);
    expect(await firstStore.getSpend(BudgetScope.User, scopeKey)).toBe(0);
    expect(await secondStore.getReservedSpend(BudgetScope.User, scopeKey)).toBe(
      admitted.length * 6,
    );

    let admittedRequestId = admitted[0]?.reservationId;
    if (!admittedRequestId) {
      const followUp = await first.checkAndReserveAsync({
        scopeType: BudgetScope.User,
        scopeKey,
        requestId: `request-${randomUUID()}`,
        estimatedCost: 6,
        modelId: 'live-model',
        tools: [],
      });
      expect(followUp.allowed).toBe(true);
      admittedRequestId = followUp.reservationId;
    }
    expect(admittedRequestId).toBeDefined();
    if (!admittedRequestId) throw new Error('Follow-up admission did not create a reservation');

    const unaffordable = await second.checkAndReserveAsync({
      scopeType: BudgetScope.User,
      scopeKey,
      requestId: `request-${randomUUID()}`,
      estimatedCost: 5,
      modelId: 'live-model',
      tools: [],
    });
    expect(unaffordable.allowed).toBe(false);
    expect(await firstStore.getReservedSpend(BudgetScope.User, scopeKey)).toBe(6);

    const entry: SpendEntry = {
      requestId: admittedRequestId,
      reservationId: admittedRequestId,
      scopeType: BudgetScope.User,
      scopeKey,
      cost: 4,
      inputTokens: 100,
      outputTokens: 25,
      modelId: 'live-model',
      provider: 'live-provider',
      timestamp: new Date(),
    };
    await second.settleReservationAsync(admittedRequestId, entry);
    await first.settleReservationAsync(admittedRequestId, entry);

    expect(await firstStore.getSpend(BudgetScope.User, scopeKey)).toBe(4);
    expect(await secondStore.getSpend(BudgetScope.User, scopeKey)).toBe(4);
    expect(await firstStore.getReservedSpend(BudgetScope.User, scopeKey)).toBe(0);
    expect((await first.getStateAsync(BudgetScope.User, scopeKey))?.spent).toBe(4);
    expect((await second.getStateAsync(BudgetScope.User, scopeKey))?.spent).toBe(4);

    await first.resetAsync(BudgetScope.User, scopeKey);
    expect(await secondStore.getSpend(BudgetScope.User, scopeKey)).toBe(0);
    expect(await firstStore.getReservedSpend(BudgetScope.User, scopeKey)).toBe(0);
    expect((await first.getStateAsync(BudgetScope.User, scopeKey))?.spent).toBe(0);
    expect((await second.getStateAsync(BudgetScope.User, scopeKey))?.spent).toBe(0);
  } finally {
    await Promise.all([firstStore.close(), secondStore.close()]);
  }
}
