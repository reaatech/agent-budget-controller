import type { SpendEntry } from '@reaatech/agent-budget-types';
import type { SpendReservation } from './contracts.js';

export function assertFiniteNumber(value: number, name: string, minimum = 0): void {
  if (!Number.isFinite(value) || value < minimum) {
    throw new RangeError(`${name} must be a finite number greater than or equal to ${minimum}`);
  }
}

export function assertPositiveNumber(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number greater than 0`);
  }
}

export function assertInteger(value: number, name: string, minimum = 0): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(`${name} must be a safe integer greater than or equal to ${minimum}`);
  }
}

export function assertDate(value: Date, name: string): void {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new RangeError(`${name} must be a valid Date`);
  }
}

export function assertNonEmptyString(value: string, name: string): void {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`${name} must be a non-empty string`);
  }
}

export function validateSpendEntry(entry: SpendEntry): void {
  assertNonEmptyString(entry.requestId, 'entry.requestId');
  assertNonEmptyString(entry.scopeKey, 'entry.scopeKey');
  assertFiniteNumber(entry.cost, 'entry.cost');
  assertInteger(entry.inputTokens, 'entry.inputTokens');
  assertInteger(entry.outputTokens, 'entry.outputTokens');
  assertDate(entry.timestamp, 'entry.timestamp');
}

export function validateReservation(reservation: SpendReservation): void {
  assertNonEmptyString(reservation.reservationId, 'reservation.reservationId');
  assertNonEmptyString(reservation.requestId, 'reservation.requestId');
  assertNonEmptyString(reservation.scopeKey, 'reservation.scopeKey');
  assertFiniteNumber(reservation.estimatedCost, 'reservation.estimatedCost');
  assertDate(reservation.expiresAt, 'reservation.expiresAt');
}

export function validateResetScope(scopeType?: unknown, scopeKey?: string): void {
  if ((scopeType === undefined) !== (scopeKey === undefined)) {
    throw new TypeError('scopeType and scopeKey must be provided together');
  }
  if (scopeKey !== undefined) assertNonEmptyString(scopeKey, 'scopeKey');
}
