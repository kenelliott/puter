import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Listing } from '../sidebar/Listing'
import { createItem } from '../adapters/facebook/manual'
import { fillEmptyFields, fillTab } from '../adapters/facebook/form'
import itemForSale from './fixtures/item-for-sale.html?raw'
import { photoInput } from './photo-input'
import type { EdgeCommand } from '../../shared/edge'

const item = { sku: 'CAP-10000000-0000-4000-8000-000000000003', revision: 2, version: '10000000-0000-4000-8000-000000000001',
  scope: '10000000-0000-4000-8000-000000000002' }
const post = { title: 'Mixer', askingCents: 40000, description: 'Bowl included. Small scratch.', category: 'Appliances',
  condition: 'Used - Good', area: 'Lakeview', count: 1, fulfillment: 'pickup' as const,
  trial: { minutes: 2, corrections: 'Private trial note', matches: false } }
const request = vi.fn()
const query = vi.fn()
const executeScript = vi.fn()
const sendMessage = vi.fn()
const fail = vi.fn()
const click = () => fireEvent.click(screen.getByRole('button', { name: 'Transfer all text' }))

beforeEach(() => {
  sendMessage.mockImplementation(async (c: EdgeCommand) => ({
    status: 200, data: c.action === 'photo' ? { jpeg: '/9j/2Q==' } : post,
  }))
  request.mockResolvedValue(true)
  query.mockResolvedValue([{ id: 7, url: createItem + '?source=test' }])
  vi.stubGlobal('chrome', { permissions: { request }, runtime: { sendMessage }, tabs: { query }, scripting: { executeScript } })
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:test'
    static revokeObjectURL = vi.fn()
  })
})
afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

async function load() {
  render(<Listing item={item} tab={7} checkedAt={performance.now()} ready state="Draft prepared"
    fail={fail} done={vi.fn()} prepared={vi.fn()} />)
  await screen.findByRole('button', { name: 'Photo 1 · Cover' })
  const transfer = screen.getByRole<HTMLButtonElement>('button', { name: 'Transfer all text' })
  expect(transfer.disabled).toBe(true)
  fireEvent.click(transfer)
  expect(request).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText(/documented permission/))
  expect(transfer.disabled).toBe(false)
  expect(request).not.toHaveBeenCalled()
}

it('withdraws the opt-in for a new selection and never requests site access on its own', async () => {
  await load()
  fireEvent.click(screen.getByLabelText(/documented permission/))
  click()
  expect(request).not.toHaveBeenCalled()
  cleanup()
  await load()
  expect(query).not.toHaveBeenCalled()
  expect(executeScript).not.toHaveBeenCalled()
})

it('runs the entire seller-clicked transfer on the reduced HTML, leaving existing edits and actions alone', async () => {
  vi.stubGlobal('location', new URL(createItem + '/?source=test'))
  query.mockResolvedValue([{ id: 7, url: location.href }])
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  document.body.innerHTML = itemForSale + '<button>Save draft</button><button>Next</button><button>Publish</button>'
  const action = vi.fn()
  document.querySelectorAll('button').forEach(button => button.addEventListener('click', action))
  executeScript.mockImplementation(async ({ func, args }) => [{ result: await func(...args) }])
  await load()
  const title = document.querySelector<HTMLInputElement>('#title-field')!
  const price = document.querySelector<HTMLInputElement>('#price-field')!
  const description = document.querySelector<HTMLTextAreaElement>('#description-field')!
  expect(request).not.toHaveBeenCalled()
  expect(title.value).toBe('')
  click()
  // Both closed dropdowns time out on the static capture.
  await screen.findByText(/Review Title, Price, Description/, {}, { timeout: 2500 })
  expect(request).toHaveBeenCalledWith({ permissions: ['scripting'], origins: ['https://www.facebook.com/*'] })
  expect(title.value).toBe(post.title)
  expect(price.value).toBe('400')
  expect(description.value).toBe(post.description)
  expect(screen.getByText(/Check Condition, SKU, Category manually/)).toBeTruthy()
  title.value = 'Seller changed this'
  click()
  await screen.findByText(/No empty fields matched/, {}, { timeout: 2500 })
  expect(title.value).toBe('Seller changed this')
  expect(executeScript).toHaveBeenCalledTimes(2)
  expect(action).not.toHaveBeenCalled()
})

