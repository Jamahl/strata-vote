import test from 'node:test'
import assert from 'node:assert/strict'
import Papa from 'papaparse'
import { readRoll } from './public/roll.js'

const expected = [
  { number: '1', name: 'Shah, Priya & Raj', entitlement: 1200 },
  { number: '2', name: 'Harbour Pty Ltd', entitlement: 80 },
]

test('reads a spreadsheet export by its headings and reports lines it skipped', () => {
  const text = [
    'Strata Plan 1234\t\t\t\t',
    'Lot No.\tUnit No.\tOwner Address\tOwner Name\tUnit Entitlement',
    '1\t101\t1 Bay St\tShah, Priya & Raj\t1,200',
    '2\t102\t"Level 2\n5 King St"\tHarbour Pty Ltd\t80',
    '\t\t\tTotal\t1,280',
  ].join('\n')
  assert.deepEqual(readRoll(text, Papa), { lots: expected, skipped: ['Strata Plan 1234', 'Total 1,280'] })
})

test('reads CSV with quoted cells and columns in any order', () => {
  const text = 'Owner,UOE,Lot\n"Shah, Priya & Raj","1,200",Lot 1\nHarbour Pty Ltd,80,Lot 2'
  assert.deepEqual(readRoll(text, Papa).lots, expected)
})

test('reads typed lines and text copied from a PDF', () => {
  assert.deepEqual(readRoll('1, Shah, Priya & Raj, 1200\n2, Harbour Pty Ltd, 80', Papa).lots, expected)
  assert.deepEqual(readRoll('Lot 1 Shah, Priya & Raj 1,200\n2 Harbour Pty Ltd 80', Papa).lots[1], expected[1])
  assert.deepEqual(readRoll('Lot 1 Priya Shah 120\nLot 2 Tom Nguyen', Papa).lots, [
    { number: '1', name: 'Priya Shah', entitlement: 120 }, { number: '2', name: 'Tom Nguyen', entitlement: undefined }])
})
