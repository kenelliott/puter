import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { analyze, devProvider, visionSettings, type Transport } from '../src/openai.ts'
import { visionRequest } from '../src/vision.ts'
import { prepareProposal } from '../src/drafting.ts'
import { evaluateMixer, operatorTransport } from './evaluation.ts'
import { inspectMixer } from './mixer-rubric.ts'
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

it('requires a full model citation consistent with the seller question before trusting a variant', () => {
  const exact = {
    ...answer, model: 'MX-42', confidence: 'high' as const, question: 'Has it been tested?',
    evidence: [{ photo: 1, detail: 'Model MX 42 on the housing.' }],
  }
  expect(prepareProposal(exact)).toEqual(exact)
  expect(prepareProposal({ ...exact, model: 'Studio', evidence: [{ photo: 1, detail: 'Model: Studio' }] }).model)
    .toBe('Studio')
  for (const change of [
    { model: 'Studio', evidence: [{ photo: 1, detail: 'Studio marking on the trim.' }] },
    { evidence: [{ photo: 1, detail: 'Model MX-420' }] },
    { evidence: [{ photo: 1, detail: 'Metal housing' }] },
    { question: 'Please confirm the model number.' },
  ]) {
    const result = prepareProposal({ ...exact, ...change })
    expect(result).toMatchObject({ model: '', confidence: 'low', draft: exact.draft })
    expect(result.question).toMatch(/model/i)
  }
  expect(prepareProposal({ ...answer, multiple: true, question: 'Separate these items.' }).question)
    .toBe('Separate these items.')
  expect(prepareProposal({ ...answer, multiple: true, question: 'Send serial numbers.' }).question)
    .toContain('separate these items')
  for (const model of ['KitchenAid', 'Mixer', 'Studio Collection', 'Example Family']) {
    expect(prepareProposal({ ...exact, model, evidence: [{ photo: 1, detail: model }] }).model).toBe('')
  }
})

it('separates a public model from private identifiers and keeps unrelated follow-up questions', () => {
  for (const detail of ['Model: MX-42, S/N: PRIVATE', 'Serial no. PRIVATE. Model No: MX-42', 'Model MX-42 SN PRIVATE']) {
    const result = prepareProposal({ ...answer, model: 'MX-42', confidence: 'high',
      evidence: [{ photo: 1, detail }], question: 'Does this model come with the bowl?' })
    expect(result.model).toBe('MX-42')
    expect(result.evidence).toEqual([{ photo: 1, detail: 'Model: MX-42' }])
    expect(result.question).toBe('Does this model come with the bowl?')
    expect(JSON.stringify(result)).not.toContain('PRIVATE')
  }
  const uncertain = { ...answer, confidence: 'high' as const, model: 'MX-42',
    evidence: [{ photo: 1, detail: 'Model: MX-42' }] }
  expect(prepareProposal(uncertain)).toMatchObject({ model: '', identification: 'uncertain' })
  expect(prepareProposal({ ...uncertain, question: '', evidence: [{ photo: 1, detail: 'Model: MX-42-B' }] }))
    .toMatchObject({ model: '', identification: 'unsupported' })
  expect(prepareProposal({ ...uncertain, question: '', evidence: [{ photo: 1, detail: 'S/N MX-42' }] }))
    .toMatchObject({ model: '', identification: 'private' })
})

it('removes generated promises and serial number requests without changing the original evidence', () => {
  const input = {
    ...answer, observation: 'A bowl is included. Metal housing.', question: 'Can you provide a serial number?',
    draft: { ...answer.draft, description: 'Bowl pictured. Comes with attachments.',
      condition: 'Used. Fully functional.', agentDescription: 'Ask for the serial number. Check included parts.' },
  }
  const result = prepareProposal(input)
  expect(result).toMatchObject({
    observation: 'Metal housing.', question: 'What exact model is marked on the item?',
    draft: { condition: 'Used.', description: 'Bowl pictured.', agentDescription: 'Check included parts.' },
  })
  expect(input.draft.description).toBe('Bowl pictured. Comes with attachments.')
})

