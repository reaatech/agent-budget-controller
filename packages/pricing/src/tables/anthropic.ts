export const anthropicPricing = {
  provider: 'anthropic',
  models: {
    'claude-opus-4-1': {
      inputPricePerMillion: 15.0,
      outputPricePerMillion: 75.0,
      cacheReadPricePerMillion: 1.5,
      cacheWritePricePerMillion: 18.75,
    },
    'claude-sonnet-4': {
      inputPricePerMillion: 3.0,
      outputPricePerMillion: 15.0,
      cacheReadPricePerMillion: 0.3,
      cacheWritePricePerMillion: 3.75,
    },
    'claude-haiku-3-5': { inputPricePerMillion: 0.25, outputPricePerMillion: 1.25 },
    'claude-opus-5-5': {
      inputPricePerMillion: 4.0,
      outputPricePerMillion: 20.0,
      cacheReadPricePerMillion: 0.2,
      cacheWritePricePerMillion: 5.0,
    },
    'claude-sonnet-5-5': {
      inputPricePerMillion: 2.0,
      outputPricePerMillion: 10.0,
      cacheReadPricePerMillion: 0.1,
      cacheWritePricePerMillion: 2.5,
    },
    'claude-opus-4-5': {
      inputPricePerMillion: 5.0,
      outputPricePerMillion: 25.0,
      cacheReadPricePerMillion: 0.5,
      cacheWritePricePerMillion: 6.25,
    },
    'claude-sonnet-4-5': {
      inputPricePerMillion: 3.0,
      outputPricePerMillion: 15.0,
      cacheReadPricePerMillion: 0.3,
      cacheWritePricePerMillion: 3.75,
    },
    'claude-haiku-4-5': {
      inputPricePerMillion: 1.0,
      outputPricePerMillion: 5.0,
      cacheReadPricePerMillion: 0.1,
      cacheWritePricePerMillion: 1.25,
    },
  },
};
