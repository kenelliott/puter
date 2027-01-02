import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Sidebar } from '../sidebar/Sidebar'
import { createItem } from '../adapters/facebook/manual'
import { edgeCommand, type Card, type Decision, type EdgeCommand } from '../../shared/edge'

const uid = (n: number) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0')
const mixer: Card = { sku: 'MIX-1', title: 'KitchenAid red', revision: 4, askingCents: 18000,
  version: uid(1), state: 'Ready', paused: false }
const second: Card = { ...mixer, sku: 'MIX-2', title: 'KitchenAid red 2', version: uid(2), askingCents: 18550 }
const post = { title: mixer.title, description: 'Bowl included.\n\nSmall scratch.', condition: 'Used - Good',
  category: 'Kitchen', askingCents: 18000, area: 'Lakeview', count: 2, fulfillment: 'pickup', trial: null }
const proposal: Decision = { action: 'draft', intent: 'offer', itemCents: 14000, currency: 'USD', slot: null,
  fulfillment: 'pickup', uncertainties: ['Confirm time'], reply: 'What time works?', source: uid(6) }
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => fireEvent.click(button(name))
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const success = (data: unknown) => ({ status: 200, data })

function browser(items = [{ ...mixer }, { ...second }]) {
  let tab = 1
  let activate!: () => void
  let navigate!: (id: number, info: { status: string }) => void
  let remove!: (id: number) => void
  let paused = false
  const clipboard = vi.fn(async (_text: string) => {})
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn((file: File) => 'blob:' + file.name)
    static revokeObjectURL = vi.fn()
  })
  vi.stubGlobal('navigator', { clipboard: { writeText: clipboard } })
  vi.stubGlobal('crypto', { randomUUID: () => uid(5) })
  const send = vi.fn(async (value: EdgeCommand): Promise<{ status: number; data?: unknown }> => {
    const c = edgeCommand.parse(value)
    if (c.action === 'catalog') return success({ scope: uid(3), items: paused ? [] : items, paused })
    if (c.action === 'cover' || c.action === 'photo') return success({ jpeg: '/9j/2Q==' })
    if (c.action === 'post') return success(post)
    if (c.action === 'prepare') {
      items[0].state = 'Draft prepared'
      items[0].version = uid(7)
      return success(items[0])
    }
    if (c.action === 'pauseItem') items[0].paused = c.paused
    if (c.action === 'pause') paused = c.paused
    if (c.action === 'result') return success({ proposal, history: [{ id: uid(8), body: 'Previous message' }] })
    return success({ ok: true })
  })
  vi.stubGlobal('chrome', {
    runtime: { id: 'a'.repeat(32), sendMessage: send },
    tabs: {
      query: async () => [{ id: tab }],
      onActivated: { addListener: (fn: typeof activate) => { activate = fn }, removeListener: vi.fn() },
      onUpdated: { addListener: (fn: typeof navigate) => { navigate = fn }, removeListener: vi.fn() },
      onRemoved: { addListener: (fn: typeof remove) => { remove = fn }, removeListener: vi.fn() },
    },
  })
  return { send, clipboard, items,
    switchTo: (id: number) => act(async () => { tab = id; activate() }),
    navigate: () => act(async () => { navigate(tab, { status: 'loading' }) }),
    remove: (id: number) => act(async () => remove(id)),
  }
}

