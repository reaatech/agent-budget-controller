import { z } from 'zod';

export const MAX_IDENTIFIER_LENGTH = 256;
export const MAX_MESSAGE_LENGTH = 2048;

export const identifierSchema = z.string().min(1).max(MAX_IDENTIFIER_LENGTH);
export const messageSchema = z.string().max(MAX_MESSAGE_LENGTH);
export const finiteNumberSchema = z.number().finite();
export const positiveBudgetLimitSchema = finiteNumberSchema.positive();
export const nonNegativeCostSchema = finiteNumberSchema.nonnegative();
export const nonNegativeIntegerSchema = finiteNumberSchema.int().nonnegative();
export const validDateSchema = z
  .date()
  .refine((value) => Number.isFinite(value.getTime()), { message: 'Invalid date' });
