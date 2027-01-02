import { expect, it, vi } from 'vitest'
import { pricing, saleBreakdown, type Comparable } from '../../shared/listing.ts'
import { compsSales, type SoldLookup } from '../src/comps.ts'
import { responseText } from './openai-fixture.ts'
import { visionSettings, type Transport } from '../src/openai.ts'
import { openAIJudge, saleScorer, type Judge } from '../src/sale-scoring.ts'
import { productTerms, saleSubject } from '../src/market.ts'

const product = { brand: 'Acme', category: 'Stand mixer', model: 'MX150PS', specs: ['5 QT', '325 W'] }
const copy = { title: 'Acme tilt-head mixer', description: 'Red mixer with bowl', condition: 'Used',
  defects: 'Marks', agentDescription: 'Private reference' }
const today = '2026-12-31'
function row(i: number, source: string, price = 17500): Comparable {
  return { source, kind: 'Sold', url: 'https://www.ebay.com/itm/' + (123456789000 + i),
    price, match: 'Family', date: today, condition: 'Used', shipping: null }
}
function page(rows: Comparable[]) {
  return Response.json({ ok: true, source: 'ebay', site: 'US', items: rows.map(r => ({
    title: r.source, url: r.url, item_id: r.url.split('/').at(-1), price: r.price / 100, condition: 'Used',
    last_sold: today + 'T10:00:00Z', ai: { kind: 'item', junk: false },
  })) })
}

it('applies title and feature checks before inference even with an overconfident judge', async () => {
  const target = productTerms({ ...product, draft: copy, multiple: false, observation: '', question: '', accessories: '',
    confidence: 'high', evidence: [{ photo: 1, detail: '5 qt 325w' }] })!
  const listings = ['Mixer Speed Knob', 'Stand Mixer Original Empty Box', 'Mixer Bowl', 'Mixer Decal',
    'Bowl Lift Stand Mixer', '6 QT Mixer', 'Mixer Missing Motor', 'Mixer w/ Bowl'].map((title, i) =>
    row(i, 'Acme MX150PS ' + title))
  const judge = vi.fn<Judge>().mockResolvedValue(['strong'])
  const result = await compsSales(async () => page(listings), target, today, undefined, saleScorer(judge, target, copy))
  expect(judge).toHaveBeenCalledTimes(1)
  expect(result.research).toMatchObject([{ source: listings[7].source, match: 'Exact', rating: { score: 100 } }])
  expect(saleSubject('Headphones', 'Case for Acme MX150PS Headphones')).toBeNull()
  expect(saleSubject('Case', 'Case for Acme Headphones')).toBe('Case for Acme Headphones')
})

it('distinguishes accessories sold separately from extras included with a complete item', () => {
  for (const part of ['Original Travel Case', 'Earpads', 'Ear Cushions', 'Headband', 'Left Hinge', 'Left ear cup']) {
    expect(saleSubject('Headphones', 'Acme WH-1000XM5 Headphones ' + part)).toBeNull()
  }
  for (const title of ['Headphones with carry case', 'Headphones w/ USB Cable', 'Headphones + new ear pads',
    'Headphones 30h Battery Life']) {
    expect(saleSubject('Headphones', title)).toBeTruthy()
  }
  expect(saleSubject('Travel case', 'Acme Travel Case for Headphones')).toBeTruthy()
  expect(saleSubject('Camera', 'Acme Camera Battery Charger')).toBeNull()
})

it('requires OpenAI confirmation for ambiguous suffixes and distinguishes measurements from model codes', async () => {
  const target = { brand: 'Acme', category: 'Projector', model: 'AB123', specs: ['120 W'], variant: 'short-throw' }
  const sales = ['120 Watt Pro Projector AB123', 'Projector Sandstone 120 W Short-Throw AB123',
    'AB123 Projector - Graphite', 'AB123 Projector Portable Short-Throw',
    'AB123 Projector - Remote'].map((title, i) => row(i, 'Acme ' + title))
  const lookup = async () => page(sales)
  const judge = vi.fn<Judge>().mockResolvedValue(['strong', 'strong', 'comparable', 'comparable', 'different'])
  const scored = await compsSales(lookup, target, today, undefined, saleScorer(judge, target, undefined))
  expect(saleBreakdown(scored.research).used.map(item => item.source)).toEqual(sales.slice(0, 4).map(item => item.source))
  expect(scored.research.at(-1)?.rating?.score).toBe(0)
  const offline = await compsSales(lookup, target, today)
  expect(offline.research.map(item => item.source)).toEqual([sales[0].source])
  const unavailable = saleScorer(async () => { throw new Error('offline') }, target, undefined)
  const fallback = await compsSales(lookup, target, today, undefined, unavailable)
  expect(fallback.research.map(item => item.source)).toEqual([sales[0].source])
})

it('keeps weak matches for inspection but broadens and prices only qualified sales', async () => {
  const exact = [row(1, 'Acme MX150PS Mixer'), row(2, 'Acme MX150PS Mixer Read', 1400),
    row(3, 'Acme MX150PS Mixer Feet', 2300)]
  const family = [row(4, 'Acme MX150 Mixer', 15000), row(5, 'Acme MX150AB Mixer 5 QT 325 W', 21000)]
  const lookup = vi.fn<SoldLookup>().mockResolvedValueOnce(page(exact)).mockResolvedValueOnce(page([...exact, ...family]))
  const judge = vi.fn<Judge>().mockResolvedValueOnce(['strong', 'unclear', 'different'])
    .mockResolvedValueOnce(['comparable', 'strong'])
  const { research } = await compsSales(lookup, product, today, undefined, saleScorer(judge, product, copy))
  expect(lookup).toHaveBeenCalledTimes(2)
  expect(judge.mock.calls.flatMap(([, batch]) => batch)).toEqual([...exact, ...family].map(r => r.source))
  expect(research.map(r => r.rating?.score)).toEqual([100, 94, 85, 40, 0])
  expect(saleBreakdown(research).used.map(r => r.match)).toEqual(['Exact', 'Family', 'Family'])
  expect(pricing(research, 3)).toMatchObject({ median: 17500, count: 3 })
  expect(pricing(research.slice(1), 3)).toBeNull()
})

