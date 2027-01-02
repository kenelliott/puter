// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { simulatorCommand, type Simulation, type SimDraft, type SimMessage } from '../../shared/simulator'
import App from './App'
import { failureSummary } from './useSimulator'

const id = (n: number) => '76000000-0000-4000-8000-' + String(n).padStart(12, '0')
const api = vi.fn<typeof fetch>()
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const field = (label: string) => screen.getByLabelText<HTMLTextAreaElement>(label)
const change = (label: string, value: string) => fireEvent.change(field(label), { target: { value } })
const command = () => JSON.parse(String(api.mock.calls.at(-1)![1]!.body))
const question = 'Is this still available?'
const timestamp = 1800000000000
const listing = { sku: 'CAP-ONE', revision: 4, title: 'Five quart mixer', price: 24055, digest: 'b'.repeat(64) }
const facts = { knowledge: 'Stainless bowl included. Operation unconfirmed.', area: 'Sherman', fulfillment: 'pickup' }
const catalog = vi.fn(() => Response.json({ items: [] }))
const message: SimMessage = { id: id(2), buyer: 'maya', at: timestamp, sender: 'buyer', body: question }
const draft = { job: id(3), source: id(2), engine: 'rules', requested: timestamp, started: false,
  proposal: { source: id(2), intent: 'availability', reply: 'Yes, it’s available.', action: 'draft', uncertainties: [],
    itemCents: null, currency: null, fulfillment: null, slot: null } } satisfies SimDraft
function response(fields: Partial<Simulation> = {}, duplicate = false) {
  const simulation: Simulation = { sku: 'mixer', version: id(1), messages: [], pending: [], drafts: [], available: true, ...fields }
  return Response.json({ simulation, duplicate })
}

beforeEach(() => {
  window.history.replaceState(null, '', '/simulator/messenger')
  vi.stubGlobal('fetch', (path: string, options: RequestInit) => {
    const request = simulatorCommand.parse(JSON.parse(String(options.body)))
    if (request.action !== 'catalog') return api(path, options)
    expect(path).toBe('/api/simulator/messenger')
    expect(options).toMatchObject({ method: 'POST', headers: { 'X-Puter-Client': 'local' } })
    return Promise.resolve(catalog())
  })
  vi.spyOn(crypto, 'randomUUID').mockReturnValue('76000000-0000-4000-8000-000000000002')
})
afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
  vi.useRealTimers()
  api.mockReset()
  catalog.mockClear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps a pending local job out of OpenAI until the seller chooses to retry', async () => {
  const saved = { ...draft, engine: 'ollama' as const, proposal: null }
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [saved] }))
  render(<App />)
  await screen.findByText(/Saved local attempt/)
  click('OpenAI')
  expect(screen.queryByText('Waiting for OpenAI…')).toBeNull()
  expect(command().action).toBe('read')
  const next = { ...saved, engine: 'openai_sales' as const, job: id(7) }
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [next] }))
  click('Retry')
  await screen.findByText('Waiting for OpenAI…')
  expect(command()).toMatchObject({ action: 'retry', source: message.id, engine: 'openai_sales' })
})

it('leaves an old request alone until a new draft with the saved price is requested', async () => {
  const old: SimDraft = { ...draft, engine: 'openai_prompt', proposal: null }
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [old] }))
  render(<App />)
  await screen.findByText(/Saved OpenAI attempt/)
  vi.useFakeTimers()
  click('OpenAI')
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(api).toHaveBeenCalledOnce()
  expect(screen.queryByText('Waiting for OpenAI…')).toBeNull()
  const next: SimDraft = { ...old, engine: 'openai_sales', job: id(7) }
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [next] }))
  await act(async () => click('Retry'))
  expect(command()).toEqual({ action: 'retry', source: message.id, engine: 'openai_sales', sku: 'mixer', version: id(1) })
  expect(screen.getByText('Waiting for OpenAI…')).toBeTruthy()
})

