import { BudgetScope, BudgetStateEnum } from '@reaatech/agent-budget-types';
import { describe, expect, it } from 'vitest';
import { type CliDependencies, createProgram } from '../../src/program.js';

const validDefinition = {
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  limit: 10,
  policy: {
    softCap: 0.8,
    hardCap: 1,
    autoDowngrade: [],
    disableTools: [],
  },
};

const validSnapshot = {
  scopeType: BudgetScope.User,
  scopeKey: 'user-123',
  limit: 10,
  spent: 2,
  remaining: 8,
  utilization: 0.2,
  state: BudgetStateEnum.Active,
  lastUpdated: '2026-01-01T00:00:00.000Z',
};

interface RunOptions {
  stdin?: string;
  config?: string;
  readError?: Error;
}

async function runCli(args: string[], options: RunOptions = {}) {
  const output: string[] = [];
  const errors: string[] = [];
  let exitCode: number | undefined;
  const dependencies: CliDependencies = {
    log: (message) => output.push(message),
    error: (message) => errors.push(message),
    exit: (code) => {
      exitCode = code;
    },
    readStdin: async () => options.stdin ?? '',
    readFile: () => {
      if (options.readError) throw options.readError;
      if (options.config === undefined) throw new Error('Missing test configuration');
      return options.config;
    },
  };

  await createProgram(dependencies).parseAsync(['node', 'agent-budget', ...args]);
  return { output, errors, exitCode };
}