const settings = visionSettings.parse({ model: 'gpt-4.1-mini-2025-04-14', limitCents: 25 })
const counted = () => Response.json({ input_tokens: 120 })

it('reserves one OpenAI request for distinct public titles without sale prices or private details', async () => {
  const send = vi.fn<Transport>().mockResolvedValueOnce(counted())
    .mockResolvedValueOnce(Response.json(responseText('{"sale_0":"strong","sale_1":"different"}')))
  const reserve = vi.fn(async () => true)
  const record = vi.fn()
  const score = saleScorer(openAIJudge({ settings, send }, 0, reserve, record), product, copy)
  const sale = row(1, 'Acme MX150 mixer with accessories')
  const box = row(3, 'Empty box')
  await score([sale, { ...sale, url: row(2, '').url }, box])
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[0][0]).toBe('https://api.openai.com/v1/responses/input_tokens')
  expect(reserve).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'scoring', heldCents: 1, outcome: 'pending' }))
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'scoring', costCents: 1, heldCents: 0 }))
  const [url, options] = send.mock.calls[1]
  expect(url).toBe('https://api.openai.com/v1/responses')
  expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' } })
  const body = JSON.parse(String(options.body))
  expect(body).toMatchObject({ model: settings.model, store: false, max_output_tokens: 256,
    text: { format: { type: 'json_schema', strict: true, name: 'sale_relevance' } } })
  expect(body).not.toHaveProperty('tools')
  expect(JSON.parse(body.input[0].content[0].text)).toEqual({
    target: { ...product, title: copy.title, description: copy.description },
    soldTitles: { sale_0: sale.source, sale_1: box.source },
  })
  expect(sale.rating).toEqual({ method: 'OpenAI', score: 90 })
  expect(box.rating).toEqual({ method: 'OpenAI', score: 0 })
})

it.each([() => new Response('Unavailable', { status: 503 }), () => Response.json({ status: 'incomplete' }),
  () => Response.json(responseText('{"sale_0":"strong","score":100}')),
  () => { throw new Error('Timeout') }])('falls back once per draft on failed or invalid inference', async (reply) => {
  const send = vi.fn<Transport>().mockResolvedValueOnce(counted()).mockImplementationOnce(async () => reply())
  const record = vi.fn()
  const score = saleScorer(openAIJudge({ settings, send }, 0, async () => true, record), product, undefined)
  const rows = [row(1, 'Acme MX150 5 QT Mixer'), row(2, 'Acme MX150 Mixer')]
  await score(rows)
  await score([row(3, 'Another mixer')])
  expect(send).toHaveBeenCalledTimes(2)
  expect(record).toHaveBeenCalledOnce()
  expect(rows.map(r => r.rating)).toEqual([{ method: 'Rules', score: 82 }, { method: 'Rules', score: 80 }])
})

it('falls back before generation on budget exhaustion or a lost claim', async () => {
  for (const spent of [0, settings.limitCents]) {
    const send = vi.fn<Transport>().mockResolvedValueOnce(counted())
    const score = saleScorer(openAIJudge({ settings, send }, spent, async () => false, vi.fn()), product, undefined)
    const sale = row(1, 'Acme MX150 Mixer')
    await score([sale])
    expect(send).toHaveBeenCalledTimes(spent ? 0 : 1)
    expect(sale.rating?.method).toBe('Rules')
  }
})

it('allows a cold start on the first title and keeps all requests within the draft budget', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => new AbortController().signal)
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  try {
    const finishTimes = [28_000, 40_000, 50_000]
    const score = saleScorer(async () => {
      clock.mockReturnValue(finishTimes.shift()!)
      return ['strong']
    }, product, copy)
    const rows = [1, 2, 3, 4].map(i => row(i, 'Mixer ' + i))
    for (const sale of rows) await score([sale])
    expect(timeout.mock.calls).toEqual([[30_000], [15_000], [10_000]])
    expect(rows.map(r => r.rating?.method)).toEqual(['OpenAI', 'OpenAI', 'OpenAI', 'Rules'])
  } finally {
    clock.mockRestore()
    timeout.mockRestore()
  }
})

it('bounds a draft to 32 distinct titles in sequential batches across pages and reuses repeated titles', async () => {
  let active = false
  const judge = vi.fn<Judge>(async (_, titles) => {
    expect(active).toBe(false)
    active = true
    await Promise.resolve()
    active = false
    return titles.map(() => 'strong' as const)
  })
  const score = saleScorer(judge, product, copy)
  const sales = Array.from({ length: 36 }, (_, i) => row(i, 'Mixer ' + i))
  await score(sales.slice(0, 5))
  await score([...sales, row(37, 'Mixer 1')])
  expect(judge.mock.calls.map(([, titles]) => titles.length)).toEqual([5, 8, 8, 8, 3])
  expect(new Set(judge.mock.calls.flatMap(([, titles]) => titles)).size).toBe(32)
  expect(sales.filter(r => r.rating?.method === 'Rules')).toHaveLength(4)
})