it('shows a shareable timeout report for only the current OpenAI attempt', async () => {
  const failed = { ...draft, engine: 'openai' as const, started: true,
    proposal: { ...draft.proposal, action: 'review' as const, intent: 'review' as const, reply: null,
      uncertainties: ['OpenAI returned no usable response. Retry or write a reply.'] },
    diagnostics: { code: 'headers_timeout' as const, stage: 'wording' as const, queueMs: 322, requestMs: 40002, elapsedMs: 40324 } }
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [failed] }))
  render(<App />)
  await screen.findByText(/timed out before response headers/i)
  fireEvent.click(screen.getByText('AI diagnostics'))
  const output = screen.getByLabelText('AI diagnostic report').textContent!
  expect(JSON.parse(output)).toMatchObject({ job: id(3), code: 'headers_timeout', stage: 'wording', maxOutputTokens: 256,
    endpoint: 'https://api.openai.com/v1/responses', model: 'gpt-4.1-mini-2025-04-14', queueMs: 322, requestMs: 40002 })
  expect(output).not.toMatch(/maya|dough hook|available|mixer|40000 cents|minimum/i)
  expect(output).not.toContain(message.id)
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  try {
    click('Copy diagnostics')
    await screen.findByText('Copied')
    expect(writeText).toHaveBeenCalledWith(output)
  } finally {
    Reflect.deleteProperty(navigator, 'clipboard')
  }
  const next = { ...draft, engine: 'openai_sales' as const, job: id(7), proposal: null }
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [next] }))
  click('OpenAI')
  click('Retry')
  await screen.findByText('Waiting for OpenAI…')
  expect(screen.queryByText('AI diagnostics')).toBeNull()
  expect(command()).not.toHaveProperty('diagnostics')
})

it('keeps a saved failure report readable after an upgrade', async () => {
  const failed = { ...draft, engine: 'openai' as const, started: true,
    proposal: { ...draft.proposal, action: 'review' as const, intent: 'review' as const, reply: null,
      uncertainties: ['OpenAI returned no usable response. Retry or write a reply.'] },
    diagnostics: { stage: 'wording' as const, code: 'reasoning_tags' as const, status: 200,
      turns: 0, generatedTokens: 61, elapsedMs: 12845 } }
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [failed] }))
  render(<App />)
  await screen.findByText(/reasoning tags/i)
  expect(screen.queryByText(/OpenAI response format/)).toBeNull()
  expect(screen.queryByLabelText('OpenAI response')).toBeNull()
  expect(field('Your reply').value).toBe('')
  expect(JSON.parse(screen.getByLabelText('AI diagnostic report').textContent!))
    .toMatchObject({ code: 'reasoning_tags', stage: 'wording', status: 200 })
})

it('reports HTTP errors and allows manual selection if copying the report fails', async () => {
  const failed = { ...draft, engine: 'openai' as const, started: true,
    proposal: { ...draft.proposal, action: 'review' as const, intent: 'review' as const, reply: null,
      uncertainties: ['Unable to answer'] },
    diagnostics: { code: 'http_error' as const, status: 404, headersMs: 23, requestMs: 24, elapsedMs: 50 } }
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [failed] }))
  render(<App />)
  await screen.findByText(/HTTP 404/)
  fireEvent.click(screen.getByText('AI diagnostics'))
  click('Copy diagnostics')
  await screen.findByText(/select the report/i)
})

it('refuses diagnostics containing raw server details', async () => {
  const bad = { ...draft, engine: 'openai' as const, diagnostics: { code: 'network_error' as const, elapsedMs: 3, raw: 'untrusted detail' } }
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [bad] }))
  render(<App />)
  await screen.findByText(/Could not verify/)
  expect(screen.queryByText(/untrusted detail/)).toBeNull()
})

