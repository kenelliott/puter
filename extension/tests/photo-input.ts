import { vi } from 'vitest'
import { createItem } from '../adapters/facebook/manual'
import itemForSale from './fixtures/item-for-sale.html?raw'

/** jsdom lacks a DataTransfer constructor. Simulate only its file list and the browser's files setter. */
export function photoInput() {
  vi.stubGlobal('location', new URL(createItem))
  vi.stubGlobal('DataTransfer', class {
    files: File[] = []
    items = { add: (file: File) => this.files.push(file) }
  })
  document.body.innerHTML = itemForSale
  const input = document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!
  const video = document.querySelector<HTMLInputElement>('input[accept="video/*"]')!
  const box = input.closest('label')!.parentElement!
  const counter = box.querySelector('span')!
  const status = box.querySelector('[role="status"]')!
  const change = vi.fn()
  const events: string[] = []
  Object.defineProperty(input, 'files', { value: [], writable: true })
  input.addEventListener('change', change)
  for (const type of ['input', 'change', 'click', 'submit']) {
    document.querySelector('[role="main"]')!.addEventListener(type, e => events.push(e.type))
  }
  return { input, video, counter, status, change, events }
}