it('transfers only the approved JPEGs in one click and checks the displayed count without a duplicate', async () => {
  const { input, video, status, counter, events } = photoInput()
  const jpegs = ['/9j/2Q==', '/9j/ANk=']
  sendMessage.mockImplementation(async (c: EdgeCommand) => ({
    status: 200, data: c.action === 'photo' ? { jpeg: jpegs[c.index] } : { ...post, count: 2 },
  }))
  let received: File[] = []
  input.onchange = () => {
    received = Array.from(input.files!)
    // React can clear the file input immediately and render its thumbnails later.
    Object.defineProperty(input, 'files', { value: [] })
    setTimeout(() => {
      counter.textContent = 'Photos · 2 / 10 Videos · 0 / 1'
      status.textContent = '2 photos attached'
    }, 0)
  }
  executeScript.mockImplementation(async ({ func, args }) => [{ result: await func(...args) }])
  await load()
  await screen.findByRole('button', { name: 'Photo 2' })
  const transfer = screen.getByRole<HTMLButtonElement>('button', { name: 'Transfer all photos' })
  expect(transfer.disabled).toBe(false)
  fireEvent.click(transfer)
  expect(transfer.disabled).toBe(true)
  await screen.findByText(/Marketplace shows 2 photos/)
  expect(request).toHaveBeenCalledWith({ permissions: ['scripting'], origins: ['https://www.facebook.com/*'] })
  expect(sendMessage).toHaveBeenLastCalledWith({ ...item, action: 'post' })
  expect(executeScript).toHaveBeenCalledWith({ target: { tabId: 7 }, func: expect.any(Function), args: [jpegs] })
  expect(received.map(f => [f.name, f.size, f.type])).toEqual([
    ['01-cover.jpg', 4, 'image/jpeg'], ['02.jpg', 5, 'image/jpeg'],
  ])
  expect(events).toEqual(['input', 'change'])
  expect(video.files?.length).toBe(0)
  expect(document.querySelector<HTMLInputElement>('#title-field')!.value).toBe('')
  fireEvent.click(transfer)
  expect(executeScript).toHaveBeenCalledOnce()
})

it('rejects denied photo access, a different tab and a changed batch before sending photo bytes', async () => {
  await load()
  const transfer = screen.getByRole('button', { name: 'Transfer all photos' })
  request.mockResolvedValueOnce(false)
  fireEvent.click(transfer)
  await screen.findByText(/Page access unavailable/)
  expect(sendMessage).toHaveBeenCalledTimes(2)
  query.mockResolvedValueOnce([{ id: 8, url: createItem }])
  fireEvent.click(transfer)
  await screen.findByText(/Open Item for sale in this tab/)
  sendMessage.mockResolvedValueOnce({ status: 200, data: { ...post, count: 3 } })
  fireEvent.click(transfer)
  await waitFor(() => expect(fail).toHaveBeenCalledWith(409))
  expect(executeScript).not.toHaveBeenCalled()
})

it('stops after an uncertain upload even if the seller clicks again', async () => {
  await load()
  executeScript.mockRejectedValueOnce(new Error('tab lost'))
  const transfer = screen.getByRole<HTMLButtonElement>('button', { name: 'Transfer all photos' })
  fireEvent.click(transfer)
  await screen.findByText(/partial uploads/)
  expect(transfer.disabled).toBe(true)
  fireEvent.click(transfer)
  expect(executeScript).toHaveBeenCalledOnce()
  expect(fail).not.toHaveBeenCalled()
})

it('updates actual React-controlled listing state when the sidebar transfers text', async () => {
  vi.stubGlobal('location', new URL(createItem))
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  executeScript.mockImplementation(async ({ func, args }) => [{ result: await func(...args) }])
  function ControlledListing() {
    const [category, setCategory] = useState('')
    const [title, setTitle] = useState('')
    const [price, setPrice] = useState('')
    const [description, setDescription] = useState('')
    const [expanded, setExpanded] = useState(false)
    const [sku, setSku] = useState('')
    return <div role="main">
      <div role="form">
        <select aria-label="Category" value={category} onChange={e => setCategory(e.target.value)}>
          <option value="">Select</option><option value="home-appliances">Appliances</option>
        </select>
        <label><div><span>Title</span><input value={title} onChange={e => setTitle(e.target.value)} /></div></label>
        <label><div><span>Price</span><input value={price} onChange={e => setPrice('$' + e.target.value)} /></div></label>
        <label><div><span>Description</span><textarea value={description} onChange={e => setDescription(e.target.value)} /></div></label>
        <div role="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <div><span>More details</span><span>Optional</span></div>
        </div>
        {expanded && <div>
          <label><div><span>SKU</span><input type="text" value={sku} onChange={e => setSku(e.target.value)} /></div></label>
          <small>Optional. Only visible to you</small>
        </div>}
      </div>
      <output data-testid="preview">{[title, price, description, category].join(' / ')}</output>
    </div>
  }
  render(<ControlledListing />)
  await load()
  click()
  await screen.findByText(/Review Title, Price, Description, SKU, Category/)
  const sku = screen.getByRole<HTMLInputElement>('textbox', { name: 'SKU' })
  expect(sku.value).toBe(item.sku)
  expect(screen.getByTestId('preview').textContent).toBe('Mixer / $400 / Bowl included. Small scratch. / home-appliances')
  fireEvent.change(sku, { target: { value: 'Seller edit' } })
  click()
  await screen.findByText(/No empty fields matched/)
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'SKU' }).value).toBe('Seller edit')
})

