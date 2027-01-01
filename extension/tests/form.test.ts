import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { categoryHint, fillEmptyFields, fillTab, listingFields, requestFormAccess } from '../adapters/facebook/form'
import { createItem } from '../adapters/facebook/manual'
import itemForSale from './fixtures/item-for-sale.html?raw'

const post = { title: 'Mixer', askingCents: 17950, description: 'Bowl included.\n\nScratches.', category: 'Stand mixer',
  condition: 'Used - Good', area: 'Lakeview', count: 2, fulfillment: 'pickup' as const, trial: null }
const values = { Title: post.title, Price: '179.50', Description: post.description, Condition: post.condition, SKU: 'MIX-0123' }
const input = (name: string) => document.querySelector<HTMLInputElement>('[aria-label="' + name + '"]')!

beforeEach(() => {
  vi.stubGlobal('location', new URL(createItem))
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function(this: HTMLElement) {
    return (this.hidden ? [] : [{}]) as unknown as DOMRectList
  })
})
afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps page access off without seller opt-in and gives a category hint without altering the approval', async () => {
  expect(await requestFormAccess(false)).toBe(false)
  expect(await fillTab(1, post, values.SKU, () => true, false)).toMatch(/disabled/)
  expect(listingFields(post, values.SKU)).toEqual({ ...values, Category: 'Small kitchen appliances' })
  expect(categoryHint('laptop')).toBe('Laptops')
  expect(categoryHint('Digital camera')).toBe('Cameras')
  expect(categoryHint('Other')).toBe('Other')
  expect(post.category).toBe('Stand mixer')
})

it('fills the exact optional SKU input without opening unrelated or already expanded sections', async () => {
  document.body.innerHTML = `<form>
    <div role="button" aria-expanded="true"><span>More details</span></div>
    <div role="button" aria-expanded="false"><span>Other options</span></div>
    <input aria-label="SKU (optional)"><input aria-label="Product SKU notes">
  </form>`
  const click = vi.fn()
  document.querySelector('form')!.onclick = click
  expect(await fillEmptyFields(values)).toEqual(['SKU'])
  expect(input('SKU (optional)').value).toBe(values.SKU)
  expect(input('Product SKU notes').value).toBe('')
  expect(await fillEmptyFields({ ...values, SKU: 'OTHER' })).toEqual([])
  expect(input('SKU (optional)').value).toBe(values.SKU)
  expect(click).not.toHaveBeenCalled()
})

it('leaves ambiguous, incompatible or too-short SKU fields alone without truncating the ID', async () => {
  for (const markup of ['<input aria-label="SKU"><input aria-label="SKU">', '<input aria-label="SKU" maxlength="4">',
    '<input type="number" aria-label="SKU">', '<textarea aria-label="SKU"></textarea>']) {
    document.body.innerHTML = '<form>' + markup + '</form>'
    const change = vi.fn()
    document.querySelector('form')!.onchange = change
    expect(await fillEmptyFields(values)).toEqual([])
    expect(input('SKU').value).toBe('')
    expect(change).not.toHaveBeenCalled()
  }
})

it('uses the saved listing structure, preserving unrelated fields and recognizing price formatting', async () => {
  document.body.innerHTML = '<input aria-label="Title" id="outside">' + itemForSale
  const title = document.querySelector<HTMLInputElement>('#title-field')!
  const price = document.querySelector<HTMLInputElement>('#price-field')!
  const description = document.querySelector<HTMLTextAreaElement>('#description-field')!
  const changed: string[] = []
  for (const control of [title, price, description]) {
    control.addEventListener('input', () => {
      changed.push(control.id)
      if (control === price) price.value = '$' + price.value
    })
  }
  const category = vi.fn()
  document.querySelector('label[aria-labelledby="category-label"]')!.addEventListener('click', category)
  expect(await fillEmptyFields(values)).toEqual(['Title', 'Price', 'Description'])
  expect(changed).toEqual(['title-field', 'price-field', 'description-field'])
  expect(title.value).toBe(values.Title)
  expect(price.value).toBe('$179.50')
  expect(description.value).toBe(values.Description)
  expect(document.querySelector<HTMLInputElement>('#outside')!.value).toBe('')
  expect(category).not.toHaveBeenCalled()
  title.value = 'Seller edit'
  expect(await fillEmptyFields(values)).toEqual([])
  expect(title.value).toBe('Seller edit')
  expect(changed).toHaveLength(3)
})

it('matches the saved Condition label to an exact grade in a newly mounted menu', async () => {
  document.body.innerHTML = itemForSale
  const trigger = document.querySelector<HTMLElement>('label[aria-labelledby="condition-label"]')!
  const choose = vi.fn()
  trigger.onclick = () => {
    trigger.setAttribute('aria-expanded', 'true')
    setTimeout(() => {
      const menu = document.createElement('div')
      menu.setAttribute('role', 'listbox')
      menu.innerHTML = '<div role="option">New</div><div role="option"><span>Used – Good</span></div>'
      menu.lastElementChild!.addEventListener('click', () => {
        choose()
        trigger.querySelector('#condition-field span')!.textContent = 'Used – Good'
        trigger.setAttribute('aria-expanded', 'false')
        menu.remove()
      })
      document.body.append(menu)
    }, 0)
  }
  expect(await fillEmptyFields(values)).toEqual(['Title', 'Price', 'Description', 'Condition'])
  expect(choose).toHaveBeenCalledOnce()
  expect(await fillEmptyFields({ ...values, Condition: 'New' })).toEqual([])
  expect(choose).toHaveBeenCalledOnce()
})

