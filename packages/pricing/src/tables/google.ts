export const googlePricing = {
  provider: 'google',
  models: {
    'gemini-2.0-flash': { inputPricePerMillion: 0.1, outputPricePerMillion: 0.4 },
    'gemini-2.0-pro': { inputPricePerMillion: 1.25, outputPricePerMillion: 5.0 },
    'gemini-4-carbon': {
      inputPricePerMillion: 4.0,
      outputPricePerMillion: 20.0,
      cacheReadPricePerMillion: 0.2,
    },
    'gemini-4-neon': {
      inputPricePerMillion: 3.0,
      outputPricePerMillion: 15.0,
      cacheReadPricePerMillion: 0.15,
    },
    'gemini-3.5-flash-lite': {
      inputPricePerMillion: 0.3,
      outputPricePerMillion: 2.5,
      cacheReadPricePerMillion: 0.03,
    },
    'gemini-2.5-flash-lite': {
      inputPricePerMillion: 0.1,
      outputPricePerMillion: 0.4,
      cacheReadPricePerMillion: 0.01,
    },
  },
};
