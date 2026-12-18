import { z } from 'zod';
import { identifierSchema } from './validation.js';

export interface DowngradeRule {
  from: string[];
  to: string;
}

export const DowngradeRuleSchema = z.object({
  from: z.array(identifierSchema).min(1),
  to: identifierSchema,
});