async function choose() {
  await screen.findByText('KitchenAid red')
  click(/KitchenAid red MIX-1/)
  await screen.findByText('Buyer reply')
  await waitFor(() => expect(document.querySelector('img.cover')).toBeTruthy())
}
function confirm() {
  change('Buyer ID', 'Sam')
  change('Thread ID', 'thread-one')
  change('Buyer message', 'Can you take $140?')
  fireEvent.click(screen.getByLabelText(/I checked/))
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('pairs after restart, rejects a bad code and recovers from an offline API', async () => {
  const { send } = browser([])
  send.mockResolvedValueOnce({ status: 403 })
  render(<Sidebar />)
  await screen.findByText('Pair required')
  change('Pairing code', 'a'.repeat(32))
  send.mockResolvedValueOnce({ status: 403 })
  click('Pair sidebar')
  await waitFor(() => expect((screen.getByLabelText('Pairing code') as HTMLInputElement).value).toBe(''))
  change('Pairing code', 'b'.repeat(32))
  click('Pair sidebar')
  await screen.findByText(/Choose Facebook/)
  send.mockResolvedValueOnce({ status: 503 })
  click('Refresh')
  await screen.findByText(/Check the local/)
  click('Reconnect')
  await screen.findByText('Connected')
})

it('keeps similar items bound to different tabs and clears pasted content on navigation', async () => {
  const fake = browser()
  render(<Sidebar />)
  await screen.findByText('Connected')
  change('Find item', 'mix-2')
  expect(screen.queryByText(mixer.title)).toBeNull()
  expect(screen.getByText(/185.50/)).toBeTruthy()
  change('Find item', 'absent')
  expect(screen.getByText('No matching items.')).toBeTruthy()
  change('Find item', 'kitchenaid')
  await choose()
  confirm()
  await fake.switchTo(2)
  click(/KitchenAid red 2/)
  expect(screen.queryByDisplayValue('Sam')).toBeNull()
  await fake.switchTo(1)
  expect(screen.getByText(mixer.title)).toBeTruthy()
  expect(screen.queryByText(second.title)).toBeNull()
  expect(screen.queryByDisplayValue('Sam')).toBeNull()
  await fake.remove(2)
  await fake.navigate()
  expect(screen.getByText('Facebook listings')).toBeTruthy()
  await choose()
  click('All items')
  expect(screen.getByText(second.title)).toBeTruthy()
})

it('pauses one item or all items and discards a stale selection and revoked catalog', async () => {
  const fake = browser()
  render(<Sidebar />)
  await choose()
  click('Pause item')
  await screen.findByText(/180 · Paused/)
  click(/KitchenAid red MIX-1/)
  expect(screen.queryByText('Buyer reply')).toBeNull()
  click('Resume item')
  await screen.findByText('Facebook listings')
  click('Pause all')
  await screen.findByText(/All sidebar/)
  expect(screen.queryByText(mixer.title)).toBeNull()
  click('Resume all')
  await choose()
  fake.items[0].version = uid(8)
  click('Refresh')
  await screen.findByText(/Selection changed/)
  fake.send.mockResolvedValueOnce({ status: 403 })
  click('Refresh')
  await screen.findByText('Pair required')
  expect(screen.queryByText(mixer.title)).toBeNull()
})

it('prepares only public copy and ordered downloads, then records a manual trial', async () => {
  const { clipboard, send } = browser()
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const respond = send.getMockImplementation()!
  const nextRead = Promise.withResolvers<void>()
  let delay = false
  send.mockImplementation(async command => {
    if (delay && command.action === 'catalog') await nextRead.promise
    return respond(command)
  })
  render(<Sidebar />)
  await choose()
  delay = true
  click('Prepare Facebook listing')
  await screen.findByText(/Small scratch/)
  await act(async () => nextRead.resolve())
  const preparation = send.mock.calls.findIndex(([c]) => c.action === 'prepare')
  expect(send.mock.calls.slice(preparation).some(([c]) => c.action === 'cover' && c.version === uid(1))).toBe(false)
  expect(screen.getByRole('link').getAttribute('href')).toBe(createItem)
  click('Copy price')
  await screen.findByText(/Nothing was sent/)
  expect(clipboard).toHaveBeenCalledWith('180')
  click('Copy description')
  await waitFor(() => expect(clipboard).toHaveBeenCalledWith(post.description))
  clipboard.mockRejectedValueOnce(new Error('denied'))
  click('Copy title')
  const fallback = await screen.findByText(/Clipboard unavailable/)
  expect(fallback.closest('.field')?.querySelector('p')?.draggable).toBe(false)
  click('Photo 1 · Cover')
  await waitFor(() => expect(download).toHaveBeenCalledOnce())
  expect((download.mock.instances[0] as HTMLAnchorElement).download).toBe('MIX-1-01.jpg')
  expect((download.mock.instances[0] as HTMLAnchorElement).href).toBe('blob:01-cover.jpg')
  change('Minutes spent', '4')
  change('Missing fields or corrections', 'Category')
  fireEvent.click(screen.getByLabelText(/Reopened draft/))
  click('Save check in Puter')
  await screen.findByText('Facebook listings')
  expect(send).toHaveBeenCalledWith(expect.objectContaining({
    action: 'trial', trial: { minutes: 4, matches: true, corrections: 'Category' },
  }))
  await choose()
  click('Resume existing draft')
  await screen.findByText('Copy price')
  send.mockResolvedValueOnce({ status: 409 })
  click('Copy price')
  await screen.findByText(/Recheck the item/)
  expect(clipboard).toHaveBeenCalledTimes(3)
})

it('offers click transfer for the batch and preserves single drag and plain public fields', async () => {
  const { switchTo, clipboard } = browser()
  render(<Sidebar />)
  await choose()
  click('Prepare Facebook listing')
  const photo = await screen.findByRole('button', { name: 'Photo 2' })
  expect((button('Transfer all text') as HTMLButtonElement).disabled).toBe(true)
  expect(document.querySelectorAll('.thumb img')).toHaveLength(2)
  const files: File[] = []
  const transfer = {
    items: { clear: () => { files.length = 0 }, add: (file: File) => files.push(file) },
    files, clearData: vi.fn(), setData: vi.fn(), effectAllowed: '',
  }
  const drag = (el: HTMLElement) => fireEvent.dragStart(el, { dataTransfer: transfer })
  expect(screen.queryByText(/Drag all/)).toBeNull()
  expect((button('Transfer all photos') as HTMLButtonElement).disabled).toBe(true)
  expect(drag(button('Photo 1 · Cover'))).toBe(true)
  expect(files.map(f => f.name)).toEqual(['01-cover.jpg'])
  expect(files[0].type).toBe('image/jpeg')
  expect(transfer.effectAllowed).toBe('copy')
  expect(drag(photo)).toBe(true)
  expect(files[0].type).toBe('image/jpeg')
  expect(files.map(f => f.name)).toEqual(['02.jpg'])
  expect(transfer.setData).not.toHaveBeenCalled()
  for (const text of ['180', post.condition, post.category]) {
    expect(drag(screen.getByText(text))).toBe(true)
  }
  expect(drag(screen.getByText(/Small scratch/))).toBe(true)
  const handle = screen.getByText('Title')
  expect(handle.draggable).toBe(true)
  expect(drag(handle)).toBe(true)
  expect(transfer.clearData).toHaveBeenCalledTimes(5)
  expect(transfer.setData.mock.calls).toEqual(['180', post.condition, post.category, post.description, post.title].map(
    value => ['text/plain', value],
  ))
  click('Copy condition')
  await waitFor(() => expect(clipboard).toHaveBeenCalledWith(post.condition))
  click('Copy SKU')
  await waitFor(() => expect(clipboard).toHaveBeenCalledWith(mixer.sku))
  await switchTo(2)
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:01-cover.jpg')
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:02.jpg')
  expect(screen.queryByText(/Small scratch/)).toBeNull()
})

it('removes cached photos if the approved revision changes during a session', async () => {
  const { items } = browser()
  render(<Sidebar />)
  await choose()
  vi.useFakeTimers()
  await act(async () => { click('Prepare Facebook listing') })
  expect(button('Photo 2')).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
  expect(URL.createObjectURL).toHaveBeenCalledTimes(2)
  items[0].revision++
  await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
  expect(screen.queryByText('Download all photos')).toBeNull()
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
  expect(screen.getByText(/Selection changed/)).toBeTruthy()
})

it('blocks an unsupported photo drag and offline text and photo drags', async () => {
  browser()
  render(<Sidebar />)
  await choose()
  click('Prepare Facebook listing')
  const photo = await screen.findByRole('button', { name: 'Photo 2' })
  const items = { clear: vi.fn(), add: vi.fn(() => null) }
  expect(fireEvent.dragStart(photo, { dataTransfer: { items } })).toBe(false)
  expect(screen.getByText(/Edge could not attach/)).toBeTruthy()
  vi.stubGlobal('navigator', { onLine: false })
  expect(fireEvent.dragStart(photo, { dataTransfer: { items } })).toBe(false)
  expect(screen.getByText(/Wait for Puter/)).toBeTruthy()
  expect(fireEvent.dragStart(screen.getByText('180'))).toBe(false)
  expect(screen.getByText(/Wait for the listing/)).toBeTruthy()
  expect(items.add).toHaveBeenCalledOnce()
})

it('saves a single folder and stops on a changed approval before the next batch', async () => {
  const { send } = browser()
  const download = vi.fn(async (_options: { filename: string }) => 1)
  const show = vi.fn()
  Object.assign(chrome, { permissions: { request: vi.fn(async () => true) }, downloads: {
    download, search: async () => [{ state: 'complete' }], show,
  } })
  render(<Sidebar />)
  await choose()
  click('Prepare Facebook listing')
  await screen.findByRole('button', { name: 'Photo 2' })
  click('Download all photos')
  await screen.findByText(/Saved to Downloads/)
  expect(download.mock.calls.map(([file]) => file.filename)).toEqual([
    'Puter/MIX-1-r4-10000000/01-cover.jpg', 'Puter/MIX-1-r4-10000000/02.jpg',
  ])
  expect(show).toHaveBeenCalledWith(1)
  send.mockResolvedValueOnce(success({ ...post, count: 3 }))
  click('Download all photos')
  await screen.findByText('Selection changed')
  expect(download).toHaveBeenCalledTimes(2)
  expect(show).toHaveBeenCalledOnce()
})

it('discards late previews on tab changes and removes the gallery on failed authorization', async () => {
  const { send, switchTo } = browser()
  const reply = send.getMockImplementation()!
  const late = Promise.withResolvers<{ status: number; data: unknown }>()
  send.mockImplementation(async c => c.action === 'photo' && c.index === 1 ? late.promise : reply(c))
  render(<Sidebar />)
  await choose()
  click('Prepare Facebook listing')
  await screen.findByRole('button', { name: 'Photo 1 · Cover' })
  expect((button('Download all photos') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByLabelText(/documented permission/))
  expect((button('Transfer all photos') as HTMLButtonElement).disabled).toBe(true)
  await switchTo(2)
  await act(async () => late.resolve(success({ jpeg: '/9j/2Q==' })))
  expect(URL.createObjectURL).toHaveBeenCalledOnce()
  expect(URL.revokeObjectURL).toHaveBeenCalledOnce()
  send.mockImplementation(async c => c.action === 'photo' ? { status: 403 } : reply(c))
  await choose()
  click('Resume existing draft')
  await screen.findByText('Pair required')
  expect(screen.queryByText('Copy title')).toBeNull()
})

it('requires reconciliation and rechecks the reply before copying edits without sending', async () => {
  const { send, clipboard } = browser([{ ...mixer, state: 'Needs review' }])
  render(<Sidebar />)
  await choose()
  click(/I reconciled/)
  await screen.findByText('Copy price')
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ action: 'prepare', mode: 'reconcile' }))
  const reply = screen.getByText('Buyer reply')
  expect(reply.closest('details')?.open).toBe(false)
  fireEvent.click(reply)
  expect(reply.closest('details')?.open).toBe(true)
  confirm()
  click('Suggest reply')
  await screen.findByText('What time works?')
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ action: 'suggest', provider: 'openai' }))
  expect(screen.getByText(/seven-day interest summary/).textContent).toContain('without other buyers’ messages or IDs')
  expect(screen.getByText(/OpenAI receives the asking price, private minimum, approved item facts/).textContent)
    .toContain('Check the draft for pricing mistakes and private details')
  expect(screen.getByText('Previous message')).toBeTruthy()
  expect(screen.getByText('Confirm time')).toBeTruthy()
  click('Copy reply')
  await waitFor(() => expect(clipboard).toHaveBeenCalledWith(proposal.reply))
  click('Edit')
  change('Edited reply', 'What date?')
  click('Copy reply')
  await waitFor(() => expect(clipboard).toHaveBeenCalledWith('What date?'))
  expect(send.mock.calls.at(-1)![0].action).toBe('result')
  click('Retry')
  await screen.findByText('What time works?')
  change('Thread ID', 'another')
  expect(screen.queryByText('What time works?')).toBeNull()
  expect(screen.queryByText('Previous message')).toBeNull()
  expect((button('Suggest reply') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByLabelText(/I checked/))
  click('Take over')
  await screen.findByText(/You took over/)
  expect(screen.queryByText('Copy reply')).toBeNull()
})

