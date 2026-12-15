import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { randomBytes, randomInt } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { PdfError, readAgendaPdf } from './agendaPdf.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const newToken = () => randomBytes(16).toString('base64url')
const now = () => new Date().toISOString()

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
function check(condition, message, status = 400) {
  if (!condition) throw new HttpError(status, message)
}

const SCHEMA = readFileSync(path.join(here, 'schema.sql'), 'utf8')

// Codes and passwords this short are guessable, so limit wrong tries per address.
function wrongTries(max, minutes, message) {
  const tries = new Map()
  const recent = (ip) => (tries.get(ip) ?? []).filter((time) => time > Date.now() - minutes * 60_000)
  return {
    check: (ip) => check(recent(ip).length < max, message, 429),
    add: (ip) => tries.set(ip, [...recent(ip), Date.now()]),
  }
}

export function createApp(dbFile, { managerPassword, readPdf = readAgendaPdf } = {}) {
  const db = new DatabaseSync(dbFile)
  db.exec(SCHEMA)
  const get = (sql, ...args) => db.prepare(sql).get(...args)
  const all = (sql, ...args) => db.prepare(sql).all(...args)
  const run = (sql, ...args) => db.prepare(sql).run(...args)
  function transaction(fn) {
    db.exec('BEGIN')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  const findMeeting = (token) => {
    const meeting = get('SELECT * FROM meeting WHERE token = ?', token)
    check(meeting, 'Meeting not found', 404)
    return meeting
  }
  const findVoter = (token) => {
    const person = get('SELECT * FROM person WHERE token = ?', token)
    check(person, 'This link is not valid', 404)
    return { person, meeting: get('SELECT * FROM meeting WHERE id = ?', person.meeting_id) }
  }
  const findInvite = (token) => {
    const proxy = get('SELECT * FROM proxy WHERE token = ?', token)
    check(proxy, 'This proxy link was cancelled or is not valid', 404)
    const lot = get('SELECT * FROM lot WHERE id = ?', proxy.lot_id)
    return { proxy, lot, meeting: get('SELECT * FROM meeting WHERE id = ?', lot.meeting_id) }
  }

  // Codes are unique among meetings that have not ended, so four digits never run out.
  function newCode() {
    const used = new Set(all("SELECT code FROM meeting WHERE status != 'ended'").map((row) => row.code))
    check(used.size < 10000, 'Too many meetings in progress', 503)
    let code
    do code = String(randomInt(10000)).padStart(4, '0')
    while (used.has(code))
    return code
  }

  const wrongCodes = wrongTries(10, 1, 'Too many wrong codes. Wait a minute and try again')
  function findMeetingByCode(ip, code) {
    wrongCodes.check(ip)
    const meeting = get("SELECT * FROM meeting WHERE code = ? AND status != 'ended'", String(code ?? '').trim())
    if (!meeting) {
      wrongCodes.add(ip)
      throw new HttpError(404, 'No meeting with that code')
    }
    return meeting
  }

  // Every lot, with the one person currently entitled to vote for it.
  function loadLots(meetingId) {
    return all(`
      SELECT lot.*, owner.name AS owner_name, owner.joined AS owner_joined, proxy.id AS proxy_id, proxy.token AS proxy_token,
        proxy.holder_id, COALESCE(holder.typed_name, holder.name) AS holder_name, holder_lot.number AS holder_lot, proxy.accepted_at, proxy.review, proxy.declared
      FROM lot JOIN person owner ON owner.id = lot.owner_id
      LEFT JOIN proxy ON proxy.lot_id = lot.id LEFT JOIN person holder ON holder.id = proxy.holder_id
      LEFT JOIN lot holder_lot ON holder_lot.owner_id = holder.id
      WHERE lot.meeting_id = ? ORDER BY lot.id`, meetingId)
      .map((lot) => {
        const byProxy = Boolean(lot.holder_id) && lot.review !== 'invalid'
        return { ...lot, byProxy, voter_id: byProxy ? lot.holder_id : lot.owner_id }
      })
  }

  const STANDARD = [{ key: 'yes', label: 'Yes' }, { key: 'no', label: 'No' }, { key: 'abstain', label: 'Abstain' }]
  const choicesFor = (options) => options.length ? options.map((label) => ({ key: label, label })) : STANDARD

  function tally(options, votes, basis) {
    const choices = choicesFor(options).map((choice) => {
      const cast = votes.filter((vote) => vote.choice === choice.key)
      return { ...choice, lots: cast.length, entitlement: cast.reduce((total, vote) => total + vote.entitlement, 0) }
    })
    const unit = basis === 'lot' ? 'lots' : 'entitlement'
    return { choices, outcome: options.length ? mostVotes(choices, unit) : motion(choices, unit) }
  }
  function motion([yes, no], unit) {
    return yes[unit] > no[unit] ? { kind: 'carried', text: 'Carried' } : { kind: 'lost', text: 'Not carried' }
  }
  function mostVotes(choices, unit) {
    const top = Math.max(...choices.map((choice) => choice[unit]))
    if (!top) return { kind: 'none', text: 'No votes' }
    const winners = choices.filter((choice) => choice[unit] === top).map((choice) => choice.label)
    return winners.length > 1 ? { kind: 'tied', text: `Tied: ${winners.join(', ')}` } : { kind: 'chosen', text: `Most votes: ${winners[0]}` }
  }

  // Votes cast under a proxy marked invalid stay on record but are not counted.
  function loadItems(meeting) {
    const votes = all(`
      SELECT vote.*, lot.number, lot.entitlement, COALESCE(person.typed_name, person.name) AS cast_by,
        COALESCE(proxy.review = 'invalid', 0) AS excluded
      FROM vote JOIN lot ON lot.id = vote.lot_id JOIN person ON person.id = vote.person_id
      LEFT JOIN proxy ON proxy.id = vote.proxy_id WHERE lot.meeting_id = ? ORDER BY lot.id`, meeting.id)
    const motions = all('SELECT motion.* FROM motion JOIN item ON item.id = motion.item_id WHERE item.meeting_id = ?', meeting.id)
    return all('SELECT * FROM item WHERE meeting_id = ? ORDER BY id', meeting.id).map((row) => {
      const role = (name) => motions.find((motion) => motion.item_id === row.id && motion.role === name) ?? null
      const item = { ...row, mover: role('mover'), seconder: role('seconder') }
      const cast = votes.filter((vote) => vote.item_id === item.id)
      const options = JSON.parse(item.options)
      if (item.no_vote) return { ...item, options, votes: [], result: { choices: [], outcome: { kind: 'noted', text: 'No vote needed' } }, changed: false }
      const result = tally(options, cast.filter((vote) => !vote.excluded), meeting.basis)
      const changed = result.outcome.text !== tally(options, cast, meeting.basis).outcome.text
      return { ...item, options, votes: cast, result, changed }
    })
  }

  // People type lots freely: "5", "Lot 5", "lots 3 and 5". Words without a digit are ignored unless they are a lot.
  function readLots(text, lots) {
    const found = new Set()
    for (const part of String(text ?? '').toLowerCase().split(/[\s,;&]+/)) {
      const word = part.replace(/^(lots?|units?)(?=\d|$)/, '')
      const lot = lots.find((row) => row.number.toLowerCase() === word)
      check(lot || !/\d/.test(word), `Lot ${word} is not on the roll. Check with the AGM manager`, 404)
      if (lot) found.add(lot)
    }
    return [...found]
  }

  // Turns a typed name and optional lot into a person. Each lot can be taken once.
  function enter(meeting, { name, lot }) {
    check(typeof name === 'string' && name.trim(), 'Enter your name')
    if (!String(lot ?? '').trim()) {
      const { lastInsertRowid } = run('INSERT INTO person (meeting_id, token, name, joined) VALUES (?, ?, ?, 1)', meeting.id, newToken(), name.trim())
      return get('SELECT * FROM person WHERE id = ?', lastInsertRowid)
    }
    const own = readLots(lot, loadLots(meeting.id))
    check(own.length === 1, 'Enter one lot number as your own')
    check(!own[0].owner_joined, `Lot ${own[0].number} has already joined. Ask the AGM manager for your personal link`, 409)
    run('UPDATE person SET joined = 1, typed_name = ? WHERE id = ?', name.trim(), own[0].owner_id)
    return get('SELECT * FROM person WHERE id = ?', own[0].owner_id)
  }

  function declareProxies(meeting, person, text) {
    if (!String(text ?? '').trim()) return
    check(meeting.status === 'before', 'The meeting has started, so new proxies do not count. Clear the proxy box to join', 409)
    const lots = readLots(text, loadLots(meeting.id))
    check(lots.length, 'Enter the lot number you hold a proxy for')
    for (const lot of lots) {
      check(lot.owner_id !== person.id, `Lot ${lot.number} is your own lot`)
      if (lot.holder_id === person.id) continue
      check(!lot.holder_id, `Lot ${lot.number} already has a proxy. Ask the AGM manager`, 409)
      check(!lot.owner_joined || lot.proxy_id, `The owner of lot ${lot.number} has already joined`, 409)
      clearLotVotes(lot.id)
      run(`INSERT INTO proxy (lot_id, token, holder_id, accepted_at, declared) VALUES (?, ?, ?, ?, 1)
        ON CONFLICT (lot_id) DO UPDATE SET holder_id = excluded.holder_id, accepted_at = excluded.accepted_at, declared = 1`,
        lot.id, newToken(), person.id, now())
    }
  }

  const cleanItem = ({ title, details, summary, options = [], noVote = false } = {}) => {
    check(typeof title === 'string' && title.trim(), 'Agenda items need a title')
    check(Array.isArray(options), 'Answers must be a list')
    const answers = options.map((option) => String(option ?? '').trim()).filter(Boolean)
    check(answers.length !== 1, `"${title.trim()}" needs at least 2 answers`)
    check(answers.length <= 10, `"${title.trim()}" can have up to 10 answers`)
    check(new Set(answers.map((answer) => answer.toLowerCase())).size === answers.length, `"${title.trim()}" has the same answer twice`)
    return { title: title.trim(), details: String(details ?? '').trim(), summary: String(summary ?? '').trim(), options: JSON.stringify(noVote ? [] : answers), no_vote: Number(Boolean(noVote)) }
  }
  const addItem = (meetingId, input) => {
    const item = cleanItem(input)
    run('INSERT INTO item (meeting_id, title, details, summary, options, no_vote) VALUES (?, ?, ?, ?, ?, ?)', meetingId, item.title, item.details, item.summary, item.options, item.no_vote)
  }

  // People can choose before voting opens. Those choices go when the question or the lot's voter changes.
  // The mover and seconder go with the question too, since they backed the old wording.
  const clearItem = (itemId) => {
    run('DELETE FROM vote WHERE item_id = ?', itemId)
    run('DELETE FROM motion WHERE item_id = ?', itemId)
  }
  const clearLotVotes = (lotId) => run('DELETE FROM vote WHERE lot_id = ?', lotId)

  // lotId is the lot being edited, so it does not clash with its own number.
  function cleanLot(meeting, { number, name, entitlement } = {}, lotId = 0) {
    check(typeof number === 'string' && number.trim() && typeof name === 'string' && name.trim(),
      'Every lot needs a number and an owner name')
    const lot = { number: number.trim(), name: name.trim(), entitlement: null }
    if (meeting.basis === 'entitlement') {
      check(Number.isFinite(entitlement) && entitlement > 0, `Lot ${lot.number} needs a unit entitlement`)
      lot.entitlement = entitlement
    }
    check(!get('SELECT id FROM lot WHERE meeting_id = ? AND number = ? AND id != ?', meeting.id, lot.number, lotId),
      `Lot ${lot.number} is listed twice`)
    return lot
  }

  function addLot(meeting, input) {
    const lot = cleanLot(meeting, input)
    const owner = run('INSERT INTO person (meeting_id, token, name) VALUES (?, ?, ?)', meeting.id, newToken(), lot.name).lastInsertRowid
    run('INSERT INTO lot (meeting_id, number, owner_id, entitlement) VALUES (?, ?, ?, ?)', meeting.id, lot.number, owner, lot.entitlement)
  }

  const app = express()
  // Behind a web server on the same machine or network, req.ip is the visitor, not that server.
  app.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal'])
  app.use(express.json())
  // Hosts such as SiteGround cache replies that do not say otherwise, which would freeze live votes.
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next() })

  // Creating meetings and reading PDFs needs the manager password. Entering it sets a cookie for 12 hours.
  const SIGNED_IN_MS = 12 * 3_600_000
  const wrongPasswords = wrongTries(10, 15, 'Too many wrong passwords. Wait 15 minutes and try again')
  const signedIn = new Map() // cookie value to when it expires
  const isManager = (req) => signedIn.get(req.headers.cookie?.match(/(?:^|; )manager=([\w-]+)/)?.[1]) > Date.now()
  const managerOnly = (req, res, next) => {
    check(isManager(req), 'Your sign-in has ended. Open New meeting in another tab, enter the password, then try again here', 401)
    next()
  }
  app.get('/api/manager', (req, res) => res.json({ signedIn: isManager(req) }))
  app.post('/api/manager', (req, res) => {
    check(managerPassword, 'No manager password is set on the server', 503)
    wrongPasswords.check(req.ip)
    if (req.body?.password !== managerPassword) {
      wrongPasswords.add(req.ip)
      throw new HttpError(403, 'Wrong password')
    }
    const value = newToken()
    signedIn.set(value, Date.now() + SIGNED_IN_MS)
    res.cookie('manager', value, { httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: SIGNED_IN_MS })
    res.json({})
  })

  // Each read costs money, so cap how many can run in an hour.
  let pdfReads = []
  app.post('/api/agenda-pdf', managerOnly, express.raw({ type: 'application/pdf', limit: '20mb' }), async (req, res) => {
    check(Buffer.isBuffer(req.body) && req.body.subarray(0, 1024).includes('%PDF-'), 'That file is not a PDF')
    pdfReads = pdfReads.filter((time) => time > Date.now() - 3_600_000)
    check(pdfReads.length < 30, 'Too many PDFs read in the last hour. Try again later', 429)
    pdfReads.push(Date.now())
    try {
      const { meetingName, items } = await readPdf(req.body)
      res.json({ meetingName, items: items.map(({ answers, ...item }) => ({ ...item, custom: answers === 'custom', noVote: answers === 'none', options: answers === 'custom' ? item.options : [] })) })
    } catch (error) {
      throw error instanceof PdfError ? new HttpError(502, error.message) : error
    }
  })

  app.post('/api/meetings', managerOnly, (req, res) => {
    const { name, basis, lots, items } = req.body ?? {}
    check(typeof name === 'string' && name.trim(), 'Meeting name is required')
    check(['lot', 'entitlement'].includes(basis), 'Choose how votes are counted')
    check(Array.isArray(lots) && lots.length, 'Add at least one lot')
    check(Array.isArray(items) && items.length, 'Add at least one agenda item')
    const token = newToken()
    transaction(() => {
      const id = run('INSERT INTO meeting (token, code, name, basis) VALUES (?, ?, ?, ?)', token, newCode(), name.trim(), basis).lastInsertRowid
      for (const lot of lots) addLot({ id, basis }, lot ?? {})
      for (const item of items) addItem(id, item ?? {})
    })
    res.status(201).json({ token })
  })

  // Join: one form with the code, a name, an optional lot and any proxies held.

  app.post('/api/join', (req, res) => {
    const meeting = findMeetingByCode(req.ip, req.body?.code)
    const { name, lot, proxies, attending } = req.body
    check(typeof attending === 'boolean', 'attending must be true or false')
    const token = transaction(() => {
      if (attending) {
        check(String(lot ?? '').trim() || String(proxies ?? '').trim(), 'Enter your lot, or the lot you hold a proxy for')
        const person = enter(meeting, { name, lot })
        declareProxies(meeting, person, proxies)
        run('UPDATE person SET present = 1 WHERE id = ?', person.id)
        return person.token
      }
      check(meeting.status === 'before', 'Proxies closed when the meeting started', 409)
      check(String(lot ?? '').trim(), 'Enter your lot number to give your proxy')
      const person = enter(meeting, { name, lot })
      run('INSERT INTO proxy (lot_id, token) SELECT id, ? FROM lot WHERE owner_id = ? ON CONFLICT (lot_id) DO NOTHING', newToken(), person.id)
      return person.token
    })
    res.json({ token })
  })

  // Manager

  app.get('/api/m/:token', (req, res) => {
    const meeting = findMeeting(req.params.token)
    const people = all('SELECT * FROM person WHERE meeting_id = ? ORDER BY id', meeting.id)
    const present = new Set(people.filter((person) => person.present).map((person) => person.id))
    const lots = loadLots(meeting.id).map((lot) => ({ ...lot, represented: present.has(lot.voter_id) }))
    res.json({ meeting, people, lots, items: loadItems(meeting) })
  })

  function stopTimer(meeting, time) {
    if (!meeting.timer_since) return
    run('UPDATE meeting SET timer_ms = ?, timer_since = NULL WHERE id = ?',
      meeting.timer_ms + Date.parse(time) - Date.parse(meeting.timer_since), meeting.id)
  }

  // The timer only measures time. Stopping it, say for an adjournment, does not affect voting.
  app.post('/api/m/:token/timer', (req, res) => {
    const meeting = findMeeting(req.params.token)
    check(meeting.status === 'live', 'Meeting is not running', 409)
    check(typeof req.body?.running === 'boolean', 'running must be true or false')
    if (!req.body.running) stopTimer(meeting, now())
    else if (!meeting.timer_since) run('UPDATE meeting SET timer_since = ? WHERE id = ?', now(), meeting.id)
    res.json({})
  })

  app.post('/api/m/:token/start', (req, res) => {
    const meeting = findMeeting(req.params.token)
    check(meeting.status === 'before', 'Meeting has already started', 409)
    check(get('SELECT id FROM lot WHERE meeting_id = ?', meeting.id), 'Add at least one lot first', 409)
    const first = get('SELECT id FROM item WHERE meeting_id = ? ORDER BY id', meeting.id)
    check(first, 'Add at least one agenda item first', 409)
    const time = now()
    run("UPDATE meeting SET status = 'live', started_at = ?, timer_since = ?, current_item_id = ? WHERE id = ?", time, time, first.id, meeting.id)
    res.json({})
  })

  // Leaving an item closes its vote. An item with nothing to vote on is done once the meeting has been on it.
  const closeItems = (meeting, exceptId = 0) => run(`UPDATE item SET status = 'closed'
    WHERE meeting_id = ? AND id != ? AND (status = 'open' OR (no_vote AND id = ?))`, meeting.id, exceptId, meeting.current_item_id)

  app.post('/api/m/:token/end', (req, res) => {
    const meeting = findMeeting(req.params.token)
    check(meeting.status === 'live', 'Meeting is not running', 409)
    transaction(() => {
      closeItems(meeting)
      const time = now()
      stopTimer(meeting, time)
      run("UPDATE meeting SET status = 'ended', ended_at = ? WHERE id = ?", time, meeting.id)
    })
    res.json({})
  })

  // Move the room to an item without opening its vote. Voting on the item being left closes.
  app.post('/api/m/:token/current', (req, res) => {
    const meeting = findMeeting(req.params.token)
    check(meeting.status === 'live', 'Meeting is not running', 409)
    const item = get('SELECT id FROM item WHERE id = ? AND meeting_id = ?', Number(req.body?.itemId), meeting.id)
    check(item, 'Agenda item not found', 404)
    transaction(() => {
      closeItems(meeting, item.id)
      run('UPDATE meeting SET current_item_id = ? WHERE id = ?', item.id, meeting.id)
    })
    res.json({})
  })

  app.post('/api/m/:token/people/:id', (req, res) => {
    const meeting = findMeeting(req.params.token)
    check(meeting.status !== 'ended', 'Meeting has ended', 409)
    check(typeof req.body?.present === 'boolean', 'present must be true or false')
    const { changes } = run('UPDATE person SET present = ? WHERE id = ? AND meeting_id = ?',
      Number(req.body.present), req.params.id, meeting.id)
    check(changes, 'Person not found', 404)
    res.json({})
  })

  app.post('/api/m/:token/items/:id', (req, res) => {
    const meeting = findMeeting(req.params.token)
    const { status } = req.body ?? {}
    check(meeting.status === 'live', 'Meeting is not running', 409)
    check(['open', 'closed'].includes(status), 'Unknown item status')
    const item = get('SELECT * FROM item WHERE id = ? AND meeting_id = ?', req.params.id, meeting.id)
    check(item, 'Agenda item not found', 404)
    check(status === 'open' || item.status === 'open', 'This item is not open', 409)
    check(!item.no_vote, 'There is nothing to vote on for this item', 409)
    transaction(() => {
      // Only one item is open at a time, so opening one closes the current one.
      closeItems(meeting)
      run('UPDATE item SET status = ? WHERE id = ?', status, item.id)
      run('UPDATE meeting SET current_item_id = ? WHERE id = ?', item.id, meeting.id)
    })
    res.json({})
  })

  // The manager can enter or correct the mover and seconder, for anyone who speaks up in the room.
  app.put('/api/m/:token/items/:id/motion', (req, res) => {
    const meeting = findMeeting(req.params.token)
    check(meeting.status !== 'before', 'The meeting has not started', 409)
    const item = loadItems(meeting).find((row) => row.id === Number(req.params.id))
    check(item && !item.no_vote, 'Agenda item not found', 404)
    const names = { mover: String(req.body?.mover ?? '').trim(), seconder: String(req.body?.seconder ?? '').trim() }
    check(!names.mover || names.mover.toLowerCase() !== names.seconder.toLowerCase(), 'The mover and seconder must be different people')
    transaction(() => {
      for (const [role, name] of Object.entries(names)) {
        if (name === (item[role]?.name ?? '')) continue
        run('DELETE FROM motion WHERE item_id = ? AND role = ?', item.id, role)
        if (name) run('INSERT INTO motion (item_id, role, name, at) VALUES (?, ?, ?, ?)', item.id, role, name, now())
      }
    })
    res.json({})
  })

  // Editing. Anything that could change what people voted on, or how it counts, is locked.

  const findEditable = (token) => {
    const meeting = findMeeting(token)
    check(meeting.status !== 'ended', 'The meeting has concluded', 409)
    return meeting
  }
  const findPendingItem = (meeting, id) => {
    const item = get('SELECT * FROM item WHERE id = ? AND meeting_id = ?', id, meeting.id)
    check(item, 'Agenda item not found', 404)
    check(item.status === 'pending', 'Voting has opened on this item, so it cannot be changed', 409)
    return item
  }
  const findLot = (meeting, id) => {
    const lot = get('SELECT * FROM lot WHERE id = ? AND meeting_id = ?', id, meeting.id)
    check(lot, 'Lot not found', 404)
    return lot
  }

  app.post('/api/m/:token/items', (req, res) => {
    const meeting = findEditable(req.params.token)
    addItem(meeting.id, req.body)
    res.status(201).json({})
  })

  app.patch('/api/m/:token/items/:id', (req, res) => {
    const item = findPendingItem(findEditable(req.params.token), req.params.id)
    const next = cleanItem(req.body)
    transaction(() => {
      if (['title', 'details', 'options', 'no_vote'].some((field) => next[field] !== item[field])) clearItem(item.id)
      run('UPDATE item SET title = ?, details = ?, summary = ?, options = ?, no_vote = ? WHERE id = ?', next.title, next.details, next.summary, next.options, next.no_vote, item.id)
    })
    res.json({})
  })

  app.delete('/api/m/:token/items/:id', (req, res) => {
    const meeting = findEditable(req.params.token)
    const item = findPendingItem(meeting, req.params.id)
    check(item.id !== meeting.current_item_id, 'The meeting is on this item. Move to another item first', 409)
    transaction(() => {
      clearItem(item.id)
      run('DELETE FROM item WHERE id = ?', item.id)
    })
    res.json({})
  })

  app.post('/api/m/:token/lots', (req, res) => {
    const meeting = findEditable(req.params.token)
    transaction(() => addLot(meeting, req.body))
    res.status(201).json({})
  })

  app.patch('/api/m/:token/lots/:id', (req, res) => {
    const meeting = findEditable(req.params.token)
    const lot = findLot(meeting, req.params.id)
    const next = cleanLot(meeting, { entitlement: lot.entitlement, ...req.body }, lot.id)
    check(meeting.status === 'before' || next.entitlement === lot.entitlement,
      'Entitlements are locked once the meeting starts', 409)
    transaction(() => {
      run('UPDATE lot SET number = ?, entitlement = ? WHERE id = ?', next.number, next.entitlement, lot.id)
      run('UPDATE person SET name = ? WHERE id = ?', next.name, lot.owner_id)
    })
    res.json({})
  })

  app.delete('/api/m/:token/lots/:id', (req, res) => {
    const meeting = findEditable(req.params.token)
    const lot = findLot(meeting, req.params.id)
    check(meeting.status === 'before', 'Lots cannot be removed once the meeting starts', 409)
    check(!get('SELECT id FROM proxy WHERE holder_id = ? OR (lot_id = ? AND holder_id IS NOT NULL)', lot.owner_id, lot.id),
      'This owner has given or holds a proxy. Cancel it first', 409)
    transaction(() => {
      clearLotVotes(lot.id)
      run('DELETE FROM proxy WHERE lot_id = ?', lot.id)
      run('DELETE FROM lot WHERE id = ?', lot.id)
      run('DELETE FROM person WHERE id = ?', lot.owner_id)
    })
    res.json({})
  })

  app.post('/api/m/:token/proxies/:id', (req, res) => {
    const meeting = findMeeting(req.params.token)
    const { review } = req.body ?? {}
    check(['unchecked', 'valid', 'invalid'].includes(review), 'Unknown review')
    const { changes } = run(`UPDATE proxy SET review = ? WHERE id = ? AND holder_id IS NOT NULL
      AND lot_id IN (SELECT id FROM lot WHERE meeting_id = ?)`, review, req.params.id, meeting.id)
    check(changes, 'Proxy not found', 404)
    res.json({})
  })

  // Voter: an owner, a proxy holder, or both. Never send entitlements or who voted what here, only counts.

  app.get('/api/v/:token', (req, res) => {
    const { person, meeting } = findVoter(req.params.token)
    const lots = loadLots(meeting.id)
    const own = lots.find((lot) => lot.owner_id === person.id)
    const votingLots = lots.filter((lot) => lot.voter_id === person.id)
    const unchecked = lots.some((lot) => lot.holder_id && lot.review === 'unchecked')
    const myVotes = (item) => Object.fromEntries(item.votes
      .filter((vote) => vote.person_id === person.id && !vote.excluded)
      .map((vote) => [vote.lot_id, vote.choice]))
    // Counts stay hidden while someone still has a vote to cast, so they do not sway it.
    const counts = (item, mine) => !item.no_vote && (item.status === 'closed' || votingLots.every((lot) => mine[lot.id]))
      ? Object.fromEntries(item.result.choices.map((choice) => [choice.key, choice.lots])) : null
    const items = loadItems(meeting).map((item) => ({ ...item, myVotes: myVotes(item) }))
    res.json({
      meeting: { id: meeting.id, name: meeting.name, status: meeting.status, currentItemId: meeting.current_item_id,
        lotCount: lots.length, weighted: meeting.basis === 'entitlement' },
      person: { name: person.typed_name ?? person.name, present: Boolean(person.present) },
      provisional: unchecked,
      ownLot: own && {
        number: own.number,
        proxy: own.proxy_id && { token: own.proxy_token, holder: own.holder_name, holderLot: own.holder_lot, declared: Boolean(own.declared), review: own.review },
      },
      votingLots: votingLots.map((lot) => ({
        id: lot.id, number: lot.number, proxyFor: lot.byProxy ? lot.owner_name : null,
      })),
      items: items.map((item) => ({
        id: item.id, title: item.title, details: item.details, summary: item.summary, status: item.status,
        noVote: Boolean(item.no_vote), custom: item.options.length > 0, choices: choicesFor(item.options),
        outcome: item.status === 'closed' ? item.result.outcome : null,
        ...Object.fromEntries(['mover', 'seconder'].map((role) => [role, item[role] && { name: item[role].name, me: item[role].person_id === person.id }])),
        myVotes: item.myVotes, counts: counts(item, item.myVotes),
      })),
    })
  })

  app.post('/api/v/:token/present', (req, res) => {
    const { person, meeting } = findVoter(req.params.token)
    check(meeting.status !== 'ended', 'Meeting has ended', 409)
    run('UPDATE person SET present = 1 WHERE id = ?', person.id)
    res.json({})
  })

  app.post('/api/v/:token/holding', (req, res) => {
    const { person, meeting } = findVoter(req.params.token)
    transaction(() => declareProxies(meeting, person, req.body?.proxies))
    res.json({})
  })

  // Undo joining, for someone who typed the wrong lot. The old link stops working.
  app.post('/api/v/:token/leave', (req, res) => {
    const { person, meeting } = findVoter(req.params.token)
    const holds = get('SELECT id FROM proxy WHERE holder_id = ?', person.id)
    check(meeting.status === 'before' || (meeting.status === 'live' && !holds && !get('SELECT item_id FROM vote WHERE person_id = ?', person.id)),
      'You have already voted or hold a proxy. Ask the AGM manager for help', 409)
    transaction(() => {
      run('DELETE FROM vote WHERE person_id = ?', person.id)
      run('DELETE FROM motion WHERE person_id = ?', person.id)
      run('DELETE FROM proxy WHERE holder_id = ? AND declared = 1', person.id)
      run('UPDATE proxy SET holder_id = NULL, accepted_at = NULL WHERE holder_id = ?', person.id)
      if (get('SELECT id FROM lot WHERE owner_id = ?', person.id)) {
        run('UPDATE person SET joined = 0, present = 0, typed_name = NULL, token = ? WHERE id = ?', newToken(), person.id)
      } else run('DELETE FROM person WHERE id = ?', person.id)
    })
    res.json({})
  })

  app.post('/api/v/:token/proxy', (req, res) => {
    const { person, meeting } = findVoter(req.params.token)
    check(meeting.status === 'before', 'Proxies closed when the meeting started', 409)
    const lot = get('SELECT * FROM lot WHERE owner_id = ?', person.id)
    check(lot, 'Only a lot owner can give a proxy', 403)
    check(!get('SELECT id FROM proxy WHERE lot_id = ?', lot.id), 'You already have a proxy link', 409)
    const token = newToken()
    run('INSERT INTO proxy (lot_id, token) VALUES (?, ?)', lot.id, token)
    res.status(201).json({ token })
  })

  app.delete('/api/v/:token/proxy', (req, res) => {
    const { person, meeting } = findVoter(req.params.token)
    check(meeting.status === 'before', 'Proxies are locked once the meeting starts', 409)
    const lot = get('SELECT * FROM lot WHERE owner_id = ?', person.id)
    check(lot, 'Only a lot owner can cancel a proxy', 403)
    transaction(() => {
      clearLotVotes(lot.id)
      run('DELETE FROM proxy WHERE lot_id = ?', lot.id)
    })
    res.json({})
  })

  app.post('/api/v/:token/vote', (req, res) => {
    const { person, meeting } = findVoter(req.params.token)
    const { itemId, lotId, choice } = req.body ?? {}
    check(person.present, 'Check in before voting', 409)
    const item = all('SELECT * FROM item WHERE meeting_id = ?', meeting.id).find((row) => row.id === itemId)
    check(meeting.status !== 'ended' && item && item.status !== 'closed', 'Voting on this item is closed', 409)
    check(!item.no_vote, 'There is nothing to vote on for this item', 409)
    check(choicesFor(JSON.parse(item.options)).some((row) => row.key === choice), 'Choose one of the listed answers')
    const lot = loadLots(meeting.id).find((row) => row.id === lotId)
    check(lot?.voter_id === person.id, 'You cannot vote for this lot', 403)
    run(`INSERT INTO vote (item_id, lot_id, choice, person_id, proxy_id) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (item_id, lot_id) DO UPDATE
      SET choice = excluded.choice, person_id = excluded.person_id, proxy_id = excluded.proxy_id`,
      item.id, lot.id, choice, person.id, lot.byProxy ? lot.proxy_id : null)
    res.json({})
  })

  // Move or second the item the meeting is on, first in first served, or take it back before voting closes.
  app.post('/api/v/:token/motion', (req, res) => {
    const { person, meeting } = findVoter(req.params.token)
    const { itemId, role, on } = req.body ?? {}
    check(['mover', 'seconder'].includes(role) && typeof on === 'boolean', 'Choose to move or second')
    const item = loadItems(meeting).find((row) => row.id === itemId)
    check(meeting.status === 'live' && item?.id === meeting.current_item_id && item.status !== 'closed' && !item.no_vote,
      'The meeting has moved on from this item', 409)
    if (!on) run('DELETE FROM motion WHERE item_id = ? AND role = ? AND person_id = ?', item.id, role, person.id)
    else {
      check(person.present, 'Check in first', 409)
      const lots = loadLots(meeting.id).filter((lot) => lot.voter_id === person.id)
      check(lots.length, 'Only someone voting for a lot can move or second', 403)
      check(!item[role], `Someone has already ${role === 'mover' ? 'moved' : 'seconded'} this`, 409)
      check(role === 'mover' || item.mover, 'This needs a mover first', 409)
      check(item[role === 'mover' ? 'seconder' : 'mover']?.person_id !== person.id, 'The mover and seconder must be different people', 409)
      const own = lots.find((lot) => lot.owner_id === person.id)
      const standing = own ? `Lot ${own.number}` : `proxy for Lot ${lots.map((lot) => lot.number).join(', ')}`
      run('INSERT INTO motion (item_id, role, name, at, person_id) VALUES (?, ?, ?, ?, ?)',
        item.id, role, `${person.typed_name ?? person.name} (${standing})`, now(), person.id)
    }
    res.json({})
  })

  // Proxy invitation

  app.get('/api/p/:token', (req, res) => {
    const { proxy, lot, meeting } = findInvite(req.params.token)
    const owner = get('SELECT name FROM person WHERE id = ?', lot.owner_id)
    res.json({
      meeting: { id: meeting.id, name: meeting.name, status: meeting.status },
      lot: lot.number, owner: owner.name, accepted: Boolean(proxy.holder_id),
    })
  })

  app.post('/api/p/:token/accept', (req, res) => {
    const { proxy, lot, meeting } = findInvite(req.params.token)
    check(meeting.status === 'before', 'The meeting has started, so this proxy does not count', 409)
    check(!proxy.holder_id, 'This proxy has already been accepted', 409)
    const { voterToken, name, lot: ownLot } = req.body ?? {}
    const token = transaction(() => {
      let holder
      if (voterToken) {
        holder = get('SELECT * FROM person WHERE token = ? AND meeting_id = ?', voterToken, meeting.id)
        check(holder, 'Your voter link is not for this meeting', 404)
      } else holder = enter(meeting, { name, lot: ownLot })
      check(holder.id !== lot.owner_id, 'You cannot be your own proxy')
      clearLotVotes(lot.id)
      run('UPDATE proxy SET holder_id = ?, accepted_at = ? WHERE id = ?', holder.id, now(), proxy.id)
      return holder.token
    })
    res.json({ token })
  })

  app.use(express.static(path.join(here, 'public')))
  app.get('/papaparse.js', (req, res) => res.sendFile('papaparse.min.js', { root: path.join(here, 'node_modules/papaparse') }))
  for (const scope of ['@fontsource', '@fontsource-variable']) app.use('/fonts', express.static(path.join(here, 'node_modules', scope)))
  app.get(['/join', '/manage', '/new', '/m/:token', '/v/:token', '/p/:token'], (req, res) => res.sendFile('index.html', { root: path.join(here, 'public') }))
  app.use((error, req, res, next) => {
    const status = error.status ?? 500
    if (status >= 500 && !(error instanceof HttpError)) console.error(error)
    res.status(status).json({ error: status >= 500 && !(error instanceof HttpError) ? 'Something went wrong' : error.message })
  })
  return app
}
