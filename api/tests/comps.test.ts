import { expect, it, vi } from 'vitest'
import { compsSales, devSoldLookup, type SoldLookup } from '../src/comps.ts'
import { pricing } from '../../shared/listing.ts'

const today = '2026-12-31'
const product = { brand: 'Example', category: 'Stand mixer', model: '', specs: ['5 QT', '325 W'] }
const row = {
  item_id: '123456789012', title: 'Example Art 5-Quart Stand Mixer 325W', condition: 'Used', price: 152.99,
  last_sold: '2026-12-25T10:06:00Z', url: 'https://www.ebay.com/itm/123456789012?tracking=1',
  ai: { kind: 'item', junk: false },
}
const page = (items: unknown[], patch = {}) => Response.json({ ok: true, source: 'ebay', site: 'US', items, ...patch })
const variant = { ...product, model: 'KSM150PACS' }
function sold(index: number, model: string, price = 160) {
  const item_id = String(123456789012 + index)
  return { ...row, item_id, price, url: 'https://www.ebay.com/itm/' + item_id,
    title: 'Example ' + model + ' 5 QT Stand Mixer' }
}

it.each([
  ['Cordless drill', 'Drill', 'Chuck'],
  ['Photo printer', 'Printer', 'Tray'],
  ['Espresso machine', 'Machine', 'Gasket'],
  ['Projector', 'Projector', 'Remote'],
])('requires the main product and keeps included extras separate for %s', async (category, noun, part) => {
  const model = 'AB123XY'
  const titles = [noun, noun + ' with ' + part, noun + ' + extras', noun + ' ' + part,
    part + ' for ' + noun, part, 'Other product with ' + noun]
  const items = titles.map((name, i) => ({ ...sold(i, model), title: 'Example ' + model + ' ' + name }))
  const { research } = await compsSales(async () => page(items), { brand: 'Example', category, model, specs: [] }, today)
  expect(research.map(r => r.source)).toEqual(items.slice(0, 3).map(item => item.title))
  const accessory = await compsSales(async () => page([items[3]]),
    { brand: 'Example', category: noun + ' ' + part, model, specs: [] }, today)
  expect(accessory.research).toMatchObject([{ match: 'Exact', source: items[3].title }])
})

it('recognizes spaced brands and revision suffixes without admitting other model numbers or accessories', async () => {
  const titles = ['Kitchen Aid Artisan Mixer KSM150 w/Attachments', 'KitchenAid Stand Mixer KSM150PS0B1 w/ Bowl',
    'KitchenAid Artisan Stand Mixer KSM150PSAQ0', 'KitchenAid KSM1500 5 qt Stand Mixer',
    'KitchenAid KSM160 5 qt Stand Mixer', 'KitchenAid KSM150 Mixer Bowl 5 qt']
  const rows = titles.map((title, index) => ({ ...sold(index, ''), title }))
  const lookup = vi.fn<SoldLookup>().mockResolvedValueOnce(page([])).mockResolvedValueOnce(page(rows))
    .mockResolvedValueOnce(page(rows))
  const { research } = await compsSales(lookup, { ...variant, brand: 'KitchenAid' }, today)
  expect(research.map(r => r.source)).toEqual(titles.slice(0, 3))
  expect(research.every(r => r.match === 'Family')).toBe(true)
})