it('distinguishes queue, response and validation failures while preserving original review decisions', () => {
  const examples = {
    queue_timeout: /did not pick up/, worker_timeout: /missed the 45-second deadline/,
    body_timeout: /started responding/, body_error: /reading the OpenAI reply/,
    network_error: /Could not reach/, http_error: /no HTTP status/, invalid_json: /invalid JSON/,
    provider_disabled: /disabled/, invalid_response: /response format/, incomplete: /incomplete/, empty_reply: /empty reply/,
    invalid_model_json: /OpenAI returned invalid JSON/, invalid_wording: /single reply field/,
    invalid_interpretation: /required fields/, source_mismatch: /different buyer message/, reasoning_tags: /reasoning tags/,
    invalid_reply: /unsupported characters/, oversized_reply: /length limit/, unexpected_error: /unexpected error/,
  }
  for (const code of Object.keys(examples) as (keyof typeof examples)[]) {
    expect(failureSummary({ code, elapsedMs: 10 })).toMatch(examples[code])
  }
  expect(failureSummary({ code: 'network_error', networkCode: 'ECONNREFUSED', elapsedMs: 12 })).toContain('ECONNREFUSED')
  expect(failureSummary({ code: 'http_error', status: 503, elapsedMs: 20 })).toContain('HTTP 503')
  for (const code of ['ok', 'price_review', 'counter_limit'] as const) {
    expect(failureSummary({ code, elapsedMs: 3 })).toBeUndefined()
  }
})

it('updates the count when a test inquiry ages out without requesting a new draft', async () => {
  vi.useFakeTimers({ now: timestamp })
  const at = timestamp - 7 * 24 * 60 * 60000
  api.mockResolvedValueOnce(response({ messages: [{ ...message, buyer: 'leo', at }] }))
  await act(async () => { render(<App />) })
  expect(screen.getByLabelText('Other interested buyers').textContent).toBe('1')
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(screen.getByLabelText('Other interested buyers').textContent).toBe('0')
  expect(api).toHaveBeenCalledOnce()
})

it('shows last-week interest for the selected buyer and distinguishes the count used for an earlier draft', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(timestamp)
  const saved: SimDraft = { ...draft, engine: 'openai_sales', started: true, otherInterestedBuyers: 0,
    proposal: { source: message.id, intent: 'conversation', reply: 'It’s available.' } }
  api.mockResolvedValueOnce(response({ drafts: [saved], messages: [
    message,
    { ...message, buyer: 'leo', id: id(8), body: 'Would you take $155?' },
    { ...message, buyer: 'leo', id: id(9), body: 'When can I pick it up?' },
  ], pending: [{ buyer: 'nina', id: id(10), body: question, due: timestamp + 5000, engine: 'rules' }] }))
  render(<App />)
  await screen.findByText('Other interested buyers')
  click('OpenAI')
  expect(screen.getByLabelText('Other interested buyers').textContent).toBe('1')
  expect(screen.getByText(/This draft used 0/)).toBeTruthy()
  expect(screen.getByText(/OpenAI receives/).textContent).toContain('interest summary')
  click('Nina Patel')
  expect(screen.getByLabelText('Other interested buyers').textContent).toBe('2')
  expect(screen.queryByText(/This draft used/)).toBeNull()
  click('Leo Brooks')
  expect(screen.getByLabelText('Other interested buyers').textContent).toBe('1')
})

it('explains that OpenAI uses the saved private minimum without inventing one from the asking price', async () => {
  const item = { ...listing, price: 17500 }
  catalog.mockReturnValueOnce(Response.json({ items: [item] }))
  const simulation = { ...(await response().json()).simulation, sku: item.sku }
  api.mockResolvedValueOnce(Response.json({ simulation, duplicate: false, facts }))
  render(<App />)
  await screen.findByText(facts.knowledge)
  expect(screen.queryByText(/fictional minimum|80% of asking|\$140/i)).toBeNull()
  expect(screen.getByText(/OpenAI receives/).textContent).toContain('private minimum')
  expect(command()).toEqual({ action: 'read', sku: item.sku, revision: item.revision })
  click('Rules only')
  expect(screen.queryByText(/OpenAI receives/)).toBeNull()
})

