import test from 'node:test'
import assert from 'node:assert/strict'
import { readAgenda, readAnswers } from './public/agendaText.js'

test('a pasted agenda keeps its details and answers with the right item', () => {
  assert.deepEqual(readAgenda('1. Adopt the budget\r\n- Up 3%\n- See notice\n\n2) Choose a colour\nOption 1 = White\noption 2: Grey\n2027 levies'), [
    { title: 'Adopt the budget', details: 'Up 3%\nSee notice', options: [] },
    { title: 'Choose a colour', details: '', options: ['White', 'Grey'] },
    { title: '2027 levies', details: '', options: [] },
  ])
})

test('pasted answers lose their bullets and numbers, but not numbers that are part of the answer', () => {
  assert.deepEqual(readAnswers('Option 1 = White\n- Grey\n2. Green\nb) Blue\n\n$4,500 quote\n7.30 pm'), ['White', 'Grey', 'Green', 'Blue', '$4,500 quote', '7.30 pm'])
})
