import { readFileSync } from 'node:fs';
import { BudgetController } from '@reaatech/agent-budget-engine';
import { PricingEngine } from '@reaatech/agent-budget-pricing';
import { SpendStore } from '@reaatech/agent-budget-spend-tracker';
import { BudgetError } from '@reaatech/agent-budget-types';
import { Command } from 'commander';
import { formatBudgetState, formatSnapshotTable, parseScope } from './index.js';
import {
  CliInputError,
  parseBudgetCap,
  parseBudgetDefinitions,
  parseBudgetLimit,
  parseBudgetSnapshots,
  parseBudgetState,
  parseEstimatedCost,
  parseJson,
  parseModelId,
  parseTokenCount,
  readBudgetConfig,
} from './validation.js';

export interface CliDependencies {
  log(message: string): void;
  error(message: string): void;
  exit(code: number): void;
  readStdin(): Promise<string>;
  readFile(path: string): string;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString();
}

const defaultDependencies: CliDependencies = {
  log: (message) => console.log(message),
  error: (message) => console.error(message),
  exit: (code) => process.exit(code),
  readStdin,
  readFile: (path) => readFileSync(path, 'utf-8'),
};

function handleError(error: unknown, dependencies: CliDependencies): void {
  const message =
    error instanceof CliInputError || error instanceof BudgetError
      ? error.message
      : 'Operation failed';
  dependencies.error(message);
  dependencies.exit(1);
}

function parseFormat<T extends string>(format: string, allowed: readonly T[]): T {
  if (!allowed.includes(format as T)) {
    throw new CliInputError(`Invalid format. Expected one of: ${allowed.join(', ')}`);
  }
  return format as T;
}

