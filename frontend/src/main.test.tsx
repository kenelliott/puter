// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mockUpdates } from '../tests/socket'
import App from './App'
import { money } from './listings'

const sentAt = '2026-12-30T16:00:00.000Z'
const thread = {
  id: 'one',
  buyer: 'Sam',
  channel: 'Facebook',
  _count: { messages: 2 },
  messages: [
    { id: 'a', sender: 'buyer', sentAt, body: 'Is it available?', unread: true },
    { id: 'b', sender: 'seller', sentAt, body: 'Yes!' },
  ],
}
const camera = {
  sku: 'A',
  revision: 3,
  facebookUrl: null,
  ebayUrl: null,
  title: 'Camera',
  photo: '/camera.jpg',
  description: 'Silver kit',
  channels: ['Facebook', 'eBay'],
  createdAt: sentAt,
  askingCents: 8900,
  minimumCents: 5000,
  condition: 'Good',
  threads: [thread],
  status: 'active',
  agreedCents: null,
}
const listings = [
  camera,
  {
    ...camera,
    sku: 'B',
    title: 'Lamp',
    status: 'sold',
    agreedCents: 3400,
    eventAt: sentAt,
    notes: 'Collected',
  },
  { ...camera, sku: 'C', title: 'Chair', status: 'pending', agreedCents: 6000, eventAt: sentAt, threads: [] },
  { ...camera, sku: 'D', title: 'Table', status: 'removed', eventAt: sentAt, threads: [] },
  {
    ...camera,
    sku: 'E',
    title: 'Desk',
    status: 'draft',
    channels: [],
    threads: [],
    askingCents: null,
    minimumCents: null,
    photo: null,
    condition: null,
  },
]

function mockServer(data = listings) {
  const api = vi.fn(async (url: string) =>
    Response.json(
      url === '/api/listings'
        ? { listings: data }
        : (data.find((item) => url.endsWith('/' + item.sku)) ?? {}),
    ),
  )
  vi.stubGlobal('fetch', api)
  return api
}

beforeEach(() => { mockUpdates() })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const facebookUrl = 'https://www.facebook.com/marketplace/item/123456/'
const ebayUrl = 'https://www.ebay.com/itm/987654'

it('catches up on reconnect, ignores unrelated detail changes and keeps edits intact', async () => {
  vi.useFakeTimers()
  const sockets = mockUpdates()
  const api = mockServer()
  await act(async () => { render(<App />) })
  await act(async () => { click('Open Camera') })
  expect(api).toHaveBeenCalledTimes(2)
  await act(async () => {
    sockets[0].receive({ type: 'listing', sku: 'B' })
    await vi.advanceTimersByTimeAsync(100)
  })
  expect(api).toHaveBeenCalledTimes(3)
  expect(api).toHaveBeenLastCalledWith('/api/listings', expect.anything())
  api.mockImplementation(async (url) => Response.json(url === '/api/listings'
    ? { listings } : { ...camera, description: 'New kit', revision: 4 }))
  sockets[0].onclose?.()
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(sockets).toHaveLength(2)
  expect(screen.getByText('New kit')).toBeTruthy()
  expect(api).toHaveBeenCalledTimes(5)
  sockets[0].receive({ type: 'ready' })
  sockets[0].onclose?.()
  click('Edit listing')
  change(/Title/, 'Local edit')
  await act(async () => {
    sockets[1].receive({ type: 'listing', sku: 'A' })
    await vi.advanceTimersByTimeAsync(100)
  })
  expect(screen.getByDisplayValue('Local edit')).toBeTruthy()
  expect(api).toHaveBeenCalledTimes(6)
  cleanup()
  expect(sockets[1].close).toHaveBeenCalledOnce()
})