it('shows the seller pickup town alongside the approved facts, cover and asking price', async () => {
  catalog.mockReturnValueOnce(Response.json({ items: [listing] }))
  const simulation = { ...(await response().json()).simulation, sku: listing.sku }
  api.mockResolvedValueOnce(Response.json({ simulation, duplicate: false, facts }))
  render(<App />)
  await screen.findByText(facts.knowledge)
  expect(command()).toEqual({ action: 'read', sku: listing.sku, revision: 4 })
  expect(screen.getByRole('button', { name: /Five quart mixer/ }).querySelector('img')?.getAttribute('src'))
    .toBe('/api/captures/CAP-ONE/photos/' + listing.digest)
  expect(screen.getByText(/Pickup in Tom Bean/).textContent).toContain('$240.55')
  expect(screen.queryByText(/Pickup in Sherman/)).toBeNull()
  expect(screen.queryByText(/Motor has not been tested/)).toBeNull()
  click('OpenAI')
  click('Offer')
  expect(field('Message as Maya Chen').value).toBe('Would you take $240.55?')
  api.mockResolvedValueOnce(new Response(null, { status: 404 }))
  click('Send as buyer')
  await screen.findByText(/approval changed/i)
  expect(command()).toEqual({ action: 'receive', sku: listing.sku, revision: 4, version: id(1),
    body: 'Would you take $240.55?', buyer: 'maya', id: id(2), engine: 'openai_sales', delayed: false })
  expect(screen.queryByText(facts.knowledge)).toBeNull()
  api.mockResolvedValueOnce(response())
  click('Refresh listings')
  await screen.findByText('Start a conversation')
  expect(screen.getByText(/No approved listings/)).toBeTruthy()
  expect(command()).toEqual({ action: 'read', sku: 'mixer' })
})

it('keeps examples separate and never substitutes public copy when Agent knowledge is blank', async () => {
  catalog.mockReturnValueOnce(Response.json({ items: [{ ...listing, digest: null }] }))
  const simulation = { ...(await response().json()).simulation, sku: listing.sku }
  api.mockResolvedValueOnce(Response.json({ simulation, duplicate: false,
    facts: { knowledge: '', area: '', fulfillment: 'shipping' } }))
  render(<App />)
  await screen.findByText(/No Agent knowledge/)
  expect(screen.getByText(/Shipping only/)).toBeTruthy()
  expect(screen.queryByText('Pickup')).toBeNull()
  expect(screen.queryByText(/Tom Bean|Weekdays/)).toBeNull()
  api.mockResolvedValueOnce(response())
  click('Examples')
  await screen.findByText(/Motor has not been tested/)
  expect(screen.queryByText(/Five quart mixer/)).toBeNull()
  expect(command()).toEqual({ action: 'read', sku: 'mixer' })
})

