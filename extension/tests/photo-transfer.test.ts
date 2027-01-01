import { afterEach, expect, it, vi } from 'vitest'
import { attachPhotos, transferPhotos } from '../adapters/facebook/photo-transfer'
import { createItem } from '../adapters/facebook/manual'
import { makePhoto } from '../adapters/facebook/photos'
import { photoInput } from './photo-input'

const batch = ['/9j/2Q==', '/9j/ANk=']

afterEach(() => {
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('rejects a different page, hidden tab or ambiguous listing without assigning files', async () => {
  const { input, events } = photoInput()
  for (const url of ['https://example.invalid/marketplace/create/item', createItem + '/other']) {
    vi.stubGlobal('location', new URL(url))
    expect(await attachPhotos(batch)).toBe('unavailable')
  }
  vi.stubGlobal('location', new URL(createItem))
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  expect(await attachPhotos(batch)).toBe('unavailable')
  hidden.mockRestore()
  document.querySelector('[role="main"]')!.insertAdjacentHTML('beforeend', '<div role="form"></div>')
  expect(await attachPhotos(batch)).toBe('unavailable')
  expect(input.files).toHaveLength(0)
  expect(events).toEqual([])
})

it('requires one enabled multi-image input with a readable photo counter', async () => {
  const { input, video, counter, events } = photoInput()
  video.multiple = true
  input.disabled = true
  expect(await attachPhotos(batch)).toBe('unavailable')
  input.disabled = false
  input.multiple = false
  expect(await attachPhotos(batch)).toBe('unavailable')
  input.multiple = true
  video.accept = 'image/jpeg'
  expect(await attachPhotos(batch)).toBe('unavailable')
  video.accept = 'video/*'
  counter.textContent = 'Photos'
  expect(await attachPhotos(batch)).toBe('unavailable')
  expect(video.files).toHaveLength(0)
  expect(input.files).toHaveLength(0)
  expect(events).toEqual([])
})

it('protects existing files, pending uploads and previously attached photos independently', async () => {
  const { input, counter, status, events } = photoInput()
  counter.textContent = 'Photos · 1 / 10'
  expect(await attachPhotos(batch)).toBe('occupied')
  counter.textContent = 'Photos · 0 / 10'
  status.textContent = '1 photo attached'
  expect(await attachPhotos(batch)).toBe('occupied')
  status.textContent = '0 photos attached'
  const existing = new File(['test'], 'existing.jpg')
  Object.defineProperty(input, 'files', { value: [existing] })
  expect(await attachPhotos(batch)).toBe('occupied')
  expect(input.files?.[0]).toBe(existing)
  expect(events).toEqual([])
})

it('validates the entire batch and current capacity before dispatching even a single event', async () => {
  const { input, counter, events } = photoInput()
  expect(await attachPhotos([])).toBe('unavailable')
  expect(await attachPhotos(Array(11).fill(batch[0]))).toBe('unavailable')
  expect(await attachPhotos([batch[0], 'YWJj'])).toBe('unavailable')
  counter.textContent = 'Photos · 0 / 1'
  expect(await attachPhotos(batch)).toBe('capacity')
  expect(input.files).toHaveLength(0)
  expect(events).toEqual([])
})

it('handles a single file, a full set and a status-only acknowledgement', async () => {
  const { input, status, events } = photoInput()
  input.onchange = () => { status.textContent = input.files!.length + ' photos attached' }
  expect(await attachPhotos([batch[0]])).toBe('confirmed')
  expect(input.files?.[0].name).toBe('01-cover.jpg')
  expect(await attachPhotos([batch[0]])).toBe('occupied')
  expect(events).toEqual(['input', 'change'])
  const full = photoInput()
  full.input.onchange = () => { full.counter.textContent = 'Photos · 10 / 10' }
  expect(await attachPhotos(Array(10).fill(batch[0]))).toBe('confirmed')
  expect(full.input.files?.[9].name).toBe('10.jpg')
})

it('reports an unverified partial batch once when the page never acknowledges all files', async () => {
  vi.useFakeTimers()
  const { input, status, events } = photoInput()
  input.onchange = () => { status.textContent = '1 photo attached' }
  const result = attachPhotos(batch)
  await vi.advanceTimersByTimeAsync(2100)
  expect(await result).toBe('unverified')
  expect(events).toEqual(['input', 'change'])
})

it('handles inaccessible tabs, missing controls and uncertain results without disclosing unrelated data', async () => {
  const executeScript = vi.fn()
  const query = vi.fn(async () => [{ id: 4, url: createItem }])
  vi.stubGlobal('chrome', { tabs: { query }, scripting: { executeScript } })
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:local' })
  const photos = [makePhoto(batch[0], 0)]
  const transfer = () => transferPhotos(4, photos, () => true, true)
  expect((await transferPhotos(4, photos, () => true, false)).attempted).toBe(false)
  expect(query).not.toHaveBeenCalled()
  expect((await transferPhotos(4, photos, () => false, true)).attempted).toBe(false)
  expect(executeScript).not.toHaveBeenCalled()
  for (const [result, expected] of [
    ['occupied', 'already has photos'], ['capacity', 'photo limit'], ['unavailable', 'Download all photos'],
  ]) {
    executeScript.mockResolvedValueOnce([{ result }])
    expect(await transfer()).toEqual({ attempted: false, message: expect.stringContaining(expected) })
  }
  executeScript.mockResolvedValueOnce([]).mockResolvedValueOnce([{ result: 'confirmed' }])
  expect(await transfer()).toEqual({ attempted: true, message: expect.stringContaining('unconfirmed') })
  expect(await transfer()).toEqual({ attempted: true, message: expect.stringContaining('1 photo.') })
  expect(executeScript).toHaveBeenCalledTimes(5)
})
