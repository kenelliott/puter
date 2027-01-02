/// <reference types="node" />
// @vitest-environment jsdom
import { createHash, webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mockUpdates } from '../tests/socket'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import App from './App'
import { ReviewListing } from './ReviewListing'
import { Resume } from './Capture'
import type { Details } from './listings'
import { pricing, proceeds, suggestedAgentDescription, withoutReference, publicPost, type Phase, type Workflow } from '../../shared/listing'

const bytes = (name: string) => new TextEncoder().encode(name)
const digest = (name: string) => createHash('sha256').update(bytes(name)).digest('hex')
function file(name: string) {
  return Object.assign(new File([name], name + '.jpg', { type: 'image/jpeg' }), {
    arrayBuffer: async () => bytes(name).buffer,
  })
}
function browserFiles() {
  vi.stubGlobal('crypto', { subtle: webcrypto.subtle, randomUUID: () => '10000000-0000-4000-8000-000000000001' })
  let i = 0
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:photo-' + ++i }
    static revokeObjectURL = vi.fn()
  })
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const input = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const check = (label: string | RegExp) => fireEvent.click(screen.getByLabelText(label))
const pick = (label: string, ...names: string[]) =>
  fireEvent.change(screen.getByLabelText(label), { target: { files: names.map(file) } })
const ok = () => new Response(null, { status: 204 })
const failed = (status = 400) => new Response(null, { status })

function details(phase: Phase = 'needs-info'): Details {
  const workflow: Workflow = {
    notes: 'Lens only', photos: [digest('one'), digest('two')], attempts: 1, costCents: 0,
    analysis: { brand: 'Fuji', model: '', category: 'Camera', accessories: '', observation: 'Silver.', multiple: false,
      question: 'Which camera model?', confidence: 'low' },
    research: [], approval: null,
    review: {
      title: 'Camera', description: '', model: '', category: 'Camera', condition: '', defects: '',
      askingCents: null, minimumCents: null, fees: 0, packaging: 0,
      agentDescription: 'Has not been tested',
      markets: [], fulfillment: 'pickup',
      parcel: { weightOz: 0, length: 0, width: 0, height: 0, confirmed: false },
    },
  }
  return {
    sku: 'CAM', photo: null, title: 'Camera', status: 'draft', condition: null, minimumCents: null,
    askingCents: null, facebookUrl: null, ebayUrl: null, eventAt: null, agreedCents: null,
    createdAt: '2026-12-30T18:00:00Z', threads: [], channels: [], notes: null, description: '',
    phase, workflow, photos: [{ digest: digest('one') }], revision: 4,
  }
}

function editor(item = details()) {
  const api = vi.fn(async () => ok())
  vi.stubGlobal('fetch', api)
  const reload = vi.fn()
  render(<ReviewListing item={item} reload={reload} />)
  return { api, reload }
}

function lastBody() {
  return JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)![1]!.body))
}

