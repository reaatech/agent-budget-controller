import type { BudgetScope, SpendEntry } from '@reaatech/agent-budget-types';
import type { SpendReservation } from './contracts.js';
import {
  assertDate,
  assertFiniteNumber,
  assertInteger,
  assertNonEmptyString,
  assertPositiveNumber,
  validateReservation,
  validateResetScope,
  validateSpendEntry,
} from './validation.js';

export interface SpendAccumulator {
  total: number;
  entryIds: number[];
}

export class SpendStore {
  private entries = new Map<number, SpendEntry>();
  private nextId = 0;
  private byScope = new Map<string, SpendAccumulator>();
  private byTimeBucket = new Map<number, Set<number>>();
  private byModel = new Map<string, Set<number>>();
  private activeReservations = new Map<string, SpendReservation>();
  private reservationIds = new Set<string>();
  private requestIds = new Set<string>();
  private settledRequests = new Map<string, number>();
  private readonly maxEntries: number;

  constructor(options?: { maxEntries?: number }) {
    this.maxEntries = options?.maxEntries ?? 500_000;
    assertInteger(this.maxEntries, 'maxEntries', 1);
  }

  record(entry: SpendEntry): number {
    validateSpendEntry(entry);
    const scopeKey = this.scopeKey(entry.scopeType, entry.scopeKey);
    const acc = this.byScope.get(scopeKey);
    const total = (acc?.total ?? 0) + entry.cost;
    assertFiniteNumber(total, 'scope spend total');

    const id = this.nextId++;
    if (this.entries.size >= this.maxEntries) this.evictOldest();

    this.entries.set(id, entry);
    if (acc) {
      acc.total = total;
      acc.entryIds.push(id);
    } else {
      this.byScope.set(scopeKey, { total, entryIds: [id] });
    }
    this.indexEntry(id, entry);
    return id;
  }

  reserve(reservation: SpendReservation): SpendReservation {
    validateReservation(reservation);
    this.purgeExpiredReservations();
    if (this.reservationIds.has(reservation.reservationId)) {
      throw new Error(`Reservation ID already used: ${reservation.reservationId}`);
    }
    if (this.requestIds.has(reservation.requestId)) {
      throw new Error(`Request ID already used: ${reservation.requestId}`);
    }
    if (reservation.expiresAt.getTime() <= Date.now()) {
      throw new RangeError('reservation.expiresAt must be in the future');
    }

    const total =
      this.getReservedSpend(reservation.scopeType, reservation.scopeKey) +
      reservation.estimatedCost;
    assertFiniteNumber(total, 'scope reserved spend total');
    const stored = this.copyReservation(reservation);
    this.reservationIds.add(stored.reservationId);
    this.requestIds.add(stored.requestId);
    this.activeReservations.set(stored.reservationId, stored);
    return this.copyReservation(stored);
  }

  release(reservationId: string): boolean {
    assertNonEmptyString(reservationId, 'reservationId');
    this.purgeExpiredReservations();
    return this.activeReservations.delete(reservationId);
  }

  settle(reservationId: string, entry: SpendEntry): number {
    assertNonEmptyString(reservationId, 'reservationId');
    validateSpendEntry(entry);
    const settledId = this.settledRequests.get(entry.requestId);
    if (settledId !== undefined) return settledId;

    this.purgeExpiredReservations();
    const reservation = this.activeReservations.get(reservationId);
    if (!reservation) throw new Error(`Active reservation not found: ${reservationId}`);
    if (reservation.requestId !== entry.requestId) {
      throw new Error('entry.requestId must match the reservation requestId');
    }
    if (reservation.scopeType !== entry.scopeType || reservation.scopeKey !== entry.scopeKey) {
      throw new Error('Settlement scope must match the reservation scope');
    }

    const id = this.record(entry);
    this.activeReservations.delete(reservationId);
    this.settledRequests.set(entry.requestId, id);
    return id;
  }

