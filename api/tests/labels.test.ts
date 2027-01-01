import sharp from 'sharp'
import { expect, it } from 'vitest'
import type { Analysis, PhotoLabel } from '../../shared/listing.ts'
import { applyLabel, labelRequest, labelViews, locateLabel } from '../src/labels.ts'
import { readAnalysis } from '../src/vision.ts'

const label: PhotoLabel = { photo: 2, rotation: '180', left: 0, top: 0, right: 1000, bottom: 1000 }
const item: Analysis = {
  model: '', brand: 'KitchenAid', category: 'Mixer', confidence: 'low', multiple: false, observation: 'Silver',
  accessories: '', evidence: [{ photo: 2, detail: 'Inverted product label.' }],
  question: 'What exact model is marked on the item? Is the bowl included?',
}
function answer(value: object) {
  return { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }] }
}
const exact = { model: 'MX-42', marking: 'Model', status: 'exact' }

it('chooses only the uncertain label photo and refuses an out-of-range location', () => {
  expect(locateLabel({ ...item, label })).toEqual(label)
  expect(locateLabel(item)).toEqual({ ...label, rotation: 'unknown' })
  expect(locateLabel({ ...item, label }, 1)).toMatchObject({ photo: 1, rotation: 'unknown' })
  expect(locateLabel({ ...item, multiple: true })).toBeUndefined()
  expect(locateLabel({ ...item, model: 'MX-42' })).toBeUndefined()
  expect(locateLabel({ ...item, evidence: [] })).toBeUndefined()
  const draft = { title: 'Mixer', description: '', condition: '', defects: '', agentDescription: '' }
  expect(() => readAnalysis(answer({ ...item, label, draft }), 1)).toThrow('Unknown label photo')
  expect(readAnalysis(answer({ ...item, label, draft }), 2).label).toEqual(label)
})

it('rotates real JPEG pixels, crops before rotating, and keeps the separate request tool free', async () => {
  const preview = await sharp({ create: { width: 120, height: 60, channels: 3, background: 'white' } })
    .composite([{ input: { create: { width: 60, height: 60, channels: 3, background: 'black' } }, left: 0, top: 0 }])
    .jpeg().toBuffer()
  const [upright] = await labelViews(preview, label)
  const sample = await sharp(upright).resize(2, 1).greyscale().raw().toBuffer()
  expect(sample[0]).toBeGreaterThan(190)
  expect(sample[1]).toBeLessThan(65)
  const [cropped] = await labelViews(preview, { ...label, right: 250, rotation: '90' })
  const metadata = await sharp(cropped).metadata()
  expect(metadata.width).toBeGreaterThan(metadata.height)
  const request = await labelRequest(preview, { ...label, rotation: 'unknown', right: 0 })
  expect(request.input[0].content).toHaveLength(5)
  expect(request.text.format.name).toBe('product_label')
  expect(request).not.toHaveProperty('tools')
  expect(JSON.stringify(request)).not.toContain('KitchenAid')
})

it('keeps other questions and rejects conflicts, private text and incomplete label answers', () => {
  const result = applyLabel(answer(exact), item, label)
  expect(result).toMatchObject({ model: 'MX-42', confidence: 'high', identification: 'recovered',
    question: 'Is the bowl included?' })
  expect(result.evidence?.at(-1)).toEqual({ photo: 2, detail: 'Model: MX-42' })
  expect(applyLabel(answer(exact), { ...item, evidence: [{ photo: 1, detail: 'Model: MX-43' }] }, label))
    .toMatchObject({ model: '', identification: 'conflict' })
  for (const patch of [{ status: 'private' }, { status: 'unreadable' }, { marking: 'none' }, { model: 'SN12345' }]) {
    expect(applyLabel(answer({ ...exact, ...patch }), item, label).model).toBe('')
  }
  expect(() => applyLabel(answer({ ...exact, extra: 'untrusted' }), item, label)).toThrow()
  expect(applyLabel(answer(exact), { ...item, evidence: [{ photo: 1, detail: 'Model MX-42-B' }] }, label))
    .toMatchObject({ model: '', identification: 'conflict' })
  expect(item.model).toBe('')
})
