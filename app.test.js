import test from 'node:test'
import assert from 'node:assert/strict'
import { PdfError } from './agendaPdf.js'
import { createApp } from './app.js'

const lotsFor = (item) => item.result.choices.map((choice) => choice.lots)
const outcome = (item) => item.result.outcome.text

async function signIn(server, password = '12345') {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/manager`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }),
  })
  return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0] }
}

async function setup(t, basis = 'lot') {
  const server = createApp(':memory:', { managerPassword: '12345' }).listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => { server.close(); server.closeAllConnections() })
  const { cookie } = await signIn(server)
  const call = async (method, path, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }
  const lots = [['1', 'Priya', 10], ['2', 'Tom', 10], ['3', 'Elena', 100]]
    .map(([number, name, entitlement]) => ({ number, name, entitlement }))
  const { token } = (await call('POST', '/meetings', { name: 'AGM', basis, lots, items: [{ title: 'Budget' }, { title: 'Paint' }] })).body
  const manager = async () => (await call('GET', `/m/${token}`)).body
  const start = await manager()
  const [priya, tom, elena] = start.people.map((person) => `/v/${person.token}`)
  const giveProxy = async (owner, body) => {
    const invite = (await call('POST', `${owner}/proxy`)).body.token
    return (await call('POST', `/p/${invite}/accept`, body)).body.token
  }
  const vote = (voter, lot, choice, item = 0) =>
    call('POST', `${voter}/vote`, { itemId: start.items[item].id, lotId: start.lots[lot].id, choice })
  const open = (item = 0) => call('POST', `/m/${token}/items/${start.items[item].id}`, { status: 'open' })
  return { call, token, manager, start, priya, tom, elena, giveProxy, vote, open }
}

for (const [basis, expected] of [['lot', 'Carried'], ['entitlement', 'Not carried']]) {
  test(`counting by ${basis} decides the result`, async (t) => {
    const { call, token, manager, priya, tom, elena, vote, open } = await setup(t, basis)
    await call('POST', `/m/${token}/start`)
    await open()
    for (const voter of [priya, tom, elena]) await call('POST', `${voter}/present`)
    await vote(priya, 0, 'yes')
    await vote(tom, 1, 'yes')
    await vote(elena, 2, 'no')
    assert.equal(outcome((await manager()).items[0]), expected)
  })
}

test('a proxy not accepted before the start does not count, and the owner keeps the vote', async (t) => {
  const { call, token, priya, tom, vote, open } = await setup(t)
  const invite = (await call('POST', `${priya}/proxy`)).body.token
  await call('POST', `/m/${token}/start`)
  assert.equal((await call('POST', `/p/${invite}/accept`, { name: 'Sam' })).status, 409)
  assert.equal((await call('POST', `${tom}/proxy`)).status, 409)
  await open()
  await call('POST', `${priya}/present`)
  assert.equal((await vote(priya, 0, 'yes')).status, 200)
})

test('one holder votes separately for several lots, and invalid proxies are removed afterwards', async (t) => {
  const { call, token, manager, priya, tom, elena, giveProxy, vote, open } = await setup(t)
  const tomToken = tom.slice(3)
  await giveProxy(priya, { voterToken: tomToken })
  await giveProxy(elena, { voterToken: tomToken })
  await call('POST', `/m/${token}/start`)
  await open()
  await call('POST', `${tom}/present`)
  await call('POST', `${priya}/present`)
  assert.equal((await vote(priya, 0, 'no')).status, 403)
  assert.equal((await manager()).lots[0].holder_lot, '2')
  assert.equal((await call('GET', priya)).body.ownLot.proxy.holderLot, '2')
  await vote(tom, 0, 'yes')
  await vote(tom, 1, 'no')
  await vote(tom, 2, 'yes')
  await call('POST', `/m/${token}/end`)
  const ended = await manager()
  assert.equal(outcome(ended.items[0]), 'Carried')
  await call('POST', `/m/${token}/proxies/${ended.lots[0].proxy_id}`, { review: 'invalid' })
  const [item] = (await manager()).items
  assert.deepEqual([lotsFor(item), outcome(item), item.changed], [[1, 1, 0], 'Not carried', true])
})

test('votes need check-in and an item that has not closed', async (t) => {
  const { call, token, priya, vote, open } = await setup(t)
  await call('POST', `/m/${token}/start`)
  await open()
  assert.equal((await vote(priya, 0, 'yes')).status, 409)
  await call('POST', `${priya}/present`)
  await open(1)
  assert.equal((await vote(priya, 0, 'yes')).status, 409)
  assert.equal((await vote(priya, 0, 'yes', 1)).status, 200)
})

test('people join by typing a name and lot, each lot once, and can undo a mistake', async (t) => {
  const { call, start, manager } = await setup(t)
  const { code } = start.meeting
  const join = (body) => call('POST', '/join', { code, name: 'Tommy', attending: true, ...body })
  assert.match(code, /^\d{4}$/)
  assert.equal((await join({})).status, 400)
  assert.equal((await join({ lot: '9' })).status, 404)
  const { token } = (await join({ lot: 'Lot 1' })).body
  const [person] = (await manager()).people
  assert.deepEqual([person.name, person.typed_name, person.present], ['Priya', 'Tommy', 1])
  assert.equal((await join({ lot: '1' })).status, 409)
  assert.equal((await call('POST', `/v/${token}/leave`)).status, 200)
  assert.equal((await call('GET', `/v/${token}`)).status, 404)
  assert.equal((await join({ lot: '1' })).status, 200)
  const wrong = code === '0000' ? '0001' : '0000'
  for (let i = 0; i < 10; i++) assert.equal((await join({ code: wrong, lot: '2' })).status, 404)
  assert.equal((await join({ code: wrong, lot: '2' })).status, 429)
})

test('typed proxies count only before the start, and never override a joined owner or another holder', async (t) => {
  const { call, token, start, manager } = await setup(t)
  const join = (body) => call('POST', '/join', { code: start.meeting.code, attending: true, ...body })
  assert.equal((await join({ name: 'Priya', lot: '1', proxies: 'lots 2 and 9' })).status, 404)
  assert.equal((await manager()).people[0].joined, 0) // A failed join leaves nothing behind.
  const sam = (await join({ name: 'Sam', proxies: 'lots 2 and 3' })).body.token
  assert.deepEqual((await call('GET', `/v/${sam}`)).body.votingLots.map((lot) => lot.number), ['2', '3'])
  assert.equal((await join({ name: 'Priya', lot: '1', proxies: '2' })).status, 409)
  assert.equal((await join({ name: 'Priya', lot: '1' })).status, 200)
  assert.equal((await join({ name: 'Ann', proxies: '1' })).status, 409)
  await call('POST', `/m/${token}/start`)
  assert.equal((await join({ name: 'Ann', proxies: '1' })).status, 409)
  assert.deepEqual((await manager()).lots.map((lot) => [lot.holder_name, lot.declared]), [[null, null], ['Sam', 1], ['Sam', 1]])
})

test('an owner who cannot attend gets a link, and the holder can type their own lot', async (t) => {
  const { call, start, manager } = await setup(t)
  const owner = (await call('POST', '/join', { code: start.meeting.code, name: 'Priya', lot: '1', attending: false })).body.token
  const { body } = await call('GET', `/v/${owner}`)
  assert.equal(body.person.present, false)
  const invite = `/p/${body.ownLot.proxy.token}/accept`
  assert.equal((await call('POST', invite, { name: 'Priya', lot: '2 3' })).status, 400)
  assert.equal((await call('POST', invite, { name: 'Tom', lot: '2' })).status, 200)
  const [lot] = (await manager()).lots
  assert.deepEqual([lot.holder_name, lot.holder_lot, lot.declared], ['Tom', '2', 0])
})

test('voters never receive unit entitlements', async (t) => {
  const { call, priya } = await setup(t, 'entitlement')
  assert.doesNotMatch(JSON.stringify((await call('GET', priya)).body), /entitlement/)
})

test('entitlement is required only when the meeting counts by it', async (t) => {
  const { call } = await setup(t)
  const meeting = { name: 'AGM', lots: [{ number: '1', name: 'Priya' }], items: [{ title: 'Budget' }] }
  assert.equal((await call('POST', '/meetings', { ...meeting, basis: 'lot' })).status, 201)
  const refused = await call('POST', '/meetings', { ...meeting, basis: 'entitlement' })
  assert.deepEqual([refused.status, refused.body.error], [400, 'Lot 1 needs a unit entitlement'])
})

test('agenda items can be changed only until voting opens on them', async (t) => {
  const { call, token, manager, start, open } = await setup(t)
  const [budget, paint] = start.items.map((item) => `/m/${token}/items/${item.id}`)
  await call('POST', `/m/${token}/start`)
  await open()
  assert.equal((await call('PATCH', budget, { title: 'Changed' })).status, 409)
  assert.equal((await call('DELETE', budget)).status, 409)
  assert.equal((await call('PATCH', paint, { title: 'Paint lobby' })).status, 200)
  assert.equal((await call('POST', `/m/${token}/items`, { title: 'Lights' })).status, 201)
  assert.deepEqual((await manager()).items.map((item) => item.title), ['Budget', 'Paint lobby', 'Lights'])
  await call('DELETE', paint)
  await call('POST', `/m/${token}/end`)
  assert.equal((await call('POST', `/m/${token}/items`, { title: 'Late' })).status, 409)
  assert.deepEqual((await manager()).items.map((item) => item.title), ['Budget', 'Lights'])
})

test('lot names can be fixed during the meeting, but entitlements and removal lock at the start', async (t) => {
  const { call, token, manager, start } = await setup(t, 'entitlement')
  const [one, two] = start.lots.map((lot) => `/m/${token}/lots/${lot.id}`)
  assert.equal((await call('PATCH', one, { number: '2', name: 'Priya' })).body.error, 'Lot 2 is listed twice')
  assert.equal((await call('PATCH', one, { number: '1', name: 'Priya', entitlement: 25 })).status, 200)
  assert.equal((await call('DELETE', two)).status, 200)
  await call('POST', `/m/${token}/start`)
  assert.equal((await call('PATCH', one, { number: '1', name: 'Priya', entitlement: 99 })).status, 409)
  assert.equal((await call('DELETE', one)).status, 409)
  assert.equal((await call('PATCH', one, { number: '1A', name: 'Priya Shah' })).status, 200)
  assert.equal((await call('POST', `/m/${token}/lots`, { number: '4', name: 'Marcus' })).status, 400)
  assert.equal((await call('POST', `/m/${token}/lots`, { number: '4', name: 'Marcus', entitlement: 5 })).status, 201)
  assert.deepEqual((await manager()).lots.map((lot) => [lot.number, lot.owner_name, lot.entitlement]),
    [['1A', 'Priya Shah', 25], ['3', 'Elena', 100], ['4', 'Marcus', 5]])
})

test('a lot with an accepted proxy on either side cannot be removed', async (t) => {
  const { call, token, start, priya, tom, giveProxy } = await setup(t)
  await giveProxy(priya, { voterToken: tom.slice(3) })
  for (const lot of start.lots.slice(0, 2)) {
    assert.equal((await call('DELETE', `/m/${token}/lots/${lot.id}`)).status, 409)
  }
})

test('starting puts the room on the first item, and moving on closes its vote', async (t) => {
  const { call, token, manager, start, priya, vote, open } = await setup(t)
  const [budget, paint] = start.items.map((item) => item.id)
  await call('POST', `/m/${token}/start`)
  assert.equal((await call('GET', priya)).body.meeting.currentItemId, budget)
  assert.equal((await call('DELETE', `/m/${token}/items/${budget}`)).status, 409)
  await call('POST', `${priya}/present`)
  await open()
  assert.equal((await vote(priya, 0, 'yes')).status, 200)
  await call('POST', `/m/${token}/current`, { itemId: paint })
  const after = await manager()
  assert.equal(after.meeting.current_item_id, paint)
  assert.ok(Date.parse(after.meeting.started_at) <= Date.now())
  assert.equal(after.meeting.ended_at, null)
  await call('POST', `/m/${token}/end`)
  const ended = (await manager()).meeting
  assert.equal(ended.started_at, after.meeting.started_at)
  assert.ok(ended.ended_at >= ended.started_at)
  assert.deepEqual(after.items.map((item) => item.status), ['closed', 'pending'])
})

test('early choices count once voting opens, and clear when the question or the voter changes', async (t) => {
  const { call, token, manager, start, priya, tom, giveProxy, vote, open } = await setup(t)
  for (const voter of [priya, tom]) await call('POST', `${voter}/present`)
  await vote(priya, 0, 'yes')
  await vote(priya, 0, 'no', 1)
  await vote(tom, 1, 'abstain')
  const budget = `/m/${token}/items/${start.items[0].id}`
  await call('PATCH', budget, { title: 'Budget', details: '' }) // Saving without a change keeps choices.
  assert.equal((await manager()).items[0].votes.length, 2)
  await call('PATCH', `/m/${token}/items/${start.items[1].id}`, { title: 'Paint the lobby' })
  assert.equal((await manager()).items[1].votes.length, 0)
  await giveProxy(priya, { voterToken: tom.slice(3) })
  assert.deepEqual((await manager()).items[0].votes.map((row) => row.number), ['2'])
  await vote(tom, 0, 'yes')
  assert.equal((await call('DELETE', `${priya}/proxy`)).status, 200)
  await vote(priya, 0, 'yes')
  await call('POST', `/m/${token}/start`)
  await open()
  const [item] = (await manager()).items
  assert.deepEqual([lotsFor(item), outcome(item)], [[1, 0, 1], 'Carried'])
})

test('the timer can be stopped and started, and concluding stops it', async (t) => {
  const { call, token, manager } = await setup(t)
  const timer = (running) => call('POST', `/m/${token}/timer`, { running })
  const wait = () => new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal((await timer(true)).status, 409)
  await call('POST', `/m/${token}/start`)
  await wait()
  await timer(false)
  const stopped = (await manager()).meeting
  assert.ok(stopped.timer_ms >= 25)
  assert.equal(stopped.timer_since, null)
  await wait()
  await timer(false) // Stopping twice adds nothing.
  assert.equal((await manager()).meeting.timer_ms, stopped.timer_ms)
  await timer(true)
  await wait()
  await call('POST', `/m/${token}/end`)
  const ended = (await manager()).meeting
  assert.equal(ended.timer_since, null)
  assert.ok(ended.timer_ms >= stopped.timer_ms + 25)
  assert.ok(ended.timer_ms < Date.parse(ended.ended_at) - Date.parse(ended.started_at))
})

test('custom answers: 2 to 10 different ones, and the most votes wins', async (t) => {
  const { call, token, manager, start, priya, tom, elena, vote, open } = await setup(t)
  const paint = `/m/${token}/items/${start.items[1].id}`
  const options = (list) => call('PATCH', paint, { title: 'Paint', options: list })
  const numbered = (length) => Array.from({ length }, (_, i) => `Colour ${i + 1}`)
  assert.equal((await options(['White'])).status, 400)
  assert.equal((await options(['White', 'white '])).status, 400)
  assert.equal((await options(numbered(11))).status, 400)
  assert.equal((await options(numbered(10))).status, 200)
  for (const voter of [priya, tom, elena]) await call('POST', `${voter}/present`)
  await vote(priya, 0, 'Colour 10', 1)
  assert.equal((await options(['White', '', 'Grey', 'Green'])).status, 200) // Blanks are dropped and early choices cleared.
  assert.deepEqual((await manager()).items[1].votes, [])
  assert.equal((await vote(priya, 0, 'yes', 1)).status, 400)
  assert.equal((await vote(priya, 0, 'White')).status, 400)
  await call('POST', `/m/${token}/start`)
  await open(1)
  assert.equal(outcome((await manager()).items[1]), 'No votes')
  await vote(priya, 0, 'White', 1)
  await vote(tom, 1, 'Green', 1)
  assert.equal(outcome((await manager()).items[1]), 'Tied: White, Green')
  await vote(elena, 2, 'Green', 1)
  const item = (await manager()).items[1]
  assert.deepEqual([lotsFor(item), outcome(item)], [[1, 0, 2], 'Most votes: Green'])
  const seen = (await call('GET', priya)).body.items[1]
  assert.deepEqual([seen.choices.map((choice) => choice.label), seen.outcome], [['White', 'Grey', 'Green'], null])
})

test('custom answers count by entitlement when the meeting does', async (t) => {
  const { call, token, manager, start, priya, tom, elena, vote, open } = await setup(t, 'entitlement')
  await call('PATCH', `/m/${token}/items/${start.items[0].id}`, { title: 'Budget', options: ['A', 'B'] })
  for (const voter of [priya, tom, elena]) await call('POST', `${voter}/present`)
  await call('POST', `/m/${token}/start`)
  await open()
  await vote(priya, 0, 'A')
  await vote(tom, 1, 'A')
  await vote(elena, 2, 'B')
  assert.equal(outcome((await manager()).items[0]), 'Most votes: B')
})

test('a PDF is read into agenda items without saving anything, and other files are refused', async (t) => {
  let reads = 0
  const server = createApp(':memory:', { managerPassword: '12345', readPdf: async () => {
    if (++reads > 1) throw new PdfError('Claude is busy')
    return { meetingName: 'AGM', items: [
      { title: 'Budget', details: '', answers: 'yes_no', options: ['For', 'Against'], page: 1 }, { title: 'Paint', details: '', answers: 'custom', options: ['White', 'Grey'], page: 2 }, { title: 'Close', details: '', answers: 'none', options: [], page: 2 }] }
  } }).listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => { server.close(); server.closeAllConnections() })
  const { cookie } = await signIn(server)
  const upload = async (body, type = 'application/pdf') => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/agenda-pdf`, { method: 'POST', headers: { 'content-type': type, cookie }, body })
    return { status: response.status, body: await response.json() }
  }
  assert.equal((await upload('hello')).status, 400)
  assert.equal((await upload('%PDF-1.4', 'text/plain')).status, 400)
  assert.equal(reads, 0)
  assert.deepEqual((await upload('%PDF-1.4')).body.items.map((item) => [item.custom, item.noVote, item.options]), [[false, false, []], [true, false, ['White', 'Grey']], [false, true, []]])
  assert.deepEqual(await upload('%PDF-1.4'), { status: 502, body: { error: 'Claude is busy' } })
})

