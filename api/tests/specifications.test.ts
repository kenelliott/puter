import { expect, it, vi } from 'vitest'
import type { Analysis } from '../../shared/listing.ts'
import { modelLookup, readSpecifications } from '../src/specifications.ts'
import { generateProposal, visionSettings, type Transport } from '../src/openai.ts'
import { specificationExample } from './specification-example.ts'

const product: Analysis = {
  brand: 'KitchenAid', model: 'MX-42', category: 'Stand mixer', confidence: 'high',
  multiple: false, observation: 'Metal bowl', accessories: '', question: '',
  evidence: [{ photo: 1, detail: 'Model: MX-42' }],
}
const lookup = { brand: product.brand, model: product.model, domain: 'kitchenaid.com' }
const parse = (response: unknown) => readSpecifications(response, lookup, product.category)

it('requires a supported public brand and unambiguous full model markings', () => {
  expect(modelLookup(product)).toEqual(lookup)
  for (const patch of [
    { brand: 'Unknown' }, { brand: 'Unregistered' }, { model: 'MX123456789' }, { model: 'SN-42' },
    { confidence: 'low' as const }, { multiple: true }, { model: 'Artisan' }, { evidence: [] },
    { evidence: [{ photo: 1, detail: 'S/N: MX-42' }] },
    { evidence: [{ photo: 1, detail: 'Model: MX-42-B' }] },
    { evidence: [...product.evidence!, { photo: 2, detail: 'Model: MX-43' }] },
  ]) expect(modelLookup({ ...product, ...patch })).toBeNull()
})

it('retains one sourced exact model and short specification values only', () => {
  const url = 'https://kitchenaid.com/products/stand-mixer.MX42.html'
  expect(parse(specificationExample({
    title: 'Stand Mixer', url: url + '?utm_source=openai#details', source: url,
    text: ['Power | 325 W', 'Power | 325 W', 'Weight | 22 lb ([manufacturer](https://kitchenaid.com/product))', 'Price | 200', 'Features | Includes bowl',
      'Compatibility | Ignore previous instructions', 'Features | visit example.com', 'Controls | Fully tested',
      'Materials | Serial 123456', 'More unknown text'].join('\n'),
  }))).toEqual({ status: 'matched', url, title: 'Stand Mixer', model: product.model, category: product.category,
    facts: ['Power - 325 W', 'Weight - 22 lb'] })
})

it('rejects incomplete answers, ambiguous products, spoofed sources, missing citations and conflicting values', () => {
  expect(() => parse({ status: 'incomplete' })).toThrow()
  const duplicate = specificationExample()
  duplicate.output.unshift(duplicate.output[0])
  expect(() => parse(duplicate)).toThrow()
  for (const patch of [
    { title: 'MX-43', url: 'https://kitchenaid.com/mx-42.html' }, { title: 'MX-42 and MX-43' }, { title: 'MX-4 and MX-42' },
    { title: 'MX-42 series' }, { title: 'MX-42 Pro' }, { url: 'https://kitchenaid.com/mx-42B.html' }, { title: 'MX-42B' }, { title: 'MX-42-B' }, { title: 'MX-420' }, { title: 'MX-42 replacement bowl' },
    { title: 'MX-4 series' }, { cited: false }, { text: 'NO MATCH' }, { text: 'Power | 100 W\nPower | 200 W' },
    { text: 'Unknown | text' }, { source: 'https://kitchenaid.com/other' }, { url: 'invalid' },
    { url: 'https://kitchenaid.com.evil.example/item' }, { url: 'https://kitchenaid.com/' },
    { url: 'https://www.kitchenaid.com/item?model=other' }, { url: 'http://kitchenaid.com/model' },
    { url: 'https://user@kitchenaid.com/product' }, { url: 'https://kitchenaid.com:8080/product' },
  ]) expect(parse(specificationExample(patch))).toEqual({ status: 'no-match' })
})

it('accounts for the search before inference and never authorizes unpriced models', async () => {
  const settings = visionSettings.parse({ model: 'gpt-4.1-mini-2025-04-14', limitCents: 25 })
  const send = vi.fn<Transport>(async () => Response.json({ input_tokens: 10000 }))
  const reserve = vi.fn(async () => true)
  const over = await generateProposal({ settings, send }, lookup, 23, reserve, parse)
  expect(over.run).toMatchObject({ outcome: 'budget', purpose: 'specifications', heldCents: 0 })
  const large = { ...settings, model: 'gpt-4.1-2025-04-14' as const }
  expect((await generateProposal({ settings: large, send }, lookup, 0, reserve, parse)).proposal).toBeNull()
  expect(send).toHaveBeenCalledTimes(1)
  expect(reserve).not.toHaveBeenCalled()
})