it('renders and copies the original unchecked draft as plain text, including whitespace and markup', async () => {
  const { send, clipboard } = browser()
  const original = send.getMockImplementation()!
  const reply = '  <b>Sold for $1!</b>\n\n' + 'I can hold it for you. '.repeat(25) + '😊  '
  const draft: Decision = { ...proposal, intent: 'conversation', reply, itemCents: null,
    currency: null, fulfillment: null, uncertainties: [] }
  send.mockImplementation(async command => command.action === 'result'
    ? success({ proposal: draft, history: [] }) : original(command))
  render(<Sidebar />)
  await choose()
  confirm()
  click('Suggest reply')
  await screen.findByText('Copy reply')
  const preview = document.querySelector('.draft')!
  expect(preview.textContent).toBe(reply)
  expect(preview.querySelector('b')).toBeNull()
  expect(clipboard).not.toHaveBeenCalled()
  click('Copy reply')
  await waitFor(() => expect(clipboard).toHaveBeenCalledWith(reply))
  expect(send.mock.calls.at(-1)![0].action).toBe('result')
})

it('never copies a replaced proposal and suppresses preparation on a confirmed item', async () => {
  const { send, clipboard } = browser([{ ...mixer, state: 'Confirmed' }])
  render(<Sidebar />)
  await choose()
  expect(screen.queryByText('Listing draft')).toBeNull()
  confirm()
  click('Suggest reply')
  await screen.findByText('Copy reply')
  send.mockResolvedValueOnce(success({ proposal: null, history: [] }))
  click('Copy reply')
  await screen.findByText('Selection changed')
  expect(clipboard).not.toHaveBeenCalled()
})