test('an item with nothing to vote on takes no votes and is done once the meeting moves on', async (t) => {
  const { call, token, manager, start, priya } = await setup(t, 'lot')
  const [first, second] = start.items
  await call('PATCH', `/m/${token}/items/${first.id}`, { title: 'Appoint the chairperson', summary: 'Confirms who runs the meeting.', noVote: true })
  await call('POST', `${priya}/present`)
  await call('POST', `/m/${token}/start`)
  assert.equal((await call('POST', `/m/${token}/items/${first.id}`, { status: 'open' })).status, 409)
  const lotId = start.lots[0].id
  assert.equal((await call('POST', `${priya}/vote`, { itemId: first.id, lotId, choice: 'yes' })).status, 409)
  await call('POST', `/m/${token}/current`, { itemId: second.id })
  const item = (await manager()).items[0]
  assert.deepEqual([item.status, outcome(item)], ['closed', 'No vote needed'])
  assert.equal((await call('GET', priya)).body.items[0].summary, 'Confirms who runs the meeting.')
})

test('movers and seconders are recorded live, must differ, and can be corrected by the manager', async (t) => {
  const { call, token, manager, start, priya, tom, elena, open } = await setup(t, 'lot')
  const itemId = start.items[0].id
  const motion = async (voter, role, on = true) => (await call('POST', `${voter}/motion`, { itemId, role, on })).status
  const recorded = async () => { const [item] = (await manager()).items; return [item.mover?.name, item.seconder?.name] }
  for (const voter of [priya, tom]) await call('POST', `${voter}/present`)
  assert.equal(await motion(priya, 'mover'), 409) // Not started
  await call('POST', `/m/${token}/start`)
  assert.equal(await motion(tom, 'seconder'), 409) // Nothing moved yet
  assert.equal(await motion(elena, 'mover'), 409) // Not checked in
  assert.equal(await motion(priya, 'mover'), 200)
  assert.equal(await motion(tom, 'mover'), 409)
  assert.equal(await motion(priya, 'seconder'), 409)
  assert.equal(await motion(tom, 'seconder'), 200)
  assert.deepEqual(await recorded(), ['Priya (Lot 1)', 'Tom (Lot 2)'])
  assert.equal(await motion(tom, 'seconder', false), 200)
  const correct = async (body) => (await call('PUT', `/m/${token}/items/${itemId}/motion`, body)).status
  assert.equal(await correct({ mover: 'Chairperson', seconder: 'chairperson' }), 400)
  assert.equal(await correct({ mover: 'Chairperson', seconder: 'Elena (Lot 3)' }), 200)
  assert.deepEqual(await recorded(), ['Chairperson', 'Elena (Lot 3)'])
  await open()
  await call('POST', `/m/${token}/items/${itemId}`, { status: 'closed' })
  assert.equal(await motion(tom, 'mover'), 409)
  assert.equal(await correct({ mover: 'Tom (Lot 2)', seconder: '' }), 200)
  assert.deepEqual(await recorded(), ['Tom (Lot 2)', undefined])
})

