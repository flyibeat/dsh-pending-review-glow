/**
 * dsh-pending-review-glow — Host half.
 *
 * Approval, running, completion and sustained model failures, served as one snapshot.
 *
 *  - pending : an approval is open (audit `approval/asked` .. `approval/decided`,
 *              cross-checked on the `approval/request` waterfall via prepend)
 *  - running : the agent is working (`api-session/status` emit, sessionId+running)
 *  - finished: when a Session last went running -> idle (`api-session/status`)
 *
 *  - modelError: five distinct consecutive failures, cleared on success or a boundary.
 *
 * The approval waterfall is only observed; next() owns its result.
 *
 * Zero imports: nothing can fail to resolve at activation.
 */

export const name = 'pending-review-glow'

export const inject = ['webServer']

const ROUTE_PREFIX = '/pending-review-glow'
const ROUTE_STATE = '/pending-review-glow/state'

const ASKED = 'approval/asked'
const DECIDED = 'approval/decided'

/** Keep the finished table from growing without bound. */
const FINISHED_LIMIT = 200
/** Keep the model-failure table bounded (most recent failures per Session). */
const MODEL_FAILURE_LIMIT = 300
/** Consecutive model request failures required before showing modelError. */
const MODEL_FAILURE_THRESHOLD = 5