describe('CLI command contracts', () => {
  it('preserves check output without a config', async () => {
    const result = await runCli(['check', 'user:user-123', '--estimated-cost', '1.25']);
    expect(result.exitCode).toBeUndefined();
    expect(JSON.parse(result.output[0] ?? '')).toEqual({
      scopeType: 'user',
      scopeKey: 'user-123',
      estimatedCost: 1.25,
    });
    expect(result.output[1]).toContain('--config');
  });

  it('preserves set output', async () => {
    const result = await runCli([
      'set',
      '--scope',
      'user:user-123',
      '--limit',
      '10',
      '--downgrade',
      '[{"from":["claude-opus-4-1"],"to":"claude-sonnet-4"}]',
      '--disable-tools',
      'search,deploy',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(JSON.parse(result.output[0] ?? '')).toEqual({
      ...validDefinition,
      policy: {
        ...validDefinition.policy,
        autoDowngrade: [{ from: ['claude-opus-4-1'], to: 'claude-sonnet-4' }],
        disableTools: ['search', 'deploy'],
      },
    });
  });

  it('preserves reset output', async () => {
    const result = await runCli(['reset', 'user:user-123']);
    expect(result.exitCode).toBeUndefined();
    expect(JSON.parse(result.output[0] ?? '')).toEqual({
      action: 'reset',
      scopeType: 'user',
      scopeKey: 'user-123',
    });
  });

  it('preserves simulation output without a config', async () => {
    const result = await runCli([
      'simulate',
      '--scope',
      'user:user-123',
      '--model',
      'gpt-4o',
      '--input-tokens',
      '100',
      '--output-tokens',
      '50',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(JSON.parse(result.output[0] ?? '')).toMatchObject({
      scope: { scopeType: 'user', scopeKey: 'user-123' },
      model: 'gpt-4o',
      estimatedInputTokens: 100,
      estimatedOutputTokens: 50,
    });
  });

  it('preserves list and report formats', async () => {
    const list = await runCli(['list', '--format', 'json'], {
      stdin: JSON.stringify([validSnapshot]),
    });
    expect(list.exitCode).toBeUndefined();
    expect(JSON.parse(list.output[0] ?? '')[0]).toEqual(validSnapshot);

    const table = await runCli(['list'], { stdin: JSON.stringify([validSnapshot]) });
    expect(table.exitCode).toBeUndefined();
    expect(table.output[0]).toContain('SCOPE');
    expect(table.output[0]).toContain('user:user-123');
    expect(table.output[0]).toContain('$10.00');

    const report = await runCli(['report'], {
      stdin: JSON.stringify({ ...validSnapshot, policy: validDefinition.policy, breachCount: 0 }),
    });
    expect(report.exitCode).toBeUndefined();
    expect(report.output[0]).toContain('Scope: user:user-123');
    expect(report.output[0]).toContain('Limit: $10.00');
  });

  it('accepts valid configuration from stdin', async () => {
    const result = await runCli(['validate-config'], {
      stdin: JSON.stringify(validDefinition),
    });
    expect(result).toEqual({
      output: ['Configuration is valid.'],
      errors: [],
      exitCode: undefined,
    });
  });

  it('checks a configured budget and includes its current state', async () => {
    const result = await runCli(
      ['check', 'user:user-123', '--estimated-cost', '1', '--config', 'budgets.json'],
      { config: JSON.stringify(validDefinition) },
    );
    expect(result.exitCode).toBeUndefined();
    expect(result.errors).toEqual([]);
    expect(JSON.parse(result.output[0] ?? '')).toMatchObject({
      allowed: true,
      action: 'allow',
      estimatedCost: 1,
      remaining: 9,
      state: {
        scopeType: 'user',
        scopeKey: 'user-123',
        limit: 10,
        spent: 0,
        state: 'active',
      },
    });
  });

  it('prices and checks a configured simulation', async () => {
    const result = await runCli(
      [
        'simulate',
        '--scope',
        'user:user-123',
        '--model',
        'gpt-4o',
        '--input-tokens',
        '1000',
        '--output-tokens',
        '500',
        '--config',
        'budgets.json',
      ],
      { config: JSON.stringify(validDefinition) },
    );
    expect(result.exitCode).toBeUndefined();
    expect(result.errors).toEqual([]);
    const simulation = JSON.parse(result.output[0] ?? '');
    expect(simulation).toMatchObject({
      scope: { scopeType: 'user', scopeKey: 'user-123' },
      model: 'gpt-4o',
      inputTokens: 1000,
      outputTokens: 500,
      result: { allowed: true, action: 'allow' },
    });
    expect(simulation.estimatedCost).toBeGreaterThan(0);
    expect(simulation.result.estimatedCost).toBe(simulation.estimatedCost);
    expect(simulation.result.remaining).toBeCloseTo(10 - simulation.estimatedCost);
  });

  it('surfaces the engine fail-closed result for an unbudgeted scope', async () => {
    const result = await runCli(
      ['check', 'org:other', '--estimated-cost', '1', '--config', 'budgets.json'],
      { config: JSON.stringify(validDefinition) },
    );
    expect(result.exitCode).toBeUndefined();
    expect(JSON.parse(result.output[0] ?? '')).toMatchObject({
      allowed: false,
      action: 'hard-stop',
      reason: 'No budget defined for scope',
    });
  });
});

describe('CLI rejection behavior', () => {
  it.each(['NaN', 'Infinity', '-Infinity', '-1', '1e999', '0x10'])(
    'rejects invalid estimated cost %s with exit 1',
    async (value) => {
      const result = await runCli(['check', 'user:user-123', '--estimated-cost', value]);
      expect(result.exitCode).toBe(1);
      expect(result.output).toEqual([]);
      expect(result.errors).toHaveLength(1);
    },
  );

  it.each([
    ['--input-tokens', 'NaN'],
    ['--input-tokens', '-1'],
    ['--input-tokens', '1.5'],
    ['--output-tokens', 'Infinity'],
    ['--output-tokens', '-1'],
    ['--output-tokens', '1.5'],
  ])('rejects invalid token option %s %s', async (option, value) => {
    const result = await runCli([
      'simulate',
      '--scope',
      'user:user-123',
      '--model',
      'gpt-4o',
      option,
      value,
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.output).toEqual([]);
  });

  it.each([
    ['--limit', '0'],
    ['--limit', '-1'],
    ['--limit', 'NaN'],
    ['--limit', 'Infinity'],
    ['--soft-cap', '-0.1'],
    ['--soft-cap', '1.1'],
    ['--hard-cap', 'NaN'],
    ['--hard-cap', 'Infinity'],
  ])('rejects invalid set option %s %s', async (option, value) => {
    const args = ['set', '--scope', 'user:user-123', '--limit', '10'];
    if (option === '--limit') {
      args[4] = value;
    } else {
      args.push(option, value);
    }
    const result = await runCli(args);
    expect(result.exitCode).toBe(1);
    expect(result.output).toEqual([]);
  });

  it('rejects soft caps above hard caps', async () => {
    const result = await runCli([
      'set',
      '--scope',
      'user:user-123',
      '--limit',
      '10',
      '--soft-cap',
      '0.9',
      '--hard-cap',
      '0.8',
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.errors.join('\n')).toContain('softCap must not exceed hardCap');
  });

  it.each([
    ['list', '--format', 'yaml'],
    ['report', '--format', 'csv'],
  ])('rejects invalid format for %s', async (command, option, format) => {
    const result = await runCli([command, option, format], {
      stdin:
        command === 'list'
          ? '[]'
          : JSON.stringify({ ...validSnapshot, policy: validDefinition.policy, breachCount: 0 }),
    });
    expect(result.exitCode).toBe(1);
    expect(result.output).toEqual([]);
    expect(result.errors[0]).toContain('Invalid format');
  });

  it.each([
    { args: ['list'], stdin: '{}' },
    { args: ['list'], stdin: '[null]' },
    { args: ['report'], stdin: '[]' },
    { args: ['report'], stdin: 'null' },
    { args: ['validate-config'], stdin: 'null' },
    { args: ['validate-config'], stdin: '[]' },
    { args: ['validate-config'], stdin: '{}' },
  ])('rejects malformed JSON shapes for $args.0', async ({ args, stdin }) => {
    const result = await runCli(args, { stdin });
    expect(result.exitCode).toBe(1);
    expect(result.output).toEqual([]);
  });

  it.each(['user:', 'invalid:key', 'nocolon', `user:${'x'.repeat(257)}`])(
    'rejects invalid scope %s',
    async (scope) => {
      const result = await runCli(['reset', scope]);
      expect(result.exitCode).toBe(1);
      expect(result.output).toEqual([]);
      expect(result.errors[0]).toContain('Invalid scope');
    },
  );

  it.each([
    { args: ['validate-config'], stdin: '{"apiKey":"super-secret",}' },
    {
      args: ['set', '--scope', 'user:user-123', '--limit', '10', '--downgrade'],
      stdin: '',
    },
  ])('does not log malformed input content', async ({ args, stdin }) => {
    const finalArgs = args[0] === 'set' ? [...args, '{"apiKey":"super-secret",}'] : args;
    const result = await runCli(finalArgs, { stdin });
    expect(result.exitCode).toBe(1);
    expect(result.errors.join('\n')).not.toContain('super-secret');
    expect(result.errors.join('\n')).not.toContain('apiKey');
  });

  it('does not log invalid configuration values', async () => {
    const result = await runCli(['validate-config'], {
      stdin: JSON.stringify({ ...validDefinition, scopeKey: 'secret-scope', limit: -1 }),
    });
    expect(result.exitCode).toBe(1);
    expect(result.errors.join('\n')).not.toContain('secret-scope');
  });

  it('sanitizes malformed config files and file read errors', async () => {
    const malformed = await runCli(['check', 'user:user-123', '--config', 'secrets.json'], {
      config: '{"apiKey":"super-secret",}',
    });
    expect(malformed.exitCode).toBe(1);
    expect(malformed.errors.join('\n')).not.toContain('super-secret');

    const unreadable = await runCli(['check', 'user:user-123', '--config', 'secrets.json'], {
      readError: new Error('super-secret'),
    });
    expect(unreadable.exitCode).toBe(1);
    expect(unreadable.errors).toEqual(['Unable to read configuration file']);
  });
});