test('people see live counts once they have voted, and can change their vote until it closes', async (t) => {
  const { call, token, start, priya, tom, vote, open } = await setup(t)
  const counts = async (voter) => (await call('GET', voter)).body.items[0].counts
  for (const voter of [priya, tom]) await call('POST', `${voter}/present`)
  await call('POST', `/m/${token}/start`)
  await open()
  await vote(priya, 0, 'yes')
  assert.deepEqual(await counts(priya), { yes: 1, no: 0, abstain: 0 })
  assert.equal(await counts(tom), null)
  await vote(tom, 1, 'no')
  assert.deepEqual(await counts(priya), { yes: 1, no: 1, abstain: 0 })
  await vote(priya, 0, 'abstain')
  assert.deepEqual(await counts(tom), { yes: 0, no: 1, abstain: 1 })
  await call('POST', `/m/${token}/items/${start.items[0].id}`, { status: 'closed' })
  assert.equal((await vote(priya, 0, 'yes')).status, 409)
  assert.deepEqual(await counts(priya), { yes: 0, no: 1, abstain: 1 })
})

test('someone voting for several lots sees counts only after voting for all of them', async (t) => {
  const { call, token, priya, tom, giveProxy, vote, open } = await setup(t)
  await giveProxy(priya, { voterToken: tom.slice(3) })
  await call('POST', `${tom}/present`)
  await call('POST', `/m/${token}/start`)
  await open()
  await vote(tom, 1, 'yes')
  assert.equal((await call('GET', tom)).body.items[0].counts, null)
  await vote(tom, 0, 'no')
  assert.deepEqual((await call('GET', tom)).body.items[0].counts, { yes: 1, no: 1, abstain: 0 })
})