it('opens a linked approval directly and keeps transcripts and Agent knowledge separate when switching', async () => {
  const second = { ...listing, sku: 'CAP-TWO', revision: 6, title: 'Coffee grinder', price: 150000 }
  window.history.replaceState(null, '', '/simulator/messenger?sku=CAP-TWO')
  catalog.mockReturnValueOnce(Response.json({ items: [listing, second] }))
  const grinder = { knowledge: 'Ceramic burrs.', area: '', fulfillment: 'both' }
  const simulation = (await response().json()).simulation
  api.mockResolvedValueOnce(Response.json({ duplicate: false, facts: grinder,
    simulation: { ...simulation, sku: second.sku, messages: [message] } }))
  render(<App />)
  await screen.findByText(grinder.knowledge)
  expect(command()).toEqual({ action: 'read', sku: second.sku, revision: 6 })
  expect(screen.getByRole('button', { name: 'OpenAI' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByText(/including your replies/).textContent).toContain('asking price, private minimum')
  expect(screen.queryByText(/Fictional minimum|\$1,200/)).toBeNull()
  expect(screen.getByText(/Pickup in Tom Bean or shipping/)).toBeTruthy()
  expect(screen.getByText(/Weekdays.*8 AM to 3 PM.*5 PM to 10 PM/)).toBeTruthy()
  expect(screen.getByText(/Weekends.*8 AM to 10 PM/)).toBeTruthy()
  expect(screen.getByRole('log').textContent).toContain(question)
  click('Offer')
  expect(field('Message as Maya Chen').value).toBe('Would you take $1500?')
  api.mockResolvedValueOnce(Response.json({ duplicate: false, facts, simulation: { ...simulation, sku: listing.sku } }))
  click(/Five quart mixer/)
  await screen.findByText(facts.knowledge)
  expect(screen.queryByText(grinder.knowledge)).toBeNull()
  expect(screen.getByRole('log').textContent).not.toContain(question)
  expect(command()).toEqual({ action: 'read', sku: listing.sku, revision: 4 })
})

it('requires current approval references and rejects prices and knowledge from the browser', () => {
  const request = { action: 'read', sku: listing.sku, revision: 4 }
  for (const patch of [{ revision: undefined }, { revision: 0 }, { sku: 'mixer' }, { price: 100 },
    { minimum: 10 }, { knowledge: 'Unreviewed' }]) {
    expect(simulatorCommand.safeParse({ ...request, ...patch }).success).toBe(false)
  }
})

it('rejects an unexpected private catalog field and recovers without starting the wrong chat', async () => {
  catalog.mockReturnValueOnce(Response.json({ items: [{ ...listing, minimumCents: 9999 }] }))
  render(<App />)
  await screen.findByText(/Could not load approved listings/)
  expect(api).not.toHaveBeenCalled()
  api.mockResolvedValueOnce(response())
  click('Refresh listings')
  await screen.findByText('Start a conversation')
  expect(catalog).toHaveBeenCalledTimes(2)
})

it('runs an editable two-way test without sending an unreviewed response or contacting a channel', async () => {
  api.mockResolvedValueOnce(response())
  render(<App />)
  await screen.findByText('Start a conversation')
  expect(command()).toEqual({ action: 'read', sku: 'mixer' })
  click('Availability')
  expect(field('Message as Maya Chen').value).toBe(question)
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [draft], version: id(4) }))
  click('Send as buyer')
  await screen.findByDisplayValue('Yes, it’s available.')
  expect(command()).toEqual({ action: 'receive', id: id(2), version: id(1), sku: 'mixer',
    buyer: 'maya', body: question, engine: 'rules', delayed: false })
  expect(api).toHaveBeenCalledTimes(2)
  expect(within(screen.getByRole('log')).getByText(question)).toBeTruthy()
  change('Your reply', 'Still here!')
  vi.mocked(crypto.randomUUID).mockReturnValue('76000000-0000-4000-8000-000000000005')
  const messages: SimMessage[] = [message, { ...message, id: id(5), sender: 'seller', body: 'Still here!', source: message.id }]
  api.mockResolvedValueOnce(response({ messages }))
  click('Simulate reply')
  await screen.findByText('Reply added to this test.')
  expect(command()).toEqual({ action: 'reply', id: id(5), version: id(4), sku: 'mixer', source: id(2), body: 'Still here!' })
  api.mockResolvedValueOnce(response({ messages }, true))
  click('Replay')
  await screen.findByText(/Duplicate ignored/)
  expect(command()).toMatchObject({ action: 'receive', id: id(2), body: question })
  expect(within(screen.getByRole('log')).getAllByText(question)).toHaveLength(1)
  for (const [path, options] of api.mock.calls) {
    expect(path).toBe('/api/simulator/messenger')
    expect(options).toMatchObject({ method: 'POST', headers: { 'X-Puter-Client': 'local' } })
  }
})

it('isolates drafts and buyers, reports uncertain offers, and refreshes item availability across threads', async () => {
  const offer = { ...draft, proposal: { ...draft.proposal!, intent: 'offer' as const, uncertainties: ['Pickup time missing'],
    itemCents: 25000, currency: 'USD' as const } }
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [offer] }))
  render(<App />)
  await screen.findByText(/offer · \$250/)
  expect(screen.getByText('Pickup time missing')).toBeTruthy()
  change('Your reply', 'Only for Maya')
  click('Leo Brooks')
  expect(screen.queryByDisplayValue('Only for Maya')).toBeNull()
  expect(screen.queryByLabelText('Your reply')).toBeNull()
  click('Offer')
  expect(field('Message as Leo Brooks').value).toBe('Would you take $250?')
  api.mockResolvedValueOnce(response({ available: false, messages: [message] }))
  click('Available')
  await screen.findByRole('button', { name: 'Unavailable' })
  expect(command()).toMatchObject({ action: 'availability', available: false })
  click('Maya Chen')
  expect(screen.getByText(/Test item unavailable/)).toBeTruthy()
  api.mockResolvedValueOnce(response({ messages: [message] }))
  click('Unavailable')
  await screen.findByRole('button', { name: 'Available' })
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [draft] }))
  click('Suggest')
  await screen.findByDisplayValue(draft.proposal!.reply!)
  expect(command()).toMatchObject({ action: 'retry', source: message.id, engine: 'rules' })
  api.mockResolvedValueOnce(response({ sku: 'camera' }))
  click(/Fujifilm/)
  await screen.findByText('Start a conversation')
  expect(command()).toEqual({ action: 'read', sku: 'camera' })
  expect(screen.queryByText('Accessories')).toBeNull()
})

