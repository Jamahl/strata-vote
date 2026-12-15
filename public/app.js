import { html } from './html.js'
import { agendaEditor, itemFields, readFields } from './agenda.js'
import { pdfUpload } from './pdfUpload.js'
import { readRoll } from './roll.js'
import { summaryText, wording } from './wording.js'

const root = document.querySelector('#app')
const dialog = document.querySelector('#dialog')
const offline = document.querySelector('#offline')
const message = document.querySelector('#message')
const [, page, token] = location.pathname.split('/')
const base = `/api/${page}/${token}`
const actions = {}

let messageTimer
function say(text) {
  ;(dialog.open ? dialog : document.body).append(message) // An open dialog covers everything outside it.
  message.textContent = text
  message.hidden = false
  clearTimeout(messageTimer)
  messageTimer = setTimeout(() => { message.hidden = true }, 5000)
}

async function api(url, method = 'GET', body) {
  const response = await fetch(url, {
    method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body),
  }).catch(() => null)
  offline.hidden = Boolean(response)
  if (!response) throw Object.assign(new Error('No connection. Nothing was saved, so try again'), { offline: true })
  const data = await response.json()
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status })
  return data
}

async function share(url) {
  if (navigator.share) {
    try { return await navigator.share({ url }) } catch (error) { if (error.name === 'AbortError') return }
  }
  try {
    await navigator.clipboard.writeText(url)
    say('Link copied')
  } catch {
    prompt('Copy this link', url) // Clipboard access needs https or localhost; phones on wifi have neither.
  }
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-do]')
  if (!button) return
  button.disabled = true
  try { await actions[button.dataset.do](button.dataset) } catch (error) { say(error.message) }
  button.disabled = false
})
document.addEventListener('submit', async (event) => {
  event.preventDefault()
  const button = event.submitter
  const entry = Object.fromEntries(new FormData(event.target, button))
  if (button) button.disabled = true
  try { await actions[event.target.dataset.do](entry, event.target) } catch (error) { say(error.message) }
  if (button) button.disabled = false
})

// Poll, redrawing only when something changed. Open <details> and half-typed inputs survive.
let last
async function refresh(render) {
  const data = await api(base)
  const text = JSON.stringify(data)
  if (text === last) return
  last = text
  const open = new Set([...root.querySelectorAll('details[open]')].map((element) => element.id))
  const typed = [...root.querySelectorAll('input[id]')].map(({ id, value }) => ({ id, value }))
  const focused = root.contains(document.activeElement) && document.activeElement.id
  root.innerHTML = render(data).text
  for (const { id, value } of typed) {
    const input = document.getElementById(id)
    if (input) input.value = value
  }
  if (focused) document.getElementById(focused)?.focus()
  for (const id of open) document.getElementById(id)?.setAttribute('open', '')
}
async function live(render) {
  const update = () => refresh(render)
  actions.update = update
  try { await update() } catch (error) {
    if (error.status === 404) forget(token)
    root.innerHTML = html`<h1>Strata Town</h1><p>${error.message}</p><p><a href="/">Go to the main page</a></p>`.text
    return
  }
  setInterval(() => update().catch((error) => error.offline || say(error.message)), 1500)
}
const send = async (path, method, body) => {
  await api(base + path, method, body)
  await actions.update()
}

// This device remembers who it joined as, so closing the page never locks anyone out.
const remember = (meeting, entry) => localStorage.setItem(`voter-${meeting.id}`, JSON.stringify({ ...entry, meeting: meeting.name, status: meeting.status }))
const rememberManager = (meeting) => localStorage.setItem(`manager-${meeting.id}`, JSON.stringify({ token, id: meeting.id, code: meeting.code, meeting: meeting.name, status: meeting.status }))
const remembered = (role) => Object.keys(localStorage).filter((key) => key.startsWith(`${role}-`))
  .map((key) => ({ key, ...JSON.parse(localStorage.getItem(key)) }))
const forget = (lostToken) => [...remembered('voter'), ...remembered('manager')].filter((entry) => entry.token === lostToken)
  .forEach((entry) => localStorage.removeItem(entry.key))

// Main page

function homePage() {
  root.innerHTML = html`<h1>Welcome to your AGM</h1>
    <nav class="roles" aria-label="Choose your role">
      <a href="/join"><strong>I'm an attendee</strong><span>Join with a meeting code, vote, or give your proxy</span></a>
      <a href="/manage"><strong>I'm the AGM manager</strong><span>Set up and run a meeting</span></a>
    </nav>`.text
}

function managePage() {
  const meetings = remembered('manager').sort((a, b) => b.id - a.id)
  const group = (title, list) => list.length > 0 && html`<h2 class="group">${title}</h2><nav class="roles" aria-label="${title}">${list.map((entry) => html`
    <a href="/m/${entry.token}"><strong>${entry.meeting}</strong><span>${{ before: 'Not started', live: 'In progress', ended: 'Concluded' }[entry.status]}${entry.status !== 'ended' && ` · code ${entry.code}`}</span></a>`)}</nav>`
  root.innerHTML = html`<p class="eyebrow">AGM manager</p><h1>Your meetings</h1>
    <p><a class="button" href="/new">New meeting</a></p>
    ${group('Current', meetings.filter((entry) => entry.status !== 'ended'))}${group('Concluded', meetings.filter((entry) => entry.status === 'ended'))}
    ${!meetings.length && html`<p class="soft">Meetings you open on this device appear here.</p>`}
    <p class="small foot"><a href="/">Back</a></p>`.text
}

// Join

function joinPage() {
  const active = remembered('voter').filter((entry) => entry.status !== 'ended')
  if (active.length) {
    root.innerHTML = html`<h1>Welcome back</h1>
      ${active.map((entry) => html`<p><a class="button" href="/v/${entry.token}">Continue as ${entry.name}${entry.lot && `, Lot ${entry.lot}`}</a></p>`)}
      <p><button class="full" data-do="joinNew">Join as someone else</button></p>
      <p class="small foot"><a href="/">Back</a></p>`.text
    actions.joinNew = joinForm
  } else joinForm()
}

function joinForm() {
  root.innerHTML = html`
    <h1>Join your AGM</h1>
    <form class="join" data-do="join">
      <label>Meeting code <input class="code" name="code" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" required></label>
      <label>Your name <input name="name" autocomplete="name" required></label>
      <label>Your lot <input name="lot" autocomplete="off" placeholder="e.g. 5"></label>
      <label>Proxy for <span class="soft">(optional)</span> <input name="proxies" autocomplete="off" placeholder="Other lots you vote for, e.g. 3, 8"></label>
      <button class="main full big" name="attending" value="yes">I'm here</button>
      <button class="quiet full" name="attending" value="no">I can't attend, give my proxy to someone</button>
    </form>
    <p class="small foot"><a href="/">Back</a></p>`.text
  const form = root.querySelector('form')
  form.code.addEventListener('input', () => { if (/^\d{4}$/.test(form.code.value)) form.elements.name.focus() })
  form.code.focus()
  actions.join = async (entry) => {
    const joined = await api('/api/join', 'POST', { ...entry, attending: entry.attending !== 'no' })
    location.href = `/v/${joined.token}`
  }
}

