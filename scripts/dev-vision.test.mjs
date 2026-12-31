import assert from 'node:assert/strict'
import test from 'node:test'
import { visionOverride } from './dev-vision.mjs'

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