it('keeps HTTP usable during an outage and backs off without polling inventory', async () => {
  vi.useFakeTimers()
  const sockets = mockUpdates(false)
  const api = mockServer()
  await act(async () => {
    render(<App />)
  })
  sockets[0].onclose?.()
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(screen.getByText('Camera')).toBeTruthy()
  sockets[1].onclose?.()
  await act(async () => { await vi.advanceTimersByTimeAsync(999) })
  expect(sockets).toHaveLength(2)
  expect(api).toHaveBeenCalledTimes(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  await act(async () => {
    sockets[2].receive({ type: 'ready' })
    sockets[2].receive({ type: 'listing', sku: 1 })
    sockets[2].onmessage?.({ data: '{' })
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(api).toHaveBeenCalledTimes(2)
  sockets[2].onclose?.()
  cleanup()
  await vi.advanceTimersByTimeAsync(30000)
  expect(sockets).toHaveLength(3)
})

it('loads once if browser policy blocks sockets and preserves the grid during catch-up', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', class { constructor() { throw new Error('Blocked') } })
  const api = mockServer()
  await act(async () => { render(<App />) })
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  expect(screen.getByText('Camera')).toBeTruthy()
  expect(api).toHaveBeenCalledTimes(1)
  const sockets = mockUpdates()
  let finish!: (value: Response) => void
  api.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve }))
  await act(async () => { await vi.advanceTimersByTimeAsync(200) })
  expect(sockets).toHaveLength(1)
  expect(screen.getByText('Camera')).toBeTruthy()
  await act(async () => { finish(Response.json({ listings: [] })) })
  expect(screen.getByText(/No matching/)).toBeTruthy()
})

