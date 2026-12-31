import { z } from 'zod'
import { compareMixer } from '../src/evaluation.ts'
import { visionSettings, type Transport } from '../src/openai.ts'

// Expected positions are independent of the evaluator's plan. Check both serialized requests.
const views = [[1, 2, 3, 4], [2], [1, 2, 4], [4, 3, 2, 1]]
const payload = z.object({
  input: z.tuple([z.object({
    content: z.tuple([z.object({ type: z.literal('input_text') })]).rest(z.object({
      type: z.literal('input_image'), detail: z.literal('high'), image_url: z.string(),
    })),
  })]),
})

/** Handwritten answers for the mixer rubric only. No image recognition or inventory access. */
function scriptedAnswer(order: number[]) {
  const front = order.indexOf(2) + 1
  const markings = order.indexOf(3) + 1
  const evidence = [{ photo: front, detail: 'KitchenAid branding and marks on housing.' }]
  if (markings) evidence.push({ photo: markings, detail: '5 QT and 325 W on the side band.' })
  return {
    brand: 'KitchenAid', category: 'Stand mixer', model: '', multiple: false, confidence: 'low',
    question: 'What model number is on the product label?', evidence,
    observation: 'Metallic finish.', accessories: 'Handled bowl pictured.',
    draft: {
      title: 'KitchenAid Stand Mixer',
      description: 'Metal bowl pictured.' + (markings ? ' Marked 5 QT and 325 W.' : ''),
      condition: '', defects: 'Surface marks on housing.', agentDescription: 'Confirm testing and accessories.',
    },
  }
}

/** Use only an in-memory transport. Return positions and checks, excluding synthetic usage and copy. */
export async function replayMixer(copies: Buffer[]) {
  const urls = copies.map((copy) => 'data:image/jpeg;base64,' + copy.toString('base64'))
  let index = 0
  const send: Transport = async (url, init) => {
    const counting = index % 2 === 0
    const expected = views[Math.floor(index / 2)]
    const body = payload.parse(JSON.parse(String(init.body)))
    const [, ...images] = body.input[0].content
    if (url.endsWith('/input_tokens') !== counting || images.length !== expected.length ||
        !images.every((image, i) => image.image_url === urls[expected[i] - 1])) {
      throw new Error('Unexpected image sequence')
    }
    index++
    if (counting) return Response.json({ input_tokens: 10000 })
    const text = JSON.stringify(scriptedAnswer(expected))
    return Response.json({
      status: 'completed', usage: { input_tokens: 10000, output_tokens: 500 },
      output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
    })
  }
  const settings = visionSettings.parse({ model: 'gpt-4.1-mini-2025-04-14', limitCents: 5 })
  const result = await compareMixer(copies, true, { settings, send })
  if (result.status !== 'no-flags' || index !== views.length * 2) throw new Error('Offline comparison failed')
  return result.reports.map(({ name, order, evidencePhotos, publicCapacity, publicPower }) =>
    ({ name, order, evidencePhotos, publicCapacity, publicPower }))
}
