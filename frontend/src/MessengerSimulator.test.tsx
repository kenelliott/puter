// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Simulation, SimDraft, SimMessage } from '../../shared/simulator'
import App from './App'

const id = (n: number) => '76000000-0000-4000-8000-' + String(n).padStart(12, '0')
const api = vi.fn<typeof fetch>()
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const field = (label: string) => screen.getByLabelText<HTMLTextAreaElement>(label)
const change = (label: string, value: string) => fireEvent.change(field(label), { target: { value } })
const command = () => JSON.parse(String(api.mock.calls.at(-1)![1]!.body))
const question = 'Is this still available?'
const timestamp = 1800000000000
const message: SimMessage = { id: id(2), buyer: 'maya', at: timestamp, sender: 'buyer', body: question }
const draft: SimDraft = { job: id(3), source: id(2), engine: 'rules', requested: timestamp, started: false,
  proposal: { source: id(2), intent: 'availability', reply: 'Yes, it’s available.', action: 'draft', uncertainties: [],
    itemCents: null, currency: null, fulfillment: null, slot: null } }
function response(fields: Partial<Simulation> = {}, duplicate = false) {
  const simulation: Simulation = { sku: 'mixer', version: id(1), messages: [], pending: [], drafts: [], available: true, ...fields }
  return Response.json({ simulation, duplicate })
}

beforeEach(() => {
  window.history.replaceState(null, '', '/simulator/messenger')
  vi.stubGlobal('fetch', api)
  vi.spyOn(crypto, 'randomUUID').mockReturnValue('76000000-0000-4000-8000-000000000002')
})
afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
  vi.useRealTimers()
  api.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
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

it('shows the original amount when Local AI interprets a follow-up without a dollar sign', async () => {
  const incoming = { ...message, body: 'Best I can do is 300' }
  const offer: SimDraft = { ...draft, engine: 'ollama', proposal: { ...draft.proposal!, intent: 'offer',
    itemCents: 30000, currency: 'USD', reply: 'When would you like to pick it up?' } }
  api.mockResolvedValueOnce(response({ messages: [incoming], drafts: [offer] }))
  render(<App />)
  await screen.findByText('Local AI · offer · $300')
  expect(screen.getByText('Interpreted “300” as USD. Check the amount before replying.')).toBeTruthy()
  expect(field('Your reply').value).toBe(offer.proposal!.reply)
  expect(api).toHaveBeenCalledOnce()
})

it('polls delayed messages and pending Ollama choices, stops after review and retries with rules', async () => {
  api.mockResolvedValueOnce(response())
  render(<App />)
  await screen.findByText('Start a conversation')
  vi.useFakeTimers()
  click('Local AI')
  change('Message as Maya Chen', question)
  fireEvent.click(screen.getByLabelText('Delay 5s'))
  api.mockResolvedValueOnce(response({ pending: [{ id: id(2), buyer: 'maya', engine: 'ollama', body: question, due: timestamp }] }))
  await act(async () => click('Send as buyer'))
  expect(command()).toMatchObject({ action: 'receive', delayed: true, engine: 'ollama' })
  expect(screen.getByText(/Delayed ·/)).toBeTruthy()
  const job: SimDraft = { ...draft, engine: 'ollama', proposal: null }
  api.mockResolvedValueOnce(response({ messages: [message], drafts: [job] }))
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(screen.getByText('Waiting for local AI…')).toBeTruthy()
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