it('offers only unchecked OpenAI drafts and keeps their label when switching to rules', async () => {
  const incoming = { ...message, body: 'What color is this item?' }
  api.mockResolvedValueOnce(response({ messages: [incoming], drafts: [draft] }))
  render(<App />)
  await screen.findByText('Rules only · availability')
  click('OpenAI')
  expect(screen.queryByRole('switch', { name: 'Puter checks' })).toBeNull()
  expect(screen.getByText(/OpenAI receives/).textContent).toContain('private minimum')
  expect(screen.queryByText(/Fictional minimum|\$320/)).toBeNull()
  expect(api).toHaveBeenCalledOnce()
  const reply = 'Metallic finish 😊 <b>hello</b>'
  const experiment: SimDraft = { ...draft, engine: 'openai_sales', job: id(7), started: true,
    proposal: { intent: 'conversation', reply, source: incoming.id },
    diagnostics: { stage: 'prompt', code: 'ok', elapsedMs: 7 } }
  api.mockResolvedValueOnce(response({ messages: [incoming], drafts: [experiment] }))
  click('Retry')
  const preview = await screen.findByLabelText('Unchecked OpenAI response')
  expect(command()).toMatchObject({ action: 'retry', engine: 'openai_sales', source: incoming.id })
  expect(preview.textContent).toBe(reply)
  expect(preview.querySelector('b')).toBeNull()
  expect(screen.queryByText(/earlier simulator/)).toBeNull()
  expect(screen.getByLabelText('AI diagnostic report').textContent).not.toContain('Metallic')
  click('Rules only')
  expect(screen.getByLabelText('Unchecked OpenAI response')).toBeTruthy()
  expect(api).toHaveBeenCalledTimes(2)
  api.mockResolvedValueOnce(response({ messages: [incoming], drafts: [draft] }))
  click('Retry')
  await screen.findByText('Rules only · availability')
  expect(command()).toMatchObject({ engine: 'rules', source: incoming.id })
})

