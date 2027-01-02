// Fixed development destination. Requests cannot override these settings.
export const localOllama = {
  endpoint: 'http://host.docker.internal:11434/api/chat',
  model: 'qwen3:8b',
  // Changing the context or thread count between chat and scoring can
  // make Ollama reload the same model on every switch.
  options: { num_ctx: 8192, num_thread: 2 },
} as const
