import { checkListingTab } from './form'
import type { Photo } from './photos'

type Outcome = 'unavailable' | 'occupied' | 'capacity' | 'unverified' | 'confirmed'

/** Runs by itself in the selected tab's isolated world. Return no page content or files.
 * Assign the whole batch before notifying React, without opening a picker or clicking any page button. */
export async function attachPhotos(jpegs: string[]): Promise<Outcome> {
  const onListing = () => window === window.top && !document.hidden && location.origin === 'https://www.facebook.com' &&
    /^\/marketplace\/create\/item\/?$/.test(location.pathname)
  if (!onListing() || !jpegs.length || jpegs.length > 10) return 'unavailable'
  const forms = document.querySelectorAll('[role="main"] [role="form"]')
  if (forms.length !== 1) return 'unavailable'
  const form = forms[0]
  // The two hidden file controls are siblings. Only the photo control accepts multiple images.
  const candidates = Array.from(form.querySelectorAll<HTMLInputElement>('input[type="file"][multiple]'))
    .filter(el => el.accept.toLowerCase().split(',').some(type => ['image/*', 'image/jpeg'].includes(type.trim())))
  if (candidates.length !== 1) return 'unavailable'
  const input = candidates[0]
  const group = input.closest('label')?.parentElement
  if (!group || input.closest(':disabled,[inert],[aria-disabled="true"]')) return 'unavailable'

  // Facebook can clear input.files immediately after reading it. Check the visible counter and
  // the accessible status too so reopening a draft cannot silently append a second batch.
  function counts() {
    const heading = group?.querySelector(':scope > span')?.textContent ?? ''
    const status = group?.querySelector(':scope > [role="status"]')?.textContent ?? ''
    const counter = /^\s*Photos\s*·?\s*(\d+)\s*\/\s*(\d+)/i.exec(heading)
    const attached = /^\s*(\d+)\s+photos?\s+attached/i.exec(status)
    return { count: Number(counter?.[1]), limit: Number(counter?.[2]), attached: Number(attached?.[1] ?? 0) }
  }
  const initial = counts()
  if (!initial.limit) return 'unavailable'
  if (initial.count || initial.attached || input.files?.length) return 'occupied'
  if (jpegs.length > initial.limit) return 'capacity'

  // executeScript accepts JSON arguments. Recreate neutral JPEG files inside the frame.
  const batch = new DataTransfer()
  for (const [index, jpeg] of jpegs.entries()) {
    const binary = atob(jpeg)
    if (!binary.startsWith('\xff\xd8\xff') || binary.length > 5_000_000) return 'unavailable'
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    const name = index === 0 ? '01-cover.jpg' : String(index + 1).padStart(2, '0') + '.jpg'
    batch.items.add(new File([bytes], name, { type: 'image/jpeg' }))
  }
  if (batch.files.length !== jpegs.length || !onListing() || !input.isConnected) return 'unavailable'
  input.files = batch.files
  if (input.files.length !== jpegs.length) return 'unavailable'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))

  // File assignment alone is not an acknowledgement. Never replay a possibly accepted upload.
  for (let attempt = 0; attempt < 20 && onListing() && group.isConnected; attempt++) {
    const { count, attached } = counts()
    if (count === jpegs.length || attached === jpegs.length) return 'confirmed'
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  return 'unverified'
}

export async function transferPhotos(tab: number, photos: Photo[], active: () => boolean, authorized: boolean) {
  const blocked = await checkListingTab(tab, active, authorized)
  if (blocked) return { message: blocked, attempted: false }
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId: tab }, func: attachPhotos, args: [photos.map(photo => photo.jpeg)],
  })
  switch (frame?.result) {
    case 'occupied':
      return { message: 'The listing already has photos. Check them before adding more.', attempted: false }
    case 'capacity':
      return { message: 'This batch exceeds the listing photo limit. Choose fewer photos in Puter.', attempted: false }
    case 'unavailable':
      return { message: 'Could not find a usable Add photos control. Use Download all photos.', attempted: false }
    case 'confirmed': {
      const count = photos.length + (photos.length === 1 ? ' photo' : ' photos')
      return { message: 'Marketplace shows ' + count + '. Check upload progress, cover and order.', attempted: true }
    }
    default:
      return { message: 'Photo transfer unconfirmed. Check Marketplace before adding any missing photos manually.', attempted: true }
  }
}
