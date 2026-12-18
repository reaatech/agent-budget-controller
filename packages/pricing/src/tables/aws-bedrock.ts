export const awsBedrockPricing = {
  provider: 'aws-bedrock',
  models: {
    'claude-3-sonnet': { inputPricePerMillion: 3.0, outputPricePerMillion: 15.0 },
    'claude-3-haiku': { inputPricePerMillion: 0.25, outputPricePerMillion: 1.25 },
    'llama-3': { inputPricePerMillion: 0.5, outputPricePerMillion: 0.7 },
    'mistral-large': { inputPricePerMillion: 4.0, outputPricePerMillion: 12.0 },
    'amazon.nova-micro-v1:0': {
      inputPricePerMillion: 0.035,
      outputPricePerMillion: 0.14,
      cacheReadPricePerMillion: 0.00875,
      cacheWritePricePerMillion: 0,
    },
    'amazon.nova-lite-v1:0': {
      inputPricePerMillion: 0.06,
      outputPricePerMillion: 0.24,
      cacheReadPricePerMillion: 0.015,
      cacheWritePricePerMillion: 0,
    },
    'amazon.nova-pro-v1:0': {
      inputPricePerMillion: 0.8,
      outputPricePerMillion: 3.2,
      cacheReadPricePerMillion: 0.2,
      cacheWritePricePerMillion: 0,
    },
    'global.amazon.nova-2-lite-v1:0': {
      inputPricePerMillion: 0.3,
      outputPricePerMillion: 2.5,
      cacheReadPricePerMillion: 0.075,
      cacheWritePricePerMillion: 0,
    },
  },
};