it('skips ambiguous listing forms and never reports a rejected or reset field as filled', async () => {
  document.body.innerHTML = itemForSale
  document.querySelector('[role="main"]')!.insertAdjacentHTML('beforeend', '<div role="form"></div>')
  expect(await fillEmptyFields(values)).toEqual([])
  document.body.innerHTML = itemForSale
  const title = document.querySelector<HTMLInputElement>('#title-field')!
  const price = document.querySelector<HTMLInputElement>('#price-field')!
  price.oninput = () => { title.value = '' }
  document.querySelector('textarea')!.readOnly = true
  expect(await fillEmptyFields(values)).toEqual(['Price'])
  expect(title.value).toBe('')
  expect(document.querySelector('textarea')!.value).toBe('')
})

it('fills exact empty fields on a synthetic listing, preserving defects and location without submission', async () => {
  document.body.innerHTML = `<form><label><span>Title</span><input></label>
    <input aria-label="Price" type="number"><textarea placeholder="Description"></textarea>
    <select aria-label="Condition"><option value="">Select</option><option value="good">Used – Good</option></select>
    <input aria-label="Location" value="Local"><button>Publish</button></form>`
  const form = document.querySelector('form')!
  const submit = vi.fn()
  const changed = vi.fn()
  form.onsubmit = submit
  form.onchange = changed
  expect(await fillEmptyFields(values)).toEqual(['Title', 'Price', 'Description', 'Condition'])
  expect(form.querySelector('input')!.value).toBe('Mixer')
  expect(input('Price').value).toBe('179.50')
  expect(form.querySelector('textarea')!.value).toBe(post.description)
  expect(input('Condition').value).toBe('good')
  expect(input('Location').value).toBe('Local')
  expect(await fillEmptyFields(values)).toEqual([])
  expect(changed).toHaveBeenCalledTimes(4)
  expect(submit).not.toHaveBeenCalled()
})

it('does not write ambiguous, hidden, restricted or incompatible controls', async () => {
  document.body.innerHTML = `<form><input aria-label="Title"><input aria-label="Title">
    <input aria-label="Price" type="password"><textarea placeholder="Description" maxlength="3"></textarea>
    <select aria-label="Condition"><option value=""></option><option>New</option></select>
    <input hidden><input readonly><input disabled><input></form>`
  expect(await fillEmptyFields(values)).toEqual([])
  expect(input('Title').value).toBe('')
  document.body.innerHTML = '<form><input aria-label="Title" value="Seller edit"></form>'
  expect(await fillEmptyFields({ ...values, Condition: 'Unknown' })).toEqual([])
  expect(input('Title').value).toBe('Seller edit')
})

it('does not choose from unrelated, competing or hidden condition menus', async () => {
  document.body.innerHTML = itemForSale + '<div role="listbox"><div role="option">Used - Good</div></div>'
  const option = document.querySelector<HTMLElement>('[role="option"]')!
  const choose = vi.fn()
  option.onclick = choose
  const select = document.querySelector<HTMLElement>('label[aria-haspopup="listbox"]')!
  select.onclick = () => {
    select.setAttribute('aria-expanded', 'true')
    for (const id of ['one', 'two']) {
      const list = option.parentElement!.cloneNode(true) as HTMLElement
      list.id = id
      list.firstElementChild!.addEventListener('click', choose)
      document.body.append(list)
    }
  }
  expect(await fillEmptyFields(values)).toEqual(['Title', 'Price', 'Description'])
  select.onclick = null
  select.setAttribute('aria-expanded', 'false')
  select.setAttribute('aria-controls', 'one')
  document.getElementById('one')!.firstElementChild!.setAttribute('aria-disabled', 'true')
  expect(await fillEmptyFields(values)).toEqual([])
  expect(choose).not.toHaveBeenCalled()
})

it('cancels an open condition transfer if the page changes', async () => {
  document.body.innerHTML = itemForSale
  const trigger = document.querySelector<HTMLElement>('label[aria-haspopup="listbox"]')!
  trigger.onclick = () => vi.stubGlobal('location', new URL('https://www.facebook.com/marketplace/'))
  expect(await fillEmptyFields(values)).toEqual([])
})

it('limits custom condition matching to a unique linked option', async () => {
  document.body.innerHTML = `<form><div role="combobox" aria-label="Condition" aria-controls="menu">Condition</div>
    <div role="listbox" id="menu"><div role="option">Used – Good</div><div role="option">Used - Fair</div></div>
    <div role="option">Used – Good</div></form>`
  const select = input('Condition')
  const option = document.querySelector<HTMLElement>('#menu div')!
  option.onclick = () => { select.textContent = option.textContent }
  expect(await fillEmptyFields(values)).toEqual(['Condition'])
  expect(select.textContent).toBe('Used – Good')
  expect(await fillEmptyFields(values)).toEqual([])
  select.textContent = ''
  option.after(option.cloneNode(true))
  expect(await fillEmptyFields(values)).toEqual([])
  select.removeAttribute('aria-controls')
  expect(await fillEmptyFields(values)).toEqual([])
})

it.each(['https://example.invalid/marketplace/create/item', 'https://www.facebook.com/marketplace/'])(
  'does nothing on a different page %s', async url => {
    vi.stubGlobal('location', new URL(url))
    document.body.innerHTML = '<form><input aria-label="Title"></form>'
    expect(await fillEmptyFields(values)).toEqual([])
    expect(input('Title').value).toBe('')
  },
)
