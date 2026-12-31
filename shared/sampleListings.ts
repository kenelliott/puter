/** Public fixture data shared by the offline provider and read-only sample pages. */
export const sampleProduct = {
  image: 'headphones.jpg',
  brand: 'Sony',
  model: 'WH-1000XM5',
  category: 'Headphones',
  alt: 'Black Sony headphones',
}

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