it('does not use a cited series name as the exact model even without an identity question', () => {
  const proposal = {
    ...answer, model: 'Studio Series', category: 'Stand mixer', confidence: 'high' as const,
    question: 'Is the bowl included?',
    evidence: [{ photo: 2, detail: 'The Studio Series mixer name is visible.' },
      { photo: 3, detail: '5 QT and 325 W markings.' }],
    draft: { ...answer.draft, title: 'Studio Series stand mixer', description: 'Marked 5 QT and 325 W.' },
  }
  expect(prepareProposal(proposal)).toMatchObject({
    model: '', confidence: 'low', draft: proposal.draft, evidence: proposal.evidence,
    question: 'What exact model is marked on the item? Is the bowl included?',
  })
})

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
  expect((await analyze({ settings, send }, request, 0, reserve)).run).toMatchObject({
    outcome: 'provider', heldCents: 0, providerStatus: 429, failedRequest: 'count',
  })
  expect(send).toHaveBeenCalledTimes(1)
})

it('retains only allowlisted limit categories after a rejected generation', async () => {
  for (const [code, limit] of [['insufficient_quota', 'quota'], ['rate_limit_exceeded', 'rate'],
    ['other', undefined], ['unauthorized', undefined]]) {
    const status = code === 'unauthorized' ? 401 : 429
    const send = fake().mockResolvedValueOnce(Response.json(count))
      .mockResolvedValueOnce(Response.json({ error: { code, message: 'private text' } }, { status }))
    const result = await analyze({ settings, send }, request, 0, reserve)
    expect(result.run).toMatchObject({ outcome: 'provider', providerStatus: status, failedRequest: 'generation' })
    expect(result.run.limit).toBe(limit)
    expect(JSON.stringify(result)).not.toContain('private text')
  }
})

it('prefers the specific credit or spending limit code to a broad quota error type', async () => {
  for (const [code, limit] of [
    ['credit_balance_exhausted', 'credits'], ['organization_spend_limit_exceeded', 'organization'],
    ['project_spend_limit_exceeded', 'project'], ['api_key_spend_limit_exceeded', 'key'],
    ['organization_usage_limit_exceeded', 'usage'], [null, 'quota'], ['slow_down', 'rate'],
  ]) {
    const send = fake().mockResolvedValueOnce(Response.json({ error: { code, type: 'insufficient_quota' } }, { status: 429 }))
    expect((await analyze({ settings, send }, request, 0, reserve)).run.limit).toBe(limit)
    expect(send).toHaveBeenCalledTimes(1)
  }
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

it('only loads a worker secret on explicit dev opt-in and applies the 25-cent draft limit', async () => {
  const secret = vi.fn(() => 'synthetic')
  const send = fake()
  expect(devProvider('dev', undefined, secret, send)).toBeUndefined()
  expect(devProvider('test', 'false', secret, send)).toBeUndefined()
  for (const target of ['test', 'prod', undefined, 'operator-evaluation']) {
    expect(() => devProvider(target, 'true', secret, send)).toThrow()
  }
  expect(() => devProvider('dev', 'yes', secret, send)).toThrow()
  expect(secret).not.toHaveBeenCalled()
  expect(() => devProvider('dev', 'true', () => '', send)).toThrow()
  const provider = devProvider('dev', 'true', secret, send)!
  expect(provider.settings).toEqual({ ...settings, limitCents: 25, timeoutMs: 90000 })
  expect((await analyze(provider, request, 24, reserve)).run.outcome).toBe('completed')
  expect((await analyze(provider, request, 25, reserve)).run.outcome).toBe('budget')
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls.every(([, init]) => new Headers(init.headers).has('Authorization'))).toBe(true)
})

it('retains a single hold on a late generation with no automatic resubmission', async () => {
  const controller = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal)
  try {
    const send = fake().mockResolvedValueOnce(Response.json(count)).mockImplementationOnce(async () => {
      controller.abort()
      return Response.json(completed)
    })
    const provider = devProvider('dev', 'true', () => 'synthetic', send)!
    const result = await analyze(provider, request, 0, reserve)
    expect(timeout).toHaveBeenCalledWith(90000)
    expect(result.analysis).toBeNull()
    expect(result.run).toMatchObject({ outcome: 'timeout', failedRequest: 'generation', heldCents: 1, costCents: 0 })
    expect(send).toHaveBeenCalledTimes(2)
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