it('prices the mixer even when the provider mislabels a majority of family accessories as whole items', async () => {
  const parts = [
    '5 QT Stainless Steel Mixing Bowl with Handle',
    'Mixer Bowl 5 Qt Stainless Steel Tilt Head',
    '5 Qt Mixing Bowl Artisan Tilt-Head Stand Mixer',
    'Tilt Head Mixer 5 Qt Stainless Steel Mixing Bowl w Pour Shield',
    'Mixer Bowl Whisk Dough Hook Flat Beater',
    'Stand Mixer Dough Hook',
    'Stand Mixer Motor Assembly',
  ]
  const items = [10,15,18,19,20,21,22,22.99,24,25,26,28,30,33,35,50].map((price, i) => ({
    ...sold(i,'KSM150',price), title: 'Example KSM150 ' + parts[i % parts.length],
  }))
  const mixers = ['Pink Tilt-Head Stand Mixer 325 W', 'Stand Mixer w/ Bowl and Whisk', 'Artisan Mixer + attachments']
    .map((name, i) => ({ ...sold(i+20,'KSM150',[125,175,210][i]), title: 'Example KSM150 ' + name }))
  const lookup = vi.fn<SoldLookup>().mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([...items, ...mixers]))
  const { research } = await compsSales(lookup, variant, today)
  expect(pricing(research, 3)).toMatchObject({ recommended: 17500, count: 3, low: 12500 })
  expect(research.map(sale => sale.source)).toEqual(mixers.map(item => item.title))
  expect(lookup).toHaveBeenCalledTimes(2)
})

it('keeps broadening when exact or family codes refer to attachments and filters category results too', async () => {
  const item = (i: number, name: string) => ({ ...sold(i, ''), title: 'Example ' + name })
  const lookup = vi.fn<SoldLookup>()
    .mockResolvedValueOnce(page([item(1,'KSM150PACS Replacement Bowl'), item(2,'KSM150PACS Stand Mixer Beater'),
      item(3,'KSM150PACS Mixer Base'), item(4,'KSM150PACS 5qt Mixer Bowl')]))
    .mockResolvedValueOnce(page([item(5,'Whisk for KSM150 Stand Mixer'), item(6,'Stand Mixer w/KSM150 Bowl'),
      item(7,'KSM150 Bowl-Lift Stand Mixer')]))
    .mockResolvedValueOnce(page([item(8,'5 QT Stand Mixer Cover'), item(9,'5 QT Stand Mixer with Bowl'),
      item(10,'5 QT Stand Mixer W/Attachments'), item(11,'5 QT Stand Mixer, Bowl + 3 Tools'),
      item(12,'KSM150 Stand Mixer with 6 qt Bowl'), item(13,'KSM150 Stand Mixer Motor')]))
  const { research } = await compsSales(lookup, variant, today)
  expect(lookup).toHaveBeenCalledTimes(3)
  expect(research.map(r => r.match)).toEqual(['Family', 'Similar', 'Similar', 'Similar'])
  expect(research[0].source).toContain('Bowl-Lift')
})

it('does not treat an accessory as a mismatch when the bowl itself is being priced', async () => {
  const bowl = { ...sold(1, variant.model), title: 'Example KSM150PACS 5qt Stand Mixer Bowl' }
  const result = await compsSales(async () => page([bowl]), { ...variant, category: 'Stand mixer bowl' }, today)
  expect(result.research).toMatchObject([{ source: bowl.title, match: 'Exact' }])
})

it('stops at three qualifying exact sales and skips every broader query', async () => {
  const lookup = vi.fn(async () => page([1, 2, 3].map(i => sold(i, variant.model))))
  const result = await compsSales(lookup, variant, today)
  expect(lookup).toHaveBeenCalledExactlyOnceWith('Example KSM150PACS')
  expect(result.research.map(r => r.match)).toEqual(['Exact', 'Exact', 'Exact'])
})

it('widens an empty exact search to the family without accepting a longer numeric model or conflicting size', async () => {
  const lookup = vi.fn<SoldLookup>().mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([
    sold(1,'KSM150'), sold(2,'KSM150PSER'), sold(3,'KSM-150PA'), sold(4,'KSM1500'),
    { ...sold(5,'KSM150'), title: 'Example KSM150 6 QT Stand Mixer' },
  ]))
  const result = await compsSales(lookup, variant, today)
  expect(lookup.mock.calls).toEqual([['Example KSM150PACS'], ['Example KSM150']])
  expect(result.research.map(r => r.match)).toEqual(['Family', 'Family', 'Family'])
  expect(result.marketSearch).toMatchObject({ searches: 2, returned: 5, status: 'complete' })
})