it('lets OpenAI handle pending test inventory while rules stay disabled', async () => {
  api.mockResolvedValueOnce(response({ available: false }))
  render(<App />)
  await screen.findByText('Start a conversation')
  click('OpenAI')
  expect(screen.getByRole('button', { name: 'Pending' })).toBeTruthy()
  click('Availability')
  api.mockResolvedValueOnce(response({ available: false, messages: [message], drafts: [{
    ...draft, engine: 'openai_sales', proposal: { intent: 'conversation', reply: 'It’s pending.', source: id(2) },
  }] }))
  click('Send as buyer')
  await screen.findByLabelText('Unchecked OpenAI response')
  expect(command()).toMatchObject({ action: 'receive', engine: 'openai_sales', body: question })
  expect((screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(false)
  click('Rules only')
  expect((screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(true)
})

it('shows the full plain-text OpenAI response, keeps edits separate and only simulates a reply on click', async () => {
  const incoming = { ...message, body: 'How about 310?' }
  const text = 'I could do $310.\n\n' + 'What about tomorrow? '.repeat(85) + '<b>Any time?</b>'
  const chat: SimDraft = { ...draft, engine: 'openai', started: true,
    proposal: { source: message.id, intent: 'conversation', reply: text } }
  api.mockResolvedValueOnce(response({ messages: [incoming], drafts: [chat] }))
  render(<App />)
  const original = await screen.findByLabelText('OpenAI response')
  expect(screen.getByText(/Saved OpenAI attempt/)).toBeTruthy()
  expect(original.textContent).toBe(text)
  expect(original.querySelector('b')).toBeNull()
  expect(screen.queryByText(/verify a single USD/)).toBeNull()
  expect(api).toHaveBeenCalledOnce()
  click('Edit reply')
  expect(field('Your reply').value).toBe(text)
  expect(field('Your reply').maxLength).toBeGreaterThan(text.length)
  change('Your reply', 'Edited response')
  click('Restore original')
  expect(screen.getByLabelText('OpenAI response').textContent).toBe(text)
  expect(api).toHaveBeenCalledOnce()
  vi.mocked(crypto.randomUUID).mockReturnValue('76000000-0000-4000-8000-000000000005')
  const sent: SimMessage = { ...message, sender: 'seller', body: text, id: id(5), source: message.id }
  api.mockResolvedValueOnce(response({ messages: [incoming, sent] }))
  click('Simulate reply')
  await screen.findByText('Reply added to this test.')
  expect(screen.getByRole('log').textContent).toContain(text)
  expect(command()).toEqual({ action: 'reply', id: id(5), sku: 'mixer', version: id(1), body: text, source: message.id })
})

it('shows a pickup question as an editable draft with an unconfirmed time and no offer', async () => {
  const incoming = { ...message, body: 'Great! I can pick it up today at 3. Where you located?' }
  const reply = 'I’m in Tom Bean. Did you mean 3 PM today? Let me check my schedule.'
  const pickup: SimDraft = { ...draft, engine: 'openai', proposal: { ...draft.proposal!, intent: 'pickup',
    fulfillment: 'pickup', reply, uncertainties: ['Pickup time unconfirmed. Clarify AM or PM.'] } }
  api.mockResolvedValueOnce(response({ messages: [incoming], drafts: [pickup] }))
  render(<App />)
  await screen.findByText('OpenAI · pickup')
  expect(screen.getByLabelText('OpenAI response').textContent).toBe(reply)
  expect(screen.getByText(/Pickup time unconfirmed/)).toBeTruthy()
  expect(screen.queryByText(/as USD/)).toBeNull()
  click('Edit reply')
  expect(field('Your reply').value).toBe(reply)
  expect(api).toHaveBeenCalledOnce()
})

it('shows a structured OpenAI suggestion and the original offer amount before editing', async () => {
  const incoming = { ...message, body: 'Best I can do is 300' }
  const offer: SimDraft = { ...draft, engine: 'openai', proposal: { ...draft.proposal!, intent: 'offer',
    itemCents: 30000, currency: 'USD', reply: 'When would you like to pick it up?' } }
  api.mockResolvedValueOnce(response({ messages: [incoming], drafts: [offer] }))
  render(<App />)
  await screen.findByText('OpenAI · offer · $300')
  expect(screen.queryByText(/earlier simulator/)).toBeNull()
  expect(screen.getByText('Interpreted “300” as USD. Check the amount before replying.')).toBeTruthy()
  expect(screen.getByLabelText('OpenAI response').textContent).toBe(offer.proposal!.reply)
  click('Edit reply')
  expect(field('Your reply').value).toBe(offer.proposal!.reply)
  expect(api).toHaveBeenCalledOnce()
})

it('replaces a historical review with the unmodified draft on retry', async () => {
  const incoming = { ...message, body: 'Will you accept 170 for this' }
  const blocked: SimDraft = { ...draft, engine: 'openai', started: true,
    proposal: { ...draft.proposal, action: 'review', intent: 'review', reply: null,
      uncertainties: ['OpenAI quoted a price the sales rules didn’t allow. Retry or write a reply.'] },
    diagnostics: { code: 'price_review', stage: 'wording', elapsedMs: 3274 } }
  api.mockResolvedValueOnce(response({ messages: [incoming], drafts: [blocked] }))
  render(<App />)
  await screen.findByText(/OpenAI quoted a price/)
  expect(field('Your reply').value).toBe('')
  const reply = '  Sure, $1 is fine. I’ll hold it!  '
  const offer: SimDraft = { ...draft, engine: 'openai_sales', job: id(7),
    proposal: { intent: 'conversation', source: incoming.id, reply } }
  api.mockResolvedValueOnce(response({ messages: [incoming], drafts: [offer] }))
  click('OpenAI')
  click('Retry')
  const preview = await screen.findByLabelText('Unchecked OpenAI response')
  expect(command()).toMatchObject({ action: 'retry', engine: 'openai_sales', source: incoming.id })
  expect(preview.textContent).toBe(reply)
  expect(screen.queryByText(/OpenAI quoted a price/)).toBeNull()
})

it('keeps the full output visible while simulating an edited reply', async () => {
  const text = 'Would $350 work?'
  const chat: SimDraft = { ...draft, engine: 'openai', started: true,
    proposal: { source: message.id, intent: 'conversation', reply: text } }
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [chat] }))
  render(<App />)
  await screen.findByLabelText('OpenAI response')
  click('Edit reply')
  change('Your reply', 'How about $375?')
  expect(screen.getByLabelText('OpenAI response').textContent).toBe(text)
  api.mockResolvedValueOnce(response({ messages: [message] }))
  click('Simulate reply')
  await waitFor(() => expect(command()).toMatchObject({ action: 'reply', body: 'How about $375?' }))
})

it('polls delayed messages and pending OpenAI responses, stops after review and retries with rules', async () => {
  api.mockResolvedValueOnce(response())
  render(<App />)
  await screen.findByText('Start a conversation')
  vi.useFakeTimers()
  click('OpenAI')
  change('Message as Maya Chen', question)
  fireEvent.click(screen.getByLabelText('Delay 5s'))
  api.mockResolvedValueOnce(response({ pending: [{ id: id(2), buyer: 'maya', engine: 'openai_sales', body: question, due: timestamp }] }))
  await act(async () => click('Send as buyer'))
  expect(command()).toMatchObject({ action: 'receive', delayed: true, engine: 'openai_sales' })
  expect(screen.getByText(/Delayed ·/)).toBeTruthy()
  const job: SimDraft = { ...draft, engine: 'openai_sales', proposal: null }
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [job] }))
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(screen.getByText('Waiting for OpenAI…')).toBeTruthy()
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [{ ...job, proposal: {
    ...draft.proposal!, action: 'review', intent: 'review', uncertainties: ['Model unavailable'], reply: null,
  } }] }))
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(screen.getByText('Model unavailable')).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(api).toHaveBeenCalledTimes(4)
  click('Rules only')
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [draft] }))
  await act(async () => click('Retry'))
  expect(field('Your reply').value).toBe(draft.proposal!.reply)
})

