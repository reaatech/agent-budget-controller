import type { BudgetScope, SpendEntry } from '@reaatech/agent-budget-types';
import { Redis } from 'ioredis';
import type { AsyncSpendStore, SpendReservation } from './contracts.js';
import {
  assertNonEmptyString,
  validateReservation,
  validateResetScope,
  validateSpendEntry,
} from './validation.js';

export interface RedisSpendStoreOptions {
  client?: Redis;
  url?: string;
  keyPrefix?: string;
}

const RECORD_SCRIPT = `
local existing = redis.call('HGET', KEYS[2], ARGV[1])
if existing then
  local request = cjson.decode(existing)
  if request.state == 'settled' then return request.entryId end
  return redis.error_reply('REQUEST_ALREADY_RESERVED')
end
local total = redis.call('HINCRBYFLOAT', KEYS[1], ARGV[3], ARGV[2])
if total == 'inf' or total == '-inf' or total == 'nan' then
  redis.call('HINCRBYFLOAT', KEYS[1], ARGV[3], -tonumber(ARGV[2]))
  return redis.error_reply('SPEND_TOTAL_OVERFLOW')
end
redis.call('HSET', KEYS[2], ARGV[1], ARGV[4])
return ARGV[1]
`;

const RESERVE_SCRIPT = `
if redis.call('HEXISTS', KEYS[1], ARGV[2]) == 1 then
  return redis.error_reply('REQUEST_ID_ALREADY_USED')
end
if redis.call('HEXISTS', KEYS[2], ARGV[1]) == 1 then
  return redis.error_reply('RESERVATION_ID_ALREADY_USED')
end
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local ttl = tonumber(ARGV[4]) - now
if ttl <= 0 then return redis.error_reply('RESERVATION_EXPIRED') end
redis.call('SET', KEYS[3], ARGV[3], 'PX', ttl)
redis.call('HSET', KEYS[1], ARGV[2], ARGV[5])
redis.call('HSET', KEYS[2], ARGV[1], ARGV[3])
return ARGV[3]
`;

const RELEASE_SCRIPT = `
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 then return 0 end
if redis.call('EXISTS', KEYS[2]) == 0 then return 0 end
redis.call('DEL', KEYS[2])
return 1
`;

const SETTLE_SCRIPT = `
local existing = redis.call('HGET', KEYS[2], ARGV[3])
if existing then
  local request = cjson.decode(existing)
  if request.state == 'settled' then return request.entryId end
  if request.reservationId ~= ARGV[2] then return redis.error_reply('RESERVATION_MISMATCH') end
else
  return redis.error_reply('REQUEST_NOT_RESERVED')
end
local payload = redis.call('GET', KEYS[4])
if not payload then return redis.error_reply('RESERVATION_NOT_ACTIVE') end
local reservation = cjson.decode(payload)
if reservation.requestId ~= ARGV[3] then return redis.error_reply('REQUEST_MISMATCH') end
if reservation.scopeType ~= ARGV[5] or reservation.scopeKey ~= ARGV[6] then
  return redis.error_reply('SCOPE_MISMATCH')
end
local total = redis.call('HINCRBYFLOAT', KEYS[1], ARGV[7], ARGV[8])
if total == 'inf' or total == '-inf' or total == 'nan' then
  redis.call('HINCRBYFLOAT', KEYS[1], ARGV[7], -tonumber(ARGV[8]))
  return redis.error_reply('SPEND_TOTAL_OVERFLOW')
end
redis.call('HSET', KEYS[2], ARGV[3], ARGV[9])
redis.call('DEL', KEYS[4])
return ARGV[3]
`;

const RESERVED_SCRIPT = `
local values = redis.call('HGETALL', KEYS[1])
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local total = 0
for index = 1, #values, 2 do
  local reservation = cjson.decode(values[index + 1])
  if reservation.scopeType == ARGV[1] and reservation.scopeKey == ARGV[2] then
    if tonumber(reservation.expiresAt) > now then
      local payload = redis.call('GET', ARGV[3] .. values[index])
      if payload then total = total + tonumber(reservation.estimatedCost) end
    end
  end
end
return tostring(total)
`;

const RESET_SCRIPT = `
local values = redis.call('HGETALL', KEYS[2])
for index = 1, #values, 2 do
  local reservation = cjson.decode(values[index + 1])
  if ARGV[1] == '' or (reservation.scopeType == ARGV[1] and reservation.scopeKey == ARGV[2]) then
    redis.call('DEL', ARGV[3] .. values[index])
  end
end
if ARGV[1] == '' then
  redis.call('DEL', KEYS[1])
else
  redis.call('HDEL', KEYS[1], ARGV[4])
end
return 1
`;

export class RedisSpendStore implements AsyncSpendStore {
  private readonly client: Redis;
  private readonly ownsClient: boolean;
  private readonly keyPrefix: string;
  private readonly spendKey: string;
  private readonly requestsKey: string;
  private readonly reservationsKey: string;
  private readonly reservationKeyPrefix: string;

