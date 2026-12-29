import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as drain } from 'node:timers/promises'
import * as plugin from '../lib/index.js'

function start(approver) {
  const hooks = new Map()
  if (approver) hooks.set('approval/request', [approver])
  let route
  plugin.apply({
    on(name, callback, options) {
      if (!hooks.has(name)) hooks.set(name, [])
      const chain = hooks.get(name)
      if (options?.prepend) chain.unshift(callback)
      else chain.push(callback)
    },
    effect(start) { start() },
    webServer: { register(entry) { route = entry.handler } },
  })
  const emit = (name, ...args) => hooks.get(name).map(fn => fn(...args))
  const event = (type, data = {}, id = 'a') => emit('session/event', { id }, { type, data })
  const status = (active, id = 'a') => emit('api-session/status', id, active)
  const retry = (retry, retryId = 'r', id = 'a') => event('llm/retry', { retryId, retry, failure: true }, id)
  function request(tag, method = 'GET', url = '/pending-review-glow/state') {
    const out = {}
    route({ method, url, headers: tag ? { 'if-none-match': tag } : {} }, {
      writeHead(status, headers) { out.status = status; out.tag = headers.etag },
      end(body) { out.body = body || '' },
    })
    return out
  }
  function state() { const response = request(); assert.equal(response.status, 200); return JSON.parse(response.body) }
  function pending() {
    let accept, reject
    const p = new Promise((yes, no) => { accept = yes; reject = no })
    const [result] = emit('approval/request', { agent: { id: 'a' }, toolName: 'sample' }, () => p)
    return { accept, reject, result }
  }
  function approve(request) {
    const chain = hooks.get('approval/request')
    const dispatch = i => chain[i](request, () => dispatch(i + 1))
    return dispatch(0)
  }
  return { emit, event, retry, status, request, state, pending, approve }
}

test('five distinct failures, recovery, approval priority and HTTP cache', () => {
  const h = start()
  const first = h.request()
  assert.ok(first.tag)
  assert.equal(h.request(first.tag).status, 304)
  assert.equal(h.request(first.tag).body, '')
  assert.equal(h.request(null, 'HEAD').body, '')
  assert.equal(h.request(null, 'POST').status, 405)
  assert.equal(h.request(null, 'GET', '/other').status, 404)
  assert.equal(start().request(first.tag).status, 200)
  h.status(true)
  for (const n of [1, 2, 2, 3, 1, 4]) h.retry(n)
  h.retry(1, 'other', 'b')
  h.status(true)
  assert.deepEqual(h.state().modelError, [])
  h.retry(5)
  assert.deepEqual(h.state().modelError.map(e => e.sessionId), ['a'])
  const alert = h.request().tag
  h.retry(6)
  assert.equal(h.request(alert).status, 304)
  h.event('assistant/message')
  assert.deepEqual(h.state().modelError, [])
  for (let i = 0; i < 5; i++) h.emit('api-session/error', 'a')
  assert.equal(h.state().modelError.length, 1)
  h.status(false)
  assert.deepEqual(h.state().modelError, [])
})

test('late attachment restores live progress, not replayed or completed turns', () => {
  for (const type of ['turn/start', 'step/start', 'tool/call', 'tool/result', 'assistant/message', 'llm/retry']) {
    const h = start()
    const signal = (type, time) => h.emit('session/event', { id: 'a' }, { type, time, data: {} })
    signal(type, Date.now() - 60000)
    assert.deepEqual(h.state().running, [])
    signal(type, Date.now())
    assert.deepEqual(h.state().running, ['a'])
    signal('turn/end', Date.now())
    const done = h.state()
    assert.deepEqual(done.running, [])
    assert.equal(done.finished[0].sessionId, 'a')
    signal('tool/result', Date.now())
    assert.deepEqual(h.state().running, [])
    signal('turn/start', Date.now())
    assert.deepEqual(h.state().finished, [])
    h.status(true)
    h.status(false)
    assert.equal(h.state().finished.length, 1)
  }
})

test('observes a request before an existing terminal approver without changing its answer', async () => {
  let calls = 0
  const h = start(request => {
    calls++
    assert.equal(request.agent.id, 'a')
    assert.equal(h.state().count, 1)
    return 'approved'
  })
  const result = await h.approve({ agent: { id: 'a' }, toolName: 'sample' })
  assert.equal(result, 'approved')
  assert.equal(calls, 1)
  assert.equal(h.state().count, 0)
})

