import { html } from './html.js'
import { wording } from './wording.js'
import { looksLikeChoice, readAgenda, readAnswers } from './agendaText.js'

// The agenda item editor. What is on screen is the only state, so typing never loses focus to a redraw.

const MAX_ANSWERS = 10
const MODES = [['standard', 'Yes · No · Abstain'], ['custom', 'Custom answers'], ['noVote', 'No vote']]
const IDEAS = [
  { title: 'Confirm the minutes of the last AGM' }, { title: 'Adopt the annual budget' }, { title: 'Renew the building insurance' },
  { title: 'Elect the council of owners' }, { title: 'When should we hold the next AGM?', options: ['Weekday evening', 'Saturday morning'] },
]

const element = (markup) => {
  const template = document.createElement('template')
  template.innerHTML = markup.text.trim()
  return template.content.firstElementChild
}
const tools = (name) => html`<span class="tools">
  <button type="button" data-edit="up" aria-label="Move ${name} up">↑</button><button type="button" data-edit="down" aria-label="Move ${name} down">↓</button>
  <button type="button" data-edit="remove" aria-label="Remove ${name}">✕</button></span>`

const answerRow = (text) => html`<li class="answer"><textarea rows="1" maxlength="120" aria-label="Answer">${text}</textarea>${tools('answer')}</li>`

export function itemFields({ title = '', details = '', summary = '', options = [], custom = options.length > 0, noVote = false } = {}) {
  const mode = noVote ? 'noVote' : custom ? 'custom' : 'standard'
  return html`<div class="fields">
    <textarea class="title" rows="1" placeholder="What is being decided?" aria-label="Agenda item">${title}</textarea>
    ${summary && html`<div class="summary"><div class="label">AI summary</div><textarea class="brief" rows="1" maxlength="300" aria-label="AI summary">${summary}</textarea></div>`}
    <div class="info-view" ${!details && html`hidden`}>${wording(details)}</div>
    <button type="button" class="link small" data-edit="wording" ${!details && html`hidden`}>Edit wording</button>
    <textarea class="info" rows="1" placeholder="Add details or a link (optional)" aria-label="Details" ${details && html`hidden`}>${details}</textarea>
    <div class="segment" role="group" aria-label="Answers">
      ${MODES.map(([key, label]) => html`<button type="button" data-edit="${key}" aria-pressed="${String(key === mode)}">${label}</button>`)}</div>
    <div class="answers" ${mode !== 'custom' && html`hidden`}><ol>${options.map(answerRow)}</ol>
      <div class="adder" ${options.length >= MAX_ANSWERS && html`hidden`}><button type="button" data-edit="addAnswer" aria-label="Add answer">+</button><input class="new-answer" maxlength="120" placeholder="Type an answer, press Enter" aria-label="New answer" autocomplete="off"></div>
      <p class="small soft" role="status">${answerCount(options.length)}</p></div></div>`
}
const card = (item) => element(html`<li class="card entry"><span class="count small"></span>${itemFields(item)}${tools('item')}${item.page && html`<span class="page small">PDF page ${item.page}</span>`}</li>`)

function answerCount(number) {
  return number < 2 ? 'Add at least 2 answers' : number < MAX_ANSWERS ? `${number} of ${MAX_ANSWERS} answers`
    : number > MAX_ANSWERS ? `${number} answers. Remove ${number - MAX_ANSWERS}, because ${MAX_ANSWERS} is the limit` : `${MAX_ANSWERS} answers is the limit`
}
const answerInputs = (fields) => [...fields.querySelectorAll('.answer textarea')]
// Includes an answer typed but not yet added with Enter, so it is never lost.
const answersIn = (fields) => [...answerInputs(fields), fields.querySelector('.new-answer')].map((input) => input.value.trim()).filter(Boolean)
const modeOf = (fields) => fields.querySelector('.segment [aria-pressed=true]').dataset.edit
const isCustom = (fields) => modeOf(fields) === 'custom'

function update(fields, note) {
  const seen = new Set()
  let repeated = false
  for (const input of [...answerInputs(fields), fields.querySelector('.new-answer')]) {
    const answer = input.value.trim().toLowerCase()
    const again = Boolean(answer) && seen.has(answer)
    input.classList.toggle('repeated', again)
    repeated ||= again
    seen.add(answer)
  }
  const status = fields.querySelector('[role=status]')
  status.className = repeated || note ? 'small bad' : 'small soft'
  status.textContent = note ?? (repeated ? 'The same answer is listed twice' : answerCount(answersIn(fields).length))
  fields.querySelector('.adder').hidden = answerInputs(fields).length >= MAX_ANSWERS
}