// New meeting

async function newPage() {
  if ((await api('/api/manager')).signedIn) return newMeetingForm()
  root.innerHTML = html`<p class="eyebrow">AGM manager</p><h1>New meeting</h1>
    <form class="join" data-do="signIn">
      <label>Manager password <input name="password" type="password" inputmode="numeric" autocomplete="current-password" required autofocus></label>
      <button class="main full">Continue</button></form>
    <p class="small foot"><a href="/manage">Back</a></p>`.text
  root.querySelector('input').focus()
  actions.signIn = async (entry, form) => {
    try { await api('/api/manager', 'POST', entry) } catch (error) { form.password.select(); throw error }
    newMeetingForm()
  }
}

function newMeetingForm() {
  root.innerHTML = html`
    <p class="eyebrow">AGM manager</p><h1>New meeting</h1>
    <div id="pdf"></div>
    <p><button class="small" data-do="example">Fill with example</button></p>
    <form data-do="create">
      <label>Meeting name <input name="name" required></label>
      <fieldset><legend>How votes are counted</legend>
        <label class="option"><input type="radio" name="basis" value="lot" checked> One lot, one vote</label>
        <label class="option"><input type="radio" name="basis" value="entitlement"> By unit entitlement</label>
        <p class="small soft" id="entitlement-note" hidden>Every lot needs its entitlement. Only you see it, never voters.</p></fieldset>
      <label>Lot roll <span class="small soft">paste from PIQ, including the heading row</span>
        <textarea name="lots" rows="7" placeholder="Or type one lot per line: 1, Priya Shah, 120" required></textarea></label>
      <div id="roll" role="status"></div>
      <fieldset><legend>Agenda</legend><div id="agenda"></div></fieldset>
      <button class="main full">Create meeting</button>
    </form>
    <p class="small foot"><a href="/manage">Back</a></p>`.text
  const form = root.querySelector('form')
  const byEntitlement = () => form.basis.value === 'entitlement'
  const showRoll = () => {
    document.querySelector('#entitlement-note').hidden = !byEntitlement()
    const { lots, skipped } = readRoll(form.lots.value, Papa)
    const missing = byEntitlement() ? lots.filter((lot) => !lot.entitlement) : []
    const repeated = lots.filter((lot, i) => lots.findIndex((other) => other.number === lot.number) !== i)
    const numbers = (list) => list.map((lot) => lot.number).join(', ')
    document.querySelector('#roll').innerHTML = !form.lots.value.trim() ? '' : html`<div class="card">
      <p><strong>${count(lots.length, 'lot member')} present</strong>${byEntitlement() && lots.length > 0 && html` <span class="soft">· ${totalEntitlement(lots.map((lot) => ({ entitlement: lot.entitlement ?? 0 })))} UE in total</span>`}</p>
      ${missing.length > 0 && html`<p class="bad">No entitlement for lot ${numbers(missing)}</p>`}
      ${repeated.length > 0 && html`<p class="bad">Listed more than once: lot ${numbers(repeated)}</p>`}
      ${skipped.length > 0 && html`<details id="skipped" ${!lots.length && html`open`}><summary>${count(skipped.length, 'line')} skipped</summary><ul>${skipped.map((line) => html`<li>${line}</li>`)}</ul></details>`}
      ${lots.length > 0 && html`<div class="preview"><table><tr><th>Lot</th><th>Owner</th>${byEntitlement() && html`<th class="num">UE</th>`}</tr>
        ${lots.map((lot) => html`<tr><td>${lot.number}</td><td>${lot.name}</td>${byEntitlement() && html`<td class="num">${lot.entitlement ?? html`<span class="bad">Missing</span>`}</td>`}</tr>`)}</table></div>`}</div>`.text
  }
  form.addEventListener('input', showRoll)
  const agenda = agendaEditor(document.querySelector('#agenda'))
  pdfUpload(document.querySelector('#pdf'), agenda, (name) => { form.name.value ||= name })
  actions.example = () => {
    form.name.value = 'Harbour View AGM'
    form.lots.value = 'Lot\tOwner\tUnit Entitlement\n' + [['Priya Shah', 120], ['Tom Nguyen', 80], ['Elena Rossi', 300], ['Marcus Lee', 100], ['Aisha Khan', 90]]
      .map(([owner, entitlement], i) => [i + 1, owner, entitlement].join('\t')).join('\n')
    showRoll()
    agenda.set([
      { title: 'Confirm the minutes of the last AGM', details: 'Minutes were emailed with the meeting notice.' },
      { title: 'Adopt the annual budget', details: 'Total budget of $84,000, up 3% on last year.' },
      { title: 'Choose the lobby colour', details: 'Quote of $6,200, paid from the capital works fund.', options: ['Warm white', 'Pale grey', 'Soft green'] },
    ])
  }
  actions.create = async ({ name, basis, lots }) => {
    const created = await api('/api/meetings', 'POST', { name, basis, lots: readRoll(lots, Papa).lots, items: agenda.read() })
    location.href = `/m/${created.token}`
  }
}

// Manager