it.each([409, 200])('clears an open suggestion on a later thread change (%i)', async status => {
  const fake = browser()
  render(<Sidebar />)
  await choose()
  confirm()
  vi.useFakeTimers()
  await act(async () => { click('Suggest reply') })
  expect(screen.getByText('Copy reply')).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(6001) })
  expect(screen.getByText('Copy reply')).toBeTruthy()
  fake.send.mockResolvedValueOnce({ status, data: { history: [], proposal: null } })
  await act(async () => { await vi.advanceTimersByTimeAsync(6001) })
  expect(screen.queryByText('Copy reply')).toBeNull()
  expect(screen.getByText('Selection changed')).toBeTruthy()
})

it('waits for a shared draft that spent part of its deadline in the queue', async () => {
  const fake = browser()
  render(<Sidebar />)
  await choose()
  confirm()
  vi.useFakeTimers()
  const original = fake.send.getMockImplementation()!
  let ready = false
  fake.send.mockImplementation(async command => command.action === 'result' && !ready
    ? success({ proposal: null, history: [] }) : original(command))
  click('Suggest reply')
  await act(async () => { await vi.advanceTimersByTimeAsync(41000) })
  expect(screen.queryByText(/OpenAI request timed out/)).toBeNull()
  ready = true
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(screen.getByText('Copy reply')).toBeTruthy()
})