function addAnswers(fields, answers) {
  const room = MAX_ANSWERS - answerInputs(fields).length
  fields.querySelector('.answers ol').append(...answers.slice(0, room).map((answer) => element(answerRow(answer))))
  const extra = answers.length - room
  grow(fields.parentElement)
  update(fields, extra > 0 ? `${MAX_ANSWERS} answers is the limit, so ${extra} ${extra === 1 ? 'was' : 'were'} left out` : undefined)
  const next = fields.querySelector('.new-answer')
  if (!next.parentElement.hidden) next.focus()
}
function addTyped(fields) {
  const input = fields.querySelector('.new-answer')
  const answer = input.value.trim()
  if (!answer) return input.focus()
  input.value = ''
  addAnswers(fields, [answer])
}
function setMode(fields, mode) {
  for (const button of fields.querySelectorAll('.segment button')) button.setAttribute('aria-pressed', button.dataset.edit === mode)
  fields.querySelector('.answers').hidden = mode !== 'custom'
  if (mode === 'custom') fields.querySelector('.new-answer').focus()
}

// The wording is shown laid out, and as plain text only while it is being edited.
function editWording(fields, editing) {
  const box = fields.querySelector('.info')
  const plain = editing || !box.value.trim()
  const view = fields.querySelector('.info-view')
  if (!plain) view.innerHTML = wording(box.value).text
  box.hidden = !plain
  view.hidden = fields.querySelector('[data-edit=wording]').hidden = plain
  if (!editing) return
  grow(fields.parentElement)
  box.focus()
}
document.addEventListener('focusout', ({ target }) => target.matches('.fields .info') && editWording(target.closest('.fields'), false))

export function readFields(fields) {
  const [title, info] = ['.title', '.info'].map((name) => fields.querySelector(name))
  const stop = (input, message) => { input.focus(); throw new Error(message) }
  if (!title.value.trim()) stop(title, 'Give this agenda item a title')
  const options = isCustom(fields) ? answersIn(fields) : []
  if (isCustom(fields) && options.length < 2) stop(fields.querySelector('.new-answer'), `"${title.value.trim()}" needs at least 2 answers`)
  return { title: title.value, details: info.value, summary: fields.querySelector('.brief')?.value, options, noVote: modeOf(fields) === 'noVote' }
}

// Browsers without field-sizing need help to grow a box with its text.
const grow = (root) => CSS.supports('field-sizing', 'content') || root.querySelectorAll('.fields textarea').forEach((box) => {
  box.style.height = 'auto'
  box.style.height = `${box.scrollHeight}px`
})

const swap = (row, other, place) => other && other[place](row)
const edits = {
  up: (row, button) => { swap(row, row.previousElementSibling, 'before'); button.focus() },
  down: (row, button) => { swap(row, row.nextElementSibling, 'after'); button.focus() },
  remove(row) {
    const fields = row.parentElement.closest('.fields')
    row.remove()
    if (!fields) return
    update(fields)
    fields.querySelector('.new-answer').focus()
  },
}
document.addEventListener('click', ({ target }) => {
  const button = target.closest('.fields [data-edit], .entry > .tools [data-edit]')
  if (!button) return
  const { edit } = button.dataset
  const fields = button.closest('.fields')
  if (edit === 'wording') editWording(fields, true)
  else if (edit === 'addAnswer') addTyped(fields)
  else if (button.closest('.segment')) setMode(fields, edit)
  else edits[edit](button.closest('li'), button)
})
document.addEventListener('input', ({ target }) => {
  const fields = target.closest('.fields')
  if (!fields) return
  if (target.matches('textarea')) grow(fields.parentElement)
  if (target.closest('.answers')) update(fields)
})
document.addEventListener('keydown', (event) => {
  const { target, key } = event
  const fields = target.closest('.fields')
  if (!fields || event.isComposing || !target.matches('input, textarea')) return
  if (key === 'Enter' && !target.matches('.info')) {
    event.preventDefault()
    if (target.matches('.new-answer')) addTyped(fields)
    else if (isCustom(fields)) fields.querySelector('.new-answer').focus()
    else target.blur()
  } else if (key === 'Backspace' && target.matches('.answers input, .answers textarea') && !target.value) {
    event.preventDefault()
    const inputs = answerInputs(fields)
    const previous = target.matches('.new-answer') ? inputs.at(-1) : inputs[inputs.indexOf(target) - 1]
    target.closest('.answer')?.remove()
    update(fields)
    ;(previous ?? fields.querySelector('.new-answer')).focus()
  }
})
document.addEventListener('paste', (event) => {
  if (!event.target.matches('.new-answer')) return
  const text = event.clipboardData.getData('text')
  if (!/\n/.test(text.trim())) return
  event.preventDefault()
  addAnswers(event.target.closest('.fields'), readAnswers(text))
})

