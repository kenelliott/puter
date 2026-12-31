import { expect, it, vi } from 'vitest'
import { findSales, productTerms } from '../src/market.ts'
import { pricing, saleBreakdown, type Comparable } from '../../shared/listing.ts'
import type { Transport } from '../src/openai.ts'

const today = '2026-12-31'
const product = { brand: 'TestCo', model: 'XM5', category: 'Stand mixer', specs: ['5 QT','325 W','tilt-head'] }
const identity = {
  ...product, multiple: false, confidence: 'high' as const, observation: 'Private', question: '', accessories: '',
  evidence: [{ photo: 1, detail: 'Private 5 QT and 325 W tilt-head' }],
}
const url = (n: number) => 'https://www.ebay.com/itm/' + (100000000001 + n)
const sale = {
  title: 'TestCo XM5 Stand Mixer', url: url(0), statusText: 'This listing sold on Tue, Oct 13 at 1:45 PM.',
  priceText: 'US $1,234.50', date: '2026-10-13', condition: 'Used', shipping: null, hasHiddenPrice: false, relevant: true,
}
function page(items: unknown[], urls = [sale.url]) {
  return Response.json({
    status: 'completed', usage: { input_tokens: 9000, output_tokens: 1000 },
    output: [
      { type: 'web_search_call', status: 'completed', action: { sources: urls.map((url) => ({ url })) } },
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ items }) }] },
    ],
  })
}

it('searches with public identifiers and normalized specs, discarding private fields and weak model guesses', async () => {
  expect(productTerms(identity)).toEqual(product)
  expect(productTerms({ ...identity, confidence: 'low', evidence: undefined })).toEqual({ ...product, model: '', specs: [] })
  expect(productTerms({ ...identity, brand: 'Contact@example.com' })).toBeNull()
  expect(productTerms({ ...identity, category: 'Unknown' })).toBeNull()
  expect(productTerms({ ...identity, multiple: true })).toBeNull()
  expect(productTerms({ ...identity, model: 'serial 1234567890' })?.model).toBe('')
  const send = vi.fn<Transport>(async () => page([]))
  expect((await findSales(send, null, today)).marketSearch.status).toBe('insufficient-identity')
  expect((await findSales(undefined, product, today)).marketSearch.status).toBe('unavailable')
  expect(send).not.toHaveBeenCalled()
})

it('bounds searches and includes only source-backed eBay listing links, de-duplicated across queries', async () => {
  const send = vi.fn<Transport>(async () => page([
    { ...sale, url: sale.url.replace('/itm/', '/itm/mixer/') + '?trk=1' },
    { ...sale, url: url(1), title: 'TestCo Stand Mixer XM55', priceText: '$99', shipping: 0 },
    { ...sale, url: url(2) },
  ], [sale.url + '?tracking=true', url(1)]))
  const found = await findSales(send, product, today)
  expect(found.marketSearch).toEqual({ status: 'complete', searches: 4, costCents: 7 })
  expect(found.research).toMatchObject([
    { match: 'Exact', price: 123450, url: sale.url, shipping: null },
    { match: 'Similar', price: 9900, url: url(1), shipping: 0 },
  ])
  expect(send).toHaveBeenCalledTimes(4)
  for (const [destination, options] of send.mock.calls) {
    expect(destination).toBe('https://api.openai.com/v1/responses')
    expect(JSON.parse(String(options.body))).toMatchObject({ store: false, max_tool_calls: 1, tools: [{ type: 'web_search' }] })
    expect(options.body).not.toContain('Private')
  }
})

it('rejects ended, hidden, unsupported, stale, mismatched and malformed evidence independently', async () => {
  const rows = [
    { statusText: 'Ended with 0 bids' }, { statusText: 'This listing sold on Wed, Oct 13 at 2:30 AM.' },
    { hasHiddenPrice: true }, { priceText: 'CA $120.00' }, { priceText: '$0' }, { priceText: '$2.445' },
    { date: '2023-01-01' }, { date: 'invalid' }, { date: '2027-10-13' }, { relevant: false },
    { condition: 'For parts' }, { title: 'OtherBrand XM5 Mixer' }, { title: 'TestCo Bowl' },
    { title: 'TestCo Stand Mixer 4.5 quart' }, { title: 'TestCo bowl lift stand mixer' },
    { title: 'TestCo Stand Mixer 600W' }, { title: 'TestCo Mixer replacement cord' },
    { shipping: -1 }, { url: 'https://www.ebay.com.example.invalid/itm/123456789' },
    { url: 'https://www.ebay.com/sch/123456789' }, { url: 'https://user@example.invalid' },
  ].map((change, i) => ({ ...sale, url: url(i), ...change }))
  const found = await findSales(async () => page([null, ...rows], rows.map((r) => r.url)), product, today)
  expect(found.marketSearch.status).toBe('complete')
  expect(found.research).toEqual([])
})

it('keeps repeated matches if individual requests fail and returns no estimate on outage', async () => {
  const send = vi.fn<Transport>().mockRejectedValue(new Error('Offline'))
    .mockResolvedValueOnce(page([sale])).mockResolvedValueOnce(page([sale])).mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ status: 'incomplete' }))
  const partial = await findSales(send, { ...product, model: '' }, today)
  expect(partial.research).toMatchObject([{ match: 'Similar' }])
  expect(partial.marketSearch.costCents).toBeNull()
  expect(partial.marketSearch.status).toBe('partial')
  expect(pricing(partial.research, 3)).toBeNull()
  expect((await findSales(send, product, today)).marketSearch.status).toBe('unavailable')
})

it('limits concurrency to two even when all four searches succeed', async () => {
  let pending = 0
  let peak = 0
  await findSales(async () => {
    peak = Math.max(peak, ++pending)
    await Promise.resolve()
    pending--
    return page([])
  }, product, today)
  expect(peak).toBe(2)
})

it('does not price a listing observed only once even if repeated inside that response', async () => {
  const send = vi.fn<Transport>(async () => page([])).mockResolvedValueOnce(page([sale, sale]))
  const { research, marketSearch } = await findSales(send, product, today)
  expect(marketSearch.status).toBe('complete')
  expect(research).toEqual([])
})

it('drops contradictory prices, dates and hidden offers even if another query reports a sale', async () => {
  const items = [0,1,2,3].map((i) => ({ ...sale, url: url(i) }))
  const urls = items.map((item) => item.url)
  const send = vi.fn<Transport>(async () => page(items, urls)).mockResolvedValueOnce(page([
    { ...items[0], priceText: '$60.00' },
    { ...items[1], hasHiddenPrice: true },
    { ...items[2], statusText: 'This listing sold on Wed, Oct 14 at 3:00 PM.', date: '2026-10-14' },
  ], urls))
  expect((await findSales(send, product, today)).research.map((row) => row.url)).toEqual([url(3)])
})

function samples(values: number[]): Comparable[] {
  return values.map((price, i) => ({
    source: sale.title, url: url(i), price, date: sale.date, kind: 'Sold', condition: 'Used', match: 'Similar', shipping: 500,
  }))
}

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