  reset(scopeType?: BudgetScope, scopeKey?: string): void {
    validateResetScope(scopeType, scopeKey);
    if (scopeType === undefined) {
      this.entries.clear();
      this.byScope.clear();
      this.byTimeBucket.clear();
      this.byModel.clear();
      this.activeReservations.clear();
      return;
    }

    const target = this.scopeKey(scopeType, scopeKey as string);
    this.byScope.delete(target);
    for (const [id, entry] of this.entries) {
      if (this.scopeKey(entry.scopeType, entry.scopeKey) === target) this.entries.delete(id);
    }
    for (const [id, reservation] of this.activeReservations) {
      if (this.scopeKey(reservation.scopeType, reservation.scopeKey) === target) {
        this.activeReservations.delete(id);
      }
    }

    this.byTimeBucket.clear();
    this.byModel.clear();
    for (const acc of this.byScope.values()) acc.entryIds = [];
    for (const [id, entry] of this.entries) {
      const key = this.scopeKey(entry.scopeType, entry.scopeKey);
      const acc = this.byScope.get(key);
      if (acc) acc.entryIds.push(id);
      this.indexEntry(id, entry);
    }
  }

  getSpend(scopeType: BudgetScope, scopeKey: string): number {
    assertNonEmptyString(scopeKey, 'scopeKey');
    return this.byScope.get(this.scopeKey(scopeType, scopeKey))?.total ?? 0;
  }

  getReservedSpend(scopeType: BudgetScope, scopeKey: string): number {
    assertNonEmptyString(scopeKey, 'scopeKey');
    this.purgeExpiredReservations();
    let total = 0;
    for (const reservation of this.activeReservations.values()) {
      if (reservation.scopeType === scopeType && reservation.scopeKey === scopeKey) {
        total += reservation.estimatedCost;
      }
    }
    return total;
  }

  getAllScopes(scopeType: BudgetScope): Array<{ scopeKey: string; spend: number }> {
    const prefix = `${scopeType}:`;
    const results: Array<{ scopeKey: string; spend: number }> = [];
    for (const [key, acc] of this.byScope) {
      if (key.startsWith(prefix)) {
        results.push({ scopeKey: key.slice(prefix.length), spend: acc.total });
      }
    }
    return results;
  }

  getRate(scopeType: BudgetScope, scopeKey: string, windowMinutes = 5): number {
    assertNonEmptyString(scopeKey, 'scopeKey');
    assertPositiveNumber(windowMinutes, 'windowMinutes');
    const scopePrefix = this.scopeKey(scopeType, scopeKey);
    const cutoff = Date.now() - windowMinutes * 60_000;
    let recentSpend = 0;

    for (const entry of this.entries.values()) {
      if (
        entry.timestamp.getTime() >= cutoff &&
        this.scopeKey(entry.scopeType, entry.scopeKey) === scopePrefix
      ) {
        recentSpend += entry.cost;
      }
    }
    return recentSpend / windowMinutes;
  }

  projectTotal(scopeType: BudgetScope, scopeKey: string, windowHours = 1): number {
    assertFiniteNumber(windowHours, 'windowHours');
    const currentSpend = this.getSpend(scopeType, scopeKey);
    const ratePerHour = this.getRate(scopeType, scopeKey, 5) * 12;
    return currentSpend + ratePerHour * windowHours;
  }

  detectSpikes(
    scopeType: BudgetScope,
    scopeKey: string,
    windowSize = 20,
    thresholdStdDev = 3,
  ): Array<{
    entryId: number;
    cost: number;
    expectedCost: number;
    deviation: number;
    timestamp: Date;
  }> {
    assertInteger(windowSize, 'windowSize', 1);
    assertFiniteNumber(thresholdStdDev, 'thresholdStdDev');
    const scopePrefix = this.scopeKey(scopeType, scopeKey);
    const acc = this.byScope.get(scopePrefix);
    if (!acc || acc.entryIds.length === 0) return [];

    const entryIds = acc.entryIds;
    if (entryIds.length < windowSize) return [];

    const recentEntries = entryIds
      .slice(-windowSize)
      .map((id) => this.entryById(id))
      .filter((entry): entry is SpendEntry => entry !== undefined);
    if (recentEntries.length === 0) return [];

    const costs = recentEntries.map((entry) => entry.cost);
    const mean = costs.reduce((a, b) => a + b, 0) / costs.length;
    const variance = costs.reduce((sum, cost) => sum + (cost - mean) ** 2, 0) / costs.length;
    const stdDev = Math.sqrt(variance);

    const alerts: Array<{
      entryId: number;
      cost: number;
      expectedCost: number;
      deviation: number;
      timestamp: Date;
    }> = [];
    for (const id of entryIds) {
      const entry = this.entryById(id);
      if (!entry) continue;
      const deviation = stdDev > 0 ? (entry.cost - mean) / stdDev : 0;
      if (deviation > thresholdStdDev) {
        alerts.push({
          entryId: id,
          cost: entry.cost,
          expectedCost: mean,
          deviation,
          timestamp: entry.timestamp,
        });
      }
    }
    return alerts;
  }