it('handles declined or unavailable browser access and cancels a pending permission on unmount', async () => {
  await load()
  const permission = Promise.withResolvers<boolean>()
  request.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('disabled')).mockReturnValueOnce(permission.promise)
  click()
  await screen.findByText(/Page access unavailable/)
  click()
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
  await screen.findByText(/Page access unavailable/)
  click()
  cleanup()
  permission.resolve(true)
  await permission.promise
  expect(query).not.toHaveBeenCalled()
  expect(executeScript).not.toHaveBeenCalled()
  expect(sendMessage).toHaveBeenCalledTimes(2)
  expect(fail).not.toHaveBeenCalled()
})

it('keeps legacy product hints manual until a category has been approved', async () => {
  const legacy = { ...post, category: 'stand mixer' }
  sendMessage.mockImplementation(async (c: EdgeCommand) => ({
    status: 200, data: c.action === 'photo' ? { jpeg: '/9j/2Q==' } : legacy,
  }))
  executeScript.mockResolvedValueOnce([{ result: ['Title'] }])
  await load()
  expect(screen.getByText('Appliances')).toBeTruthy()
  expect(screen.getByText(/Product type · stand mixer/)).toBeTruthy()
  click()
  await screen.findByText(/Check Price, Description, Condition, SKU, Category manually/)
  expect(executeScript.mock.calls[0][0].args[0]).not.toHaveProperty('Category')
})

it('requires a gesture and a fresh approval before passing the listing fields and SKU to the active tab', async () => {
  await load()
  expect(screen.getByText('Appliances')).toBeTruthy()
  expect(executeScript).not.toHaveBeenCalled()
  executeScript.mockResolvedValueOnce([{ result: ['Title', 'Price'] }])
  click()
  await screen.findByText(/Review Title, Price/)
  expect(sendMessage).toHaveBeenLastCalledWith({ ...item, action: 'post' })
  expect(executeScript).toHaveBeenCalledWith({
    target: { tabId: 7 }, func: fillEmptyFields,
    args: [{ Title: 'Mixer', Price: '400', Description: post.description, Condition: 'Used - Good', SKU: item.sku, Category: 'Appliances' }],
  })
  sendMessage.mockResolvedValueOnce({ status: 409 })
  click()
  await waitFor(() => expect(fail).toHaveBeenCalledWith(409))
  expect(executeScript).toHaveBeenCalledOnce()
})

it('leaves recovery manual on missing results or an uncertain page change', async () => {
  await load()
  executeScript.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('tab gone'))
  click()
  await screen.findByText(/No empty fields matched/)
  click()
  await screen.findByText(/partial changes/)
  expect(executeScript).toHaveBeenCalledTimes(2)
  expect(fail).not.toHaveBeenCalled()
})

it('does not retry after the listing unmounts or change a stale item on a delayed approval', async () => {
  await load()
  const pending = Promise.withResolvers<{ status: number; data: typeof post }>()
  sendMessage.mockReturnValueOnce(pending.promise)
  click()
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(3))
  cleanup()
  pending.resolve({ status: 200, data: post })
  await pending.promise
  expect(executeScript).not.toHaveBeenCalled()
})

it('blocks changed, inaccessible and unrelated tabs and cancelled selections', async () => {
  query.mockResolvedValueOnce([{ id: 9, url: createItem }]).mockResolvedValueOnce([{ id: 7 }])
    .mockResolvedValueOnce([{ id: 7, url: createItem + '/other' }])
  for (const active of [true, true, true, false]) {
    expect(await fillTab(7, post, item.sku, () => active, true)).toMatch(/Open Item for sale/)
  }
  expect(executeScript).not.toHaveBeenCalled()
})
