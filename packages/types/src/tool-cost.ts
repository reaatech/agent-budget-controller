import { z } from 'zod';
import { finiteNumberSchema, identifierSchema } from './validation.js';

export interface ToolCostConfig {
  toolName: string;
  costWeight: number;
}

export const ToolCostConfigSchema = z.object({
  toolName: identifierSchema,
  costWeight: finiteNumberSchema.positive(),
});

export interface ToolFilterResult {
  original: string[];
  filtered: string[];
  disabled: string[];
}

export const ToolFilterResultSchema = z.object({
  original: z.array(identifierSchema),
  filtered: z.array(identifierSchema),
  disabled: z.array(identifierSchema),
});
