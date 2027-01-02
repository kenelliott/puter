/** Synthetic Responses API envelope for the worker's tool-free requests. */
export function responseText(text: string) {
  return {
    status: 'completed',
    output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] }],
    usage: { input_tokens: 120, output_tokens: 15 },
  }
}
