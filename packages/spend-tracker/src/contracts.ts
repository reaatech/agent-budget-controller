import type { BudgetScope, SpendEntry } from '@reaatech/agent-budget-types';

export interface SpendReservation {
  reservationId: string;
  requestId: string;
  scopeType: BudgetScope;
  scopeKey: string;
  estimatedCost: number;
  expiresAt: Date;
}

export interface AsyncSpendStore {
  record(entry: SpendEntry): Promise<string>;
  reserve(reservation: SpendReservation): Promise<SpendReservation>;
  release(reservationId: string): Promise<boolean>;
  settle(reservationId: string, entry: SpendEntry): Promise<string>;
  reset(scopeType?: BudgetScope, scopeKey?: string): Promise<void>;
  getSpend(scopeType: BudgetScope, scopeKey: string): Promise<number>;
  getReservedSpend(scopeType: BudgetScope, scopeKey: string): Promise<number>;
  close(): Promise<void>;
}
