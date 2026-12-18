export const openaiPricing = {
  provider: 'openai',
  models: {
    'gpt-4': { inputPricePerMillion: 30.0, outputPricePerMillion: 60.0 },
    'gpt-4-mini': { inputPricePerMillion: 0.15, outputPricePerMillion: 0.6 },
    'gpt-4-turbo': { inputPricePerMillion: 10.0, outputPricePerMillion: 30.0 },
    'gpt-4.1': {
      inputPricePerMillion: 2.0,
      outputPricePerMillion: 8.0,
      cacheReadPricePerMillion: 0.5,
    },
    'gpt-4.1-mini': {
      inputPricePerMillion: 0.4,
      outputPricePerMillion: 1.6,
      cacheReadPricePerMillion: 0.1,
    },
    'gpt-4o': {
      inputPricePerMillion: 2.5,
      outputPricePerMillion: 10.0,
      cacheReadPricePerMillion: 1.25,
    },
    'gpt-4o-mini': {
      inputPricePerMillion: 0.15,
      outputPricePerMillion: 0.6,
      cacheReadPricePerMillion: 0.075,
    },
    'gpt-6.3-astra': {
      inputPricePerMillion: 8.0,
      outputPricePerMillion: 40.0,
      cacheReadPricePerMillion: 0.4,
      cacheWritePricePerMillion: 10.0,
    },
    'gpt-6.2-sol': {
      inputPricePerMillion: 2.0,
      outputPricePerMillion: 10.0,
      cacheReadPricePerMillion: 0.1,
      cacheWritePricePerMillion: 2.5,
    },
    'gpt-6.1-terra': {
      inputPricePerMillion: 1.0,
      outputPricePerMillion: 5.0,
      cacheReadPricePerMillion: 0.05,
      cacheWritePricePerMillion: 1.25,
    },
    'gpt-6-luna': {
      inputPricePerMillion: 0.1,
      outputPricePerMillion: 0.5,
      cacheReadPricePerMillion: 0.01,
      cacheWritePricePerMillion: 0.125,
    },
    o1: { inputPricePerMillion: 15.0, outputPricePerMillion: 60.0 },
    o3: { inputPricePerMillion: 15.0, outputPricePerMillion: 60.0 },
  },
};