test('concurrent approvals and late cleanup do not release other requests', async () => {
  const h = start()
  const first = h.pending(), second = h.pending()
  assert.equal(h.state().pending[0].count, 2)
  first.accept(42)
  assert.equal(await first.result, 42)
  assert.equal(h.state().pending[0].count, 1)
  h.event('turn/end')
  const next = h.pending()
  second.reject(new Error('cancelled'))
  await assert.rejects(second.result, /cancelled/)
  assert.equal(h.state().count, 1)
  next.accept('yes')
  await next.result
  assert.equal(h.state().count, 0)
})

test('native sessions, live progress and persisted outcomes reconcile without false red', async t => {
  const h = start()
  const boot = h.state().hostStartedAt
  assert.ok(boot > 0 && boot <= Date.now())
  const overview = { sessions: { a: { kind: 'running', at: boot - 3000 } } }
  let overviewStatus = 200
  const statuses = new Map()
  const statusListeners = new Set(), readyListeners = new Set()
  let ready = false
  const subscribe = set => fn => { set.add(fn); return () => set.delete(fn) }
  const sessionStatus = {
    getSnapshot: () => statuses, subscribe: subscribe(statusListeners),
    readingReady: { getSnapshot: () => ready, subscribe: subscribe(readyListeners) },
  }
  const notify = set => { for (const fn of set) fn() }
  const publish = (flags, id = 'a') => { statuses.set(id, flags); notify(statusListeners) }
  let factory, Row, refresh, changed, release, dropped = false
  const fields = new Map()
  const row = {
    getBoundingClientRect: () => ({ width: 250, height: 36 }),
    contains: n => n === marker, getAttribute: key => fields.get(key) ?? null,
    setAttribute: (key, value) => fields.set(key, value), removeAttribute: key => fields.delete(key),
  }
  const marks = new Map()
  const marker = { isConnected: true, parentElement: row, style: {},
    setAttribute: (key, value) => marks.set(key, value), removeAttribute: key => marks.delete(key) }
  const dot = () => marks.get('data-dsh-prg-dot')
  const react = {
    useRef: () => ({ current: marker }), useEffect: fn => { release = fn() }, createElement() {},
  }
  const native = { running: true, projectionValues: { turnBoundary: { openTurnStartSeq: 20 } } }
  const list = { phase: 'ready', byId: { a: native } }
  const effects = []
  t.after(() => {
    release?.()
    for (const cleanup of effects) cleanup()
    delete globalThis.document
    delete globalThis.window
    assert.equal(dropped, true)
    assert.equal(statusListeners.size, 0)
    assert.equal(readyListeners.size, 0)
  })
  globalThis.window = { __ModuleLoader__: { load: m => { factory = m.factory } } }
  globalThis.document = {
    head: { appendChild() {} }, createElement: () => ({ setAttribute() {}, remove() {} }),
    addEventListener: (name, callback) => { refresh = callback }, removeEventListener() {},
  }
  t.mock.method(globalThis, 'fetch', async (route, options) => {
    assert.equal(options.method ?? 'GET', 'GET')
    const isOverview = route.includes('overview')
    const status = isOverview ? overviewStatus : 200
    return { ok: status === 200, status, json: async () => isOverview ? overview : h.state() }
  })
  await import('../lib/client.js')
  const client = factory(() => react)
  assert.ok(client.inject.includes('uiSession.sessionStatus'))
  client.apply({
    uiSession: { sessionStatus },
    effect: fn => effects.push(fn()),
    slots: { inject: (_, fn) => fn(), register: (_, render) => { Row = render } },
    sessions: { list: {
      getSnapshot: () => list, subscribe(fn) { changed = fn; return () => { dropped = true } },
    } },
  })
  Row({ sessionId: 'a' })
  const mark = () => row.getAttribute('data-dsh-session-state')
  await drain()
  assert.equal(mark(), 'running') // initial status event was missed

  await t.test('unanswered questions preempt running immediately; switching keeps the blue row and amber dot', () => {
    const question = { kind: 'question', get questions() { throw Error('must not read the question body') } }
    publish({ pendingInteraction: question, running: true }, 'other')
    assert.equal(mark(), 'running')
    publish({ pendingInteraction: question, running: true })
    assert.equal(mark(), 'pending')
    assert.equal(dot(), 'pending')
    row.setAttribute('aria-selected', 'true')
    refresh()
    assert.equal(mark(), 'selected')
    assert.equal(dot(), 'pending')
    assert.match(marker.style.backgroundColor, /state-warning/)
    row.setAttribute('aria-selected', 'false')
    refresh()
    assert.equal(mark(), 'pending')
    publish({ running: true })
    assert.equal(mark(), 'running')
    assert.equal(dot(), 'running')
  })
  await t.test('all sidebar interaction types preserve yellow until the last one is gone', () => {
    for (const kind of ['plan-review', 'question', 'approval', 'question']) {
      publish({ pendingInteraction: { kind }, running: true })
      assert.equal(mark(), 'pending')
    }
    publish({ pendingInteraction: { kind: 'other' }, running: true })
    assert.equal(mark(), 'running')
    publish({})
  })
  await drain()
  native.running = false
  list.phase = 'loading'
  changed()
  assert.notEqual(mark(), 'interrupted')
  list.phase = 'ready'
  changed()
  assert.equal(mark(), 'interrupted') // open idle turn from a previous process
  overview.sessions.a.at = boot + 1
  refresh(); await drain()
  assert.notEqual(mark(), 'interrupted') // same-process mismatch alone is not a crash
  const setOutcome = async record => {
    overview.sessions = record ? { a: record } : {}
    refresh(); await drain()
  }
  const oldRun = { kind: 'running', turn: 7, seq: 20, at: boot - 3000 }
  await t.test('restart: a prior running record survives a cold row without turn hints', async () => {
    delete native.projectionValues
    changed()
    await setOutcome(oldRun)
    assert.equal(mark(), 'interrupted')
    assert.equal(dot(), 'interrupted')
    release()
    Row({ sessionId: 'a' })
    assert.equal(mark(), 'interrupted')
    list.phase = 'pending'; changed()
    assert.notEqual(mark(), 'interrupted')
    list.phase = 'ready'; native.running = undefined; changed()
    assert.notEqual(mark(), 'interrupted')
    native.running = false; changed()
    assert.equal(mark(), 'interrupted')
    publish({ running: true })
    assert.equal(mark(), 'running')
    publish({})
    await setOutcome({ ...oldRun, kind: 'interrupted', unread: false })
    assert.equal(mark(), null)
  })
  await t.test('restart: an idle open turn survives a missing record but respects a matching acknowledgement', async () => {
    native.projectionValues = { turnBoundary: { lastTurn: 7, openTurnStartSeq: 20 } }
    changed()
    assert.equal(mark(), null)
    await setOutcome(null)
    assert.equal(mark(), 'interrupted')
    refresh(); await drain()
    assert.equal(mark(), 'interrupted')
    await setOutcome({ ...oldRun, kind: 'interrupted', unread: false })
    assert.equal(mark(), null)
    await setOutcome({ ...oldRun, kind: 'completed' })
    assert.equal(mark(), null)
    await setOutcome({ ...oldRun, at: boot + 1 })
    assert.notEqual(mark(), 'interrupted')
  })
  await t.test('receipts and failures are scoped to their turn; active and pending sessions win', async () => {
    const prior = { ...oldRun, kind: 'interrupted', unread: false }
    await setOutcome(prior)
    native.projectionValues.turnBoundary = { lastTurn: 8, openTurnStartSeq: 35 }
    changed()
    assert.equal(mark(), 'interrupted') // an older receipt is not this turn's receipt
    publish({ pendingInteraction: { kind: 'question' } })
    assert.equal(mark(), 'pending')
    publish({})
    native.running = true; changed()
    assert.equal(mark(), 'running')
    native.projectionValues.turnBoundary.openTurnStartSeq = null
    native.running = false; changed()
    await setOutcome({ ...oldRun, kind: 'failed', unread: true })
    assert.equal(mark(), null)
    await setOutcome(oldRun)
    assert.equal(mark(), null)
    await setOutcome({ ...oldRun, kind: 'failed', turn: 8, unread: true })
    assert.equal(mark(), 'interrupted')
    await setOutcome({ ...oldRun, kind: 'failed', turn: 8, unread: false })
    assert.equal(mark(), null)
  })
  overview.sessions.a = { kind: 'failed', unread: true }
  refresh(); await drain()
  assert.equal(mark(), 'interrupted')
  native.running = true
  changed()
  assert.equal(mark(), 'running') // stale failure cannot override new work
  native.running = false
  changed()
  h.emit('session/event', { id: 'a' }, { type: 'step/start', time: Date.now() })
  refresh(); await drain()
  assert.equal(mark(), 'running')
  for (let i = 1; i <= 5; i++) h.retry(i)
  refresh(); await drain()
  assert.equal(mark(), 'model-error')
  publish({ running: true, pendingInteraction: { kind: 'question' } })
  assert.equal(mark(), 'pending')
  publish({ running: false })
  assert.equal(mark(), 'model-error')
  h.event('approval/asked')
  refresh(); await drain()
  assert.equal(mark(), 'pending')
  h.event('approval/decided')
  h.event('turn/end')
  native.projectionValues.turnBoundary.openTurnStartSeq = null
  overview.sessions = {}
  changed(); refresh(); await drain()
  await t.test('authoritative read status replaces the fallback only after the initial baseline', () => {
    publish({ running: false, completionUnread: false })
    assert.equal(mark(), 'finished')
    ready = true
    notify(readyListeners)
    assert.equal(mark(), null)
    publish({ completionUnread: true, completionFailed: true })
    assert.equal(mark(), 'interrupted')
    publish({ completionUnread: false })
    assert.equal(mark(), null)
  })
  await t.test('a native unread completion survives a missing host entry and reload; read clears immediately', async () => {
    h.emit('api-session/removed', 'a')
    refresh(); await drain()
    assert.deepEqual(h.state().finished, [])
    overview.sessions.a = { kind: 'completed', at: Date.now() }
    refresh(); await drain()
    assert.equal(mark(), null) // completed alone is not unread
    publish({ completionUnread: true, running: false })
    assert.equal(mark(), 'finished')
    assert.equal(dot(), 'finished')
    ready = false; notify(readyListeners)
    assert.equal(mark(), 'finished')
    ready = true; notify(readyListeners)
    publish({ completionUnread: true, running: true })
    assert.equal(mark(), 'running')
    publish({ completionUnread: true, pendingInteraction: { kind: 'question' } })
    assert.equal(mark(), 'pending')
    publish({ completionUnread: true, running: false })
    assert.equal(mark(), 'finished')
    publish({ completionUnread: false })
    assert.equal(mark(), null)
    assert.equal(dot(), undefined)
    h.status(true); h.status(false); refresh(); await drain()
    assert.equal(mark(), null) // stale host history cannot light a read row
    publish({ completionUnread: true })
    assert.equal(mark(), 'finished') // manual unread overrides old local acknowledgement
    publish({ completionUnread: false })
    assert.equal(mark(), null)
  })
  await t.test('a newer live completion wins over a previous host record while overview catches up', async () => {
    await setOutcome({ ...oldRun, turn: 8 })
    assert.equal(mark(), null)
    await setOutcome({ ...oldRun, turn: 8, kind: 'failed', unread: true })
    assert.equal(mark(), null)
    await setOutcome({ kind: 'failed', turn: 9, at: Date.now(), unread: true })
    assert.equal(mark(), 'interrupted')
    await setOutcome({ kind: 'failed', turn: 9, at: Date.now(), unread: false })
    assert.equal(mark(), null)
  })
  await t.test('an unavailable overview is not an empty table; receipt changes repaint the row', async () => {
    h.emit('api-session/removed', 'a')
    overviewStatus = 404
    refresh(); await drain()
    native.projectionValues.turnBoundary = { lastTurn: 10, openTurnStartSeq: 80 }
    changed()
    assert.equal(mark(), null)
    overviewStatus = 200
    await setOutcome(null)
    assert.equal(mark(), 'interrupted')
    overviewStatus = 503
    refresh(); await drain()
    assert.equal(mark(), 'interrupted')
    overviewStatus = 200
    await setOutcome({ kind: 'interrupted', turn: 10, unread: false })
    assert.equal(mark(), null)
    release()
    Row({ sessionId: 'a' })
    assert.equal(mark(), null)
    overviewStatus = 404
    refresh(); await drain()
    assert.equal(mark(), null)
    overviewStatus = 200
    await setOutcome({ kind: 'running', turn: 10, at: boot - 1 })
    assert.equal(mark(), 'interrupted')
    native.running = true; changed()
    assert.equal(mark(), 'running')
    h.status(true); refresh(); await drain()
    native.running = false; changed()
    assert.equal(mark(), 'running')
    h.status(false); refresh(); await drain()
    assert.equal(mark(), null)
  })
})
