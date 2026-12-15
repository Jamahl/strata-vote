import test from 'node:test'
import assert from 'node:assert/strict'
import { readWording, wording } from './public/wording.js'

test('wording is split into resolution type, headings, parts and bullets', () => {
  const text = 'Ordinary resolution\nThe Strata Company to resolve:\na. Administration Fund\nAdopt $47,196.00.\nb. Enter into contracts; and,\n- Contribution 1: $18.60\nBusiness Arising\nAny matters arising.'
  assert.deepEqual(readWording(text).map((line) => line.kind), ['resolution', 'text', 'part', 'text', 'part', 'bullet', 'heading', 'text'])
  assert.deepEqual(readWording(text).filter((line) => line.kind === 'part').map((line) => [line.mark, line.heading]), [['a', true], ['b', false]])
})

test('a short note on its own is not turned into a heading', () => {
  assert.deepEqual(readWording('Paid from reserves'), [{ kind: 'text', text: 'Paid from reserves' }])
})

test('wording cannot inject markup', () => {
  assert.match(wording('<img src=x> costs $5').text, /&#60;img src=x&#62; costs <strong>\$5<\/strong>/)
})