it('confirms local deletion, keeps the reviewed version, and refreshes the dashboard', async () => {
  const api = mockServer()
  render(<App />)
  await screen.findByText('Camera')
  click('Open Camera')
  fireEvent.click(await screen.findByRole('button', { name: 'Delete listing' }))
  expect(screen.getByText(/buyer conversations/)).toBeTruthy()
  expect(screen.getByText(/posts will stay live/)).toBeTruthy()
  click('Cancel')
  expect(api).toHaveBeenCalledTimes(2)
  fireEvent.click(await screen.findByRole('button', { name: 'Delete listing' }))
  let finish!: (response: Response) => void
  api.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
    .mockResolvedValueOnce(Response.json({ listings: listings.slice(1) }))
  click('Delete permanently')
  expect((screen.getByRole('button', { name: 'Deleting…' }) as HTMLButtonElement).disabled).toBe(true)
  expect(api).toHaveBeenLastCalledWith('/api/listings/A?revision=3&createdAt=' + encodeURIComponent(sentAt),
    { method: 'DELETE', headers: { 'X-Puter-Client': 'local' } })
  finish(new Response(null, { status: 204 }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.queryByRole('button', { name: 'Open Camera' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Open Lamp' })).toBeTruthy()
})

it('never switches the delete confirmation to a newer revision after a socket update', async () => {
  vi.useFakeTimers()
  const sockets = mockUpdates()
  const api = mockServer()
  await act(async () => { render(<App />) })
  await act(async () => { click('Open Camera') })
  click('Delete listing')
  const updated = { ...camera, revision: 4, title: 'Updated kit' }
  api.mockImplementation(async url => Response.json(url === '/api/listings' ? { listings: [updated] } : updated))
  await act(async () => {
    sockets[0].receive({ type: 'listing', sku: camera.sku })
    await vi.advanceTimersByTimeAsync(100)
  })
  expect(screen.getByRole('dialog', { name: 'Delete listing?' }).textContent).toContain('Camera')
  api.mockResolvedValueOnce(new Response(null, { status: 409 }))
  await act(async () => { click('Delete permanently') })
  expect(api).toHaveBeenLastCalledWith(expect.stringContaining('?revision=3&'), expect.objectContaining({ method: 'DELETE' }))
  expect(screen.getByText(/This listing changed/)).toBeTruthy()
  click('Cancel')
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  expect(screen.getByRole('heading', { name: 'Updated kit' })).toBeTruthy()
})

it('explains a pending pickup and warns before deleting a completed sale', async () => {
  mockServer()
  render(<App />)
  await screen.findByText('Chair')
  click('Open Chair')
  await screen.findByText(/Resolve the pickup/)
  expect(screen.queryByRole('button', { name: 'Delete listing' })).toBeNull()
  click('Close')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  click('Open Lamp')
  fireEvent.click(await screen.findByRole('button', { name: 'Delete listing' }))
  expect(screen.getByText(/disappear from Sales/)).toBeTruthy()
})

it('requires a fresh review after a stale deletion and safely retries an uncertain response', async () => {
  const api = mockServer()
  render(<App />)
  await screen.findByText('Camera')
  click('Open Camera')
  fireEvent.click(await screen.findByRole('button', { name: 'Delete listing' }))
  api.mockResolvedValueOnce(new Response(null, { status: 409 }))
  click('Delete permanently')
  await screen.findByText(/This listing changed/)
  expect((screen.getByRole('button', { name: 'Delete permanently' }) as HTMLButtonElement).disabled).toBe(true)
  click('Cancel')
  fireEvent.click(await screen.findByRole('button', { name: 'Delete listing' }))
  api.mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ listings: [] }))
  click('Delete permanently')
  await screen.findByText(/Unable to confirm deletion/)
  click('Delete permanently')
  await screen.findByText(/Unable to confirm deletion/)
  click('Delete permanently')
  await screen.findByText(/No matching/)
})

it('shows each marketplace in details and focuses the missing link when adding it', async () => {
  const api = mockServer()
  render(<App />)
  await screen.findByText('Camera')
  click('Open Camera')
  const links = await screen.findByRole('region', { name: 'Marketplace links' })
  expect(within(links).queryByRole('link')).toBeNull()
  click('Add Facebook Marketplace link')
  expect(document.activeElement).toBe(screen.getByLabelText('Facebook Marketplace URL'))
  change('Facebook Marketplace URL', facebookUrl)
  api.mockResolvedValueOnce(new Response(null, { status: 204 }))
  api.mockImplementation(async (url) =>
    Response.json(url === '/api/listings' ? { listings } : { ...camera, facebookUrl, revision: 4 }),
  )
  click('Save changes')
  const link = await screen.findByRole('link', { name: 'Facebook Marketplace' })
  expect(link.getAttribute('href')).toBe(facebookUrl)
  expect(link.getAttribute('target')).toBe('_blank')
  expect(screen.queryByRole('button', { name: 'Add Facebook Marketplace link' })).toBeNull()
  click('Add eBay link')
  expect(document.activeElement).toBe(screen.getByLabelText('eBay URL'))
  expect(screen.getByDisplayValue(facebookUrl)).toBeTruthy()
})

async function edit(title = 'Camera', data = listings) {
  const api = mockServer(data)
  render(<App />)
  await screen.findByText('Camera')
  click('Open ' + title)
  fireEvent.click(await screen.findByRole('button', { name: 'Edit listing' }))
  return api
}

it('links to the isolated Messenger simulator from Messages', async () => {
  mockServer()
  render(<App />)
  await screen.findByText('Camera')
  click(/Messages/)
  expect(screen.getByRole('link', { name: 'Messenger simulator' }).getAttribute('href')).toBe('/simulator/messenger')
})

it('preselects the saved Facebook category and sends an explicit clear on request', async () => {
  const categorized = { ...camera, facebookCategory: 'Electronics & computers' }
  await edit('Camera', [categorized])
  expect(screen.getByLabelText<HTMLSelectElement>('Facebook category').value).toBe('Electronics & computers')
  change('Facebook category', '')
  click('Save changes')
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit listing' })).toBeNull())
  expect(lastEdit().facebookCategory).toBe('')
})

it('keeps unknown legacy condition notes intact on unrelated edits', async () => {
  await edit('Camera', [{ ...camera, condition: 'Excellent' }])
  expect(screen.getByText(/Previous condition.*Excellent/)).toBeTruthy()
  expect(screen.getByLabelText<HTMLSelectElement>('Condition').value).toBe('')
  change(/Title/, 'Kit')
  click('Save changes')
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit listing' })).toBeNull())
  expect(lastEdit()).not.toHaveProperty('condition')
})

it('prefills the editor, saves the revision and shows updated details and links', async () => {
  const api = await edit()
  expect(screen.getByDisplayValue('Camera')).toBeTruthy()
  expect(screen.getByDisplayValue('Silver kit')).toBeTruthy()
  expect(screen.getByDisplayValue('89.00')).toBeTruthy()
  expect(screen.getByLabelText<HTMLSelectElement>('Condition').value).toBe('Used - Good')
  change('Facebook category', 'Electronics & computers')
  change('Condition', 'Used - Like New')
  change(/Title/, 'Camera kit')
  change('Description', 'Includes lens')
  change(/Asking price/, '92.05')
  change('Status', 'removed')
  change('Facebook Marketplace URL', facebookUrl)
  change('eBay URL', ebayUrl)
  const changes = {
    title: 'Camera kit', description: 'Includes lens', status: 'removed', askingCents: 9205,
    facebookUrl, ebayUrl, revision: 3, condition: 'Used - Like New', facebookCategory: 'Electronics & computers',
  }
  const updated = { ...camera, ...changes, revision: 4 }
  api.mockImplementation(async (url) =>
    Response.json(url === '/api/listings' ? { listings: [updated] } : updated))
  click('Save changes')
  await screen.findByText('Includes lens')
  expect(api).toHaveBeenCalledWith('/api/listings/A', expect.objectContaining({
    method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Puter-Client': 'local' },
  }))
  expect(lastEdit()).toEqual(changes)
  expect(screen.getByText('A · Used - Like New')).toBeTruthy()
  expect(screen.getByText('Electronics & computers')).toBeTruthy()
  for (const [name, url] of [['Facebook Marketplace', facebookUrl], ['eBay', ebayUrl]]) {
    const link = screen.getByRole('link', { name })
    expect(link.getAttribute('href')).toBe(url)
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toContain('noreferrer')
  }
  click('Edit listing')
  expect(screen.getByDisplayValue(ebayUrl)).toBeTruthy()
  change(/Title/, 'Discard')
  click('Cancel')
  click('Close')
  expect(await screen.findByRole('button', { name: 'Open Camera kit' })).toBeTruthy()
  click(/^Removed/)
  expect(screen.getByText('$92.05')).toBeTruthy()
})

it('keeps changes on errors, enforces the minimum and can reload a stale item', async () => {
  const api = await edit()
  change(/Asking price/, '49.99')
  click('Save changes')
  await screen.findByText(/at or above/)
  change(/Asking price/, '50')
  api.mockRejectedValueOnce(new Error('Offline'))
  click('Save changes')
  await screen.findByText(/Unable to save/)
  api.mockResolvedValueOnce(new Response(null, { status: 400 }))
  click('Save changes')
  await screen.findByText(/Check the listing/)
  api.mockResolvedValueOnce(new Response(null, { status: 409 }))
  click('Save changes')
  await screen.findByText(/Reload listing/)
  expect(screen.getByDisplayValue('50')).toBeTruthy()
  click('Reload listing')
  await screen.findByText('Silver kit')
})

function lastEdit() {
  const write = vi.mocked(fetch).mock.calls.findLast(([, options]) => options?.method === 'PUT')
  return JSON.parse(String(write?.[1]?.body))
}

it('saves empty draft prices and links, and locks completed sale status', async () => {
  await edit('Desk')
  expect(screen.getByLabelText<HTMLSelectElement>('Condition').value).toBe('')
  click('Save changes')
  await screen.findByText(/Unpublished/)
  expect(lastEdit()).toMatchObject({ askingCents: null, facebookUrl: null, ebayUrl: null })
  click('Close')
  click('Open Lamp')
  fireEvent.click(await screen.findByRole('button', { name: 'Edit listing' }))
  expect(screen.getByLabelText('Status').hasAttribute('disabled')).toBe(true)
  expect(screen.getByDisplayValue('89.00')).toBeTruthy()
})

it('collects the confirmed pickup terms and handles competing reservations', async () => {
  const api = await edit('Camera', [{ ...camera, channels: ['Facebook'] }])
  change('Status', 'pending')
  change(/Agreed price/, '60.55')
  change(/Pickup time/, '2099-12-30T16:00')
  fireEvent.click(screen.getByRole('checkbox'))
  api.mockResolvedValueOnce(Response.json({ error: 'occupied' }, { status: 409 }))
  click('Save changes')
  await screen.findByText(/time is taken/)
  expect(lastEdit().confirmation).toEqual({
    kind: 'pickup', agreedCents: 6055, agreed: true, pickupAt: new Date('2099-12-30T16:00').toISOString(),
  })
  api.mockResolvedValueOnce(Response.json({ error: 'conflict' }, { status: 409 }))
  click('Save changes')
  await screen.findByText(/status conflicts/)
})

it('requires a cancelled, unpaid pickup to release an item', async () => {
  await edit('Chair')
  expect(screen.queryByRole('option', { name: 'Active' })).toBeNull()
  change('Status', 'removed')
  fireEvent.click(screen.getByRole('checkbox'))
  click('Save changes')
  await screen.findByText(/Pickup Dec/)
  expect(lastEdit().confirmation).toEqual({ kind: 'release', unpaidAndCancelled: true })
})

it('keeps the pending amount and collects payment and handoff separately', async () => {
  await edit('Chair')
  change('Status', 'sold')
  expect(screen.getByText('Agreed price $60')).toBeTruthy()
  fireEvent.click(screen.getByLabelText(/received payment/))
  click('Save changes')
  expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByLabelText(/handed over/))
  click('Save changes')
  await screen.findByText(/Pickup Dec/)
  expect(lastEdit().confirmation).toEqual({ kind: 'sale', paid: true, handedOver: true, agreedCents: 6000 })
})

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const change = (name: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } })

