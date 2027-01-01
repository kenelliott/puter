import type { z } from 'zod'
import type { handoff, Selection } from '../../../shared/edge'
import { createItem, price } from './manual'

/** Marketplace category labels vary. Suggest a search term and leave the final choice to the seller. */
export function categoryHint(category: string) {
  switch (category.trim().toLowerCase()) {
    case 'mixer':
    case 'stand mixer':
    case 'kitchen mixer':
    case 'food processor':
    case 'blender': return 'Small kitchen appliances'
    case 'laptop': return 'Laptops'
    case 'digital camera': return 'Cameras'
    default: return category
  }
}

/** Keep the selected inventory identifier separate from the public title and description. */
export function listingFields(post: z.infer<typeof handoff>, sku: Selection['sku']) {
  return {
    Title: post.title, Price: price(post.askingCents), Category: categoryHint(post.category),
    Condition: post.condition, Description: post.description, SKU: sku,
  }
}

type Values = Omit<ReturnType<typeof listingFields>, 'Category'>

/** Edge serializes just this function into the top frame's isolated world.
 * Keep helpers local. Only approved fields go in and verified field names come back. */
export async function fillEmptyFields(values: Values) {
  const onListing = () => window === window.top && !document.hidden && location.origin === 'https://www.facebook.com' &&
    /^\/marketplace\/create\/item\/?$/.test(location.pathname)
  if (!onListing()) return []
  const root = document.querySelector('[role="main"]') ?? document
  const forms = root.querySelectorAll('form,[role="form"]')
  if (forms.length !== 1) return []
  const form = forms[0]
  const normalize = (text: string) => text.trim().toLowerCase().replace(/[–—-]/g, ' ').replace(/\s+/g, ' ')
  const available = (el: HTMLElement) => el.getClientRects().length > 0 &&
    !el.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],[readonly],:disabled')
  const settle = () => new Promise(resolve => setTimeout(resolve, 25))

  // The listing labels wrap both the field caption and its control. Ignore matching preview text.
  function control(name: keyof Values) {
    const matches = Array.from(form.querySelectorAll<HTMLElement>('input,textarea,select,[role="combobox"]'))
      .filter(el => {
        if (!available(el)) return false
        const labelId = el.getAttribute('aria-labelledby')
        const caption = el.getAttribute('aria-label') || (labelId && document.getElementById(labelId)?.textContent) ||
          el.closest('label')?.querySelector('span')?.textContent || el.getAttribute('placeholder') || ''
        const label = normalize(caption)
        return label === normalize(name) || (name === 'SKU' && label === 'sku (optional)')
      })
    return matches.length === 1 ? matches[0] : undefined
  }

  // Marketplace may mount the seller-only SKU input only after More details opens.
  async function revealSku() {
    const toggles = Array.from(form.querySelectorAll<HTMLElement>('div[role="button"][aria-expanded="false"]'))
      .filter(toggle => available(toggle) && Array.from(toggle.querySelectorAll('span'))
        .some(span => normalize(span.textContent) === 'more details'))
    if (toggles.length !== 1 || !onListing() || !form.isConnected) return
    toggles[0].click()
    for (let attempt = 0; attempt < 20; attempt++) {
      await settle()
      if (!onListing() || !form.isConnected) return
      const field = control('SKU')
      if (field) return field
    }
  }

  const attempted: (keyof Values)[] = []
  for (const name of ['Title', 'Price', 'Description', 'SKU'] as const) {
    let field = control(name)
    if (name === 'SKU') {
      field ??= await revealSku()
      if (!(field instanceof HTMLInputElement) || field.type !== 'text') continue
    }
    if (!(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement)) continue
    if (field instanceof HTMLInputElement && !['text', 'number', 'tel'].includes(field.type)) continue
    const value = values[name]
    if (field.value || !value || (field.maxLength >= 0 && field.maxLength < value.length)) continue
    if (field instanceof HTMLInputElement && (name === 'Description' || /[\r\n]/.test(value))) continue
    if (!onListing() || !field.isConnected) return []
    // Bypass the instance value tracker used by controlled inputs so the input event reaches React.
    const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new Event('change', { bubbles: true }))
    attempted.push(name)
  }

  const grade = normalize(values.Condition)
  const selection = (el: HTMLElement) => normalize(el.textContent).replace(/^condition\s*/, '')
  async function chooseCondition() {
    const select = control('Condition')
    if (!select || !['new', 'used like new', 'used good', 'used fair'].includes(grade)) return
    if (select instanceof HTMLSelectElement && !select.value) {
      const options = Array.from(select.options).filter(o => !o.matches(':disabled') && normalize(o.text) === grade)
      if (options.length !== 1) return
      select.value = options[0].value
      select.dispatchEvent(new Event('change', { bubbles: true }))
      attempted.push('Condition')
      return
    }
    if (!select.matches('div[role="combobox"],label[role="combobox"]:not([for])') || selection(select) ||
        select.getAttribute('aria-expanded') === 'true' || select.querySelector('input,button,select,textarea')) return
    // A closed Marketplace label has no listbox ID. Accept an explicitly linked menu or a
    // single new listbox while this exact label is expanded. Never search the whole page for a grade.
    const lists = () => Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"]')).filter(available)
    const previous = new Set(lists())
    select.click()
    for (let attempt = 0; attempt < 16; attempt++) {
      await settle()
      if (!onListing() || !select.isConnected || !available(select) || selection(select)) return
      const id = select.getAttribute('aria-controls')
      const candidates = lists().filter(list => id ? list.id === id :
        select.getAttribute('aria-expanded') === 'true' && !previous.has(list))
      if (candidates.length > 1) return
      const options = candidates[0]?.querySelectorAll<HTMLElement>('div[role="option"]')
      if (!options?.length) continue
      const matches = Array.from(options).filter(o => available(o) && normalize(o.textContent) === grade)
      if (matches.length !== 1) return
      matches[0].click()
      attempted.push('Condition')
      return
    }
  }

  if (!onListing() || !form.isConnected) return []
  await chooseCondition()
  // Re-resolve after controlled inputs rerender. A rejected change must not count as a transfer.
  if (!attempted.length) return []
  await settle()
  if (!onListing() || !form.isConnected) return []
  return attempted.filter(name => {
    const field = control(name)
    if (!field) return false
    if (name === 'Condition') {
      return field instanceof HTMLSelectElement ? normalize(field.selectedOptions[0]?.text ?? '') === grade :
        selection(field) === grade
    }
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return false
    if (name !== 'Price') return field.value === values[name]
    const amount = field.value.trim().replace(/^\$/, '').replaceAll(',', '')
    return /^\d+(\.\d{1,2})?$/.test(amount) && Number(amount) === Number(values.Price)
  })
}

