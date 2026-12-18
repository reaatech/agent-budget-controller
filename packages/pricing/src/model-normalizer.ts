export class ModelNormalizer {
  private aliases: Map<string, Map<string, string>> = new Map();

  constructor() {
    this.registerDefaults();
  }

  private registerDefaults(): void {
    this.registerAlias('anthropic', 'claude-3-opus', 'claude-opus-4-1');
    this.registerAlias('anthropic', 'claude-3-sonnet', 'claude-sonnet-4');
    this.registerAlias('anthropic', 'claude-3-haiku', 'claude-haiku-3-5');
    this.registerAlias('openai', 'gpt-4.1-2025-04-14', 'gpt-4.1');
    this.registerAlias('openai', 'gpt-4.1-mini-2025-04-14', 'gpt-4.1-mini');
    this.registerAlias('openai', 'gpt-4o-2024-08-06', 'gpt-4o');
    this.registerAlias('openai', 'gpt-4o-2024-11-20', 'gpt-4o');
    this.registerAlias('openai', 'gpt-4o-mini-2024-07-18', 'gpt-4o-mini');
  }

  registerAlias(provider: string, alias: string, canonical: string): void {
    if (!this.aliases.has(provider)) {
      this.aliases.set(provider, new Map());
    }
    this.aliases.get(provider)?.set(alias.toLowerCase(), canonical);
  }

  normalize(modelId: string, provider?: string): string {
    const lower = modelId.toLowerCase();
    if (provider && this.aliases.has(provider)) {
      const canonical = this.aliases.get(provider)?.get(lower);
      if (canonical) return canonical;
    }
    // Try all providers if no provider specified
    for (const [, providerAliases] of this.aliases) {
      const canonical = providerAliases.get(lower);
      if (canonical) return canonical;
    }
    return modelId;
  }
}