it('mounts the real app and shows the seller inventory', async () => {
  mockServer()
  document.body.innerHTML = '<div id="root"></div>'
  await import('./main')
  expect(await screen.findByText('Camera')).toBeTruthy()
  document.body.replaceChildren()
})

it('filters and sorts the grid and changes the view', async () => {
  mockServer()
  render(<App />)
  await screen.findByText('Camera')
  click(/^Active/)
  expect(screen.queryByText('Lamp')).toBeNull()
  change('Search listings', 'desk')
  click('Clear search')
  change('Platform', 'eBay')
  expect(screen.getByText('Camera')).toBeTruthy()
  change('Search listings', 'missing')
  click('Clear filters')
  click('List view')
  change('Sort listings', 'Oldest first')
  expect(screen.getAllByRole('button', { name: /^Open / })[0].textContent).toContain('Desk')
  change('Sort listings', 'Price: low to high')
  expect(screen.getAllByRole('button', { name: /^Open / })[0].textContent).toContain('Desk')
  change('Sort listings', 'Price: high to low')
  click('Grid view')
  click('Refresh listings')
  expect(await screen.findByText('Camera')).toBeTruthy()
  expect(money(199)).toBe('$1.99')
})

it('puts seller review requests first and shows the review reason inside the conversation', async () => {
  const flagged = { ...camera, title: 'Mixer', sku: 'MIX', threads: [
    { ...thread, id: 'two', reviewReason: 'Suspicious request', messages: [{ ...thread.messages[0], sentAt: '2025-01-01T00:00:00Z' }] },
  ] }
  mockServer([camera, flagged])
  render(<App />)
  await screen.findByText('Mixer')
  click(/^Messages/)
  const rows = screen.getAllByRole('button', { name: /Sam ·/ })
  expect(rows[0].textContent).toContain('Suspicious request')
  fireEvent.click(rows[0])
  const dialog = await screen.findByRole('dialog', { name: 'Listing details' })
  expect(await within(dialog).findByText('Suspicious request')).toBeTruthy()
})

