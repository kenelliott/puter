// Synthetic provider response. All tests use injected in-memory transports.
export function specificationExample({
  url = 'https://www.kitchenaid.com/products/mixer.html',
  source = url, title = 'KitchenAid MX-42 Stand Mixer',
  text = 'Capacity | 5 qt\nPower | 325 W\nSource', cited = true,
}: { url?: string; source?: string; title?: string; text?: string; cited?: boolean } = {}) {
  return {
    status: 'completed', usage: { input_tokens: 10000, output_tokens: 500 },
    output: [
      { type: 'web_search_call', status: 'completed', action: { type: 'search', sources: [{ type: 'url', url: source }] } },
      { type: 'message', status: 'completed', content: [{
        type: 'output_text', text, annotations: cited ? [{ type: 'url_citation', title, url }] : [],
      }] },
    ],
  }
}
