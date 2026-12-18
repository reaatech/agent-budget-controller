import {
  BudgetCheckRequestSchema,
  type BudgetDefinition,
  BudgetDefinitionSchema,
  type BudgetSnapshot,
  BudgetSnapshotSchema,
  type BudgetState,
  BudgetStateSchema,
} from '@reaatech/agent-budget-types';

const DECIMAL_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

interface ValidationIssue {
  path: PropertyKey[];
  message: string;
}

export class CliInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliInputError';
  }
}

function parseFiniteNumber(value: string, name: string): number {
  if (typeof value !== 'string' || !DECIMAL_NUMBER.test(value.trim())) {
    throw new CliInputError(`${name} must be a valid number`);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new CliInputError(`${name} must be a finite number`);
  }
  return parsed;
}

export function parseEstimatedCost(value: string): number {
  const cost = parseFiniteNumber(value, 'estimatedCost');
  if (cost < 0) {
    throw new CliInputError('estimatedCost must be a non-negative number');
  }
  return cost;
}

export function parseTokenCount(value: string, name: string): number {
  const tokens = parseFiniteNumber(value, name);
  if (!Number.isInteger(tokens) || tokens < 0) {
    throw new CliInputError(`${name} must be a non-negative integer`);
  }
  return tokens;
}

export function parseBudgetLimit(value: string): number {
  const limit = parseFiniteNumber(value, 'limit');
  if (limit <= 0) {
    throw new CliInputError('limit must be a positive number');
  }
  return limit;
}

export function parseBudgetCap(value: string, name: string): number {
  const cap = parseFiniteNumber(value, name);
  if (cap < 0 || cap > 1) {
    throw new CliInputError(`${name} must be a number between 0 and 1`);
  }
  return cap;
}

export function parseModelId(value: string): string {
  const result = BudgetCheckRequestSchema.shape.modelId.safeParse(value);
  if (!result.success) {
    throw new CliInputError('model must be a non-empty string of at most 256 characters');
  }
  return result.data;
}

export function parseJson(input: string, label: string): unknown {
  if (input.trim().length === 0) {
    throw new CliInputError(`Invalid JSON ${label}: input is empty`);
  }
  try {
    return JSON.parse(input);
  } catch {
    throw new CliInputError(`Invalid JSON ${label}`);
  }
}

function formatIssues(heading: string, issues: ValidationIssue[]): CliInputError {
  const lines = issues.map((issue) => {
    const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
    return `  - ${path}${issue.message}`;
  });
  return new CliInputError(`${heading}\n${lines.join('\n')}`);
}

export function parseBudgetDefinitions(
  input: unknown,
  heading = 'Invalid configuration:',
): BudgetDefinition[] {
  if (Array.isArray(input) && input.length === 0) {
    throw new CliInputError(`${heading}\n  - at least one budget definition is required`);
  }

  const definitions = Array.isArray(input) ? input : [input];
  const errors: ValidationIssue[] = [];
  const validated: BudgetDefinition[] = [];

  for (const [index, definition] of definitions.entries()) {
    const result = BudgetDefinitionSchema.safeParse(definition);
    const prefix = Array.isArray(input) ? `definitions.${index}` : 'definition';
    if (!result.success) {
      errors.push(
        ...result.error.issues.map((issue) => ({
          path: [prefix, ...issue.path],
          message: issue.message,
        })),
      );
      continue;
    }
    if (result.data.policy.softCap > result.data.policy.hardCap) {
      errors.push({
        path: [prefix, 'policy', 'softCap'],
        message: 'softCap must not exceed hardCap',
      });
      continue;
    }
    validated.push(result.data);
  }

  if (errors.length > 0) {
    throw formatIssues(heading, errors);
  }
  return validated;
}

export function readBudgetConfig(
  path: string,
  readFile: (path: string) => string,
): BudgetDefinition[] {
  let input: string;
  try {
    input = readFile(path);
  } catch {
    throw new CliInputError('Unable to read configuration file');
  }
  return parseBudgetDefinitions(parseJson(input, 'configuration'));
}

function normalizeDates(input: unknown, fields: string[]): unknown {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return input;
  }
  const normalized: Record<string, unknown> = { ...input };
  for (const field of fields) {
    if (typeof normalized[field] === 'string') {
      normalized[field] = new Date(normalized[field]);
    }
  }
  return normalized;
}

export function parseBudgetSnapshots(input: unknown): BudgetSnapshot[] {
  const normalized = Array.isArray(input)
    ? input.map((snapshot) => normalizeDates(snapshot, ['lastUpdated']))
    : input;
  const result = BudgetSnapshotSchema.array().safeParse(normalized);
  if (!result.success) {
    throw formatIssues('Invalid budget snapshots:', result.error.issues);
  }
  return result.data;
}

export function parseBudgetState(input: unknown): BudgetState {
  const result = BudgetStateSchema.safeParse(normalizeDates(input, ['lastUpdated', 'lastReset']));
  if (!result.success) {
    throw formatIssues('Invalid budget state:', result.error.issues);
  }
  return result.data;
}