it('combines sparse pages, deduplicates by listing, and preserves the strongest match and known mechanism', async () => {
  const lookup = vi.fn<SoldLookup>()
    .mockResolvedValueOnce(page([sold(1, variant.model), sold(1, variant.model), sold(2, 'KSM150')]))
    .mockResolvedValueOnce(page([sold(1,'KSM150 Tilt Head'), sold(2,'KSM150PS Tilt Head'), sold(3,'KSM150 Bowl Lift')]))
    .mockResolvedValueOnce(page([sold(4,'Other Tilt Head'), sold(5,'Other'), sold(6,'Other Bowl Lift'), sold(7,variant.model)]))
  const result = await compsSales(lookup, { ...variant, specs: [...variant.specs, 'Tilt-Head'] }, today)
  expect(lookup.mock.calls).toEqual([['Example KSM150PACS'], ['Example KSM150'], ['Example Stand mixer 5 qt']])
  expect(result.marketSearch).toMatchObject({ searches: 3, returned: 10, status: 'complete' })
  expect(result.research.map(r => r.match)).toEqual(['Exact', 'Exact', 'Family', 'Similar'])
})

it('broadens after outlier filtering and does not count incompatible models as exact', async () => {
  const lookup = vi.fn<SoldLookup>()
    .mockResolvedValueOnce(page([1, 2, 150, 850, 900].map((price, i) => sold(i, variant.model, price))))
    .mockResolvedValueOnce(page([sold(10,'KSM150'), sold(11,'KSM150PS')]))
  const result = await compsSales(lookup, variant, today)
  expect(lookup).toHaveBeenCalledTimes(2)
  expect(result.research).toHaveLength(7)
})

it('keeps earlier evidence and stops on a failed fallback', async () => {
  const lookup = vi.fn<SoldLookup>().mockResolvedValueOnce(page([sold(1, variant.model)]))
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
  const result = await compsSales(lookup, variant, today)
  expect(result.marketSearch).toMatchObject({ status: 'partial', searches: 2, returned: 1 })
  expect(result.research).toMatchObject([{ match: 'Exact' }])
  expect(lookup).toHaveBeenCalledTimes(2)
})

it('only reads an enabled dev secret and confines it to a single direct sold request', async () => {
  const read = vi.fn(() => 'synthetic')
  const send = vi.fn<typeof fetch>(async () => page([row, row]))
  expect(devSoldLookup('dev', true, undefined, read, send)).toBeUndefined()
  expect(devSoldLookup('test', false, 'false', read, send)).toBeUndefined()
  for (const mode of ['test', 'production', undefined]) expect(() => devSoldLookup(mode, true, 'true', read, send)).toThrow()
  expect(() => devSoldLookup('dev', false, 'true', read, send)).toThrow()
  expect(() => devSoldLookup('dev', true, 'yes', read, send)).toThrow()
  expect(read).not.toHaveBeenCalled()
  for (const key of ['', 'invalid token']) expect(() => devSoldLookup('dev', true, 'true', () => key, send)).toThrow()
  const lookup = devSoldLookup('dev', true, 'true', read, send)
  const found = await compsSales(lookup, product, today)
  expect(send).toHaveBeenCalledTimes(1)
  const [url, options] = send.mock.calls[0]
  expect(String(url)).toBe('https://api.compsapi.com/v1/sold?q=Example+Stand+mixer+5+qt&days=90&site=US&condition=used&size=240&ai=1')
  expect(options).toMatchObject({ redirect: 'error', headers: { 'X-API-Key': 'synthetic' } })
  expect(options?.body).toBeUndefined()
  expect(found.marketSearch).toMatchObject({ status: 'complete', provider: 'compsapi', searches: 1, returned: 2 })
  expect(found.research).toEqual([{
    kind: 'Sold', condition: 'Used', match: 'Similar', source: row.title, price: 15299, shipping: null,
    url: 'https://www.ebay.com/itm/123456789012', date: '2026-12-25',
  }])
})