function stringOf(value) {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function toolOf(data) {
  if (!data || typeof data !== 'object') return undefined
  return stringOf(data.tool) || stringOf(data.toolName) || stringOf(data.name) || undefined
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  /** Session id -> open audit asks and the first tool name. */
  const asks = new Map()
  /** Session id -> requests still waiting on the waterfall (potentially concurrent). */
  const live = new Map()
  /** Session ids whose agent is currently working. */
  const running = new Set()
  // A hot-loaded plugin can miss the initial status=true. Only fresh events,
  // not the replay of an old turn, may establish an inferred running session.
  const attachedAt = Date.now()
  const hostStartedAt = Math.floor(attachedAt - process.uptime() * 1000)
  const inferred = new Set()
  const progress = new Set(['turn/start', 'step/start', 'tool/call', 'tool/result', 'assistant/message', 'llm/retry'])
  /** Session id -> ms timestamp of the last running -> idle transition. */
  const finished = new Map()
  // One bounded record per session. Stop collecting retry keys once the alarm is on.
  const failures = new Map()
  const instance = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
  let cachedBody

  let revision = 0
  let seen = 0
  let askedTotal = 0
  let decidedTotal = 0
  /** Ring of the most recent approval-related events, for diagnosis. */
  const recent = []

  const note = (type, sessionId) => {
    recent.push({ type, sessionId, at: Date.now() })
    if (recent.length > 10) recent.shift()
  }

  const touch = () => {
    cachedBody = undefined
    revision += 1
  }

  const markFinished = (id) => {
    inferred.delete(id)
    if (!running.delete(id)) return false
    finished.set(id, Date.now())
    if (finished.size > FINISHED_LIMIT) finished.delete(finished.keys().next().value)
    return true
  }

  const snapshot = () => {
    // Only genuine approval sources belong here. A running Session is NOT
    // pending: it is reported separately in `running`, and mixing the two made
    // every working row paint red (red outranks yellow).
    const ids = new Set()
    asks.forEach((_entry, id) => ids.add(id))
    live.forEach((_entry, id) => ids.add(id))

    const pending = []
    ids.forEach((sessionId) => {
      const audit = asks.get(sessionId)
      const waiting = live.get(sessionId)
      const direct = waiting && waiting.values().next().value
      pending.push({
        sessionId,
        // Audit and waterfall can describe the same request; never add their counts.
        count: Math.max(audit ? audit.count : 0, waiting ? waiting.size : 0),
        tool: (audit && audit.tool) || (direct && direct.tool) || undefined,
        since: (audit && audit.since) || (direct && direct.since) || Date.now(),
      })
    })

    const modelErrorList = []
    failures.forEach((entry, sessionId) => {
      if (entry.at !== undefined) modelErrorList.push({ sessionId, at: entry.at })
    })
    const finishedList = []
    finished.forEach((at, sessionId) => finishedList.push({ sessionId, at }))

    return {
      instance,
      hostStartedAt,
      revision,
      seen,
      asks: askedTotal,
      count: pending.length,
      pending,
      running: Array.from(running),
      finished: finishedList,
      modelError: modelErrorList,
      decided: decidedTotal,
      recent,
    }
  }

  // ------------------------------------------------- pending (audit source)
  ctx.on('session/event', (session, event) => {
    try {
      const type = event && event.type
      const sessionId = session && session.id
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      if (progress.has(type)) {
        if (running.has(sessionId) || !Number.isFinite(event.time) || event.time < attachedAt) return
        if (finished.has(sessionId) && (type !== 'turn/start' || event.time < finished.get(sessionId))) return
        running.add(sessionId)
        inferred.add(sessionId)
        finished.delete(sessionId)
        touch()
        return
      }
      if (type !== ASKED && type !== DECIDED && type !== 'turn/end') return

      // A request is turn-enclosed, so a turn that ended cannot still be
      // waiting on an approval: any leftover count here is stale.
      if (type === 'turn/end') {
        note(type, sessionId)
        if (inferred.has(sessionId)) markFinished(sessionId)
        asks.delete(sessionId)
        live.delete(sessionId)
        failures.delete(sessionId)
        touch()
        return
      }

      if (type === ASKED) {
        askedTotal += 1
        note(type, sessionId)
        const current = asks.get(sessionId)
        asks.set(sessionId, {
          count: (current ? current.count : 0) + 1,
          tool: (current && current.tool) || toolOf(event.data),
          since: (current && current.since) || Date.now(),
        })
        touch()
        return
      }

      decidedTotal += 1
      note(type, sessionId)
      const current = asks.get(sessionId)
      if (!current) return touch()
      if (current.count <= 1) asks.delete(sessionId)
      else asks.set(sessionId, { count: current.count - 1, tool: current.tool, since: current.since })
      touch()
    } catch {
      /* an unexpected payload must never break the feed */
    }
  })

  // --------------------------------------------------------- running / done
  ctx.on('api-session/status', (sessionId, isRunning) => {
    try {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      if (isRunning === true) {
        inferred.delete(sessionId)
        if (running.has(sessionId)) return
        running.add(sessionId)
        finished.delete(sessionId)
        failures.delete(sessionId)
        touch()
        return
      }
      if (isRunning !== false) return
      const hadFailure = failures.delete(sessionId)
      if (markFinished(sessionId) || hadFailure) touch()
    } catch {
      /* ignore */
    }
  })

  ctx.on('api-session/removed', (sessionId) => {
    try {
      if (typeof sessionId !== 'string') return
      let dirty = false
      if (asks.delete(sessionId)) dirty = true
      if (live.delete(sessionId)) dirty = true
      inferred.delete(sessionId)
      if (running.delete(sessionId)) dirty = true
      if (finished.delete(sessionId)) dirty = true
      if (failures.delete(sessionId)) dirty = true
      if (dirty) touch()
    } catch {
      /* ignore */
    }
  })

  // ------------------------------------------------------ live model failures
  /**
   * Count consecutive model request failures. Only a sustained streak
   * (>= MODEL_FAILURE_THRESHOLD) turns the row red; any successful response,
   * turn boundary, or status restart resets the streak immediately.
   */
  const recordModelFailure = (sessionId, retryId, retryNumber) => {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return
    let entry = failures.get(sessionId)
    if (!entry) {
      if (failures.size >= MODEL_FAILURE_LIMIT) {
        const oldest = failures.keys().next().value
        if (failures.get(oldest).at !== undefined) touch()
        failures.delete(oldest)
      }
      entry = { count: 0, keys: new Set(), at: undefined }
      failures.set(sessionId, entry)
    }
    if (entry.at !== undefined) return
    if (Number.isFinite(retryNumber)) {
      const key = JSON.stringify([typeof retryId === 'string' || typeof retryId === 'number' ? retryId : null, retryNumber])
      if (entry.keys.has(key)) return
      entry.keys.add(key)
    }
    if (++entry.count < MODEL_FAILURE_THRESHOLD) return
    entry.keys.clear()
    entry.at = Date.now()
    note('model-error', sessionId)
    touch()
  }
  const clearModelFailure = (sessionId) => {
    const entry = failures.get(sessionId)
    if (!entry) return
    failures.delete(sessionId)
    if (entry.at !== undefined) touch()
  }
  ctx.on('session/event', (session, event) => {
    try {
      const sessionId = session && session.id
      if (typeof sessionId !== 'string') return
      const t = event && event.type
      if (t === 'turn/start' || t === 'assistant/message') clearModelFailure(sessionId)
    } catch {
      /* ignore */
    }
  })
  ctx.on('api-session/added', (summary) => clearModelFailure(summary && summary.sessionId))
  ctx.on('api-session/error', (sessionId) => recordModelFailure(sessionId))
  ctx.on('session/event', (session, event) => {
    try {
      const sessionId = session && session.id
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      const type = event && event.type
      if (type !== 'llm/retry') return
      const data = event.data || {}
      if (data.failure) recordModelFailure(sessionId, data.retryId, data.retry)
    } catch {
      /* an unexpected payload must never break the feed */
    }
  })

  // -------------------------------------------- approval waterfall (prepend)
  ctx.on(
    'approval/request',
    async (request, next) => {
      let key, ticket
      try {
        const agent = request && request.agent
        const id = agent && agent.id
        if (typeof id === 'string' && id.length > 0) {
          seen += 1
          key = id
          ticket = { tool: stringOf(request.toolName), since: Date.now() }
          if (!live.has(id)) live.set(id, new Set())
          live.get(id).add(ticket)
          touch()
        }
      } catch {
        key = undefined
      }
      try {
        return await next()
      } finally {
        const waiting = live.get(key)
        if (waiting && waiting.delete(ticket)) {
          if (!waiting.size) live.delete(key)
          touch()
        }
      }
    },
    { prepend: true },
  )

  // ------------------------------------------------------------------- route
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: ROUTE_PREFIX,
        handler: (request, response) => {
          let status = 200
          let body = ''
          const etag = `"glow-${instance}-${revision}"`
          try {
            const pathname = new URL(request.url || '/', 'http://dsh.internal').pathname
            if (pathname !== ROUTE_STATE) {
              status = 404
              body = 'not found'
            } else if (request.method !== 'GET' && request.method !== 'HEAD') {
              status = 405
              body = ''
            } else if (request.headers && request.headers['if-none-match'] === etag) {
              status = 304
            } else if (request.method === 'GET') {
              if (cachedBody === undefined) cachedBody = JSON.stringify(snapshot())
              body = cachedBody
            }
          } catch {
            status = 500
            body = ''
          }
          try {
            response.writeHead(status, {
              'content-type': 'application/json; charset=utf-8',
              'cache-control': 'no-store',
              ...(status === 200 || status === 304 ? { etag } : {}),
            })
            response.end(request.method === 'HEAD' ? undefined : body)
          } catch {
            /* client gone */
          }
        },
      }),
    'pending-review-glow: state route',
  )
}