// The whole agenda, for a meeting that does not exist yet.
export function agendaEditor(root) {
  root.innerHTML = html`<ol class="entries"></ol><div class="confirm row between" hidden><span></span><span class="row"><button type="button" data-review="discard">Remove them</button><button type="button" class="main" data-review="confirm">Confirm items</button></span></div>
    <p class="undo small" role="status" hidden></p>
    <div class="adder big"><button type="button" aria-label="Add agenda item">+</button><input placeholder="Type an item, press Enter to add" aria-label="New agenda item" autocomplete="off"></div>
    <div class="row hint small" hidden><span>This sounds like a choice between things.</span>
      <button type="button" class="chip on" data-custom="yes">Add with custom answers</button><button type="button" class="chip" data-custom="">Add as Yes · No · Abstain</button></div>
    <p class="small soft">You can also paste a whole agenda, one item per line.</p>
    <div class="ideas"><div class="small soft">Common items</div><div class="row">${IDEAS.map((idea, i) => html`<button type="button" class="chip" data-idea="${i}">+ ${idea.title}</button>`)}</div></div>`.text
  const list = root.querySelector('.entries')
  const input = root.querySelector('.adder.big input')
  const hint = root.querySelector('.hint')
  const undo = root.querySelector('.undo')
  const titles = () => [...list.querySelectorAll('.title')].map((title) => title.value.trim().toLowerCase())

  // "3 of 19" on every card, kept right as cards are added, moved and removed.
  new MutationObserver(() => {
    const counts = list.querySelectorAll('.count')
    counts.forEach((label, i) => { label.textContent = `Item ${i + 1} of ${counts.length}` })
  }).observe(list, { childList: true })

  function refresh() {
    hint.hidden = !looksLikeChoice(input.value)
    const used = titles()
    for (const chip of root.querySelectorAll('[data-idea]')) chip.hidden = used.includes(IDEAS[chip.dataset.idea].title.toLowerCase())
    root.querySelector('.ideas').hidden = !root.querySelector('[data-idea]:not([hidden])')
  }
  function add(items) {
    const cards = items.map(card)
    list.append(...cards)
    grow(root)
    undo.hidden = true
    refresh()
    return cards
  }
  // Items read from a PDF stay marked until the manager confirms them.
  const confirmBar = root.querySelector('.confirm')
  const unconfirmed = () => list.querySelectorAll('.review')
  const unanswered = () => [...list.querySelectorAll('.review .fields')].filter((fields) => isCustom(fields) && answersIn(fields).length < 2)
  let reviewed = {}
  function showConfirm() {
    const left = unconfirmed().length
    confirmBar.hidden = !left
    const missing = unanswered().length
    confirmBar.firstElementChild.textContent = `${left} ${left === 1 ? 'item' : 'items'} from the PDF to confirm${missing ? `, ${missing} still ${missing === 1 ? 'needs' : 'need'} answers` : ''}`
  }
  function addForReview(items, onConfirm, onDiscard) {
    reviewed = { confirm: onConfirm, discard: onDiscard }
    for (const entry of add(items)) entry.classList.add('review')
    showConfirm()
  }
  function finishReview(choice) {
    const [incomplete] = unanswered()
    if (choice === 'confirm' && incomplete) {
      update(incomplete, 'The PDF does not list the choices. Add at least 2 answers')
      return incomplete.querySelector('.new-answer').focus()
    }
    for (const entry of unconfirmed()) choice === 'discard' ? entry.remove() : entry.classList.remove('review')
    refresh()
    showConfirm()
    reviewed[choice]()
  }
  function addTypedItem(custom = looksLikeChoice(input.value)) {
    const title = input.value.trim()
    if (!title) return input.focus()
    input.value = ''
    const [added] = add([{ title, custom }])
    ;(custom ? added.querySelector('.new-answer') : input).focus()
  }

  root.addEventListener('click', ({ target }) => {
    const button = target.closest('button')
    if (!button) return
    if (button.dataset.review) return finishReview(button.dataset.review)
    setTimeout(showConfirm)
    if (button.dataset.idea) add([IDEAS[button.dataset.idea]])
    else if ('custom' in button.dataset) addTypedItem(Boolean(button.dataset.custom))
    else if (button.matches('.adder.big button')) addTypedItem()
  })
  // Runs before the shared handler removes the card, while its place is still known.
  root.addEventListener('click', ({ target }) => {
    const button = target.closest('.entry > .tools [data-edit=remove]')
    if (!button) return
    const entry = button.closest('.entry')
    const next = entry.nextElementSibling
    undo.innerHTML = html`Removed "${entry.querySelector('.title').value.trim() || 'empty item'}". <button type="button" class="chip">Undo</button>`.text
    undo.hidden = false
    undo.querySelector('button').onclick = () => {
      list.insertBefore(entry, next?.parentElement === list ? next : null)
      undo.hidden = true
      refresh()
      showConfirm()
    }
    setTimeout(() => { refresh(); showConfirm() })
  }, true)
  root.addEventListener('input', () => { refresh(); showConfirm() })
  root.addEventListener('keydown', () => setTimeout(showConfirm))
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return
    event.preventDefault()
    addTypedItem()
  })
  input.addEventListener('paste', (event) => {
    const text = event.clipboardData.getData('text')
    if (!/\n/.test(text.trim())) return
    event.preventDefault()
    add(readAgenda(text))
  })
  return {
    addForReview,
    set(items) { list.replaceChildren(); add(items); showConfirm() },
    read() {
      if (unconfirmed().length) {
        confirmBar.scrollIntoView({ block: 'center' })
        throw new Error('Confirm the items read from the PDF first')
      }
      if (input.value.trim()) addTypedItem()
      return [...list.querySelectorAll('.fields')].map(readFields)
    },
  }
}
