// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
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
  { ...camera, sku: 'C', title: 'Chair', status: 'pending', eventAt: sentAt, threads: [] },
  { ...camera, sku: 'D', title: 'Table', status: 'removed', eventAt: sentAt, threads: [] },
  {
    ...camera,
    sku: 'E',
    title: 'Desk',
    status: 'draft',
    channels: [],
    threads: [],
    askingCents: null,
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

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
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
        askingCents: 7550,
        minimumCents: 5500,
      }),
    }),
  )
})
