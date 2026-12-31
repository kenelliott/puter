/** The offline provider and its read-only listing pages use the same synthetic records. */
export const sampleListings = [16000, 18000, 20000, 26000].map((price, i) => ({
  source: 'Sample listing ' + (i + 1),
  url: '/?sample-listing=xm5-' + (i + 1),
  price,
  shipping: 0,
  kind: i === 3 ? 'Asking' as const : 'Sold' as const,
  match: 'Exact' as const,
  condition: 'Good',
  date: '2026-12-2' + i,
}))