/** Request optional access synchronously from the seller click, before checking the revision again. */
export async function requestFormAccess(authorized: boolean) {
  if (!authorized) return false
  try {
    return await chrome.permissions.request({ permissions: ['scripting'], origins: ['https://www.facebook.com/*'] })
  } catch {
    return false
  }
}

/** Both seller actions must still target the current Item for sale tab after the permission prompt. */
export async function checkListingTab(tab: number, active: () => boolean, authorized: boolean) {
  if (!authorized) return 'Page access disabled.'
  const [current] = await chrome.tabs.query({ active: true, currentWindow: true })
  if (!active() || current?.id !== tab || current.url?.split(/[?#]/)[0].replace(/\/$/, '') !== createItem) {
    return 'Open Item for sale in this tab and check the listing.'
  }
}

/** Run once in the selected tab, after seller confirmation, browser consent and a fresh approval check. */
export async function fillTab(
  tab: number, post: z.infer<typeof handoff>, sku: Selection['sku'], active: () => boolean, authorized: boolean,
) {
  const blocked = await checkListingTab(tab, active, authorized)
  if (blocked) return blocked
  const { Title, Price, Description, Condition, SKU } = listingFields(post, sku)
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId: tab }, func: fillEmptyFields, args: [{ Title, Price, Description, Condition, SKU }],
  })
  const names: (keyof Values)[] = ['Title', 'Price', 'Description', 'Condition', 'SKU']
  const filled = names.filter(name => frame?.result?.includes(name))
  if (!filled.length) return 'No empty fields matched. Review the listing manually.'
  const remaining = names.filter(name => !filled.includes(name))
  return 'Review ' + filled.join(', ') + '.' +
    (remaining.length ? ' Check ' + remaining.join(', ') + ' manually.' : '')
}
