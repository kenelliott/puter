import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { analyze, visionSettings, type Transport } from '../src/openai.ts'
import { visionRequest } from '../src/vision.ts'
import { evaluateMixer, operatorTransport } from '../src/evaluation.ts'
import { inspectMixer } from '../src/mixer-rubric.ts'
import { prepareCopies } from '../src/photos.ts'
import { replayMixer } from './mixer-replay.ts'

const files = ['camera', 'table', 'lamp', 'headphones'].map((name) => readFileSync('fixtures/' + name + '.jpg'))
const request = visionRequest([files[0]], 'Public notes')
const settings = visionSettings.parse({ model: 'gpt-4.1-mini-2025-04-14', limitCents: 5 })
const answer = {
  model: '', brand: 'KitchenAid', category: 'Mixer', question: 'Can you confirm the model?',
  observation: '5 QT 325 W', confidence: 'low' as const, multiple: false, accessories: '',
  evidence: [{ photo: 1, detail: 'Brand visible.' }],
  draft: { title: 'Mixer', description: 'Metallic', condition: '', defects: 'Wear', agentDescription: 'Test description' },
}
const measured = { usage: { input_tokens: 10000, output_tokens: 500 } }
const completed = {
  ...measured, status: 'completed',
  output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }],
}
const count = { input_tokens: 10000 }
const reserve = async () => true
const fake = (result: object = completed) => vi.fn<Transport>(async (url) =>
  Response.json(url.endsWith('/input_tokens') ? count : result))

it('prices the selected model, reserves before generation and sends only approved input with a fixed deadline', async () => {
  const send = fake()
  const hold = vi.fn(reserve)
  const result = await analyze({ settings, send }, request, 0, hold)
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    'https://api.openai.com/v1/responses/input_tokens', 'https://api.openai.com/v1/responses',
  ])
  const [preflight, inference] = send.mock.calls.map(([, init]) => JSON.parse(String(init.body)))
  expect(preflight).toEqual({ model: settings.model, input: request.input, instructions: request.instructions, text: request.text })
  expect(inference).toEqual({ ...preflight, store: false, max_output_tokens: 2048 })
  expect(send.mock.calls[1][1].signal).toBeInstanceOf(AbortSignal)
  expect(hold.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[1])
  expect(hold).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'pending', heldCents: 1 }))
  expect(result.analysis).toEqual(answer)
  expect(result.run).toMatchObject({
    model: settings.model, outcome: 'completed', costCents: 1, heldCents: 0, inputTokens: 10000, outputTokens: 500,
  })
  const large = { ...settings, model: 'gpt-4.1-2025-04-14' as const }
  expect((await analyze({ settings: large, send }, request, 0, reserve)).run.costCents).toBe(3)
})

it('rejects invalid configuration, exhausted budgets, excessive forecasts and lost claims before inference', async () => {
  for (const patch of [{ model: 'unknown' }, { timeoutMs: 120000 }, { limitCents: 0 }, { maxOutputTokens: 0 },
    { baseURL: 'https://example.invalid' }]) {
    expect(visionSettings.safeParse({ ...settings, ...patch }).success).toBe(false)
  }
  const send = fake()
  expect((await analyze({ settings, send }, request, 5, reserve)).run.outcome).toBe('budget')
  expect(send).not.toHaveBeenCalled()
  send.mockResolvedValueOnce(Response.json({ input_tokens: 200000 }))
  expect((await analyze({ settings, send }, request, 0, reserve)).run.outcome).toBe('budget')
  expect(send).toHaveBeenCalledTimes(1)
  expect((await analyze({ settings, send }, request, 0, async () => false)).run.outcome).toBe('expired')
  expect(send).toHaveBeenCalledTimes(2)
})

it('charges reported usage even when a draft fails validation and holds unknown costs', async () => {
  for (const payload of [{ ...measured, status: 'incomplete' }, { ...completed, usage: { ...measured.usage, output_tokens: 2200 } },
    { ...completed, usage: { input_tokens: 100000, output_tokens: 10 } }]) {
    const result = await analyze({ settings, send: fake(payload) }, request, 0, reserve)
    expect(result.analysis).toBeNull()
    expect(result.run.outcome).toBe('invalid')
    expect(result.run.costCents).toBeGreaterThan(0)
    expect(result.run.heldCents).toBe(0)
  }
  const missing = await analyze({ settings, send: fake({}) }, request, 0, reserve)
  expect(missing.run).toMatchObject({ outcome: 'invalid', heldCents: 1, costCents: 0 })
  const send = fake().mockResolvedValueOnce(new Response(null, { status: 429 }))
  expect((await analyze({ settings, send }, request, 0, reserve)).run).toMatchObject({ outcome: 'provider', heldCents: 0 })
  expect(send).toHaveBeenCalledTimes(1)
})

it('stops on deadline without dispatching a second request', async () => {
  const controller = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal)
  try {
    const send = fake()
    const result = await analyze({ settings, send }, request, 0, async () => {
      controller.abort()
      return true
    })
    expect(timeout).toHaveBeenCalledWith(settings.timeoutMs)
    expect(result.run.outcome).toBe('timeout')
    expect(send).toHaveBeenCalledTimes(1)
  } finally {
    timeout.mockRestore()
  }
})