test('API replies are never cached, including errors', async (t) => {
  const server = createApp(':memory:', { managerPassword: '12345' }).listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => { server.close(); server.closeAllConnections() })
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/m/unknown`)
  assert.deepEqual([response.status, response.headers.get('cache-control')], [404, 'no-store'])
})

test('the wrong-code limit applies to each visitor behind a web server, not to everyone', async (t) => {
  const server = createApp(':memory:', { managerPassword: '12345' }).listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => { server.close(); server.closeAllConnections() })
  const join = async (visitor) => (await fetch(`http://127.0.0.1:${server.address().port}/api/join`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': visitor }, body: '{"code":"0000"}',
  })).status
  for (let i = 0; i < 10; i++) assert.equal(await join('203.0.113.1'), 404)
  assert.equal(await join('203.0.113.1'), 429)
  assert.equal(await join('203.0.113.2'), 404)
})

test('creating a meeting and reading a PDF need the manager password', async (t) => {
  let reads = 0
  const server = createApp(':memory:', { managerPassword: '12345', readPdf: async () => { reads++; return { items: [] } } }).listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => { server.close(); server.closeAllConnections() })
  const post = async (path, type, body, cookie = '') => (await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, {
    method: 'POST', headers: { 'content-type': type, cookie }, body,
  })).status
  const meeting = JSON.stringify({ name: 'AGM', basis: 'lot', lots: [{ number: '1', name: 'Priya' }], items: [{ title: 'Budget' }] })
  for (const cookie of ['', 'manager=12345']) {
    assert.equal(await post('meetings', 'application/json', meeting, cookie), 401)
    assert.equal(await post('agenda-pdf', 'application/pdf', '%PDF-1.4', cookie), 401)
  }
  assert.equal(reads, 0)
  const { cookie } = await signIn(server)
  assert.equal(await post('meetings', 'application/json', meeting, cookie), 201)
  assert.equal(await post('agenda-pdf', 'application/pdf', '%PDF-1.4', cookie), 200)
  for (let i = 0; i < 10; i++) assert.equal((await signIn(server, '00000')).status, 403)
  assert.equal((await signIn(server)).status, 429)
})

test('without a manager password set, nobody can sign in', async (t) => {
  const server = createApp(':memory:').listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => { server.close(); server.closeAllConnections() })
  assert.equal((await signIn(server, '')).status, 503)
  assert.equal((await signIn(server, undefined)).status, 503)
})