beforeEach(() => { mockUpdates() })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('waits for the server disclosure mode before opening the capture dialog', async () => {
  let finish!: (value: Response) => void
  const pending = new Promise<Response>((resolve) => { finish = resolve })
  vi.stubGlobal('fetch', () => pending)
  render(<App />)
  const button = screen.getByRole('button', { name: 'New listing' }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  finish(Response.json({ listings: [], openai: true }))
  await screen.findByText(/No matching/)
  expect(button.disabled).toBe(false)
  click('New listing')
  expect(screen.getByLabelText('Take photos')).toBeTruthy()
  expect(screen.getByLabelText('Choose from library')).toBeTruthy()
  expect(screen.queryByText(/OpenAI image analysis is on/)).toBeNull()
  expect(screen.getByText(/OpenAI image analysis .* Manual pricing/)).toBeTruthy()
})

it('warns before photo selection when the stack only recognizes demo products', async () => {
  browserFiles()
  vi.stubGlobal('fetch', async () => Response.json({ listings: [], openai: false }))
  render(<App />)
  await screen.findByText(/No matching/)
  click('New listing')
  expect(screen.getByText(/Local demo only/)).toBeTruthy()
  expect(screen.queryByText(/OpenAI image analysis/)).toBeNull()
  expect(screen.getByText(/Image analysis is off/)).toBeTruthy()
  pick('Choose from library', 'first')
  expect(screen.getByText(/Image analysis is off/)).toBeTruthy()
  expect(screen.queryByLabelText(/agree to send them to OpenAI/)).toBeNull()
})

it.each([true, false])('explains demo captures without implying an AI attempt when analysis is now %s', enabled => {
  const item = details()
  item.openai = enabled
  item.workflow!.openai = false
  const { api } = editor(item)
  expect(screen.getByText(/These photos stayed local/)).toBeTruthy()
  expect(screen.getByText(enabled ? /Start a new listing/ : /Enable image analysis/)).toBeTruthy()
  expect(screen.queryByText(/Identification confidence|1 attempts/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Retry analysis' })).toBeNull()
  expect(api).not.toHaveBeenCalled()
})

it('shows the external analysis disclosure and submits only reviewed photos in the advertised mode', async () => {
  browserFiles()
  const api = vi.fn(async (path: string) => {
    if (path === '/api/listings') return Response.json({ listings: [], openai: true })
    return failed(409)
  })
  vi.stubGlobal('fetch', api)
  render(<App />)
  await screen.findByText(/No matching/)
  click('New listing')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText('Try sample photo')).toBeNull()
  expect(screen.queryByLabelText(/Use CompsAPI/)).toBeNull()
  pick('Choose from library', 'first')
  const generate = screen.getByRole('button', { name: 'Generate listing' }) as HTMLButtonElement
  expect(generate.disabled).toBe(true)
  expect(screen.getByText(/cover serial numbers before uploading/)).toBeTruthy()
  check(/agree to send them to OpenAI/)
  input(/Public notes/, 'Test')
  expect(generate.disabled).toBe(true)
  check(/agree to send them to OpenAI/)
  click('Generate listing')
  await screen.findByText(/analysis settings or draft changed/)
  expect(lastBody()).toMatchObject({ openai: true, compsPricing: false, modelResearch: true, reviewed: true, photos: [digest('first')] })
  expect(lastBody()).not.toHaveProperty('webPricing')
  expect(screen.queryByText(/Automatic pricing is off/)).toBeNull()
  expect(api).toHaveBeenCalledTimes(2)
})

it.each([[401, /denied access/], [403, /denied access/], [429, /rate or quota limit/]] as const)(
  'explains provider error %s without exposing provider text', (providerStatus, message) => {
    const item = details('failed')
    item.workflow!.visionRuns = [{
      outcome: 'provider', providerStatus, failedRequest: 'count', model: 'test', promptVersion: 'v1',
      inputTokens: 0, outputTokens: 0, costCents: 0, heldCents: 0,
    }]
    editor(item)
    expect(screen.getByText(message)).toBeTruthy()
    expect(screen.getByText(/Counting input/).textContent).toContain('HTTP ' + providerStatus)
  })

it.each([['quota', /insufficient API quota/], ['rate', /Wait before retrying/]] as const)(
  'distinguishes the %s limit on the review screen', (limit, message) => {
    const item = details('failed')
    item.workflow!.visionRuns = [{
      outcome: 'provider', limit, providerStatus: 429, failedRequest: 'generation', model: 'test',
      promptVersion: 'v1', inputTokens: 0, outputTokens: 0, costCents: 0, heldCents: 1,
    }]
    editor(item)
    expect(screen.getByText(message)).toBeTruthy()
    expect(screen.getByText(/Generating draft/).textContent).toContain('HTTP 429')
  })

it('keeps a failed OpenAI capture editable without offering a demo retry when disabled', () => {
  const item = details('failed')
  item.workflow!.openai = true
  editor(item)
  expect(screen.getByText(/OpenAI image analysis is off/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Retry analysis' })).toBeNull()
  input('Product or model', 'Mixer')
})

it('orders, removes and reviews multiple photos and retries only outstanding transfers', async () => {
  browserFiles()
  const api = vi.fn(async (path: string) => {
    if (path === '/api/listings') return Response.json({ listings: [] })
    if (path === '/api/captures') return Response.json({ sku: 'CAM' })
    return ok()
  })
  vi.stubGlobal('fetch', api)
  render(<App />)
  await screen.findByText(/No matching/)
  click('New listing')
  pick('Choose from library', ...Array(11).fill('first'))
  await screen.findByText(/up to 10/)
  input('Facebook category', 'Antiques & Collectibles')
  pick('Take photos','one')
  expect(screen.getByLabelText<HTMLSelectElement>('Facebook category').value).toBe('Antiques & Collectibles')
  pick('Choose from library','two','two')
  input(/Public notes/,'Lens only')
  check(/I checked photos/)
  click('Generate listing')
  await screen.findByText(/Remove duplicate/)
  click('Remove photo 3')
  click('Move photo 2 left')
  click('Move photo 1 right')
  click('Set cover')
  expect(screen.getAllByRole('img')[0].getAttribute('alt')).toContain('two.jpg')
  check(/I checked photos/)
  api.mockResolvedValueOnce(failed(500))
  click('Generate listing')
  await screen.findByText(/Upload interrupted/)
  api.mockResolvedValueOnce(Response.json({ sku: 'CAM' })).mockResolvedValueOnce(ok()).mockResolvedValueOnce(failed())
  click('Retry upload')
  await screen.findByText(/Upload interrupted/)
  expect(screen.getByText('Saved')).toBeTruthy()
  click('Retry upload')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const manifests = vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/captures')
    .map(([,init]) => JSON.parse(String(init!.body)))
  expect(manifests).toHaveLength(3)
  expect(manifests[0]).toMatchObject({
    facebookCategory: 'Antiques & Collectibles', notes: 'Lens only', reviewed: true, openai: false,
    modelResearch: false, photos: [digest('two'), digest('one')],
  })
  expect(manifests[2]).toEqual(manifests[0])
  expect(api.mock.calls.filter(([path]) => path.endsWith(digest('two')))).toHaveLength(1)
  expect(api.mock.calls.filter(([path]) => path.endsWith(digest('one')))).toHaveLength(2)
})

it('resets the picker between items and resumes a partial item from the dashboard', async () => {
  browserFiles()
  const item = details('uploading')
  const api = vi.fn(async (path: string) => {
    if (path.includes('/photos/')) return ok()
    return Response.json(path === '/api/listings' ? { listings: [item] } : item)
  })
  vi.stubGlobal('fetch', api)
  render(<App />)
  await screen.findByText('Resume upload')
  click('New listing')
  pick('Choose from library','one')
  check(/I checked photos/)
  input('Facebook category', 'Tools')
  click('Generate and add another item')
  await screen.findByText(/Photos saved/)
  expect(screen.getByLabelText<HTMLSelectElement>('Facebook category').value).toBe('')
  expect(screen.queryByLabelText(/Public notes/)).toBeNull()
  click('Close')
  fireEvent.click(await screen.findByRole('button', { name: 'Open Camera' }))
  await screen.findByText('1 of 2 photos saved')
  pick('Retry missing photos','wrong')
  await screen.findByText(/Choose the missing/)
  api.mockRejectedValueOnce(new Error('Offline'))
  pick('Retry missing photos','two')
  await screen.findByText(/Upload interrupted/)
  item.phase = 'needs-info'
  pick('Retry missing photos','two')
  await screen.findByText('Which camera model?')
  click('View photo 2')
  expect(screen.getByAltText('Item photo 2').getAttribute('src')).toContain(digest('two'))
})

it.each(['uploading', 'analyzing', 'ready'] as const)('deletes a photo draft while %s', async phase => {
  const item = details(phase)
  const api = vi.fn(async (path: string) => Response.json(path === '/api/listings' ? { listings: [item] } : item))
  vi.stubGlobal('fetch', api)
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'Open Camera' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Delete listing' }))
  expect(!!screen.queryByText(/Requests already sent/)).toBe(phase === 'analyzing')
  api.mockResolvedValueOnce(ok()).mockResolvedValueOnce(Response.json({ listings: [] }))
  click('Delete permanently')
  await screen.findByText(/No matching/)
  expect(api).toHaveBeenCalledWith(expect.stringContaining('/api/listings/CAM?revision=4&'), expect.objectContaining({ method: 'DELETE' }))
})

it('identifies a rejected photo in the original order during upload and resume', async () => {
  browserFiles()
  const api = vi.fn(async (path: string) => {
    if (path === '/api/listings') return Response.json({ listings: [] })
    if (path === '/api/captures') return Response.json({ sku: 'CAM' })
    if (path.endsWith(digest('one'))) return ok()
    return Response.json({ error: 'Invalid image or dimensions' }, { status: 400 })
  })
  vi.stubGlobal('fetch', api)
  const view = render(<App />)
  await screen.findByText(/No matching/)
  click('New listing')
  pick('Choose from library', 'one', 'two')
  check(/I checked photos/)
  click('Generate listing')
  await screen.findByText(/Photo 2 could not be processed/)
  expect(screen.getByText('Saved')).toBeTruthy()
  view.unmount()
  render(<Resume item={details('uploading')} reload={vi.fn()} />)
  pick('Retry missing photos', 'two')
  await screen.findByText(/Photo 2 could not be processed/)
})

it('keeps a retry available after a rejected photo transfer', async () => {
  browserFiles()
  vi.stubGlobal('fetch', vi.fn(async () => failed()))
  render(<Resume item={details('uploading')} reload={vi.fn()} />)
  pick('Retry missing photos','two')
  await screen.findByText(/Upload interrupted/)
})

it('loads a local synthetic example without sharing it or starting a job', async () => {
  browserFiles()
  const api = vi.fn(async () => Response.json({ listings: [] }))
  vi.stubGlobal('fetch', api)
  render(<App />)
  await screen.findByText(/No matching/)
  click('New listing')
  api.mockResolvedValueOnce(failed(404))
  click('Try sample photo')
  await screen.findByText(/Sample unavailable/)
  api.mockResolvedValueOnce(new Response('fixture'))
  click('Try sample photo')
  await screen.findByText('Cover')
  expect(screen.getByRole('button', { name: 'Generate listing' }).hasAttribute('disabled')).toBe(true)
  expect(api).toHaveBeenCalledTimes(3)
})

it('shares one socket and updates the running job only when its listing changes', async () => {
  vi.useFakeTimers()
  const sockets = mockUpdates()
  const item = details('researching')
  const api = vi.fn(async (path: string) => Response.json(path === '/api/listings' ? { listings: [item] } : item))
  vi.stubGlobal('fetch', api)
  await act(async () => { render(<App />) })
  await act(async () => { click('Open Camera') })
  expect(screen.getByText(/Photos saved/)).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(api).toHaveBeenCalledTimes(2)
  expect(sockets).toHaveLength(1)
  expect(sockets[0].url).toBe('ws://' + location.host + '/api/events')
  item.phase = 'ready'
  await act(async () => {
    sockets[0].receive({ type: 'listing', sku: item.sku })
    sockets[0].receive({ type: 'listing', sku: item.sku })
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(screen.getByText('Which camera model?')).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(api).toHaveBeenCalledTimes(4)
  input('Title', 'Unsaved review')
  await act(async () => {
    sockets[0].receive({ type: 'listing', sku: item.sku })
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(screen.getByDisplayValue('Unsaved review')).toBeTruthy()
  expect(api).toHaveBeenCalledTimes(5)
})

function expectIssue(label: string | RegExp) {
  const control = screen.getByLabelText(label)
  expect(control.getAttribute('aria-invalid')).toBe('true')
  const message = control.getAttribute('aria-describedby')?.split(' ')
    .map((id) => document.getElementById(id)).find((element) => element?.classList.contains('field-error'))
  expect(message?.textContent?.trim()).toBeTruthy()
  return control
}

it('offers the Marketplace conditions in order and keeps an older ungraded draft blank', async () => {
  const { reload } = editor()
  const select = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Condition' })
  expect(select.value).toBe('')
  expect(Array.from(select.options).filter(option => option.value).map(option => option.text)).toEqual([
    'New', 'Used - Like New', 'Used - Good', 'Used - Fair',
  ])
  input('Condition', 'Used - Fair')
  check('Facebook Marketplace')
  expect(screen.getByText('Used - Fair · Electronics & computers')).toBeTruthy()
  click('Save draft')
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(lastBody().review.condition).toBe('Used - Fair')
  expect(lastBody().review.facebookCategory).toBe('Electronics & computers')
})

it('keeps photo defects when the default fills a missing suggestion', () => {
  const item = details()
  const work = item.workflow!
  item.openai = work.openai = true
  work.review.defects = 'Scuff on base.'
  work.analysis!.draft = { ...work.review }
  work.review.condition = 'Used - Good'
  editor(item)
  expect(screen.getByLabelText<HTMLSelectElement>('Condition').value).toBe('Used - Good')
  expect(screen.queryByText(/Review the original defect disclosure/)).toBeNull()
  input('Condition', 'New')
  expect(screen.getByText(/Review the original defect disclosure/)).toBeTruthy()
})

it('keeps ambiguous older descriptions visible until the seller chooses a grade', async () => {
  const item = details()
  Object.assign(item.workflow!.review, { condition: 'Used with scratches', defects: 'Scratch on base' })
  const { api, reload } = editor(item)
  expect(screen.getByLabelText<HTMLSelectElement>('Condition').value).toBe('')
  expect(screen.getByText(/Used with scratches/)).toBeTruthy()
  click('Save draft')
  expectIssue('Condition')
  expect(api).not.toHaveBeenCalled()
  input('Condition', 'Used - Fair')
  click('Save draft')
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(lastBody().review).toMatchObject({ condition: 'Used - Fair', defects: 'Scratch on base' })
})

it('marks every approval issue, follows form order and clears corrected fields without moving focus', () => {
  const { api } = editor()
  expect(document.querySelector('[aria-invalid="true"]')).toBeNull()
  input('Title', '   ')
  click('Approve')
  const model = expectIssue('Product or model')
  expect(document.activeElement).toBe(model)
  for (const field of ['Condition', 'Title', 'Description', /Asking price/, /Private minimum/, 'Facebook Marketplace', 'eBay']) {
    expectIssue(field)
  }
  input('Product or model', 'X-T30')
  expect(model.getAttribute('aria-invalid')).not.toBe('true')
  expect(document.activeElement).toBe(model)
  click('Approve')
  expect(document.activeElement).toBe(screen.getByLabelText('Condition'))
  check('Facebook Marketplace')
  expect(screen.getByLabelText('eBay').getAttribute('aria-invalid')).not.toBe('true')
  expect(screen.queryByText(/Complete the product details/)).toBeNull()
  expect(api).not.toHaveBeenCalled()
})

it('flags mixed products at the gallery while still allowing partial draft saves', async () => {
  const item = details()
  item.workflow!.analysis!.multiple = true
  const { api, reload } = editor(item)
  click('Approve')
  expect(document.activeElement).toBe(expectIssue('Item photos'))
  expect(api).not.toHaveBeenCalled()
  click('Save draft')
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(lastBody().action).toBe('save')
})

it('prevents fractional cents from silently changing the approved amounts', async () => {
  const item = details()
  Object.assign(item.workflow!.review, { model: 'X', condition: 'Good', description: 'Camera', markets: ['Facebook'] })
  const { api, reload } = editor(item)
  input(/Asking price/, '52.101')
  input(/Private minimum/, '41.999')
  input(/Estimated fees/, '0.001')
  input(/Packaging/, '-1')
  click('Approve')
  expect(document.activeElement).toBe(expectIssue(/Asking price/))
  for (const field of [/Private minimum/, /Estimated fees/, /Packaging/]) expectIssue(field)
  expect(api).not.toHaveBeenCalled()
  input(/Asking price/, '52.10')
  input(/Private minimum/, '42')
  input(/Estimated fees/, '0.29')
  input(/Packaging/, '0')
  click('Approve')
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(lastBody().review).toMatchObject({ condition: 'Used - Good', askingCents: 5210, minimumCents: 4200, fees: 29, packaging: 0 })
})

it.each(['shipping', 'both'])('requires positive fees to approve %s and allows incomplete drafts', async (method) => {
  const item = details()
  Object.assign(item.workflow!.review, {
    condition: 'Good', model: 'X', description: 'Kit', askingCents: 9000, minimumCents: 8000,
    markets: ['eBay'], parcel: { weightOz: 16, length: 10, width: 8, height: 4, confirmed: true },
  })
  const { api, reload } = editor(item)
  const fees = screen.getByLabelText<HTMLInputElement>(/Estimated fees/)
  expect(fees.required).toBe(false)
  input('eBay fulfillment', method)
  expect(fees.value).toBe('')
  input(/Estimated fees/, '0')
  click('Approve')
  expect(document.activeElement).toBe(expectIssue(/Estimated fees/))
  expect(fees.required).toBe(true)
  expect(fees.min).toBe('0.01')
  input(/Estimated fees/, '1')
  expect(fees.hasAttribute('aria-invalid')).toBe(false)
  input(/Estimated fees/, '')
  click('Approve')
  expect(document.activeElement).toBe(expectIssue(/Estimated fees/))
  expect(api).not.toHaveBeenCalled()
  input('eBay fulfillment', 'pickup')
  expect(fees.required).toBe(false)
  expect(fees.hasAttribute('aria-invalid')).toBe(false)
  input('eBay fulfillment', method)
  click('Save draft')
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(lastBody()).toMatchObject({ action: 'save', review: { fees: 0 } })
  input(/Estimated fees/, '0.01')
  click('Approve')
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(2))
  expect(lastBody()).toMatchObject({ action: 'approve', review: { fees: 1 } })
})

it('checks marketplace, agent description and shipping constraints and removes duplicate descriptions during review', async () => {
  const item = details()
  Object.assign(item.workflow!.review, {
    condition: 'Good', model: 'X', title: 'X'.repeat(81), description: 'Copy shown once',
    askingCents: 9000, minimumCents: 10000, markets: ['eBay'], fulfillment: 'shipping',
  })
  const { api, reload } = editor(item)
  input('Agent knowledge', 'a'.repeat(12001))
  click('Approve')
  expect(document.activeElement).toBe(expectIssue('Title'))
  expect(screen.getAllByText('Copy shown once')).toHaveLength(1)
  for (const field of [/Asking price/, 'Agent knowledge', /Packed weight/, /Length/, /Width/, /Height/, /I checked the package/]) {
    expectIssue(field)
  }
  input('Title', '  Kit  ')
  input(/Asking price/, '100')
  input('Agent knowledge', '')
  input(/Packed weight/,'1.5')
  click('Approve')
  expect(document.activeElement).toBe(expectIssue(/Packed weight/))
  expect(api).not.toHaveBeenCalled()
  input('eBay fulfillment','pickup')
  click('Approve')
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(lastBody().review.title).toBe('Kit')
  expect(lastBody().review.agentDescription).toBe('')
  expect(api).toHaveBeenCalledOnce()
})

it('saves one editable agent description separately from regenerated public copy', async () => {
  const { reload } = editor()
  expect(screen.getByText(/No verified sales/)).toBeTruthy()
  click('Approve')
  expect(document.activeElement).toBe(expectIssue('Product or model'))
  input('Product or model','X-T30 II')
  input('Product type','Camera kit')
  input('Condition','Used - Good')
  click('Regenerate title')
  expect(screen.getByDisplayValue('Fuji X-T30 II Camera kit')).toBeTruthy()
  input('Description','Seller text')
  click('Regenerate title')
  expect(screen.getByDisplayValue('Seller text')).toBeTruthy()
  input('Title','Custom title')
  click('Regenerate description')
  input('Defects to disclose','Scuff')
  input(/Private minimum/,'150')
  click('Save draft')
  expect(screen.getByText(/must cover/)).toBeTruthy()
  input(/Asking price/,'180.50')
  expect(screen.getByRole('textbox', { name: 'Agent knowledge' })).toBe(screen.getByDisplayValue('Has not been tested'))
  expect(screen.queryByText(/Add fact|Delete fact|Allow in replies/)).toBeNull()
  expect(screen.queryByLabelText(/Fact source/)).toBeNull()
  input('Agent knowledge','Manual focus tested.\nFocus ring turns.')
  check('Facebook Marketplace')
  click('Save draft')
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(lastBody()).toMatchObject({ action: 'save', revision: 4, review: {
    title: 'Custom title', description: 'Fuji X-T30 II Camera kit\nSilver.\nLens only',
    askingCents: 18050, minimumCents: 15000, defects: 'Scuff', markets: ['Facebook'],
    agentDescription: 'Manual focus tested.\nFocus ring turns.',
  } })
})

it('discloses automatic CompsAPI pricing and requires consent before submitting', async () => {
  browserFiles()
  vi.stubGlobal('fetch', vi.fn(async (path: string) => path === '/api/listings'
    ? Response.json({ listings: [], openai: true, comps: true }) : failed(409)))
  render(<App />)
  await screen.findByText(/No matching/)
  click('New listing')
  expect(screen.getByText(/OpenAI image analysis .* CompsAPI pricing/)).toBeTruthy()
  pick('Choose from library', 'first')
  expect(screen.queryByLabelText(/Use CompsAPI/)).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText(/Pricing uses CompsAPI/)).toBeNull()
  expect(screen.getByLabelText(/share product search terms with CompsAPI/)).toBeTruthy()
  expect(screen.getByLabelText(/sold titles and public product details to OpenAI/)).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Generate listing' }) as HTMLButtonElement).disabled).toBe(true)
  check(/agree to send them to OpenAI/)
  click('Generate listing')
  await screen.findByText(/analysis settings or draft changed/)
  expect(lastBody()).toMatchObject({ openai: true, compsPricing: true, modelResearch: true, reviewed: true })
  expect(lastBody()).not.toHaveProperty('webPricing')
})

it('shows the original lookup date without counting cached sales as a new request', () => {
  const item = details()
  item.workflow!.marketSearch = {
    provider: 'compsapi', status: 'complete', cached: true, fetchedAt: '2026-12-27T18:00:00Z',
    searches: 0, costCents: null, returned: 0,
  }
  editor(item)
  expect(screen.getByText(/Cached sales from 2026-12-27 · No new request/)).toBeTruthy()
  expect(screen.getByText(/At least 3 comparable/)).toBeTruthy()
  input('Asking price ($)', '125')
  expect(screen.getByDisplayValue('125')).toBeTruthy()
})

const sale = {
  source: 'Camera kit', condition: 'Good', date: '2026-10-01', kind: 'Sold', match: 'Exact',
  price: 18000, shipping: 0, url: 'https://example.invalid/listings/134',
} as const

it('shows and applies rounded price options without changing the sale or a manual ask', () => {
  const item = details()
  item.workflow!.research = [{ ...sale, price: 5185 }]
  item.workflow!.review.askingCents = 5123
  editor(item)
  expect(screen.getByText('Sold $51.85')).toBeTruthy()
  expect(screen.getByText(/Sold median \$51.85/)).toBeTruthy()
  expect(screen.getByText('$50 recommended')).toBeTruthy()
  const ask = screen.getByLabelText<HTMLInputElement>('Asking price ($)')
  expect(ask.value).toBe('51.23')
  click(/Quick sale/)
  expect(ask.value).toBe('47')
  click(/Higher ask/)
  expect(ask.value).toBe('55')
  click(/median/i)
  expect(ask.value).toBe('50')
  input('Asking price ($)', '52.75')
  expect(ask.value).toBe('52.75')
})

it('distinguishes exact results from family and similar sales, including collapsed results', () => {
  const item = details()
  const work = item.workflow!
  work.marketSearch = { provider: 'compsapi', status: 'complete', cachedPages: 1, searches: 2, costCents: null, returned: 18 }
  work.research = (['Exact','Family','Family','Similar','Similar'] as const).map((match, i) => ({
    ...sale, url: sale.url + i, source: 'Camera ' + i, match, price: [15500,16000,16500,21000,22000][i],
  }))
  editor(item)
  expect(screen.getByText('CompsAPI · 2 requests · 1 cached page')).toBeTruthy()
  expect(screen.getByText('$160 recommended')).toBeTruthy()
  expect(screen.getByText(/1 exact match.*2 same family/)).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Camera 0' }).parentElement!.querySelector('.match-badge')).toBeNull()
  expect(screen.getAllByText('Same family · Not exact')).toHaveLength(2)
  fireEvent.click(screen.getByText('More sales (1)'))
  expect(screen.getAllByText('Similar item · Not exact')).toHaveLength(2)
  expect(screen.getAllByText('Excluded from estimate')).toHaveLength(2)
})

it('shows OpenAI, historical local scoring and fallback, excluding weak matches before computing the price', () => {
  const item = details()
  item.workflow!.marketSearch = { provider: 'compsapi', status: 'complete', searches: 1, costCents: null, returned: 4 }
  item.workflow!.research = [93, 85, 80, 40].map((score, i) => ({
    ...sale, source: 'Mixer ' + i, url: sale.url + i, match: 'Family', price: [19000, 17500, 15000, 2300][i],
    rating: { score, method: i === 2 ? 'Rules' : i === 0 ? 'Qwen3' : 'OpenAI' },
  }))
  editor(item)
  expect(screen.getByText('Match 93/100 · Qwen3 + rules')).toBeTruthy()
  expect(screen.getByText('Match 85/100 · OpenAI + rules')).toBeTruthy()
  expect(screen.getByText('Match 80/100 · Rules only')).toBeTruthy()
  expect(screen.getByText('Weak match · excluded')).toBeTruthy()
  expect(screen.getByText(/Scores below 60/)).toBeTruthy()
  expect(screen.getByText('$175 recommended')).toBeTruthy()
})

it('rounds all three mixer suggestions from the saved sales, without rerunning research', () => {
  const item = details()
  const work = item.workflow!
  work.compsPricing = true
  work.marketSearch = { provider: 'compsapi', status: 'complete', searches: 1, costCents: null, returned: 239 }
  work.research = Array.from({ length: 93 }, (_, i) => ({
    ...sale, source: 'Mixer ' + i, price: i < 42 ? 18000 : i < 84 ? 19496 : 95000, url: sale.url + i,
  }))
  work.review.askingCents = 18500
  const { api } = editor(item)
  expect(screen.getByText(/84 of 239 US listings used/)).toBeTruthy()
  expect(screen.getByText('$185 recommended')).toBeTruthy()
  const ask = screen.getByLabelText<HTMLInputElement>('Asking price ($)')
  expect(ask.value).toBe('185')
  for (const [name, value] of [[/Quick sale/, '170'], [/Higher ask/, '205'], [/median/i, '185']] as const) {
    click(name)
    expect(ask.value).toBe(value)
  }
  expect(api).not.toHaveBeenCalled()
})

it('displays CompsAPI usage, filtered sample and direct sales separately from web estimates', () => {
  const item = details()
  const work = item.workflow!
  work.compsPricing = true
  work.marketSearch = { provider: 'compsapi', status: 'complete', searches: 1, costCents: null, returned: 239 }
  work.research = [160, 170, 180, 190, 200, 950].map((price, i) => ({
    ...sale, match: 'Similar', price: price * 100, source: 'Camera ' + i, url: sale.url + i,
  }))
  editor(item)
  expect(screen.getByText('CompsAPI · 1 request')).toBeTruthy()
  expect(screen.getByText(/5 of 239 US listings used/)).toBeTruthy()
  expect(screen.getByText('Sold $160')).toBeTruthy()
  expect(screen.getByText('$180 recommended')).toBeTruthy()
  expect(screen.queryByText(/Two searches|Cost unknown/)).toBeNull()
  input('Product or model', 'X')
  expect(screen.getByText('$180 recommended')).toBeTruthy()
})

it('shows the filtered web median and keeps the excluded sale link available for inspection', () => {
  const item = details()
  const work = item.workflow!
  work.webPricing = true
  work.marketSearch = { status: 'complete', searches: 4, costCents: 7 }
  work.research = [160, 170, 180, 190, 200, 950].map((amount, i) => ({
    ...sale, match: 'Similar', shipping: null, price: amount * 100, source: 'Camera ' + i, url: sale.url + i,
  }))
  work.review.askingCents = 18000
  editor(item)
  expect(screen.getByText(/5 of 6 reported eBay sales/)).toBeTruthy()
  expect(screen.getByText(/Price research · 4 searches · \$0.07/)).toBeTruthy()
  expect(screen.getByText('$180 recommended')).toBeTruthy()
  fireEvent.click(screen.getByText('More sales (2)'))
  expect(screen.getByText('Outlier · excluded')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Camera 5' }).getAttribute('href')).toBe(sale.url + '5')
  expect(screen.getAllByText(/Shipping unknown/)).toHaveLength(6)
  input('Product or model', 'X')
  expect(screen.getByText('$180 recommended')).toBeTruthy()
  input('Product type', 'Different')
  expect(screen.queryByText('$180 recommended')).toBeNull()
  expect(screen.queryByDisplayValue('180')).toBeNull()
})

it.each([
  ['complete', /At least 3 comparable/], ['partial', /Some searches failed/], ['unavailable', /Price search unavailable/],
  ['insufficient-identity', /Too little product information/],
] as const)('keeps weak or unavailable web estimates blank (%s)', (status, message) => {
  const item = details()
  item.workflow!.marketSearch = { status, searches: 4, costCents: null }
  if (status === 'complete') item.workflow!.research = [sale]
  editor(item)
  expect(screen.getByText(message)).toBeTruthy()
  expect(screen.queryByText(/recommended/)).toBeNull()
  expect(screen.getByText(/Cost unknown/)).toBeTruthy()
})

it.each([['1', 'Sold $160'], ['4', 'Asking $260']])('opens sample %s without loading private inventory', (id, price) => {
  const api = vi.fn()
  vi.stubGlobal('fetch', api)
  window.history.replaceState(null, '', '/?sample-listing=xm5-' + id)
  try {
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Sony WH-1000XM5 Headphones' })).toBeTruthy()
    expect(screen.getByText(/Simulated pricing research/)).toBeTruthy()
    expect(screen.getByText(price)).toBeTruthy()
    expect(api).not.toHaveBeenCalled()
  } finally {
    window.history.replaceState(null, '', '/')
  }
})

it('keeps pricing research read-only and omits missing or unsafe sources', () => {
  const item = details()
  item.workflow!.research = ['', 'javascript:void(0)', '//example.invalid', '/?sample-listing=bad']
    .map((url) => ({ ...sale, url }))
  editor(item)
  expect(screen.queryByText(/Add comparable|Add evidence|add comparable sales/i)).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.getByText(/No verified sales/)).toBeTruthy()
})

it('links to automatic listings, excludes asking prices and resets shipping on measurement change', async () => {
  const item = details()
  item.workflow!.analysis!.model = 'X'
  item.workflow!.research = [sale, { ...sale, source: 'Another camera', kind: 'Asking', price: 26000,
    url: 'https://example.invalid/listings/135' }]
  Object.assign(item.workflow!.review, { condition: 'Good', model: 'X', description: 'Kit', minimumCents: 9000 })
  const { reload } = editor(item)
  expect(screen.queryByRole('button', { name: /Add comparable|Remove/ })).toBeNull()
  for (const row of item.workflow!.research) {
    const link = screen.getByRole('link', { name: row.source })
    expect(link.getAttribute('href')).toBe(row.url)
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
  }
  expect(screen.getByText('Asking $260')).toBeTruthy()
  expect(screen.getByText('$180 recommended')).toBeTruthy()
  click(/Quick sale/)
  expect(screen.getByDisplayValue('160')).toBeTruthy()
  click(/Higher ask/)
  expect(screen.getByDisplayValue('200')).toBeTruthy()
  click(/Median/)
  check('eBay')
  input('eBay fulfillment','shipping')
  for (const [name,value] of [['Packed weight (oz)','32'],['Length (in)','12'],['Width (in)','10'],['Height (in)','5']]) input(name,value)
  check(/I checked the package/)
  expect(screen.getByText(/Demo postage/)).toBeTruthy()
  input('Height (in)','6')
  expect(screen.queryByText(/Demo postage/)).toBeNull()
  check(/I checked the package/)
  input('eBay fulfillment','both')
  input(/Estimated fees/,'29')
  input('Packaging ($)','2')
  expect(screen.getByText(/At ask \$149/)).toBeTruthy()
  click('Approve')
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(lastBody()).toMatchObject({ action: 'approve', review: { fulfillment: 'both', markets: ['eBay'], askingCents: 18000 } })
  expect(proceeds(20500,1200,1200,2900,200)).toBe(17400)
  expect(lastBody().review).not.toHaveProperty('manual')
  expect(lastBody().review).not.toHaveProperty('research')
  expect(pricing([sale,sale,{ ...sale,match:'Exclude' }])?.count).toBe(1)
})

it.each(['Product or model', 'Product type'])('removes sourced facts when correcting %s and retains seller notes', field => {
  const item = details('ready')
  const work = item.workflow!
  work.analysis!.model = work.review.model = 'X-T30'
  work.analysis!.draft = { ...work.review }
  work.reference = {
    status: 'matched', model: 'X-T30', category: 'Camera', facts: ['Resolution - 26 MP'],
    title: 'X-T30 specifications', url: 'https://fujifilm-x.com/cameras/x-t30/',
  }
  work.review.agentDescription = suggestedAgentDescription(work.analysis!, work.reference)
  expect(work.review.agentDescription).toContain('Has not been tested\n\nManufacturer specifications for X-T30')
  expect(work.review.agentDescription).toContain('Resolution - 26 MP')
  expect(JSON.stringify(publicPost(work.review, 'Facebook'))).not.toContain('26 MP')
  expect(withoutReference('Seller notes', work.reference)).toBe('Seller notes')
  editor(item)
  expect(screen.getByRole('link', { name: 'X-T30 specifications' }).getAttribute('href')).toBe(work.reference.url)
  if (field === 'Product type') input('Agent knowledge', work.review.agentDescription + '\nOriginal case included.')
  input(field, 'Corrected')
  expect(screen.queryByRole('link', { name: 'X-T30 specifications' })).toBeNull()
  expect(screen.getByLabelText<HTMLTextAreaElement>('Agent knowledge').value.trim()).toBe(
    field === 'Product type' ? 'Has not been tested\n\nOriginal case included.' : '')
})

it('shows lookup failures separately from the knowledge used for answers', () => {
  const item = details()
  item.workflow!.reference = { status: 'no-match' }
  editor(item)
  expect(screen.getByText(/No exact manufacturer match/)).toBeTruthy()
  expect(screen.getByLabelText<HTMLTextAreaElement>('Agent knowledge').value).toBe('Has not been tested')
})

it('clears sample prices, packaging confirmation and observations after a model correction', () => {
  const item = details('ready')
  const work = item.workflow!
  work.analysis!.model = 'Example'
  work.review.model = 'Example'
  work.review.askingCents = 18000
  work.review.agentDescription = 'Operation and included accessories have not been verified.'
  editor(item)
  input('Product or model', 'Other')
  expect(screen.queryByDisplayValue('180')).toBeNull()
  expect(screen.getByLabelText<HTMLTextAreaElement>('Agent knowledge').value).toBe('')
})

it('rewrites just the selected field using the latest six public edits, without saving the draft', async () => {
  browserFiles()
  const item = details('ready')
  item.openai = item.workflow!.openai = true
  const { api, reload } = editor(item)
  expect(screen.getByText(/Regenerate sends/).textContent).toContain('$0.25 draft limit')
  input('Product or model', 'X-T30')
  input('Product type', 'Mirrorless')
  input('Condition', 'Used - Good')
  input('Title', 'My camera')
  input('Description', 'Selling my silver camera')
  input('Defects to disclose', 'Scratched dial')
  input(/Private minimum/, '100')
  input('Agent knowledge', 'Private testing note')
  expect(api).not.toHaveBeenCalled()
  api.mockResolvedValueOnce(Response.json({ suggestion: 'Silver Fuji X-T30' }))
  click('Regenerate title')
  expect(screen.getByLabelText('Description').matches(':disabled')).toBe(true)
  await screen.findByDisplayValue('Silver Fuji X-T30')
  const fields = { model: 'X-T30', category: 'Mirrorless', condition: 'Used - Good', title: 'My camera',
    description: 'Selling my silver camera', defects: 'Scratched dial' }
  expect(lastBody()).toEqual({ revision: 4, action: 'regenerate', field: 'title', id: expect.any(String), fields })
  api.mockResolvedValueOnce(Response.json({ suggestion: 'My silver Fuji is a mirrorless camera.' }))
  click('Regenerate description')
  await screen.findByDisplayValue('My silver Fuji is a mirrorless camera.')
  expect(lastBody().fields).toEqual({ ...fields, title: 'Silver Fuji X-T30' })
  expect(lastBody().field).toBe('description')
  for (const text of ['Silver Fuji X-T30', 'Private testing note', 'Scratched dial', '100']) {
    expect(screen.getByDisplayValue(text)).toBeTruthy()
  }
  expect(reload).not.toHaveBeenCalled()
})

it('keeps edits when an AI suggestion fails, conflicts, exceeds budget or has an invalid shape', async () => {
  browserFiles()
  const item = details('ready')
  item.openai = item.workflow!.openai = true
  const { api } = editor(item)
  input('Title', 'Keep this')
  for (const [response, message] of [[failed(409), /draft changed/], [failed(429), /AI budget/],
    [failed(503), /No new suggestion/], [Response.json({ suggestion: '' }), /Could not regenerate/]] as const) {
    api.mockResolvedValueOnce(response)
    click('Regenerate title')
    await screen.findByText(message)
    expect(screen.getByDisplayValue('Keep this')).toBeTruthy()
  }
})

it('explains a rejected rewrite and flags unchanged AI defects without discarding a seller correction', async () => {
  browserFiles()
  const item = details('ready')
  const work = item.workflow!
  item.openai = work.openai = true
  work.review.condition = 'Like new'
  work.review.defects = 'Wear on the body.'
  work.analysis!.draft = { ...work.review }
  const { api } = editor(item)
  expect(screen.getByLabelText<HTMLSelectElement>('Condition').value).toBe('Used - Like New')
  expect(screen.queryByText(/Review the original defect disclosure/)).toBeNull()
  input('Condition', 'New')
  expect(screen.getByText(/Review the original defect disclosure/)).toBeTruthy()
  api.mockResolvedValueOnce(Response.json({ reason: 'accessories', error: 'untrusted text' }, { status: 503 }))
  click('Regenerate description')
  await screen.findByText(/could not verify what comes with the item/i)
  expect(screen.queryByText(/untrusted text/)).toBeNull()
  expect(screen.getByDisplayValue('New')).toBeTruthy()
  expect(screen.getByDisplayValue('Wear on the body.')).toBeTruthy()
  input('Defects to disclose', '')
  expect(screen.queryByText(/Review the original defect disclosure/)).toBeNull()
  api.mockResolvedValueOnce(Response.json({ reason: 'unchanged' }, { status: 503 }))
  click('Regenerate title')
  await screen.findByText(/returned the same wording/i)
  expect(screen.getByLabelText<HTMLInputElement>('Title').value).toBe('Camera')
})

it('regenerates the seller paragraph without repeating a heading, public notes or private advice', () => {
  const item = details()
  const paragraph = 'This Fujifilm has a silver top and a textured black body.'
  const work = item.workflow!
  work.notes = 'Lens only.\nNo box.'
  work.analysis!.draft = {
    title: 'Fujifilm Camera', description: 'Fujifilm Camera\n\n' + paragraph + '\n' + work.notes,
    condition: '', defects: 'Small scratch on the dial.', agentDescription: 'Confirm the model.',
  }
  const { api } = editor(item)
  click('Regenerate description')
  expect(screen.getByLabelText<HTMLTextAreaElement>('Description').value).toBe(paragraph + '\n' + work.notes)
  expect(api).not.toHaveBeenCalled()
})

it('saves current edits for reanalysis and identifies the selected label photo', async () => {
  const item = details()
  const work = item.workflow!
  item.openai = work.openai = true
  work.analysis!.identification = 'unreadable'
  work.analysis!.label = { photo: 2, rotation: '180', left: 0, top: 0, right: 1000, bottom: 1000 }
  work.visionRuns = [{ purpose: 'label', model: 'test', promptVersion: 'v1', inputTokens: 20, outputTokens: 1,
    outcome: 'completed', costCents: 1, heldCents: 0 }]
  const { reload } = editor(item)
  expect(screen.getByText(/Label in photo 2.*180 degrees/)).toBeTruthy()
  expect(screen.getByText(/Label check - test/)).toBeTruthy()
  input('Title', 'Seller title')
  input('Agent knowledge', 'Testing pending.')
  click('View photo 2')
  check(/Use photo 2 for the label check/)
  click('Reanalyze photos')
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(lastBody()).toMatchObject({ revision: 4, action: 'reanalyze', reviewed: true, labelPhoto: 2,
    review: { title: 'Seller title', agentDescription: 'Testing pending.' } })
})

it('requests manufacturer knowledge for a newly saved public code only', async () => {
  const item = details()
  item.workflow!.analysis!.question = 'What exact model is marked on the item? Please confirm this model works. Does it have a case?'
  item.openai = item.workflow!.openai = true
  const { api, reload } = editor(item)
  for (const value of ['SN-321', 'Unknown', 'MX123456789', 'buyer@example.com']) {
    input('Product or model', value)
    expect(screen.queryByText(/Save draft to look up/)).toBeNull()
  }
  input('Product or model', 'MX-42')
  expect(screen.getByText(/Save draft to look up/)).toBeTruthy()
  expect(screen.getByText('Please confirm this model works. Does it have a case?')).toBeTruthy()
  expect(api).not.toHaveBeenCalled()
  click('Save draft')
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(lastBody()).toMatchObject({ action: 'save', researchModel: true, review: { model: 'MX-42' } })
})

it.each(['demo', 'disabled', 'legacy', 'attempts', 'budget'])('does not allow photo reanalysis for %s', mode => {
  const item = details()
  const work = item.workflow!
  item.openai = mode !== 'disabled'
  work.openai = mode !== 'demo'
  work.webPricing = mode === 'legacy'
  work.attempts = mode === 'attempts' ? 3 : 1
  work.costCents = mode === 'budget' ? 25 : 0
  work.refreshFailed = true
  editor(item)
  expect(screen.queryByRole('button', { name: 'Reanalyze photos' })).toBeNull()
  expect(screen.getByText(/saved draft is still available/)).toBeTruthy()
})

it('shows observations for the selected photo and only reuses proposed copy for the original identity', () => {
  const item = details()
  item.workflow!.analysis!.evidence = [{ photo: 2, detail: 'Silver finish.' }]
  item.workflow!.analysis!.draft = {
    title: 'Silver camera', description: 'Silver body.', condition: '', defects: '', agentDescription: 'Unverified',
  }
  editor(item)
  expect(screen.queryByText(/Silver finish/)).toBeNull()
  click('View photo 2')
  expect(screen.getByText(/Photo 2 · Silver finish/)).toBeTruthy()
  click('Regenerate title')
  expect(screen.getByDisplayValue('Silver camera')).toBeTruthy()
  click('Regenerate description')
  expect(screen.getByLabelText<HTMLTextAreaElement>('Description').value).toBe('Silver body.\nLens only')
  input('Product or model', 'X-T30')
  click('Regenerate title')
  expect(screen.getByDisplayValue('Fuji X-T30 Camera')).toBeTruthy()
})

it('keeps seller edits to agent knowledge when correcting a model', () => {
  const item = details('ready')
  item.workflow!.analysis!.model = 'Example'
  item.workflow!.review.model = 'Example'
  editor(item)
  input('Agent knowledge', 'Missing box')
  input('Product or model', 'Other')
  expect(screen.getByDisplayValue('Missing box')).toBeTruthy()
})

it.each([
  ['timeout', /timed out/],
  ['expired', /interrupted/],
  ['invalid', /could not be verified/],
] as const)('explains a failed %s analysis and allows a retry', (outcome, message) => {
  const item = details('failed')
  item.workflow!.visionRuns = [{
    outcome, model: 'test model', promptVersion: 'v1', inputTokens: 0, outputTokens: 0, costCents: 0, heldCents: 0,
  }]
  editor(item)
  expect(screen.getByText(message)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Retry analysis' })).toBeTruthy()
})

it('shows estimated cost and usage separately from unconfirmed costs and explains budget stops', () => {
  const item = details('failed')
  const work = item.workflow!
  work.costCents = 2
  const base = { model: 'test model', promptVersion: 'v1', inputTokens: 0, outputTokens: 0, costCents: 0, heldCents: 0 }
  work.visionRuns = [
    { ...base, outcome: 'invalid', inputTokens: 800, outputTokens: 288, costCents: 2 },
    { ...base, outcome: 'timeout', heldCents: 4 },
    { ...base, outcome: 'budget' },
  ]
  editor(item)
  expect(screen.getByText(/\$0.02 estimated/)).toBeTruthy()
  expect(screen.getByText(/800 input tokens · 288 output tokens/)).toBeTruthy()
  expect(screen.getByText(/\$0.04 reserved/)).toBeTruthy()
  expect(screen.getByText(/remaining analysis budget/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Retry analysis' })).toBeNull()
})

it('handles worker retries, validation failures, stale revisions and offline saves', async () => {
  const item = details('failed')
  item.workflow!.analysis = null
  const { api, reload } = editor(item)
  api.mockResolvedValueOnce(failed(500))
  click('Retry analysis')
  await screen.findByText(/Check listing fields/)
  expect(lastBody().action).toBe('retry')
  api.mockRejectedValueOnce(new Error('Network'))
  click('Save draft')
  await screen.findByText(/Unable to save/)
  api.mockResolvedValueOnce(failed(409))
  click('Save draft')
  await screen.findByText(/draft changed/)
  click('Reload')
  expect(reload).toHaveBeenCalledOnce()
})

it('opens pasted buyer questions on an unpublished listing from the inbox', async () => {
  const item = details('approved')
  item.workflow!.approval = { revision: 4, states: { Facebook: 'Awaiting confirmation' }, agentDescription: '' }
  item.threads = [{ buyer: 'Pat', id: 'thread', channel: 'Facebook', reviewReason: 'Confirm pickup time',
    messages: [{ id: 'incoming', body: 'What time?', sender: 'buyer', unread: true, sentAt: item.createdAt }] }]
  vi.stubGlobal('fetch', async (path: string) => Response.json(path === '/api/listings' ? { listings: [
    { ...item, threads: [{ ...item.threads[0], _count: { messages: 1 } }] },
  ] } : item))
  render(<App />)
  await screen.findByText('Camera')
  click(/^Messages/)
  click(/Pat · Camera/)
  await screen.findByRole('dialog', { name: 'Review listing' })
  await screen.findByText('Buyer conversations')
  expect(screen.getByText('What time?')).toBeTruthy()
})

it('lets the seller review the drafter’s Facebook category independently of product type and price', async () => {
  const item = details('ready')
  Object.assign(item.workflow!.review, { model: 'X1', condition: 'Used - Good', description: 'Body',
    facebookCategory: 'Electronics & computers', markets: ['Facebook', 'eBay'], minimumCents: 500, askingCents: 600 })
  const { api, reload } = editor(item)
  const category = screen.getByLabelText<HTMLSelectElement>('Facebook category')
  expect(category.value).toBe('Electronics & computers')
  expect(Array.from(category.querySelectorAll('optgroup'), group => group.label)).toEqual([
    'Home & Garden', 'Entertainment', 'Clothing & Accessories', 'Family', 'Electronics', 'Hobbies', 'Classifieds',
  ])
  expect(category.options).toHaveLength(26)
  input('Facebook category', '')
  click('Approve')
  expect(expectIssue('Facebook category')).toBe(category)
  expect(api).not.toHaveBeenCalled()
  input('Facebook category', 'Antiques & Collectibles')
  expect(screen.getByText('Used - Good · Antiques & Collectibles')).toBeTruthy()
  expect(screen.getByText('Used - Good · Camera')).toBeTruthy()
  click('Approve')
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(lastBody().review).toMatchObject({ category: 'Camera', facebookCategory: 'Antiques & Collectibles', askingCents: 600 })
})

it('keeps an uncertain category blank and allows eBay-only approval without a Facebook choice', async () => {
  const item = details('ready')
  Object.assign(item.workflow!.review, { model: 'X1', condition: 'Used - Good', description: 'Body',
    facebookCategory: '', markets: ['eBay'], minimumCents: 500, askingCents: 600 })
  const { reload } = editor(item)
  expect(screen.getByLabelText<HTMLSelectElement>('Facebook category').value).toBe('')
  click('Approve')
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(lastBody().review.facebookCategory).toBe('')
})

it('opts in only the selected public photos and a general pickup area for this approval', async () => {
  const item = details('ready')
  Object.assign(item.workflow!.review, { model: 'X1', condition: 'Used - Good', description: 'Body',
    markets: ['Facebook'], minimumCents: 500, askingCents: 600 })
  const { api, reload } = editor(item)
  check(/Enable this revision/)
  check(/Public photo 1/)
  check(/Public photo 2/)
  click('Approve')
  await screen.findByText(/Select at least one public photo/)
  expect(api).not.toHaveBeenCalled()
  check(/Public photo 2/)
  input(/Public pickup area/, 'Lakeview')
  click('Approve')
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(lastBody().facebook).toEqual({ area: 'Lakeview', photos: [digest('two')] })
  expect(lastBody().review.facebookCategory).toBe('Electronics & computers')
})

it('shows photos only in the gallery and keeps the approved listing unconfirmed until an explicit request', async () => {
  const item = details('approved')
  const work = item.workflow!
  work.approval = { revision: 4, states: { Facebook:'Awaiting confirmation', eBay:'Ready for demo' }, agentDescription: 'Has not been tested' }
  Object.assign(work.review, { model: 'Camera', markets: ['Facebook','eBay'], minimumCents: 500, askingCents: 600 })
  const { api, reload } = editor(item)
  expect(screen.getByText('Approved · revision 4')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Test in Messenger simulator' }).getAttribute('href'))
    .toBe('/simulator/messenger?sku=CAM')
  expect(screen.getByText('Awaiting confirmation')).toBeTruthy()
  expect(screen.getAllByRole('button', { name: /^View photo / })).toHaveLength(2)
  click('View photo 2')
  expect(screen.getByAltText('Item photo 2')).toBeTruthy()
  expect(screen.queryAllByRole('link', { name: /^Photo \d+$/ })).toHaveLength(0)
  expect(screen.queryAllByRole('button', { name: /^Copy (title|description|price)$/ })).toHaveLength(0)
  const marketplace = screen.getByRole('link', { name: 'Open Marketplace' })
  expect(marketplace.getAttribute('href')).toBe('https://www.facebook.com/marketplace/create/item')
  expect(marketplace.getAttribute('target')).toBe('_blank')
  expect(api).not.toHaveBeenCalled()
  click('Simulate eBay post')
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
  expect(lastBody()).toEqual({ action: 'simulate', revision: 4 })
  input('Facebook listing URL','https://www.facebook.com/marketplace/item/123')
  click('Confirm Facebook listing')
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(2))
  expect(lastBody()).toMatchObject({ action: 'confirm', market: 'Facebook' })
  click('Edit approved draft')
  expect(screen.getByText(/invalidate/)).toBeTruthy()
  check('eBay')
  expect(screen.queryByLabelText('eBay fulfillment')).toBeNull()
})
