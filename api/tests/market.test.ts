import { expect, it } from 'vitest'
import { conflictingVariant, matchesVariant, productTerms, saleSubject } from '../src/market.ts'
import { pricing, saleBreakdown, type Comparable } from '../../shared/listing.ts'

const product = { brand: 'TestCo', model: 'XM5', category: 'Stand mixer', specs: ['5 QT','325 W','tilt-head'] }
const identity = {
  ...product, multiple: false, confidence: 'high' as const, observation: 'Private', question: '', accessories: '',
  evidence: [{ photo: 1, detail: 'Private 5 QT and 325 W tilt-head' }],
}
const url = (n: number) => 'https://www.ebay.com/itm/' + (100000000001 + n)

it('searches with public identifiers and normalized specs, discarding private fields and weak model guesses', () => {
  expect(productTerms(identity)).toEqual(product)
  expect(productTerms({ ...identity, confidence: 'low', evidence: undefined })).toEqual({ ...product, model: '', specs: [] })
  expect(productTerms({ ...identity, brand: 'Contact@example.com' })).toBeNull()
  expect(productTerms({ ...identity, category: 'Unknown' })).toBeNull()
  expect(productTerms({ ...identity, multiple: true })).toBeNull()
  expect(productTerms({ ...identity, model: 'serial 1234567890' })?.model).toBe('')
})

it('uses labeled design evidence across categories and ignores incidental hyphens', () => {
  const result = productTerms({ ...identity, category: 'Tent', evidence: [
    { photo: 1, detail: 'Variant: double wall. Separate layers are visible.' },
    { photo: 2, detail: 'Close-up of the water-resistant fabric.' },
  ] })!
  expect(result.specs).toEqual(['double wall'])
  expect(matchesVariant(result.specs, 'TestCo double-wall tent')).toBe(true)
  expect(matchesVariant(result.specs, 'TestCo single wall tent')).toBe(false)
  const target = { ...result, variant: 'double-wall' }
  expect(conflictingVariant('TestCo AB100 single-wall tent', target)).toBe(true)
  expect(conflictingVariant('TestCo AB100 dark blue tent', target)).toBe(false)
  expect(conflictingVariant('TestCo tent', target)).toBe(false)
  expect(saleSubject('Sander', 'TestCo sanding disc AB100 orbital sander')).toBeNull()
  expect(saleSubject('Drill', 'TestCo 120 W drill with bits')).toContain('drill')
})

function samples(values: number[]): Comparable[] {
  return values.map((price, i) => ({
    source: 'TestCo XM5 Stand Mixer', url: url(i), price, date: '2026-10-13', kind: 'Sold', condition: 'Used', match: 'Similar', shipping: 500,
  }))
}

it.each([
  [1, 100], [1249, 1200], [1250, 1300], [4999, 5000], [5000, 5000],
  [5001, 5000], [5249, 5000], [5250, 5500], [18748, 18500], [20750, 21000],
])('rounds a %i-cent suggestion to %i cents without changing sold prices', (price, recommended) => {
  expect(pricing(samples([price]))).toMatchObject({ low: price, high: price, median: price, recommended })
})

it('applies the threshold independently after each adjustment, including half-cent medians', () => {
  expect(pricing(samples([5200]))).toMatchObject({ quick: 4700, recommended: 5000, highAsk: 5500 })
  expect(pricing(samples([4900]))).toMatchObject({ quick: 4400, recommended: 4900, highAsk: 5500 })
  expect(pricing(samples([5249, 5250]))).toMatchObject({ median: 5250, recommended: 5000 })
  expect(pricing(samples([2_147_483_647]))?.highAsk).toBe(2_147_483_500)
})

it('rejects extreme price ratios when a wide absolute deviation would allow even a zero price', () => {
  const rows = samples([1500,3999,10000,14500,15000,19000,21000,23500,26000,30000,59000])
  expect([...saleBreakdown(rows).outliers].map((row) => row.price)).toEqual([1500,3999,59000])
  expect(pricing(rows)?.median).toBe(20000)
})

it('uses the median after trimming both tails and ignores duplicate links, asking prices and shipping', () => {
  const rows = samples([100, 9500, 10000, 11000, 11500, 50000])
  const { used, outliers } = saleBreakdown([...rows, { ...rows[1], url: url(1) + '?abc' }, { ...rows[2], kind: 'Asking' }])
  expect(used.map((r) => r.price)).toEqual([9500, 10000, 11000, 11500])
  expect([...outliers].map((r) => r.price)).toEqual([100, 50000])
  expect(pricing(rows)).toMatchObject({ count: 4, median: 10500, low: 9500, high: 11500, confidence: 'Low' })
  expect(pricing(samples([100,100,100,110,500]))?.count).toBe(4)
  expect(pricing(samples([100,100,100,500]))?.count).toBe(4)
  const exact = samples([100,110,120,130,140,150,150,150])
  expect(pricing(exact)?.confidence).toBe('Moderate')
  exact.slice(0, 5).forEach((row) => { row.match = 'Exact' })
  expect(pricing(exact)).toMatchObject({ count: 5, median: 120 })
})
