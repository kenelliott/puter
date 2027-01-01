import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { addPhotos, downloadBatch, makePhoto, type Photo } from '../adapters/facebook/photos'
import { freshDrag } from '../adapters/facebook/manual'

const photos: Photo[] = []
const request = vi.fn()
const download = vi.fn()
const search = vi.fn()
const show = vi.fn()
const check = vi.fn(async () => {})
const save = (active = () => true) => downloadBatch('Puter/listing-r3', photos, active, check)

beforeEach(() => {
  request.mockResolvedValue(true)
  download.mockResolvedValueOnce(21).mockResolvedValueOnce(22)
  search.mockResolvedValue([{ state: 'complete' }])
  vi.stubGlobal('chrome', { permissions: { request }, downloads: { download, search, show } })
  vi.stubGlobal('URL', { createObjectURL: (file: File) => 'blob:' + file.name })
  photos.push(makePhoto('/9j/2Q==', 0), makePhoto('/9j/2Q==', 1))
})
afterEach(() => {
  photos.length = 0
  vi.useRealTimers()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it('constructs only JPEG files with neutral drag names, including the tenth photo', () => {
  expect(photos[0].file).toMatchObject({ name: '01-cover.jpg', type: 'image/jpeg', size: 4 })
  expect(makePhoto('/9j/2Q==', 9).file.name).toBe('10.jpg')
  for (const invalid of ['YWJj', '/w==', '/9g=', 'A'.repeat(6_666_669)]) expect(() => makePhoto(invalid, 0)).toThrow('Invalid photo')
  const items = { clear: vi.fn(), add: vi.fn(() => ({})) }
  expect(addPhotos({ items, files: [] } as unknown as DataTransfer, photos)).toBe(false)
  expect(items.clear).toHaveBeenCalledOnce()
  expect(items.add.mock.calls).toEqual(photos.map(p => [p.file]))
  expect(freshDrag(performance.now() - 5100)).toBe(false)
})

it('waits for each completed JPEG in a single folder before opening File Explorer', async () => {
  vi.useFakeTimers()
  search.mockResolvedValueOnce([{ state: 'in_progress' }])
  const result = save()
  await vi.advanceTimersByTimeAsync(1)
  expect(show).not.toHaveBeenCalled()
  expect(download).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(200)
  expect(await result).toContain('Downloads/Puter/listing-r3')
  expect(request).toHaveBeenCalledWith({ permissions: ['downloads'] })
  expect(check).toHaveBeenCalledTimes(2)
  expect(search.mock.calls).toEqual([[{ id: 21 }], [{ id: 21 }], [{ id: 22 }]])
  expect(download.mock.calls).toEqual(photos.map(p => [{
    filename: 'Puter/listing-r3/' + p.file.name, url: p.url, saveAs: false, conflictAction: 'uniquify',
  }]))
  expect(show).toHaveBeenCalledWith(21)
})

it('falls back when permission is declined or unavailable', async () => {
  request.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error())
  expect(await save()).toMatch(/individual/)
  expect(await save()).toMatch(/individual/)
  expect(download).not.toHaveBeenCalled()
  expect(check).not.toHaveBeenCalled()
})

it('reports partial and interrupted batches without opening a misleading folder', async () => {
  search.mockResolvedValueOnce([{ state: 'complete' }]).mockResolvedValueOnce([{ state: 'interrupted' }])
  expect(await save()).toMatch(/1 of 2/)
  search.mockResolvedValueOnce([])
  expect(await save()).toMatch(/0 of 2/)
  expect(show).not.toHaveBeenCalled()
})

it('keeps the folder path available if Edge cannot open the completed download', async () => {
  show.mockImplementationOnce(() => { throw new Error('unavailable') })
  expect(await save()).toContain('Downloads/Puter/listing-r3')
  expect(download).toHaveBeenCalledTimes(2)
})

it('stops when the tab changes or a version check fails even midway through', async () => {
  expect(await save(() => false)).toBe('')
  let active = true
  check.mockImplementationOnce(async () => { active = false })
  expect(await save(() => active)).toBe('')
  expect(download).not.toHaveBeenCalled()
  check.mockResolvedValueOnce(undefined).mockRejectedValueOnce(409)
  await expect(save()).rejects.toBe(409)
  expect(download).toHaveBeenCalledOnce()
  expect(show).not.toHaveBeenCalled()
})