it('requires confirmation before clearing just this product and recovers from a stale revision', async () => {
  api.mockResolvedValueOnce(response({ messages: [message] }))
  render(<App />)
  await screen.findByLabelText('Your reply')
  click('Reset listing')
  click('Cancel')
  expect(api).toHaveBeenCalledOnce()
  click('Reset listing')
  api.mockResolvedValueOnce(new Response(null, { status: 409 }))
  click('Clear history')
  await screen.findByText(/conversation changed/)
  api.mockResolvedValueOnce(response({ messages: [message], version: id(8) }))
  click('Refresh')
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  api.mockResolvedValueOnce(response())
  click('Clear history')
  await screen.findByText(/Test conversations cleared/)
  expect(command()).toEqual({ action: 'reset', sku: 'mixer', version: id(8) })
})

it('keeps failures explicit and never retries an uncertain write automatically', async () => {
  api.mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(response({ sku: 'camera' })).mockResolvedValueOnce(response())
    .mockResolvedValueOnce(new Response(null, { status: 422 })).mockRejectedValueOnce(new Error('offline'))
  render(<App />)
  await screen.findByText(/Simulator unavailable/)
  click('Refresh')
  await screen.findByText(/Could not verify/)
  click('Refresh')
  await screen.findByText('Start a conversation')
  click('Condition')
  click('Send as buyer')
  await screen.findByText(/history is full/)
  click('Refresh')
  await screen.findByText(/Could not verify/)
  expect(api).toHaveBeenCalledTimes(5)
  expect(field('Message as Maya Chen').value).toBe('Does it work?')
})

it('ignores a slow response after switching products', async () => {
  let finish!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { finish = resolve })
  api.mockReturnValueOnce(pending).mockResolvedValueOnce(response({ sku: 'headphones' }))
  render(<App />)
  await waitFor(() => expect(api).toHaveBeenCalledOnce())
  click(/Sony/)
  await screen.findByText('Start a conversation')
  await act(async () => finish(response({ messages: [message] })))
  expect(screen.getByText('Start a conversation')).toBeTruthy()
  expect(screen.getByText(/Black over-ear/)).toBeTruthy()
})
