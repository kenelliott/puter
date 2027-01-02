// A fixed destination and model keep requests and safe diagnostics in sync.
// Only the development worker adds authorization.
export const openAI = {
  endpoint: 'https://api.openai.com/v1/responses',
  model: 'gpt-4.1-mini-2025-04-14',
} as const
