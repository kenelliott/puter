import assert from 'node:assert/strict'
import test from 'node:test'
import { compsOverride, visionOverride } from './dev-vision.mjs'
import { developmentServices } from './dev-services.ts'

test('a saved live choice enables both services after a fresh terminal or rebuild', () => {
  for (const flags of [{}, { PUTER_IMAGE_ANALYSIS: 'true' }]) {
    const mode = developmentServices('up', flags, () => 'live\r\n')
    assert.deepEqual(mode, { PUTER_IMAGE_ANALYSIS: 'true', PUTER_COMPS_API: 'true' })
    const read = () => 'OPENAI_API_KEY=synthetic\nCOMPS_API_KEY=synthetic'
    const key = visionOverride('up', mode.PUTER_IMAGE_ANALYSIS, read)
    assert.equal(key, 'synthetic')
    assert.equal(compsOverride('up', mode.PUTER_COMPS_API, !!key, read), 'synthetic')
    assert.throws(() => compsOverride('up', mode.PUTER_COMPS_API, !!key, () => ''))
  }
})

test('a clean checkout keeps paid services off and explicit switches can disable them for one start', () => {
  const off = { PUTER_IMAGE_ANALYSIS: 'false', PUTER_COMPS_API: 'false' }
  const vision = { PUTER_IMAGE_ANALYSIS: 'true', PUTER_COMPS_API: 'false' }
  assert.deepEqual(developmentServices('up', {}, () => undefined), off)
  assert.deepEqual(developmentServices('up', {}, () => 'demo'), off)
  assert.deepEqual(developmentServices('up', {}, () => 'vision'), vision)
  assert.deepEqual(developmentServices('up', { PUTER_IMAGE_ANALYSIS: 'true' }, () => undefined), vision)
  assert.deepEqual(developmentServices('up', { PUTER_IMAGE_ANALYSIS: 'false' }, () => 'live'), off)
  assert.deepEqual(developmentServices('up', { PUTER_COMPS_API: 'false' }, () => 'live'), vision)
  assert.deepEqual(developmentServices('up', { PUTER_COMPS_API: 'true', PUTER_IMAGE_ANALYSIS: 'true' }, () => undefined),
    { PUTER_IMAGE_ANALYSIS: 'true', PUTER_COMPS_API: 'true' })
})

test('invalid choices and incompatible switches fail before provider selection', () => {
  for (const choice of ['', 'production', 'live\nextra']) {
    assert.throws(() => developmentServices('up', {}, () => choice), /puter-services.local/)
  }
  assert.throws(() => developmentServices('up', { PUTER_IMAGE_ANALYSIS: 'yes' }, () => 'live'))
  assert.throws(() => developmentServices('up', { PUTER_COMPS_API: 'true' }, () => 'demo'))
  assert.throws(() => developmentServices('up', {}, () => { throw new Error('unreadable') }))
})

test('non-start commands never consult a checkout preference or enable services', () => {
  for (const action of ['test', 'photos', 'compare-photos', 'down', 'migrate', 'generate', 'setup', 'seed', 'diff', 'status']) {
    const flags = { PUTER_IMAGE_ANALYSIS: 'true', PUTER_COMPS_API: 'true' }
    assert.deepEqual(developmentServices(action, flags, () => assert.fail('unexpected preference read')),
      { PUTER_IMAGE_ANALYSIS: 'false', PUTER_COMPS_API: 'false' })
  }
})

test('CompsAPI needs both switches at dev startup and reads only its own literal', () => {
  let reads = 0
  const read = () => { reads++; return 'OPENAI_API_KEY=fake\nCOMPS_API_KEY=synthetic\nUNRELATED=ignore' }
  for (const action of ['test', 'down', 'photos', 'migrate']) {
    assert.equal(compsOverride(action, 'true', true, read), undefined)
  }
  for (const value of [undefined, 'false']) assert.equal(compsOverride('up', value, true, read), undefined)
  assert.throws(() => compsOverride('up', 'true', false, read))
  assert.throws(() => compsOverride('up', 'yes', true, read))
  assert.equal(reads, 0)
  assert.equal(compsOverride('up', 'true', true, read), 'synthetic')
  for (const input of ['OPENAI_API_KEY=fake', 'COMPS_API_KEY=$OTHER', 'COMPS_API_KEY=a\nCOMPS_API_KEY=b']) {
    assert.throws(() => compsOverride('up', 'true', true, () => input), /requires one readable literal COMPS_API_KEY/)
  }
})

test('only enabled development startup can read the source', () => {
  let reads = 0
  const read = () => { reads++ }
  for (const action of ['test', 'down', 'photos', 'compare-photos', 'migrate', 'setup']) {
    assert.equal(visionOverride(action, 'true', read), undefined)
  }
  for (const value of [undefined, 'false']) assert.equal(visionOverride('up', value, read), undefined)
  assert.throws(() => visionOverride('up', 'yes', read))
  assert.equal(reads, 0)
})

test('extracts only one literal assignment and suppresses parser and file errors', () => {
  const value = (text) => visionOverride('up', 'true', () => text)
  assert.equal(value('OTHER=ignore\r\n OPENAI_API_KEY = "synthetic" # demo\r\nNEXT=ignore'), 'synthetic')
  assert.equal(value("OPENAI_API_KEY='synthetic'"), 'synthetic')
  for (const input of ['', 'OTHER_OPENAI_API_KEY=example', 'OPENAI_API_KEY=$OTHER',
    'OPENAI_API_KEY=one\nOPENAI_API_KEY=two', 'OPENAI_API_KEY=one two', 'OPENAI_API_KEY=a=b']) {
    assert.throws(() => value(input), /requires one readable literal/)
  }
  assert.throws(() => visionOverride('up', 'true', () => { throw new Error('private') }), /requires one readable literal/)
})
