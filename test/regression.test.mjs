import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as drain } from 'node:timers/promises'
import * as plugin from '../lib/index.js'

function start() {
  const hooks = new Map()
  let route
  plugin.apply({
    on(name, callback) {
      if (!hooks.has(name)) hooks.set(name, [])
      hooks.get(name).push(callback)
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
  return { emit, event, retry, status, request, state, pending }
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
  let factory, Row, refresh, changed, release, dropped = false
  const fields = new Map()
  const row = {
    getBoundingClientRect: () => ({ width: 250, height: 36 }),
    contains: n => n === marker, getAttribute: key => fields.get(key) ?? null,
    setAttribute: (key, value) => fields.set(key, value), removeAttribute: key => fields.delete(key),
  }
  const marker = { isConnected: true, parentElement: row, setAttribute() {}, removeAttribute() {}, style: {} }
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
  })
  globalThis.window = { __ModuleLoader__: { load: m => { factory = m.factory } } }
  globalThis.document = {
    head: { appendChild() {} }, createElement: () => ({ setAttribute() {}, remove() {} }),
    addEventListener: (name, callback) => { refresh = callback }, removeEventListener() {},
  }
  t.mock.method(globalThis, 'fetch', async route => ({
    ok: true, status: 200, json: async () => route.includes('overview') ? overview : h.state(),
  }))
  await import('../lib/client.js')
  factory(() => react).apply({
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
  h.event('approval/asked')
  refresh(); await drain()
  assert.equal(mark(), 'pending')
})