const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`

const tone = (outcome) => ({ carried: 'good', lost: 'bad' })[outcome.kind] ?? ''
const answersText = (item) => item.no_vote ? html`<div class="small soft">No vote needed</div>` : item.options.length > 0 && html`<div class="small soft">Answers: ${item.options.join(' · ')}</div>`
const detailsText = (item) => html`${item.summary && summaryText(item.summary)}${item.details && wording(item.details)}`
// Keeps the agenda lists short. The current item always shows its wording in full.
const foldedDetails = (item) => item.details.length < 160 ? detailsText(item)
  : html`${item.summary && summaryText(item.summary)}<details id="wording-${item.id}"><summary>Full wording</summary>${wording(item.details)}</details>`
const nameWords = (name) => name.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.sort().join(' ') // "Chen, Mei" matches "Mei Chen"
const totalEntitlement = (lots) => lots.reduce((total, lot) => total + lot.entitlement, 0)

const motionText = ({ mover, seconder }) => [mover && `Moved by ${mover.name}`, seconder && `Seconded by ${seconder.name}`].filter(Boolean).join(' · ')

const clock = (time) => new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const timerMs = (meeting) => meeting.timer_ms + (meeting.timer_since ? Math.max(0, Date.now() - Date.parse(meeting.timer_since)) : 0)
// Hours, minutes and seconds, as 1:04:09.
function ticking(ms) {
  const seconds = Math.floor(ms / 1000)
  return [Math.floor(seconds / 3600), ...[Math.floor(seconds / 60) % 60, seconds % 60].map((part) => String(part).padStart(2, '0'))].join(':')
}

// Shown at the top once the meeting has concluded.
function managerSummary({ meeting, lots, items }) {
  const byEntitlement = meeting.basis === 'entitlement'
  const { started_at: start, ended_at: end } = meeting
  const unchecked = lots.filter((lot) => lot.holder_id && lot.review === 'unchecked').length
  const here = lots.filter((lot) => lot.represented)
  const motions = items.filter((item) => !item.no_vote)
  const voted = motions.filter((item) => item.status === 'closed')
  const outcomes = (...kinds) => voted.filter((item) => kinds.includes(item.result.outcome.kind)).length
  const results = [[outcomes('carried'), 'carried'], [outcomes('lost'), 'not carried'], [outcomes('chosen', 'tied', 'none'), 'with custom answers'], [motions.length - voted.length, 'not voted on']]
    .filter(([number]) => number).map(([number, label]) => `${number} ${label}`).join(', ')
  const score = (side) => byEntitlement ? `${side.entitlement} UE (${count(side.lots, 'lot')})` : side.lots
  const day = (time) => new Date(time).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })
  const fact = (label, value, note) => html`<div class="tile"><div class="label">${label}</div><div class="fact">${value}</div><div class="small soft">${note}</div></div>`
  const cell = (side) => html`<td class="num">${byEntitlement ? html`${side.entitlement} UE<br><span class="small soft">${count(side.lots, 'lot')}</span>` : side.lots}</td>`
  const stopped = start && Date.parse(end) - Date.parse(start) - meeting.timer_ms
  return html`<section class="card guide"><h2>Meeting summary</h2>
    ${unchecked > 0 && html`<p class="warn">Results are provisional: ${unchecked} ${unchecked === 1 ? 'proxy' : 'proxies'} left to check below.</p>`}
    <div class="board facts">
      ${start ? html`${fact('Started', clock(start), day(start))}${fact('Finished', clock(end), day(end))}
        ${fact('Start to finish', html`<span class="clock">${ticking(meeting.timer_ms)}</span>`, stopped >= 1000 && `Not counting ${ticking(stopped)} stopped`)}` : fact('Time', 'Not recorded')}
      ${fact('Lots represented', `${here.length} of ${lots.length}`, `${here.filter((lot) => lot.byProxy).length} by proxy${byEntitlement ? ` · ${totalEntitlement(here)} of ${totalEntitlement(lots)} UE` : ''}`)}
      ${fact('Results', `${voted.length} of ${motions.length} voted on`, results)}
    </div>
    <div class="scroll"><table class="results"><tr><th>Item</th><th>Result</th><th class="num">Yes</th><th class="num">No</th><th class="num">Abstain</th><th class="num">Not voted</th></tr>
      ${items.map((item, i) => html`<tr><td>${i + 1}. ${item.title}${!item.no_vote && html`<div class="small soft">${motionText(item) || (item.status === 'closed' && 'No mover recorded')}${item.status === 'closed' && html` <button class="link" data-do="editMotion" data-id="${item.id}" aria-label="Edit mover and seconder for ${item.title}">Edit</button>`}</div>`}${item.changed && html`<div class="small warn">Changed by invalid proxies</div>`}</td>
        ${item.no_vote ? html`<td class="soft">No vote needed</td><td colspan="4"></td>` : item.status === 'closed' ? html`<td class="outcome ${tone(item.result.outcome)}">${item.result.outcome.text}</td>
          ${item.options.length ? html`<td colspan="3" class="answers">${item.result.choices.map((choice) => html`<div class="row between"><span>${choice.label}</span><span>${score(choice)}</span></div>`)}</td>` : item.result.choices.map(cell)}
          <td class="num">${lots.length - item.result.choices.reduce((total, choice) => total + choice.lots, 0)}</td>`
          : html`<td class="soft">Not voted on</td><td colspan="4"></td>`}</tr>`)}</table></div>
  </section>`
}

// One bar per custom answer. Yes and No share a single bar instead.
function poll(item, { meeting, lots }, detail) {
  const byEntitlement = meeting.basis === 'entitlement'
  const share = (choice) => byEntitlement ? choice.entitlement / totalEntitlement(lots) : choice.lots / lots.length
  return html`<div class="poll">${item.result.choices.map((choice) => html`<div>
    <div class="row between"><span>${choice.label}</span><strong>${byEntitlement ? `${choice.entitlement} UE (${count(choice.lots, 'lot')})` : choice.lots}</strong></div>
    <div class="bar" aria-hidden="true"><i style="width:${share(choice) * 100}%"></i></div>${detail && html`<div class="small soft">${detail(choice)}</div>`}</div>`)}</div>`
}

function itemResult(item, { meeting, lots }) {
  if (item.no_vote) return
  const byEntitlement = meeting.basis === 'entitlement'
  const { choices, outcome } = item.result
  const [yes, no, abstain] = choices
  const counted = new Set(item.votes.filter((vote) => !vote.excluded).map((vote) => vote.lot_id))
  const unit = byEntitlement ? 'entitlement' : 'lots'
  const total = byEntitlement ? totalEntitlement(lots) : lots.length
  const score = (side) => byEntitlement ? `${side.entitlement} UE (${count(side.lots, 'lot')})` : side.lots
  const width = (side) => `width:${(side[unit] / total) * 100}%`
  return html`
    ${item.status !== 'pending' && html`${item.options.length ? poll(item, { meeting, lots }) : html`<div class="bar" aria-hidden="true"><i style="${width(yes)}"></i><i style="${width(no)}"></i></div>`}
      <div class="score">${!item.options.length && html`<span class="good">Yes ${score(yes)}</span><span class="bad">No ${score(no)}</span>
        ${abstain.lots > 0 && html`<span>Abstain ${score(abstain)}</span>`}`}
        <span class="soft">Not voted ${lots.length - counted.size} of ${lots.length}</span>
        ${item.status === 'closed' && html`<strong>${outcome.text}</strong>`}</div>`}
    ${item.changed && html`<p class="warn">Removing invalid proxies changed this result.</p>`}
    ${item.status !== 'pending' && item.votes.length > 0 && html`<details id="votes-${item.id}"><summary>Votes by lot</summary>
      <table><tr><th>Lot</th><th>Vote</th><th>Cast by</th>${byEntitlement && html`<th class="num">UE</th>`}</tr>
      ${item.votes.map((vote) => html`<tr><td>${vote.number}</td><td>${choices.find((choice) => choice.key === vote.choice).label}</td>
        <td>${vote.cast_by}${vote.proxy_id && ' (proxy)'}${vote.excluded ? html` <span class="bad">not counted</span>` : ''}</td>${byEntitlement && html`<td class="num">${vote.entitlement}</td>`}</tr>`)}</table></details>`}`
}

function managerItem(item, index, data) {
  const { meeting } = data
  const current = meeting.status === 'live' && item.id === meeting.current_item_id
  return html`<div class="item ${current ? 'open' : ''}">
    <div class="head"><div><div class="soft">Item ${index + 1}</div><div class="title">${item.title}</div>${!current && html`${foldedDetails(item)}${item.status === 'pending' && answersText(item)}`}</div>
      <div class="row"><span class="pill ${current ? 'live' : ''}">${current ? 'now' : item.no_vote && item.status === 'closed' ? 'done' : item.status}</span>
      ${meeting.status !== 'ended' && item.status === 'pending' && html`<button data-do="editItem" data-id="${item.id}" aria-label="Edit ${item.title}">Edit</button>`}
      ${meeting.status === 'live' && !current && html`<button data-do="goTo" data-id="${item.id}" aria-label="Go to ${item.title}">Go to</button>`}</div></div>
    ${!current && html`${motionText(item) && html`<div class="small soft">${motionText(item)}</div>`}${itemResult(item, data)}`}
  </div>`
}

// Live count for the item being voted on: who voted which way, who is here and has not, and who is away.
function voteBoard(item, { meeting, people, lots }) {
  const byEntitlement = meeting.basis === 'entitlement'
  const votes = new Map(item.votes.filter((vote) => !vote.excluded).map((vote) => [vote.lot_id, vote.choice]))
  const voted = (choice) => lots.filter((lot) => votes.get(lot.id) === choice)
  const waiting = lots.filter((lot) => lot.represented && !votes.has(lot.id))
  const away = lots.filter((lot) => !lot.represented && !votes.has(lot.id))
  const numbers = (list) => list.length > 0 && `Lot ${list.map((lot) => lot.number).join(', ')}`
  const chase = people.map((person) => ({ person, lots: waiting.filter((lot) => lot.voter_id === person.id) })).filter((row) => row.lots.length)
  const size = (list) => byEntitlement ? totalEntitlement(list) : list.length
  const share = (list) => `width:${(size(list) / size(lots)) * 100}%`
  const tile = (kind, label, list, detail) => html`<div class="tile ${kind}"><div class="label">${label}</div><div class="figure">${list.length}</div>
    ${byEntitlement && html`<div class="small">${totalEntitlement(list)} UE</div>`}<div class="small soft">${detail}</div></div>`
  return html`${item.options.length ? html`${poll(item, { meeting, lots }, (choice) => numbers(voted(choice.key)))}<div class="board two">`
    : html`<div class="bar" aria-hidden="true"><i style="${share(voted('yes'))}"></i><i style="${share(voted('no'))}"></i></div>
    <div class="board">${item.result.choices.map(({ key, label }) => tile(key, label, voted(key), numbers(voted(key))))}`}
      ${tile('wait', item.status === 'open' ? 'Here, still to vote' : 'Here, did not vote', waiting, chase.map((row) => html`<div>${row.person.typed_name ?? row.person.name} (lot ${row.lots.map((lot) => lot.number).join(', ')})</div>`))}
      ${tile('away', 'Not here', away, numbers(away))}</div>
    ${item.status === 'open' && !waiting.length && votes.size > 0 && html`<p class="good">Everyone here has voted.</p>`}
    ${item.changed && html`<p class="warn">Removing invalid proxies changed this result.</p>`}`
}

// The guided run: introduce the item, vote, read out the result, move on.
function managerGuide(data) {
  const { meeting, items } = data
  const index = items.findIndex((item) => item.id === meeting.current_item_id)
  const item = items[index]
  // Carry on down the agenda, then come back to anything skipped.
  const next = [...items.slice(index + 1), ...items.slice(0, index)].find((row) => row.status === 'pending')
  const step = { pending: 0, open: 1, closed: 2 }[item.status]
  const hint = item.no_vote ? 'Nothing to vote on. Move on when you are ready.' : ['Introduce this item and take questions, then open voting.', 'People are voting on their phones.', 'Read out the result, then move on.'][step]
  return html`<section class="card guide">
    <div class="row between"><span class="soft">Item ${index + 1} of ${items.length}</span>
      ${!item.no_vote && html`<ol class="steps">${['Introduce', 'Vote', 'Result'].map((label, i) => html`<li ${i === step && html`aria-current="step"`}>${label}</li>`)}</ol>`}</div>
    <h2>${item.title}</h2>${detailsText(item)}${item.status === 'pending' && !item.no_vote && answersText(item)}
    ${item.status === 'closed' && !item.no_vote && html`<p class="verdict ${tone(item.result.outcome)}">${item.result.outcome.text}</p>`}
    <p>${hint}</p>
    ${!item.no_vote && html`<div class="motion small" role="status"><span class="${item.mover ? 'set' : ''}">Moved: ${item.mover?.name ?? 'waiting'}</span>
      <span class="${item.seconder ? 'set' : ''}">Seconded: ${item.seconder?.name ?? 'waiting'}</span><button class="link" data-do="editMotion" data-id="${item.id}" aria-label="Edit mover and seconder">Edit</button></div>`}
    ${item.status !== 'pending' && !item.no_vote && voteBoard(item, data)}
    <div class="row actions">
      ${item.status === 'pending' && !item.no_vote && html`<button class="main" data-do="item" data-id="${item.id}" data-status="open">Open voting</button>
        ${next && html`<button data-do="goTo" data-id="${next.id}">Skip for now</button>`}`}
      ${item.status === 'open' && html`<button class="main" data-do="item" data-id="${item.id}" data-status="closed">Close voting</button>`}
      ${(item.no_vote || item.status === 'closed') && html`${next ? html`<button class="main" data-do="goTo" data-id="${next.id}">Next: ${next.title}</button>` : html`<button class="main" data-do="end">Conclude meeting</button>`}
        ${!item.no_vote && html`<button data-do="item" data-id="${item.id}" data-status="open">Reopen voting</button>`}`}
    </div></section>`
}

let managerData
function openDialog(title, action, id, fields, removable) {
  dialog.innerHTML = html`<form data-do="${action}"><h2>${title}</h2><input type="hidden" name="id" value="${id}">${fields}
    <div class="row between"><div class="row"><button class="main">Save</button><button type="button" data-do="closeDialog">Cancel</button></div>
    ${removable && html`<button type="button" class="bad" data-do="${action.replace('save', 'remove')}" data-id="${id}">Remove</button>`}</div></form>`.text
  dialog.showModal()
}

function managerPage(data) {
  managerData = data
  rememberManager(data.meeting)
  const { meeting, people, lots, items } = data
  const byEntitlement = meeting.basis === 'entitlement'
  const proxies = lots.filter((lot) => lot.holder_id)
  const here = lots.filter((lot) => lot.represented)
  const ownLot = (person) => lots.find((lot) => lot.owner_id === person.id)
  const presentButton = (person) => meeting.status === 'ended' ? (person.present ? 'Present' : 'Absent')
    : html`<button class="small ${person.present ? 'on' : ''}" aria-pressed="${Boolean(person.present)}" data-do="present" data-id="${person.id}" data-present="${person.present ? '' : 'yes'}">${person.present ? 'Present' : 'Mark present'}</button>`
  const linkButton = (person) => html`<button class="small" data-do="share" data-path="/v/${person.token}" aria-label="Share personal link for ${person.name}">Link</button>`
  const proxyNote = (lot) => lot.proxy_id && html`<div class="small soft">${!lot.holder_id ? 'Proxy link not accepted'
    : `${lot.byProxy ? 'Proxy' : 'Invalid proxy'} to ${lot.holder_lot ? `lot ${lot.holder_lot}` : lot.holder_name}`}</div>`
  // Owners are managed from the lot roll, so absent owners are left out here. Other proxy holders always show.
  const attendance = people.filter((person) => person.present || !ownLot(person))
  return html`
    <div class="row between"><div><p class="eyebrow">AGM manager</p><h1>${meeting.name}</h1>
      <div class="soft">Status: <strong>${{ before: 'not started', live: 'live', ended: 'concluded' }[meeting.status]}</strong>${meeting.status === 'live' && meeting.started_at && html` · started <strong>${clock(meeting.started_at)}</strong>`}</div></div>
      <div class="row">
        ${meeting.status === 'live' && html`<div class="codebox timer"><div><div class="small soft">${meeting.timer_since ? 'Meeting time' : 'Timer stopped'}</div><div class="clock" id="clock">${ticking(timerMs(meeting))}</div></div>
          <button data-do="timer" data-running="${meeting.timer_since ? '' : 'yes'}" aria-label="${meeting.timer_since ? 'Stop' : 'Start'} timer">${meeting.timer_since ? 'Stop' : 'Start'}</button></div>`}
        ${meeting.status !== 'ended' && html`<div class="codebox"><div class="small soft">Meeting code</div><div class="code">${meeting.code}</div></div>`}
        ${meeting.status === 'before' && html`<button class="main" data-do="start">Start meeting</button>`}
        ${meeting.status === 'live' && html`<button data-do="end">Conclude meeting</button>`}
      </div></div>
    ${meeting.status === 'live' && managerGuide(data)}${meeting.status === 'ended' && managerSummary(data)}
    <div class="columns"><div>
      <section class="card"><div class="row between"><h2>Agenda &amp; votes</h2><span class="soft">Count by ${byEntitlement ? 'unit entitlement' : 'one lot, one vote'}</span></div>
        ${items.map((item, index) => managerItem(item, index, data))}
        ${meeting.status !== 'ended' && html`<p class="add"><button data-do="newItem">Add agenda item</button></p>`}</section>
      <section class="card"><div class="row between"><h2>Proxies</h2>${meeting.status === 'before' && html`<span class="small soft">Starting the meeting locks proxies</span>`}</div>
        ${proxies.length === 0 ? html`<p class="soft">No accepted proxies${meeting.status === 'before' && ' yet. People add them when they join, before the meeting starts'}.</p>` : html`<div class="scroll"><table>
          <tr><th>Given by</th><th>Given to</th><th>How</th><th>Check</th></tr>
          ${proxies.map((lot) => html`<tr><td><strong>Lot ${lot.number}</strong><br>${lot.owner_name}</td>
            <td><strong>${lot.holder_lot ? `Lot ${lot.holder_lot}` : 'Not an owner'}</strong><br>${lot.holder_name}</td>
            <td>${lot.declared ? 'Typed by holder' : "Owner's link"}<br><span class="small soft">${new Date(lot.accepted_at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></td>
            <td><div class="row">${['valid', 'invalid'].map((review) => html`<button class="small ${lot.review === review ? 'on' : ''}" aria-pressed="${lot.review === review}"
              data-do="review" data-id="${lot.proxy_id}" data-review="${lot.review === review ? 'unchecked' : review}">${review === 'valid' ? 'Valid' : 'Invalid'}</button>`)}</div></td></tr>`)}
        </table></div>`}</section>
    </div><div>
      <section class="card"><div class="row between"><h2>Attendance</h2><span class="soft">${here.length} of ${lots.length} lots represented</span></div>
        <p class="soft">${people.filter((person) => person.present).length} in the room · ${count(here.filter((lot) => lot.byProxy).length, 'lot')} by proxy${byEntitlement && ` · ${totalEntitlement(here)} of ${totalEntitlement(lots)} UE`}</p>
        ${attendance.map((person) => {
          const own = ownLot(person)
          const held = proxies.filter((lot) => lot.holder_id === person.id && lot.byProxy)
          return html`<div class="person"><div class="row between"><span><strong>${person.typed_name ?? person.name}</strong>${person.typed_name && nameWords(person.typed_name) !== nameWords(person.name) && html` <span class="small soft">Roll says ${person.name}</span>`}</span>${!own && html`<div class="row">${presentButton(person)}${linkButton(person)}</div>`}</div>
            <div class="row">${own && html`<span class="pill live">Lot ${own.number} · ${own.byProxy ? `proxy to ${own.holder_lot ? `lot ${own.holder_lot}` : own.holder_name}` : 'present'}</span>`}
            ${held.map((lot) => html`<span class="pill ${person.present ? 'live' : ''}">Lot ${lot.number} · proxy for ${lot.owner_name}</span>`)}</div></div>`
        })}</section>
      <section class="card"><div class="row between"><h2>Lot roll</h2>${byEntitlement && html`<span class="small soft">Entitlement is manager-only</span>`}</div>
        <div class="scroll"><table><tr><th>Lot</th><th>Owner</th>${byEntitlement && html`<th class="num">UE</th>`}<th>Attendance</th></tr>
        ${people.filter(ownLot).map((person) => html`<tr><td><strong>${ownLot(person).number}</strong></td><td>${person.name}${proxyNote(ownLot(person))}</td>${byEntitlement && html`<td class="num">${ownLot(person).entitlement}</td>`}
          <td><div class="row">${presentButton(person)}${linkButton(person)}
            ${meeting.status !== 'ended' && html`<button class="small" data-do="editLot" data-id="${ownLot(person).id}" aria-label="Edit lot ${ownLot(person).number}">Edit</button>`}</div></td></tr>`)}</table></div>
        ${meeting.status !== 'ended' && html`<form class="add" data-do="addLot">
          <label class="short">Lot <input id="new-number" name="number" autocomplete="off" required></label>
          <label>Owner <input id="new-name" name="name" autocomplete="off" required></label>
          ${byEntitlement && html`<label class="short">UE <input id="new-entitlement" name="entitlement" type="number" min="0" step="any" required></label>`}
          <button>Add</button></form>`}</section>
    </div></div>`
}
function startManager() {
  root.classList.add('wide')
  actions.start = () => confirm('Start the meeting? Proxies not accepted by now will not count.') && send('/start', 'POST')
  actions.goTo = async ({ id }) => {
    await send('/current', 'POST', { itemId: Number(id) })
    scrollTo({ top: 0 })
  }
  actions.end = () => {
    const left = managerData.items.filter((item) => item.status === 'pending' && !item.no_vote).length
    return confirm(`${left ? `${count(left, 'item')} not voted on. ` : ''}Conclude the meeting? Voting cannot be reopened.`) && send('/end', 'POST')
  }
  actions.item = ({ id, status }) => send(`/items/${id}`, 'POST', { status })
  actions.review = ({ id, review }) => send(`/proxies/${id}`, 'POST', { review })
  actions.present = ({ id, present }) => send(`/people/${id}`, 'POST', { present: Boolean(present) })
  // Number('') is 0, which the server rejects, so a blank entitlement cannot slip through.
  const lotFields = ({ entitlement, ...lot }) => entitlement === undefined ? lot : { ...lot, entitlement: Number(entitlement) }
  const add = async (path, body, form) => {
    await api(base + path, 'POST', body)
    form.reset()
    await actions.update()
  }
  const change = async (path, method, body) => {
    await api(base + path, method, body)
    dialog.close()
    await actions.update()
  }
  actions.closeDialog = () => dialog.close()
  actions.newItem = () => openDialog('Add agenda item', 'addItem', '', itemFields())
  actions.addItem = (entry, form) => change('/items', 'POST', readFields(form))
  actions.addLot = (entry, form) => add('/lots', lotFields(entry), form)
  actions.editMotion = ({ id }) => {
    const item = managerData.items.find((row) => row.id === Number(id))
    const { people, lots } = managerData
    const names = people.filter((person) => person.present).map((person) => {
      const own = lots.find((lot) => lot.owner_id === person.id)
      return `${person.typed_name ?? person.name}${own ? ` (Lot ${own.number})` : ''}`
    })
    const field = (role, label) => html`<label>${label} <input name="${role}" list="movers" value="${item[role]?.name ?? ''}" autocomplete="off"></label>`
    openDialog('Mover and seconder', 'saveMotion', id, html`<p class="soft">${item.title}</p>${field('mover', 'Moved by')}${field('seconder', 'Seconded by')}
      <datalist id="movers">${['Chairperson', ...names].map((name) => html`<option value="${name}"></option>`)}</datalist>`)
  }
  actions.saveMotion = ({ id, mover, seconder }) => change(`/items/${id}/motion`, 'PUT', { mover, seconder })
  actions.editItem = ({ id }) => {
    const item = managerData.items.find((row) => row.id === Number(id))
    openDialog('Edit agenda item', 'saveItem', id, html`${itemFields({ ...item, noVote: Boolean(item.no_vote) })}
      ${item.votes.length > 0 && html`<p class="warn">${count(item.votes.length, 'early choice')} will be cleared if you change this.</p>`}
      ${(item.mover || item.seconder) && html`<p class="warn">The mover and seconder will be cleared if you change this.</p>`}`, true)
  }
  actions.saveItem = (entry, form) => change(`/items/${entry.id}`, 'PATCH', readFields(form))
  actions.removeItem = ({ id }) => confirm('Remove this agenda item?') && change(`/items/${id}`, 'DELETE')
  actions.editLot = ({ id }) => {
    const { meeting, lots } = managerData
    const lot = lots.find((row) => row.id === Number(id))
    const before = meeting.status === 'before'
    openDialog(`Edit lot ${lot.number}`, 'saveLot', id, html`
      <label>Lot number <input name="number" value="${lot.number}" required></label>
      <label>Owner name <input name="name" value="${lot.owner_name}" required></label>
      ${meeting.basis === 'entitlement' && (before
        ? html`<label>Unit entitlement <input name="entitlement" type="number" min="0" step="any" value="${lot.entitlement}" required></label>`
        : html`<p class="soft">Unit entitlement ${lot.entitlement}, locked once the meeting starts.</p>`)}`, before)
  }
  actions.saveLot = ({ id, ...entry }) => change(`/lots/${id}`, 'PATCH', lotFields(entry))
  actions.removeLot = ({ id }) => confirm('Remove this lot? Its owner can no longer join or vote.') && change(`/lots/${id}`, 'DELETE')
  actions.timer = ({ running }) => send('/timer', 'POST', { running: Boolean(running) })
  setInterval(() => {
    const clockFace = document.querySelector('#clock')
    if (clockFace) clockFace.textContent = ticking(timerMs(managerData.meeting))
  }, 250)
  live(managerPage)
}

// Voter

function voterProxy({ meeting, ownLot }) {
  const { proxy } = ownLot
  const before = meeting.status === 'before'
  if (!proxy) return
  const holder = `${proxy.holder}${proxy.holderLot ? ` (Lot ${proxy.holderLot})` : ''}`
  if (proxy.holder && proxy.review === 'invalid') return html`<div class="card"><p class="warn">The AGM manager marked your proxy to ${holder} invalid.</p></div>`
  if (proxy.holder) {
    return html`<div class="card"><h3>${holder} ${proxy.declared ? 'says they vote' : 'votes'} for Lot ${ownLot.number}</h3>
      ${before ? html`<p>${proxy.declared ? 'Not right? Cancel it.' : 'Nothing else to do.'}</p><button class="full" data-do="cancelProxy">Cancel, I'll vote myself</button>`
        : meeting.status === 'live' && html`<p>Want to vote yourself? Ask the AGM manager.</p>`}</div>`
  }
  return before ? html`<div class="card"><h3>Send your proxy</h3><p>Share this link with the person voting for Lot ${ownLot.number}. They must accept before the meeting starts.</p>
      <div class="stack"><button class="main full" data-do="share" data-path="/p/${proxy.token}">Share proxy link</button>
      <button class="quiet full" data-do="cancelProxy">Cancel, I'll vote myself</button></div></div>`
    : html`<div class="card"><p class="warn">Nobody accepted your proxy in time, so you still vote for Lot ${ownLot.number}.</p></div>`
}

// What this person needs to know first. The agenda cards below do the rest.
function voterStatus({ meeting, person, ownLot, votingLots, items }) {
  if (meeting.status === 'ended') return html`<div class="card"><h3>The meeting has concluded</h3><p>Thanks for taking part. Results are below.</p></div>`
  if (!votingLots.length) return !ownLot && html`<div class="card"><h3>You have no lots to vote for</h3><p>Ask the AGM manager if that looks wrong.</p></div>`
  const lots = html`<div class="row">${votingLots.map((lot) => html`<span class="pill live">Lot ${lot.number}${lot.proxyFor && ' · proxy'}</span>`)}</div>`
  if (!person.present) {
    // Someone sending their proxy is not attending, so do not ask them to check in.
    if (meeting.status === 'before' && ownLot?.proxy && votingLots.length === 1) return
    const open = items.some((item) => item.status === 'open')
    return html`<div class="card"><h3>${open ? 'Voting is open' : 'Are you at the meeting?'}</h3><div class="stack">${lots}<button class="main full big" data-do="here">I'm here</button></div></div>`
  }
  if (meeting.status === 'before') {
    const motions = items.filter((item) => !item.noVote)
    const chosen = motions.filter((item) => votingLots.every((lot) => item.myVotes[lot.id])).length
    return html`<div class="card"><h3>You're checked in</h3>
      <p>Have your say below. Choices count when the manager opens voting on each item, and you can change them until it closes.</p>
      <div class="row between">${lots}<span class="small soft">${chosen} of ${motions.length} chosen</span></div></div>`
  }
}

function choiceButtons(item, lots, id) {
  const picks = new Set(lots.map((lot) => item.myVotes[lot.id]))
  const picked = picks.size === 1 ? [...picks][0] : undefined
  const about = lots.length === 1 ? `lot ${lots[0].number}` : 'all your lots'
  return html`<div class="vote ${item.custom ? 'list' : ''}" role="group" aria-label="Your vote for ${about}">${item.choices.map(({ key, label }, i) => html`
    <button class="${item.custom ? 'pick' : key}" id="${id}-${i}" aria-pressed="${picked === key}" data-do="vote" data-item="${item.id}" data-lots="${lots.map((lot) => lot.id).join()}" data-choice="${key}">${picked === key && '✓ '}${label}</button>`)}</div>`
}

// How many lots chose each answer. The server sends counts once this person has voted, or voting has closed.
function voterResult(item, { meeting, votingLots }) {
  const mine = votingLots.map((lot) => item.myVotes[lot.id])
  const voted = Object.values(item.counts).reduce((total, lots) => total + lots, 0)
  const title = { pending: 'Choices so far', open: 'Live results', closed: 'Final result' }[item.status]
  return html`<div class="tally"><div class="row between small"><strong>${title}</strong><span class="soft">${voted} of ${meeting.lotCount} lots ${item.status === 'pending' ? 'chosen' : 'voted'}</span></div>
    ${item.choices.map(({ key, label }) => html`<div class="count-row ${item.custom ? 'pick' : key}">
      <i style="width:${(item.counts[key] / meeting.lotCount) * 100}%" aria-hidden="true"></i>
      <span>${label}${mine.includes(key) && html` <span class="small">✓ ${mine.every((choice) => choice === key) ? 'Your vote' : `Your vote for ${count(mine.filter((choice) => choice === key).length, 'lot')}`}</span>`}</span><strong>${item.counts[key]}</strong></div>`)}
    ${meeting.weighted && html`<p class="small soft">Shown by number of lots. This meeting decides by unit entitlement, so the result can differ.</p>`}</div>`
}

function myVote(item, votingLots) {
  const cast = votingLots.filter((lot) => item.myVotes[lot.id])
  const answer = (lot) => item.choices.find((choice) => choice.key === item.myVotes[lot.id]).label
  if (!cast.length) return votingLots.length > 0 && 'You did not vote'
  if (votingLots.length === 1) return `You voted ${answer(cast[0])}`
  return `You voted ${cast.map((lot) => `${answer(lot)} for lot ${lot.number}`).join(', ')}`
}

// Move or second the item being discussed. Once voting closes this only says who did.
function voterMotion(item, canAct) {
  const button = (role, label) => html`<button class="small" data-do="motion" data-item="${item.id}" data-role="${role}" data-on="yes">${label}</button>`
  const mine = canAct && ['mover', 'seconder'].find((role) => item[role]?.me)
  if (!canAct && !item.mover && !item.seconder) return
  return html`<div class="motion small">${motionText(item) && html`<span>${motionText(item)}</span>`}
    ${mine ? html`<button class="link" data-do="motion" data-item="${item.id}" data-role="${mine}" data-on="">Undo</button>`
      : canAct && (!item.mover ? button('mover', 'Move this motion') : !item.seconder && button('seconder', 'Second this motion'))}</div>`
}

function voterItem(item, data) {
  const { meeting, person, votingLots, items } = data
  const now = meeting.status === 'live' && item.id === meeting.currentItemId
  const canChoose = !item.noVote && meeting.status !== 'ended' && item.status !== 'closed' && person.present && votingLots.length > 0
  const done = votingLots.filter((lot) => item.myVotes[lot.id]).length
  const lotName = (lot) => html`<div class="lot"><strong>Lot ${lot.number}</strong> <span class="soft">${lot.proxyFor ? `proxy for ${lot.proxyFor}` : 'your lot'}</span></div>`
  const perLot = () => votingLots.map((lot) => html`${lotName(lot)}${choiceButtons(item, [lot], `vote-${item.id}-${lot.id}`)}`)
  const note = item.status === 'open'
    ? done ? `${done} of ${votingLots.length} lots voted` : 'Tap to vote.'
    : done ? `Chosen for ${done} of ${votingLots.length} lots` : now && 'Choose now, or wait until voting opens.'
  const answers = () => votingLots.length === 1 ? choiceButtons(item, votingLots, `vote-${item.id}`)
    : item.status === 'open' ? html`${votingLots.length > 2 && html`<div class="lot"><strong>All ${votingLots.length} lots</strong></div>${choiceButtons(item, votingLots, `all-${item.id}`)}`}${perLot()}`
    : html`<div class="lot"><strong>All ${votingLots.length} lots</strong></div>${choiceButtons(item, votingLots, `all-${item.id}`)}
      <details id="split-${item.id}"><summary>Choose per lot</summary>${perLot()}</details>`
  return html`<article class="card agenda-item ${now ? 'open' : ''}" ${now && html`id="now"`}>
    <div class="row between"><span class="soft small">Item ${items.indexOf(item) + 1} of ${items.length}</span>
      ${item.noVote && !now ? html`<span class="small soft">No vote needed</span>` : item.status === 'closed' ? html`<strong class="${tone(item.outcome)}">${item.outcome.text}</strong>`
        : item.status === 'open' ? html`<span class="pill live">Voting open</span>`
        : now ? html`<span class="pill live">Being discussed</span>`
        : meeting.status === 'ended' && html`<span class="pill">Not voted on</span>`}</div>
    <h3>${item.title}</h3>${now ? detailsText(item) : foldedDetails(item)}
    ${item.counts && !(meeting.status === 'ended' && item.status === 'pending') && voterResult(item, data)}
    ${canChoose && (done === votingLots.length
      ? html`<details class="change" id="change-${item.id}"><summary>Change my vote</summary>${answers()}<p class="small soft">${item.status === 'pending' && 'Counts when voting opens. '}You can change it until voting closes.</p></details>`
      : html`${answers()}${note && html`<p class="small soft">${note}</p>`}`)}
    ${!item.noVote && voterMotion(item, now && canChoose)}
    ${item.status === 'closed' && !item.noVote && (votingLots.length > 1 || !done) && html`<p class="small soft">${myVote(item, votingLots)}</p>`}
  </article>`
}

// Before the meeting only: the less common things, folded away.
function voterMore({ person, ownLot }) {
  return html`<div class="more">
    ${person.present && html`<details id="holding"><summary>Add a proxy I hold</summary>
      <form class="add" data-do="addHolding"><input id="holding-lots" name="proxies" aria-label="Lots you hold a proxy for" placeholder="Lot number, e.g. 3" autocomplete="off" required><button>Add</button></form></details>`}
    ${person.present && ownLot && !ownLot.proxy && html`<details id="giving"><summary>Give my proxy to someone</summary>
      <p>They vote for Lot ${ownLot.number} instead of you, and must accept before the meeting starts.</p><button class="full" data-do="createProxy">Create proxy link</button></details>`}
  </div>`
}

function voterAgenda(data) {
  const { meeting, items, provisional } = data
  const section = (title, list) => list.length > 0 && html`<h2 class="group">${title}</h2>${list.map((item) => voterItem(item, data))}`
  const rest = items.filter((item) => item.id !== meeting.currentItemId)
  const closed = items.filter((item) => item.status === 'closed')
  return html`${meeting.status === 'live' ? html`${section('Coming up', rest.filter((item) => item.status === 'pending'))}${section('Done', rest.filter((item) => item.status === 'closed'))}`
    : section(meeting.status === 'ended' ? 'Results' : 'Agenda', items)}
    ${provisional && closed.length > 0 && html`<p class="small soft">Results are provisional until proxies are checked.</p>`}`
}

// Stays at the top while scrolling, so people always know where the room is up to.
function nowBar({ meeting, items }) {
  const item = items.find((row) => row.id === meeting.currentItemId)
  return html`<a class="now-bar" href="#now"><span class="small">Now on item ${items.indexOf(item) + 1} of ${items.length}${item.status === 'open' ? ' · voting open' : item.status === 'closed' && !item.noVote ? ' · voting closed' : ''}</span><strong>${item.title}</strong></a>`
}

function voterPage(data) {
  const { meeting, person, ownLot, votingLots, items } = data
  remember(meeting, { token, name: person.name, lot: ownLot?.number })
  const open = meeting.status === 'live' && items.find((item) => item.status === 'open')
  const toVote = open && votingLots.some((lot) => !open.myVotes[lot.id])
  document.title = toVote ? 'Vote now · Strata Town' : 'Strata Town'
  return html`<h1>${meeting.name}</h1>
    <div class="row between who"><span class="soft">${person.name}${ownLot && `, Lot ${ownLot.number}`}</span>
      ${meeting.status === 'before' && html`<button class="quiet small" data-do="leave">Change</button>`}</div>
    ${meeting.status === 'live' && nowBar(data)}
    ${voterStatus(data)}
    ${meeting.status === 'live' && voterItem(items.find((item) => item.id === meeting.currentItemId), data)}
    ${ownLot && voterProxy(data)}${voterAgenda(data)}${meeting.status === 'before' && voterMore(data)}`
}
function startVoter() {
  actions.here = () => send('/present', 'POST')
  actions.createProxy = () => send('/proxy', 'POST')
  actions.cancelProxy = () => confirm('Cancel this proxy?') && send('/proxy', 'DELETE')
  actions.addHolding = async (entry, form) => {
    await api(`${base}/holding`, 'POST', entry)
    form.reset()
    await actions.update()
  }
  actions.leave = async () => {
    if (!confirm('Start again with a different name or lot? Any proxy you hold is released.')) return
    await api(`${base}/leave`, 'POST')
    forget(token)
    location.href = '/join'
  }
  actions.motion = ({ item, role, on }) => send('/motion', 'POST', { itemId: Number(item), role, on: Boolean(on) })
  actions.vote = async ({ item, lots, choice }) => {
    for (const lot of lots.split(',')) await api(`${base}/vote`, 'POST', { itemId: Number(item), lotId: Number(lot), choice })
    const change = document.getElementById(`change-${item}`)
    if (change?.querySelectorAll('.vote').length === 1) change.open = false // Several lots may need several changes.
    await actions.update()
  }
  live(voterPage)
}

// Proxy invitation

function proxyPage({ meeting, lot, owner, accepted }) {
  const known = JSON.parse(localStorage.getItem(`voter-${meeting.id}`))
  const closed = accepted ? 'This proxy has already been accepted.'
    : meeting.status !== 'before' && 'The meeting has started, so this proxy does not count.'
  return html`<p class="eyebrow">${meeting.name}</p><h1>Vote for Lot ${lot}</h1>
    <p>${owner} has asked you to vote for them.</p>
    ${closed ? html`<p class="warn">${closed}</p>`
      : known ? html`<button class="main full big" data-do="acceptKnown" data-token="${known.token}">Accept as ${known.name}${known.lot && `, Lot ${known.lot}`}</button>`
      : html`<form class="join" data-do="acceptNew">
        <label>Your name <input id="my-name" name="name" autocomplete="name" required></label>
        <label>Your own lot <span class="soft">(if you have one)</span> <input id="my-lot" name="lot" autocomplete="off" placeholder="e.g. 5"></label>
        <button class="main full big">Accept proxy</button></form>`}`
}
function startProxy() {
  const accept = async (body) => {
    const accepted = await api(`${base}/accept`, 'POST', body)
    location.href = `/v/${accepted.token}`
  }
  actions.acceptKnown = (button) => accept({ voterToken: button.token })
  actions.acceptNew = accept
  live(proxyPage)
}

actions.share = ({ path }) => share(location.origin + path)
const pages = { '': homePage, join: joinPage, manage: managePage, new: newPage, m: startManager, v: startVoter, p: startProxy }
pages[page]()