export function createProgram(dependencies: CliDependencies = defaultDependencies): Command {
  const program = new Command();

  program
    .name('agent-budget')
    .description('Real-time cost budget enforcement CLI for agent systems')
    .version('0.0.0');

  program
    .command('check')
    .description('Check remaining budget for a scope')
    .argument('<scope>', 'Scope in format "type:key" (e.g. user:user-123)')
    .option('-e, --estimated-cost <cost>', 'Estimated cost for upcoming request', '0')
    .option('-c, --config <path>', 'Path to JSON budget configuration file')
    .option('-m, --model <model>', 'Model ID for cost estimation')
    .action(
      (scope: string, options: { estimatedCost: string; config?: string; model?: string }) => {
        try {
          const parsed = parseScope(scope);
          const estimatedCost = parseEstimatedCost(options.estimatedCost);
          const model = parseModelId(options.model ?? 'unknown');
          if (!options.config) {
            dependencies.log(
              JSON.stringify(
                {
                  scopeType: parsed.scopeType,
                  scopeKey: parsed.scopeKey,
                  estimatedCost,
                },
                null,
                2,
              ),
            );
            dependencies.log('(Use --config <path> with a JSON budget config for live checking)');
            return;
          }

          const definitions = readBudgetConfig(options.config, dependencies.readFile);
          const spendTracker = new SpendStore({ maxEntries: 500_000 });
          const pricing = new PricingEngine();
          const controller = new BudgetController({ spendTracker, pricing });

          for (const definition of definitions) {
            controller.defineBudget(definition);
          }

          const result = controller.check({
            scopeType: parsed.scopeType,
            scopeKey: parsed.scopeKey,
            estimatedCost,
            modelId: model,
            tools: [],
          });

          const state = controller.getState(parsed.scopeType, parsed.scopeKey);
          dependencies.log(JSON.stringify({ ...result, state }, null, 2));
        } catch (error) {
          handleError(error, dependencies);
        }
      },
    );

  program
    .command('list')
    .description('List all active budgets from stdin input')
    .option('-f, --format <format>', 'Output format (table or json)', 'table')
    .action(async (options: { format: string }) => {
      try {
        const snapshots = parseBudgetSnapshots(
          parseJson(await dependencies.readStdin(), 'stdin input'),
        );
        const format = parseFormat(options.format, ['table', 'json'] as const);
        if (format === 'json') {
          dependencies.log(JSON.stringify(snapshots, null, 2));
        } else {
          dependencies.log(formatSnapshotTable(snapshots));
        }
      } catch (error) {
        handleError(error, dependencies);
      }
    });

  program
    .command('report')
    .description('Generate a spend report from stdin input')
    .option('-f, --format <format>', 'Output format (text or json)', 'text')
    .action(async (options: { format: string }) => {
      try {
        const state = parseBudgetState(parseJson(await dependencies.readStdin(), 'stdin input'));
        const format = parseFormat(options.format, ['text', 'json'] as const);
        dependencies.log(formatBudgetState(state, format));
      } catch (error) {
        handleError(error, dependencies);
      }
    });

  program
    .command('set')
    .description('Output a budget definition from parameters (pipe to controller)')
    .requiredOption('--scope <scope>', 'Scope in format "type:key"')
    .requiredOption('--limit <limit>', 'Budget limit in USD')
    .option('--soft-cap <ratio>', 'Soft cap ratio (0-1)', '0.8')
    .option('--hard-cap <ratio>', 'Hard cap ratio (0-1)', '1.0')
    .option(
      '--downgrade <rules>',
      'Downgrade rules as JSON array (e.g. \'[{"from":["a"],"to":"b"}]\')',
    )
    .option('--disable-tools <tools>', 'Comma-separated tools to disable', '')
    .action((options: Record<string, string>) => {
      try {
        const parsed = parseScope(options.scope);
        const downgrade = options.downgrade ? parseJson(options.downgrade, 'downgrade rules') : [];
        const disableTools = options.disableTools
          ? options.disableTools.split(',').filter(Boolean)
          : [];

        const [definition] = parseBudgetDefinitions(
          {
            scopeType: parsed.scopeType,
            scopeKey: parsed.scopeKey,
            limit: parseBudgetLimit(options.limit),
            policy: {
              softCap: parseBudgetCap(options.softCap, 'softCap'),
              hardCap: parseBudgetCap(options.hardCap, 'hardCap'),
              autoDowngrade: downgrade,
              disableTools,
            },
          },
          'Invalid budget definition:',
        );

        dependencies.log(JSON.stringify(definition, null, 2));
      } catch (error) {
        handleError(error, dependencies);
      }
    });

  program
    .command('reset')
    .description('Output a reset command for a scope (pipe to controller)')
    .argument('<scope>', 'Scope in format "type:key" (e.g. user:user-123)')
    .action((scope: string) => {
      try {
        const parsed = parseScope(scope);
        dependencies.log(JSON.stringify({ action: 'reset', ...parsed }, null, 2));
      } catch (error) {
        handleError(error, dependencies);
      }
    });

  program
    .command('validate-config')
    .description('Validate a budget configuration from stdin')
    .action(async () => {
      try {
        parseBudgetDefinitions(
          parseJson(await dependencies.readStdin(), 'stdin input'),
          'Validation errors:',
        );
        dependencies.log('Configuration is valid.');
      } catch (error) {
        handleError(error, dependencies);
      }
    });

  program
    .command('simulate')
    .description('Simulate whether a request fits within budget')
    .requiredOption('--scope <scope>', 'Scope in format "type:key"')
    .requiredOption('--model <model>', 'Model ID to simulate')
    .option('--input-tokens <tokens>', 'Estimated input tokens', '1000')
    .option('--output-tokens <tokens>', 'Estimated output tokens', '500')
    .option('-c, --config <path>', 'Path to JSON budget configuration file')
    .action((options: Record<string, string>) => {
      try {
        const parsed = parseScope(options.scope);
        const model = parseModelId(options.model);
        const inputTokens = parseTokenCount(options.inputTokens, 'inputTokens');
        const outputTokens = parseTokenCount(options.outputTokens, 'outputTokens');
        if (!options.config) {
          dependencies.log(
            JSON.stringify(
              {
                scope: { scopeType: parsed.scopeType, scopeKey: parsed.scopeKey },
                model,
                estimatedInputTokens: inputTokens,
                estimatedOutputTokens: outputTokens,
                note: 'Use --config <path> with a JSON budget config for live simulation',
              },
              null,
              2,
            ),
          );
          return;
        }

        const definitions = readBudgetConfig(options.config, dependencies.readFile);
        const spendTracker = new SpendStore({ maxEntries: 500_000 });
        const pricing = new PricingEngine();
        const controller = new BudgetController({ spendTracker, pricing });

        for (const definition of definitions) {
          controller.defineBudget(definition);
        }

        const estimatedCost = pricing.computeCost(inputTokens, outputTokens, model);
        const result = controller.check({
          scopeType: parsed.scopeType,
          scopeKey: parsed.scopeKey,
          estimatedCost,
          modelId: model,
          tools: [],
        });

        dependencies.log(
          JSON.stringify(
            {
              scope: { scopeType: parsed.scopeType, scopeKey: parsed.scopeKey },
              model,
              inputTokens,
              outputTokens,
              estimatedCost,
              result,
            },
            null,
            2,
          ),
        );
      } catch (error) {
        handleError(error, dependencies);
      }
    });

  return program;
}
