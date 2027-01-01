/** Seller gestures only. No content script or Facebook network client. */
export const createItem = 'https://www.facebook.com/marketplace/create/item'

export function price(cents: number) {
  return (cents / 100).toFixed(cents % 100 ? 2 : 0)
}

// Drag events cannot await a network read. Require a recent successful catalog check.
export function freshDrag(checkedAt: number) {
  return navigator.onLine !== false && performance.now() - checkedAt <= 5000
}

export function download(sku: string, index: number, url: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = sku + '-' + String(index + 1).padStart(2, '0') + '.jpg'
  link.click()
}