  getEntriesInRange(
    startTime: Date,
    endTime: Date,
    scopeType?: BudgetScope,
    scopeKey?: string,
  ): SpendEntry[] {
    assertDate(startTime, 'startTime');
    assertDate(endTime, 'endTime');
    if (startTime.getTime() > endTime.getTime()) {
      throw new RangeError('startTime must not be after endTime');
    }
    return [...this.entries.values()].filter((entry) => {
      const timestamp = entry.timestamp.getTime();
      if (timestamp < startTime.getTime() || timestamp > endTime.getTime()) return false;
      if (scopeType !== undefined && entry.scopeType !== scopeType) return false;
      if (scopeKey !== undefined && entry.scopeKey !== scopeKey) return false;
      return true;
    });
  }

  getRecentEntries(count: number): SpendEntry[] {
    assertInteger(count, 'count');
    if (count === 0) return [];
    return [...this.entries.values()].slice(-count);
  }

  getEntriesByModel(modelId: string, startTime?: Date, endTime?: Date): SpendEntry[] {
    assertNonEmptyString(modelId, 'modelId');
    if (startTime) assertDate(startTime, 'startTime');
    if (endTime) assertDate(endTime, 'endTime');
    if (startTime && endTime && startTime.getTime() > endTime.getTime()) {
      throw new RangeError('startTime must not be after endTime');
    }

    const ids = this.byModel.get(modelId);
    if (!ids) return [];
    const results: SpendEntry[] = [];
    for (const id of ids) {
      const entry = this.entryById(id);
      if (!entry) continue;
      if (startTime && entry.timestamp.getTime() < startTime.getTime()) continue;
      if (endTime && entry.timestamp.getTime() > endTime.getTime()) continue;
      results.push(entry);
    }
    return results;
  }

  get size(): number {
    return this.entries.size;
  }

  private entryById(id: number): SpendEntry | undefined {
    return this.entries.get(id);
  }

  private evictOldest(): void {
    const oldestId = this.entries.keys().next().value as number | undefined;
    if (oldestId === undefined) return;
    const removed = this.entries.get(oldestId) as SpendEntry;
    this.entries.delete(oldestId);

    const acc = this.byScope.get(this.scopeKey(removed.scopeType, removed.scopeKey));
    if (acc) {
      const index = acc.entryIds.indexOf(oldestId);
      if (index >= 0) acc.entryIds.splice(index, 1);
    }
    this.removeFromIndex(this.byTimeBucket, this.timeBucket(removed.timestamp), oldestId);
    this.removeFromIndex(this.byModel, removed.modelId, oldestId);
  }

  private indexEntry(id: number, entry: SpendEntry): void {
    const bucket = this.timeBucket(entry.timestamp);
    const bucketSet = this.byTimeBucket.get(bucket);
    if (bucketSet) bucketSet.add(id);
    else this.byTimeBucket.set(bucket, new Set([id]));

    const modelSet = this.byModel.get(entry.modelId);
    if (modelSet) modelSet.add(id);
    else this.byModel.set(entry.modelId, new Set([id]));
  }

  private removeFromIndex<T>(index: Map<T, Set<number>>, key: T, id: number): void {
    const ids = index.get(key);
    if (!ids) return;
    ids.delete(id);
    if (ids.size === 0) index.delete(key);
  }

  private purgeExpiredReservations(): void {
    const now = Date.now();
    for (const [id, reservation] of this.activeReservations) {
      if (reservation.expiresAt.getTime() <= now) this.activeReservations.delete(id);
    }
  }

  private copyReservation(reservation: SpendReservation): SpendReservation {
    return { ...reservation, expiresAt: new Date(reservation.expiresAt.getTime()) };
  }

  private scopeKey(scopeType: BudgetScope, scopeKey: string): string {
    return `${scopeType}:${scopeKey}`;
  }

  private timeBucket(timestamp: Date): number {
    return Math.floor(timestamp.getTime() / 60_000);
  }
}