  constructor(options: RedisSpendStoreOptions | string = {}) {
    const resolved = typeof options === 'string' ? { url: options } : options;
    this.ownsClient = !resolved.client;
    this.client =
      resolved.client ?? (resolved.url === undefined ? new Redis({}) : new Redis(resolved.url));
    this.keyPrefix = resolved.keyPrefix ?? 'agent-budget:spend';
    assertNonEmptyString(this.keyPrefix, 'keyPrefix');
    this.spendKey = `${this.keyPrefix}:totals`;
    this.requestsKey = `${this.keyPrefix}:requests`;
    this.reservationsKey = `${this.keyPrefix}:reservations`;
    this.reservationKeyPrefix = `${this.keyPrefix}:active:`;
  }

  async record(entry: SpendEntry): Promise<string> {
    validateSpendEntry(entry);
    const state = JSON.stringify({ state: 'settled', entryId: entry.requestId, entry });
    const result = await this.eval(
      RECORD_SCRIPT,
      [this.spendKey, this.requestsKey],
      [
        entry.requestId,
        String(entry.cost),
        this.scopeField(entry.scopeType, entry.scopeKey),
        state,
      ],
    );
    return String(result);
  }

  async reserve(reservation: SpendReservation): Promise<SpendReservation> {
    validateReservation(reservation);
    const payload = JSON.stringify({
      ...reservation,
      expiresAt: reservation.expiresAt.getTime(),
    });
    const state = JSON.stringify({ state: 'reserved', reservationId: reservation.reservationId });
    await this.eval(
      RESERVE_SCRIPT,
      [this.requestsKey, this.reservationsKey, this.reservationKey(reservation.reservationId)],
      [
        this.reservationField(reservation.reservationId),
        reservation.requestId,
        payload,
        String(reservation.expiresAt.getTime()),
        state,
      ],
    );
    return this.copyReservation(reservation);
  }

  async release(reservationId: string): Promise<boolean> {
    assertNonEmptyString(reservationId, 'reservationId');
    const result = await this.eval(
      RELEASE_SCRIPT,
      [this.reservationsKey, this.reservationKey(reservationId)],
      [this.reservationField(reservationId)],
    );
    return Number(result) === 1;
  }

  async settle(reservationId: string, entry: SpendEntry): Promise<string> {
    assertNonEmptyString(reservationId, 'reservationId');
    validateSpendEntry(entry);
    const state = JSON.stringify({ state: 'settled', entryId: entry.requestId, entry });
    const result = await this.eval(
      SETTLE_SCRIPT,
      [this.spendKey, this.requestsKey, this.reservationsKey, this.reservationKey(reservationId)],
      [
        this.reservationField(reservationId),
        reservationId,
        entry.requestId,
        this.scopeField(entry.scopeType, entry.scopeKey),
        entry.scopeType,
        entry.scopeKey,
        this.scopeField(entry.scopeType, entry.scopeKey),
        String(entry.cost),
        state,
      ],
    );
    return String(result);
  }

  async reset(scopeType?: BudgetScope, scopeKey?: string): Promise<void> {
    validateResetScope(scopeType, scopeKey);
    await this.eval(
      RESET_SCRIPT,
      [this.spendKey, this.reservationsKey],
      [
        scopeType ?? '',
        scopeKey ?? '',
        this.reservationKeyPrefix,
        scopeType === undefined ? '' : this.scopeField(scopeType, scopeKey as string),
      ],
    );
  }

  async getSpend(scopeType: BudgetScope, scopeKey: string): Promise<number> {
    assertNonEmptyString(scopeKey, 'scopeKey');
    const value = await this.client.hget(this.spendKey, this.scopeField(scopeType, scopeKey));
    return value === null ? 0 : Number(value);
  }

  async getReservedSpend(scopeType: BudgetScope, scopeKey: string): Promise<number> {
    assertNonEmptyString(scopeKey, 'scopeKey');
    const result = await this.eval(
      RESERVED_SCRIPT,
      [this.reservationsKey],
      [scopeType, scopeKey, this.reservationKeyPrefix],
    );
    return Number(result);
  }

  async close(): Promise<void> {
    if (this.ownsClient && this.client.status !== 'end') await this.client.quit();
  }

  private eval(script: string, keys: string[], args: string[]): Promise<unknown> {
    return this.client.eval(script, keys.length, ...keys, ...args) as Promise<unknown>;
  }

  private scopeField(scopeType: BudgetScope, scopeKey: string): string {
    return JSON.stringify([scopeType, scopeKey]);
  }

  private reservationField(reservationId: string): string {
    return encodeURIComponent(reservationId);
  }

  private reservationKey(reservationId: string): string {
    return `${this.reservationKeyPrefix}${this.reservationField(reservationId)}`;
  }

  private copyReservation(reservation: SpendReservation): SpendReservation {
    return { ...reservation, expiresAt: new Date(reservation.expiresAt.getTime()) };
  }
}