it('shows messages, event dates, sale amounts and unpriced drafts', async () => {
  mockServer()
  render(<App />)
  await screen.findByText('Camera')
  click(/^Messages/)
  click(/Sam · Camera/)
  expect(await screen.findByText('Yes!')).toBeTruthy()
  click('Close')
  click('Sales')
  click(/Lamp/)
  expect(await screen.findByText(/Sold Dec/)).toBeTruthy()
  click('Close')
  click(/Chair/)
  expect(await screen.findByText(/Pickup Dec/)).toBeTruthy()
  click('Close')
  click('Listings')
  click('Open Table')
  expect(await screen.findByText(/Removed Dec/)).toBeTruthy()
  click('Close')
  click('Open Desk')
  expect(await screen.findByText(/Unpublished/)).toBeTruthy()
})

it('handles empty pages and recovers from request failures', async () => {
  const api = mockServer([])
  api.mockRejectedValueOnce(new Error('Offline'))
  render(<App />)
  await screen.findByText('Unable to load inventory.')
  click('Retry')
  await screen.findByText(/No matching/)
  click(/^Messages/)
  expect(screen.getByText(/No buyer/)).toBeTruthy()
  click('Sales')
  expect(screen.getByText(/No pending/)).toBeTruthy()
})

it('retries a failed detail request', async () => {
  const api = mockServer()
  render(<App />)
  await screen.findByText('Camera')
  api.mockResolvedValueOnce(new Response(null, { status: 404 }))
  click('Open Camera')
  await screen.findByText(/Unable to load this listing/)
  click('Retry')
  expect(await screen.findByText('Silver kit')).toBeTruthy()
})