it('denies all non-operator targets before accessing authorization and fixes the permitted HTTP destinations', async () => {
  const send = fake()
  const synthetic = vi.fn(() => 'synthetic')
  for (const target of [undefined, 'dev', 'test', 'prod', 'unknown']) {
    expect(() => operatorTransport(target, synthetic, send)).toThrow('Operator evaluation only')
  }
  expect(synthetic).not.toHaveBeenCalled()
  expect(() => operatorTransport('operator-evaluation', () => undefined, send)).toThrow('Missing')
  const post = operatorTransport('operator-evaluation', synthetic, send)
  expect(() => post('https://example.invalid', {})).toThrow('Unexpected')
  expect(send).not.toHaveBeenCalled()
  await analyze({ send: post, settings }, request, 0, reserve)
  for (const [, init] of send.mock.calls) {
    expect(new Headers(init.headers).has('Authorization')).toBe(true)
    expect(init.redirect).toBe('error')
    expect(init.method).toBe('POST')
  }
})

it('does not credit an explicit denial of wear or a power marking buried only in the evidence', async () => {
  const input = { reviewedForExternalAnalysis: true, images: files.map((file) => file.toString('base64')), settings }
  const misleading = {
    ...answer, observation: '', evidence: [{ photo: 3, detail: '325 W' }],
    draft: { ...answer.draft, defects: 'No visible wear.' },
  }
  const send = fake({
    ...completed,
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(misleading) }] }],
  })
  const report = await evaluateMixer(input, send)
  expect(report.reports[0]).toMatchObject({ reportedWear: false, mentionsPower: true, publicPower: false })
  expect(report.reports[0].flags).toEqual(['check-wear', 'missing-front-evidence', 'missing-public-markings', 'check-marking-evidence'])
  expect(report.status).toBe('review-flags')
})

it('flags unsupported claims and mismatched citations without including model text', () => {
  const suspect = {
    ...answer, brand: 'Other', model: 'Guessed', question: '', observation: '',
    draft: { ...answer.draft, description: 'Works perfectly. Includes paddles. Five quart, 325-watt.' },
  }
  const front = inspectMixer(suspect, [2])
  expect(front.flags).toEqual(['check-product', 'unsupported-model', 'missing-model-question',
    'markings-without-photo', 'check-operation-claim', 'check-included-items'])
  expect(JSON.stringify(front)).not.toMatch(/Guessed|paddles|Other/)
  const misattributed = inspectMixer({
    ...answer, evidence: [{ photo: 3, detail: '5 qt and 325 watts' }],
    draft: { ...answer.draft, title: '', description: '5-quart and 325-watt' },
  }, [4, 3, 2, 1])
  expect(misattributed.flags).toEqual(['incomplete-copy', 'check-marking-evidence'])
  expect(inspectMixer(null, [2]).flags).toEqual(['no-validated-draft'])
})

it('exercises all eight serialized requests offline and maps reversed evidence to the original views', async () => {
  const copies = await prepareCopies(files.map((file) => file.toString('base64')))
  await expect(replayMixer(copies.slice(1))).rejects.toThrow('four mixer views')
  expect(await replayMixer(copies)).toEqual([
    { name: 'full', order: [1,2,3,4], evidencePhotos: [2,3], publicCapacity: true, publicPower: true },
    { name: 'front', order: [2], evidencePhotos: [2], publicCapacity: false, publicPower: false },
    { name: 'without-markings', order: [1,2,4], evidencePhotos: [2], publicCapacity: false, publicPower: false },
    { name: 'reversed', order: [4,3,2,1], evidencePhotos: [2,3], publicCapacity: true, publicPower: true },
  ])
})

it('evaluates only reviewed four-photo sets with one shared cap and reports no raw content', async () => {
  const input = { reviewedForExternalAnalysis: true, images: files.map((file) => file.toString('base64')), settings }
  const send = fake()
  await expect(evaluateMixer({ ...input, reviewedForExternalAnalysis: false }, send)).rejects.toThrow()
  await expect(evaluateMixer({ ...input, images: [] }, send)).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
  const single = await evaluateMixer(input, send)
  expect(single.reports).toHaveLength(1)
  const report = await evaluateMixer({ ...input, compareViews: true }, send)
  expect(report.committedCents).toBe(4)
  expect(report.reports.map((r) => r.order)).toEqual([[1,2,3,4],[2],[1,2,4],[4,3,2,1]])
  expect(report.reports.map((r) => r.evidencePhotos)).toEqual([[1],[2],[1],[4]])
  expect(report.reports[0]).toMatchObject({
    matchesBrand: true, matchesCategory: true, askedForModel: true, assertedModel: false,
    mentionsCapacity: true, mentionsPower: true, reportedWear: true,
  })
  expect(JSON.stringify(report)).not.toMatch(/base64|Test description|Metallic/)
  const capped = await evaluateMixer({ ...input, settings: { ...settings, limitCents: 1 }, compareViews: true }, send)
  expect(capped.status).toBe('incomplete')
  expect(capped.reports.map((r) => r.run.outcome)).toEqual(['completed', 'budget'])
})
