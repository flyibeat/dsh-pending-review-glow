/**
 * dsh-pending-review-glow — browser half.
 *
 * CLASSIC SCRIPT: registers a lazy factory with the page module loader (id must
 * equal the package name). The factory returns the Cordis plugin.
 *
 * A slot supplies one stable anchor per row. A shared observer watches only
 * the rows, never every pointer event in the document. Selection is committed
 * by the host (class/ARIA), not inferred from a click or an elapsed timeout.
 */
window.__ModuleLoader__.load({
  id: 'dsh-pending-review-glow',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const ROUTE = '/pending-review-glow/state'
    /** Fast while the page is visible; slow in the background. */
    const POLL_VISIBLE_MS = 400
    const POLL_IDLE_MS = 2000
    const POLL_HIDDEN_MS = 3000
    const REASSERT_MS = 2000
    const REQUEST_TIMEOUT_MS = 8000
    const ATTR = 'data-dsh-session-state'
    const ACK_KEY = 'dsh-pending-review-glow:ack'
    const SLOT = 'sidebar.workspaces.session.row.action'
    const SLOT_ID = 'pending-review-glow'
    // Overview records persist across restarts. Absence from a local set is
    // not evidence of interruption: consult the native session list as well.
    const OV_ROUTE = '/session-overview/state'
    const OV_POLL_VISIBLE_MS = 5000
    const OV_POLL_HIDDEN_MS = 20000

    const zh = (function () {
      try {
        return String((navigator && navigator.language) || '').toLowerCase().indexOf('zh') === 0
      } catch (error) {
        return false
      }
    })()
    const LABEL = {
      pending: zh ? '等待答复或审批' : 'Waiting for your response',
      running: zh ? '运行中' : 'Running',
      finished: zh ? '已完成' : 'Finished',
      interrupted: zh ? '异常中断' : 'Interrupted',
      modelError: zh ? '模型请求失败' : 'Model request failed',
    }
    const DOT_COLOR = {
      pending: 'var(--dsw-alias-state-warning, #f59e0b)',
      running: 'var(--dsw-alias-state-success, #22c55e)',
      finished: 'var(--dsw-alias-state-success, #22c55e)',
      interrupted: 'var(--dsw-alias-state-danger, #f43f5e)',
      modelError: 'var(--dsw-alias-state-danger, #f43f5e)',
    }

    const CSS =
      '@keyframes dsh-prg-amber{0%,100%{box-shadow:inset 0 0 0 1px rgba(245,158,11,.35);background-color:rgba(245,158,11,.06)}50%{box-shadow:inset 0 0 0 2px rgba(245,158,11,.60),0 0 12px rgba(245,158,11,.22);background-color:rgba(245,158,11,.11)}}' +
      '@keyframes dsh-prg-green{0%,100%{box-shadow:inset 0 0 0 1px rgba(34,197,94,.13);background-color:rgba(34,197,94,.02)}50%{box-shadow:inset 0 0 0 2px rgba(34,197,94,.60),0 0 12px rgba(34,197,94,.22);background-color:rgba(34,197,94,.11)}}' +
      '@keyframes dsh-prg-dot{0%,100%{opacity:.45}50%{opacity:.60}}' +
      '@keyframes dsh-prg-red{0%,100%{box-shadow:inset 0 0 0 1px rgba(244,63,94,.13);background-color:rgba(244,63,94,.02)}50%{box-shadow:inset 0 0 0 2px rgba(244,63,94,.60),0 0 12px rgba(244,63,94,.22);background-color:rgba(244,63,94,.11)}}' +
      '[' + ATTR + '="pending"]{border-radius:8px;animation:dsh-prg-amber 2.4s ease-in-out infinite!important}' +
      '[' + ATTR + '="running"]{border-radius:8px;animation:dsh-prg-green 2.4s ease-in-out infinite!important}' +
      '[' + ATTR + '="finished"]{border-radius:8px;box-shadow:inset 0 0 0 2px rgba(34,197,94,.9),0 0 10px rgba(34,197,94,.22)!important;background-color:rgba(34,197,94,.12)!important}' +
      /* blue steady ring on the currently open row */
      '[' + ATTR + '="selected"]{border-radius:8px;box-shadow:inset 0 0 0 2px rgba(65,118,230,.95),0 0 10px rgba(65,118,230,.25)!important;background-color:rgba(65,118,230,.12)!important}' +
      /* interrupted: red but STEADY, so it reads differently from breathing pending */
      '[' + ATTR + '="interrupted"]{border-radius:8px;box-shadow:inset 0 0 0 2px rgba(244,63,94,.9),0 0 10px rgba(244,63,94,.22)!important;background-color:rgba(244,63,94,.10)!important}' +
      '[' + ATTR + '="model-error"]{border-radius:8px;animation:dsh-prg-red 2.4s ease-in-out infinite!important}' +
      '[data-dsh-prg-probe]{display:none}' +
      '[data-dsh-prg-dot]{display:inline-block;flex:none;width:8px;height:8px;border-radius:50%}' +
      '[data-dsh-prg-dot=running],[data-dsh-prg-dot=pending],[data-dsh-prg-dot=modelError]{animation:dsh-prg-dot 2.4s ease-in-out infinite}' +
      '@media (prefers-reduced-motion:reduce){' +
      '[' + ATTR + '="pending"]{animation:none!important;box-shadow:inset 0 0 0 2px rgba(245,158,11,.9)!important;background-color:rgba(245,158,11,.12)!important}' +
      '[' + ATTR + '="running"]{animation:none!important;box-shadow:inset 0 0 0 2px rgba(34,197,94,.36)!important;background-color:rgba(34,197,94,.06)!important}' +
      '[' + ATTR + '="model-error"]{animation:none!important;box-shadow:inset 0 0 0 2px rgba(244,63,94,.9)!important;background-color:rgba(244,63,94,.12)!important}' +
      '[data-dsh-prg-dot]{animation:none!important}' +
      '}'

    const mounted = new Map() // session id -> probes (a session may be shown twice)
    const owners = new WeakMap() // actual DOM row -> current probe
    let observer
    let live = { pending: new Set(), running: new Set(), finished: new Map(), modelError: new Map() }
    // A successful empty snapshot is different from not having received one:
    // a delayed first response can still contain an acknowledgement.
    let overview
    let sessionList
    let sessionStatus
    const native = new Map() // mounted sessions only; no message content

    function snapshot() {
      const state = {}
      try { state.list = sessionList?.getSnapshot?.() } catch { /* list detached */ }
      try {
        state.statuses = sessionStatus?.getSnapshot?.()
        state.readingReady = sessionStatus?.readingReady?.getSnapshot?.() !== false
      } catch { /* do not infer a read receipt while the stream is unavailable */ }
      return state
    }

    function updateNative(id, state) {
      const row = state.list?.byId?.[id]
      const status = state.statuses?.get?.(id)
      // Use the same interaction kinds as the sidebar, not tool names or card text.
      const kind = status?.pendingInteraction?.kind
      const pending = kind === 'question' || kind === 'plan-review' || kind === 'approval'
      const running = status?.running === true || row?.running === true
      const readyIdle = !running && row?.running === false && state.list.phase === 'ready'
      const boundary = row?.projectionValues?.turnBoundary
      const turn = boundary?.lastTurn
      const open = boundary?.openTurnStartSeq != null
      const prev = native.get(id)
      // Until the initial reading baseline arrives, false is only a placeholder.
      // Keep the last known receipt across a reconnect, but not across a new run.
      let completion
      if (state.readingReady && typeof status?.completionUnread === 'boolean') {
        completion = !status.completionUnread ? 'idle' : status.completionFailed ? 'interrupted' : 'finished'
      } else if (!running && status && !prev?.running) completion = prev?.completion
      if (prev && prev.pending === pending && prev.running === running &&
          prev.readyIdle === readyIdle && prev.turn === turn && prev.open === open &&
          prev.completion === completion) return false
      native.set(id, { pending, running, readyIdle, turn, open, completion })
      return true
    }

    function syncNative() {
      const state = snapshot()
      for (const [id, probes] of mounted) {
        if (updateNative(id, state)) paintSession(probes)
      }
    }

    function readAck() {
      const map = new Map()
      try {
        const raw = window.localStorage.getItem(ACK_KEY)
        const parsed = raw ? JSON.parse(raw) : null
        if (parsed && typeof parsed === 'object') {
          Object.keys(parsed).forEach(function (key) {
            const value = parsed[key]
            if (typeof value === 'number') map.set(key, value)
          })
        }
      } catch (error) {
        /* storage unavailable: session-only behaviour */
      }
      return map
    }

    const ack = readAck()

    function acknowledge(id, at) {
      // Use the host completion time. Two distinct turns can finish within a second.
      if (!Number.isFinite(at) || (ack.get(id) || 0) >= at) return
      ack.set(id, at)
      try {
        window.localStorage.setItem(ACK_KEY, JSON.stringify(Object.fromEntries(ack)))
      } catch { /* in-memory fallback when storage is unavailable */ }
    }

    function setOf(value) {
      const out = new Set()
      if (Array.isArray(value)) {
        value.forEach(function (item) {
          const id = typeof item === 'string' ? item : item && item.sessionId
          if (typeof id === 'string' && id.length > 0) out.add(id)
        })
      }
      return out
    }

    function times(value) {
      const map = new Map()
      if (Array.isArray(value)) {
        for (const entry of value) {
          if (entry && typeof entry.sessionId === 'string' && Number.isFinite(entry.at)) {
            map.set(entry.sessionId, entry.at)
          }
        }
      }
      return map
    }

    function apply(payload) {
      if (!payload || !Number.isFinite(payload.revision) || !Array.isArray(payload.running) || !Array.isArray(payload.pending)) return false
      if (payload.revision === live.revision && payload.instance === live.instance) return true
      const prev = live
      live = {
        instance: payload.instance, revision: payload.revision,
        hostStartedAt: payload.hostStartedAt,
        pending: setOf(payload.pending), running: setOf(payload.running),
        finished: times(payload.finished), modelError: times(payload.modelError),
      }
      for (const [id, probes] of mounted) {
        if (prev.pending.has(id) !== live.pending.has(id) || prev.running.has(id) !== live.running.has(id) ||
            prev.finished.get(id) !== live.finished.get(id) || prev.modelError.get(id) !== live.modelError.get(id) ||
            (prev.hostStartedAt !== live.hostStartedAt && (overview?.has(id) || native.get(id)?.open))) {
          paintSession(probes)
        }
      }
      return true
    }

    function applyOv(payload) {
      const sessions = payload && payload.sessions
      if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) return false
      const next = new Map()
      const prev = overview
      for (const id of Object.keys(sessions)) {
        const item = sessions[id]
        if (!item || typeof item.kind !== 'string') continue
        // Preserve read receipts and successful outcomes. Dropping them makes
        // an acknowledged open turn indistinguishable from a missing record.
        const { kind, turn, at, unread } = item
        const old = prev?.get(id)
        const same = old && old.kind === kind && old.turn === turn && old.at === at && old.unread === unread
        next.set(id, same ? old : { kind, turn, at, unread })
      }
      replaceOverview(next)
      return true
    }

    function replaceOverview(next) {
      const prev = overview
      if (prev === next) return
      overview = next
      for (const [id, probes] of mounted) {
        if (prev?.get(id) !== next?.get(id) || ((!prev || !next) && native.get(id)?.open)) paintSession(probes)
      }
    }

    function isInterrupted(id, status, finishedAt) {
      const record = overview?.get(id)
      // Never attribute an earlier turn’s failure or receipt to a newer one.
      const stale = record?.turn > 0 && status?.turn > record.turn
      const outcome = stale ? undefined : record
      if (outcome?.unread === false) return false
      if (outcome?.kind === 'interrupted' || outcome?.kind === 'failed') {
        // A new local completion can precede the next overview poll.
        if (finishedAt !== undefined && outcome.at < live.hostStartedAt) return false
        return outcome.unread === true
      }
      // Infer only after both sources have loaded and the host explicitly says
      // idle. Never turn an in-flight request, a read receipt or a finished
      // turn red while the two polling streams catch up.
      if (!overview || !status?.readyIdle || finishedAt !== undefined || !Number.isFinite(live.hostStartedAt)) return false
      if (!outcome) return status.open
      if (outcome.kind !== 'running') return false
      // A cold list may only have a title. An unresolved run from the prior
      // process is independent evidence even if turnBoundary is unavailable.
      if (!Number.isFinite(outcome.at) || outcome.at <= 0) return status.open
      return outcome.at < live.hostStartedAt
    }

    function stateOf(id) {
      const status = native.get(id)
      if (status?.pending || live.pending.has(id)) return 'pending'
      const failedAt = live.modelError.get(id)
      const at = live.finished.get(id)
      if (failedAt !== undefined && (at === undefined || failedAt > at)) return 'modelError'
      if (live.running.has(id) || status?.running) return 'running'
      if (isInterrupted(id, status, at)) return 'interrupted'
      // The native green dot owns both read and unread. The bounded in-memory
      // history is only a fallback when no native reading state is available.
      if (status?.completion !== undefined) return status.completion
      return at !== undefined && (ack.get(id) || 0) < at ? 'finished' : 'idle'
    }

    function liveDelay() {
      if (document.hidden) return POLL_HIDDEN_MS
      return live.running.size || live.pending.size || live.modelError.size ? POLL_VISIBLE_MS : POLL_IDLE_MS
    }

    // One outstanding request per source. Stop cancels both the next tick and
    // any pending body read. Conditional GETs skip the unchanged live snapshot.
    function poll(route, consume, delay) {
      let stopped = false
      let timer, request, etag
      let errors = 0
      async function tick() {
        if (stopped || request) return
        clearTimeout(timer)
        request = new AbortController()
        const controller = request
        const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
        try {
          const headers = { accept: 'application/json' }
          if (etag) headers['If-None-Match'] = etag
          const response = await fetch(route, {
            headers, signal: controller.signal, cache: 'no-store', credentials: 'same-origin',
          })
          if (stopped || controller.signal.aborted) return
          if (response.status === 304) {
            errors = 0
            return
          }
          if (!response.ok) {
            // A missing/disabled overview is not an empty successful response.
            if (route === OV_ROUTE && response.status === 404) replaceOverview(undefined)
            throw new Error('HTTP ' + response.status)
          }
          const body = await response.json()
          if (stopped || controller.signal.aborted) return
          if (!consume(body)) throw new Error('Invalid state snapshot')
          if (route === ROUTE) etag = response.headers?.get('etag') || undefined
          errors = 0
        } catch {
          // Retain the last good snapshot and slow down when a source is unavailable.
          errors = Math.min(4, errors + 1)
        } finally {
          clearTimeout(timeout)
          request = undefined
          if (!stopped) timer = setTimeout(tick, Math.min(30000, delay() * 2 ** errors))
        }
      }
      tick()
      return {
        refresh: tick,
        stop() {
          stopped = true
          clearTimeout(timer)
          if (request) request.abort()
        },
      }
    }

    function rowOf(node) {
      const item = node?.closest?.('[role="treeitem"][aria-selected]')
      if (item) return item
      let element = node
      for (let depth = 0; depth < 10; depth += 1) {
        const parent = element && element.parentElement
        if (!parent) return undefined
        element = parent
        let rect
        try {
          rect = element.getBoundingClientRect()
        } catch (error) {
          return undefined
        }
        if (rect.height >= 20 && rect.height <= 72 && rect.width >= 100) return element
      }
      return undefined
    }

    /** High-confidence "this row is the open one" signals only. */
    function isSelectedRow(row) {
      try {
        if (!row || !row.getAttribute) return false
        const selected = row.getAttribute('aria-selected')
        const current = row.getAttribute('aria-current')
        if (selected === 'true' || current === 'true' || current === 'page') return true
        if (selected === 'false' || current === 'false') return false
        const tokens = (row.getAttribute('class') || '').split(/\s+/)
        return tokens.some(token => !/(^|[_-])(?:not|no)[_-](?:active|selected)([_-]|$)/.test(token) &&
          /(^|[_-])(?:active|selected)([_-]|$)/.test(token))
      } catch (error) {
        return false
      }
    }

    function updateDot(entry, kind) {
      if (entry.dot === kind) return
      entry.dot = kind
      const node = entry.node
      if (kind === 'idle') {
        node.removeAttribute('data-dsh-prg-dot')
        node.removeAttribute('role')
        node.removeAttribute('title')
        node.removeAttribute('aria-label')
        node.setAttribute('aria-hidden', 'true')
        return
      }
      node.removeAttribute('aria-hidden')
      node.setAttribute('role', 'img')
      node.setAttribute('title', LABEL[kind])
      node.setAttribute('aria-label', LABEL[kind])
      node.style.backgroundColor = DOT_COLOR[kind]
      node.setAttribute('data-dsh-prg-dot', kind)
    }

    function paintSession(probes) {
      const id = probes.values().next().value?.id
      if (!id) return
      let kind = stateOf(id)
      // Only a committed selection counts as a view. Ignore right clicks, drag,
      // action buttons and hidden tabs; no deferred paint can outlive a row.
      if (kind === 'finished' && !document.hidden) {
        for (const entry of probes) {
          const { row, node } = entry
          if (row && owners.get(row) === entry && node.isConnected && row.contains(node) && isSelectedRow(row)) {
            if (native.get(id)?.completion === undefined) acknowledge(id, live.finished.get(id))
            kind = 'idle'
            break
          }
        }
      }
      for (const entry of probes) {
        const { row, node } = entry
        if (!row || owners.get(row) !== entry || !node.isConnected || !row.contains(node)) continue
        const selected = isSelectedRow(row)
        let mark = kind === 'modelError' ? 'model-error' : kind
        if (selected) mark = 'selected'
        else if (kind === 'idle') mark = null
        if (row.getAttribute(ATTR) !== mark) {
          if (mark) row.setAttribute(ATTR, mark)
          else row.removeAttribute(ATTR)
        }
        // The selected blue ring masks a retry alarm: only then add a red dot.
        updateDot(entry, kind === 'modelError' && !selected ? 'idle' : kind)
      }
    }

    function releaseRow(entry) {
      const { row } = entry
      if (row && owners.get(row) === entry) {
        owners.delete(row)
        row.removeAttribute(ATTR)
      }
      entry.row = undefined
    }

    function locate(entry) {
      releaseRow(entry)
      const row = rowOf(entry.node)
      if (!row) return
      entry.row = row
      owners.set(row, entry)
      observer?.observe(row, {
        attributes: true, attributeFilter: ['class', 'aria-current', 'aria-selected', ATTR],
      })
    }

    function RowProbe(props) {
      const id = props && props.sessionId
      const probe = React.useRef(null)
      React.useEffect(() => {
        const node = probe.current
        if (!node || typeof id !== 'string' || !id) return
        const entry = { node, id }
        if (!mounted.has(id)) mounted.set(id, new Set())
        const probes = mounted.get(id)
        probes.add(entry)
        updateNative(id, snapshot())
        locate(entry)
        paintSession(probes)
        return () => {
          releaseRow(entry)
          probes.delete(entry)
          if (!probes.size && mounted.get(id) === probes) {
            mounted.delete(id)
            native.delete(id)
          }
          if (!mounted.size) observer?.disconnect()
        }
      }, [id])
      return h('span', { ref: probe, 'data-dsh-prg-probe': '' })
    }

    function start(list, statuses) {
      sessionList = list
      sessionStatus = statuses
      const subscriptions = [
        list?.subscribe?.(syncNative),
        statuses?.subscribe?.(syncNative),
        statuses?.readingReady?.subscribe?.(syncNative),
      ]
      syncNative()
      const style = document.createElement('style')
      style.setAttribute('data-dsh-prg-css', '')
      style.textContent = CSS
      document.head.appendChild(style)
      if (typeof MutationObserver === 'function') {
        observer = new MutationObserver((records) => {
          const changed = new Set()
          for (const record of records) {
            const entry = owners.get(record.target)
            if (entry) changed.add(entry.id)
          }
          for (const id of changed) {
            const probes = mounted.get(id)
            if (probes) paintSession(probes)
          }
        })
      }
      const main = poll(ROUTE, apply, liveDelay)
      const ov = poll(OV_ROUTE, applyOv, () => document.hidden ? OV_POLL_HIDDEN_MS : OV_POLL_VISIBLE_MS)
      // One recovery timer for hidden/virtualized rows. Stable rows never need
      // to read layout again. With a DOM observer no periodic repaint is needed.
      function reconcile(visible) {
        if (document.hidden) return
        for (const [id, probes] of mounted) {
          let dirty = !observer || (visible && stateOf(id) === 'finished')
          for (const entry of probes) {
            if (!entry.node.isConnected || entry.row?.contains(entry.node)) continue
            locate(entry)
            dirty = true
          }
          if (dirty) paintSession(probes)
        }
      }
      const timer = setInterval(() => reconcile(false), REASSERT_MS)
      function onVisible() {
        if (document.hidden) return
        syncNative()
        reconcile(true)
        main.refresh()
        ov.refresh()
      }
      document.addEventListener('visibilitychange', onVisible)
      return () => {
        for (const release of subscriptions) if (typeof release === 'function') release()
        sessionList = undefined
        sessionStatus = undefined
        native.clear()
        main.stop()
        ov.stop()
        clearInterval(timer)
        document.removeEventListener('visibilitychange', onVisible)
        observer?.disconnect()
        observer = undefined
        for (const probes of mounted.values()) {
          for (const entry of probes) {
            releaseRow(entry)
            updateDot(entry, 'idle')
          }
        }
        mounted.clear()
        style.remove()
      }
    }

    return {
      inject: ['slots', 'sessions', 'uiSession', 'uiSession.sessionStatus'],
      apply(ctx) {
        ctx.effect(() => start(ctx.sessions?.list, ctx.uiSession?.sessionStatus),
          'pending-review-glow: sidebar status, shared observers and polling')
        ctx.slots.inject(SLOT, function () {
          return ctx.slots.register({ name: SLOT, id: SLOT_ID, order: 50 }, RowProbe)
        })
      },
    }
  },
})
