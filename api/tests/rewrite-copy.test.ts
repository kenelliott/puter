import { expect, it } from 'vitest'
import { checkRewrite } from '../src/rewrite-copy.ts'

const response = (suggestion: string) => ({
  status: 'completed', output: [{ type: 'message', content: [
    { type: 'output_text', text: JSON.stringify({ suggestion }) },
  ] }],
})
const check = (copy: string, ...facts: string[]) => checkRewrite(response(copy), 'description', '', '', facts)

it('allows supported promises while keeping each accessory and performance claim specific', () => {
  const copy = 'This mixer is fully functional. The bowl is included.'
  expect(check(copy, 'Fully functional', 'Includes a bowl')).toEqual({ suggestion: copy })
  expect(check(copy, 'Not fully functional', 'Includes a bowl')).toEqual({ reason: 'performance' })
  expect(check(copy, 'Fully functional?', 'Includes a bowl')).toEqual({ reason: 'performance' })
  expect(check('It works perfectly.', 'Brand new with no known issues')).toEqual({ reason: 'performance' })
  expect(check('Includes a bowl and a whisk.', 'Comes with a bowl.')).toEqual({ reason: 'accessories' })
  expect(check('Includes a bowl.', 'A bowl is not included.')).toEqual({ reason: 'accessories' })
  expect(check('Includes a bowl.', 'The bowl is pictured.')).toEqual({ reason: 'accessories' })
  expect(check('Includes a bowl.', 'Includes a bowl.')).toEqual({ suggestion: 'Includes a bowl.' })
})

it('keeps the corrected condition and verified features when one sentence promises an unconfirmed accessory', () => {
  const current = 'The mixer has some surface wear.\nNo box'
  const copy = 'This KitchenAid mixer is brand new. It comes with a 5-quart bowl and whisk. The motor is rated at 325 watts.'
  expect(checkRewrite(response(copy), 'description', current, 'No box', ['Brand new with no known issues']))
    .toEqual({ suggestion: 'This KitchenAid mixer is brand new. The motor is rated at 325 watts.\nNo box' })
  expect(check('This mixer includes a whisk. The finish is new.')).toEqual({ suggestion: 'The finish is new.' })
  expect(check('This mixer is unused. The bowl is included.')).toEqual({ suggestion: 'This mixer is unused.' })
  expect(check('Brand new. Comes with a whisk. Works perfectly.')).toEqual({ reason: 'performance' })
  expect(check('Brand new. Includes a bowl.', 'Includes a bowl.')).toEqual({ suggestion: 'Brand new. Includes a bowl.' })
  expect(checkRewrite(response('Mixer. Comes with a bowl.'), 'title', '', '', [])).toEqual({ reason: 'accessories' })
  expect(checkRewrite(response('Brand new. Comes with a whisk.'), 'description', 'Brand new.', '', []))
    .toEqual({ reason: 'unchanged' })
})

it('distinguishes unsafe, repeated, invalid and incomplete copy without echoing the response', () => {
  expect(check('Read the serial number on the bottom.')).toEqual({ reason: 'serial' })
  expect(check('   ')).toEqual({ reason: 'empty' })
  expect(checkRewrite(response('Mixer\nNew'), 'title', '', '', [])).toEqual({ reason: 'multiline' })
  expect(checkRewrite(response('X'.repeat(81)), 'title', '', '', [])).toEqual({ reason: 'length' })
  expect(checkRewrite(response('X'.repeat(5000)), 'description', '', 'Note', [])).toEqual({ reason: 'length' })
  expect(checkRewrite(response('Mixer'), 'title', 'MIXER', '', [])).toEqual({ reason: 'unchanged' })
  expect(checkRewrite({}, 'title', '', '', [])).toEqual({ reason: 'invalid' })
  expect(checkRewrite({ status: 'incomplete' }, 'title', '', '', [])).toEqual({ reason: 'incomplete' })
  const refusal = { output: [{ content: [{ type: 'refusal', refusal: 'Private error' }] }] }
  expect(checkRewrite(refusal, 'title', '', '', [])).toEqual({ reason: 'refused' })
})