it('only accepts exact model tokens, while preserving known shipping and integer cents', async () => {
  const lookup = vi.fn<SoldLookup>(async () => page([
    { ...row, title: 'Example MX420 Mixer' }, { ...row, title: 'Example MX-42 Mixer', shipping_cost: 12.05 },
  ]))
  const found = await compsSales(lookup, { ...product, model: 'MX-42' }, today)
  expect(lookup.mock.calls).toEqual([['Example MX-42'], ['Example Stand mixer 5 qt']])
  expect(found.research).toMatchObject([{ match: 'Exact', source: 'Example MX-42 Mixer', shipping: 1205 }])
})

it('requires an identified mechanism on similar products without sending it as an additional query', async () => {
  const items = ['Tilt-Head', 'Bowl Lift', ''].map((style, index) => ({
    ...row, title: 'Example ' + style + ' 5 Qt Stand Mixer', item_id: '10000000000' + index,
    url: 'https://www.ebay.com/itm/10000000000' + index,
  }))
  const lookup = vi.fn<SoldLookup>(async () => page(items))
  const result = await compsSales(lookup, { ...product, specs: [...product.specs, 'tilt head'] }, today)
  expect(lookup).toHaveBeenCalledExactlyOnceWith('Example Stand mixer 5 qt')
  expect(result.research).toMatchObject([{ source: items[0].title }])
})

it('keeps fractional capacities distinct from larger sizes and ignores missing labels', async () => {
  const lookup = async () => page([{ ...row, title: 'Example 4.5-Quart Stand Mixer' },
    { ...row, title: 'Example 45qt Stand Mixer' }])
  const found = await compsSales(lookup, { ...product, specs: ['4.5 qt'] }, today)
  expect(found.research).toMatchObject([{ source: 'Example 4.5-Quart Stand Mixer' }])
  const offline = await compsSales(async () => page([{ ...row, ai: null }]), product, today)
  expect(offline.marketSearch.status).toBe('unavailable')
})

it('rejects mismatched items, invalid amounts and links, stale sales and missing classifications', async () => {
  const rows = [
    { item_id: '123456789099' }, { url: 'https://example.invalid/itm/123456789012' }, { currency: 'CAD' },
    { title: 'Example 4.5QT stand mixer' }, { title: 'Example Stand Mixer 5 qt 600W' }, { title: 'Example Mixer Bowl 5 qt' },
    { title: 'Example Stand Mixer 5 qt not working' }, { title: 'Other stand mixer 5 qt' }, { title: 'Example Stand Mixer' },
    { last_sold: '2027-01-01T00:00:00Z' }, { last_sold: '2025-01-01T00:00:00Z' },
    { condition: 'New' }, { ai: null }, { ai: { kind: 'accessory', junk: true } },
    { price: 1.001 }, { price: 0 }, { shipping_cost: -1 },
  ].map((change) => ({ ...row, ...change }))
  expect((await compsSales(async () => page(rows), product, today)).research).toEqual([])
  const broad = await compsSales(async () => page([row]), { ...product, specs: [] }, today)
  expect(broad.research).toHaveLength(1)
})

it('skips ambiguous products, never retries failures or treats an unexpected market as USD', async () => {
  const lookup = vi.fn<SoldLookup>().mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response(null, { status: 429 })).mockResolvedValueOnce(page([row], { currency: 'CAD' }))
    .mockResolvedValueOnce(page([row], { site: 'UK' }))
  expect((await compsSales(lookup, null, today)).marketSearch).toMatchObject({ status: 'insufficient-identity', searches: 0 })
  expect((await compsSales(undefined, product, today)).marketSearch).toMatchObject({ status: 'unavailable', searches: 0 })
  expect(lookup).not.toHaveBeenCalled()
  for (let i = 1; i <= 4; i++) {
    expect(await compsSales(lookup, product, today)).toMatchObject({
      research: [], marketSearch: { status: 'unavailable', searches: 1 },
    })
    expect(lookup).toHaveBeenCalledTimes(i)
  }
})
