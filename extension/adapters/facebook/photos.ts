/** An in-memory copy of a reviewed JPEG. Never drag a server address or a credential. */
export type Photo = { file: File; url: string; jpeg: string }

export function makePhoto(jpeg: string, index: number): Photo {
  // Match the API's normalized preview limit and avoid allocating an array of individual characters.
  if (jpeg.length > 6_666_668) throw new Error('Invalid photo')
  const binary = atob(jpeg)
  if (binary.length > 5_000_000 || !binary.startsWith('\xff\xd8\xff')) throw new Error('Invalid photo')
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  const name = index === 0 ? '01-cover.jpg' : String(index + 1).padStart(2, '0') + '.jpg'
  const file = new File([bytes], name, { type: 'image/jpeg' })
  return { file, url: URL.createObjectURL(file), jpeg }
}

/** Edge makes the drag store writable only during the synchronous dragstart callback. */
export function addPhotos(transfer: DataTransfer, photos: Photo[]) {
  transfer.items.clear()
  transfer.effectAllowed = 'copy'
  for (const { file } of photos) {
    if (!transfer.items.add(file)) return false
  }
  return transfer.files.length === photos.length
}

// Inspect only this extension's own download IDs. A successful start doesn't mean a file is on disk.
async function save(photo: Photo, folder: string, active: () => boolean) {
  const id = await chrome.downloads.download({
    filename: folder + '/' + photo.file.name, url: photo.url, saveAs: false, conflictAction: 'uniquify',
  })
  for (let attempt = 0; attempt < 100 && active(); attempt++) {
    const [entry] = await chrome.downloads.search({ id })
    if (entry?.state === 'complete') return id
    if (entry?.state !== 'in_progress') break
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error('Download incomplete')
}

/** Start each batch in a fresh directory so a retry cannot mix revisions or partial downloads. */
export async function downloadBatch(
  folder: string, photos: Photo[], active: () => boolean, recheck: () => Promise<void>,
) {
  let allowed = false
  try {
    // Must be requested from the seller gesture, before any network round trip.
    allowed = await chrome.permissions.request({ permissions: ['downloads'] })
  } catch {
    // Optional permission may be unavailable under browser policy.
  }
  if (!allowed) return 'Allow downloads in Edge to save a folder, or click individual photos.'
  let completed = 0
  let first = 0
  for (const photo of photos) {
    if (!active()) return ''
    await recheck()
    if (!active()) return ''
    try {
      const id = await save(photo, folder, active)
      if (!completed) first = id
      completed++
    } catch {
      return 'Only ' + completed + ' of ' + photos.length + ' photos confirmed. Check Edge downloads before retrying.'
    }
  }
  if (!active()) return ''
  try {
    chrome.downloads.show(first)
  } catch {
    // Opening File Explorer can be blocked independently of saving the files.
  }
  return 'Saved to Downloads/' + folder + '. Select the JPEGs and drop them onto Add photos.'
}