it('checks draft prices and reports failures before saving integer cents', async () => {
  const api = mockServer()
  render(<App />)
  await screen.findByText('Camera')
  click('New listing')
  click('Close')
  click('New listing')
  const dialog = within(screen.getByRole('dialog'))
  change(/Title/, 'Test')
  change(/SKU/, 'sku1')
  expect(dialog.getByLabelText<HTMLSelectElement>('Condition').value).toBe('Used - Good')
  change('Facebook category', 'Furniture')
  change('Condition', 'New')
  change(/Private minimum/, '55')
  const submit = () => fireEvent.submit(dialog.getByText('Save draft').closest('form')!)
  submit()
  expect(await screen.findByText(/Set an asking/)).toBeTruthy()
  change(/Asking price/, '75.50')
  api.mockResolvedValueOnce(new Response(null, { status: 409 }))
  submit()
  await screen.findByText(/SKU already exists/)
  api.mockResolvedValueOnce(new Response(null, { status: 400 }))
  submit()
  await screen.findByText(/Check the listing/)
  api.mockRejectedValueOnce(new Error('Offline'))
  submit()
  await screen.findByText(/Unable to save/)
  submit()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(api).toHaveBeenCalledWith(
    '/api/items',
    expect.objectContaining({
      body: JSON.stringify({
        sku: 'SKU1',
        title: 'Test',
        description: '',
        condition: 'New',
        facebookCategory: 'Furniture',
        askingCents: 7550,
        minimumCents: 5500,
      }),
    }),
  )
})

it('starts a photo listing with camera and multi-select controls beside the manual fallback', async () => {
  mockServer()
  render(<App />)
  await screen.findByText('Camera')
  click('New listing')
  expect(screen.getByLabelText('Take photos').getAttribute('capture')).toBe('environment')
  expect(screen.getByLabelText('Choose from library').hasAttribute('multiple')).toBe(true)
  expect(screen.getByText('Save draft')).toBeTruthy()
})