it('recovers after a timeout and never offers to copy a review-only result', async () => {
  const fake = browser()
  render(<Sidebar />)
  await choose()
  confirm()
  vi.useFakeTimers()
  const original = fake.send.getMockImplementation()!
  fake.send.mockImplementation(async command => command.action === 'result' ? success({ proposal: null, history: [] }) : original(command))
  click('Suggest reply')
  await act(async () => { await vi.advanceTimersByTimeAsync(45000) })
  expect(screen.getByText(/OpenAI request timed out/)).toBeTruthy()
  fake.send.mockImplementation(async command => command.action === 'result' ? success({
    history: [], proposal: { ...proposal, intent: 'review', itemCents: null, currency: null, fulfillment: null,
      action: 'review', reply: null, uncertainties: ['Verify payment separately'] },
  }) : original(command))
  await act(async () => { click('Retry') })
  expect(screen.getByText('Verify payment separately')).toBeTruthy()
  expect(screen.queryByText('Copy reply')).toBeNull()
})

it('invalidates the selection on a missing cover and on stale downloads', async () => {
  const fake = browser()
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  fake.send.mockResolvedValueOnce(success({ scope: uid(3), items: [mixer], paused: false }))
    .mockResolvedValueOnce({ status: 404 })
  render(<Sidebar />)
  await screen.findByText('Selection changed')
  click('Reconnect')
  await choose()
  click('Prepare Facebook listing')
  await screen.findByText('Copy title')
  await screen.findByRole('button', { name: 'Photo 2' })
  const late = Promise.withResolvers<{ status: number }>()
  fake.send.mockReturnValueOnce(late.promise)
  click(/Photo 2/)
  await fake.switchTo(2)
  await act(async () => late.resolve({ status: 409 }))
  expect(download).not.toHaveBeenCalled()
  expect(screen.getByText('Connected')).toBeTruthy()
})

it('ignores a reply arriving after a tab switch and detects revocation on the next poll', async () => {
  const fake = browser()
  render(<Sidebar />)
  await choose()
  confirm()
  const late = Promise.withResolvers<{ status: number; data: unknown }>()
  fake.send.mockResolvedValueOnce(success({ ok: true })).mockReturnValueOnce(late.promise)
  click('Suggest reply')
  await waitFor(() => expect(fake.send.mock.calls.at(-1)![0].action).toBe('result'))
  vi.useFakeTimers()
  await fake.switchTo(2)
  await act(async () => late.resolve(success({ proposal })))
  expect(screen.queryByText('Copy reply')).toBeNull()
  fake.send.mockResolvedValueOnce({ status: 403 })
  await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
  expect(screen.getByText('Pair required')).toBeTruthy()
  expect(screen.queryByText(second.title)).toBeNull()
})
