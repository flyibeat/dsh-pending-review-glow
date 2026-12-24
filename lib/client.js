/**
 * dsh-pending-review-glow — browser half.
 *
 * CLASSIC SCRIPT: registers a lazy factory with the page module loader (id must
 * equal the package name). The factory returns the Cordis plugin.
 *
 * Three row states, one visual language (inset ring + tinted fill), differing in
 * colour and motion:
 *
 *   pending      (yellow) breathing   an approval is waiting for you
 *   running      (green)   breathing   the agent is working
 *   finished     (green)   steady      a run just ended, nothing to approve, and
 *                                       the row has not been opened since it ended
 *   interrupted  (red)     steady      the last turn was aborted, failed, or a
 *   modelError   (red)     breathing    live model retry / API failure in flight
 *                                       crash leftover (from dsh-session-overview)
 *   selected     (blue)    steady      the row the user is currently looking at
 *
 * "Opened since it ended" is tracked in localStorage by the row's own
 * pointerdown, so clicking the row clears the green for good (until the next
 * run finishes).
 */
window.__ModuleLoader__.load({
  id: 'dsh-pending-review-glow',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const ROUTE = '/pending-review-glow/state'
    /** Fast while the page is visible; slow in the background. */
    const POLL_VISIBLE_MS = 400
    const POLL_HIDDEN_MS = 3000
    const REASSERT_MS = 2000
    const ATTR = 'data-dsh-session-state'
    const ACK_KEY = 'dsh-pending-review-glow:ack'
    const SLOT = 'sidebar.workspaces.session.row.action'
    const SLOT_ID = 'pending-review-glow'
    // dsh-session-overview persists turn outcomes; we consume them for the red
    // 'interrupted' ring (unread interrupted/failed, or a running record the live
    // host no longer reports = crash leftover). Ack is owned by overview itself.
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
      pending: zh ? '待审核' : 'Pending review',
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
      '@keyframes dsh-prg-amber{0%,100%{box-shadow:inset 0 0 0 1px rgba(245,158,11,.35);background-color:rgba(245,158,11,.06)}50%{box-shadow:inset 0 0 0 2px rgba(245,158,11,.95),0 0 12px rgba(245,158,11,.35);background-color:rgba(245,158,11,.18)}}' +
      '@keyframes dsh-prg-green{0%,100%{box-shadow:inset 0 0 0 1px rgba(34,197,94,.13);background-color:rgba(34,197,94,.02)}50%{box-shadow:inset 0 0 0 2px rgba(34,197,94,.40),0 0 10px rgba(34,197,94,.10);background-color:rgba(34,197,94,.06)}}' +
      '@keyframes dsh-prg-dot{0%,100%{opacity:.45}50%{opacity:1}}' +
      '@keyframes dsh-prg-red{0%,100%{box-shadow:inset 0 0 0 1px rgba(244,63,94,.13);background-color:rgba(244,63,94,.02)}50%{box-shadow:inset 0 0 0 2px rgba(244,63,94,.95),0 0 12px rgba(244,63,94,.35);background-color:rgba(244,63,94,.18)}}' +
      '[' + ATTR + '="pending"]{border-radius:8px;animation:dsh-prg-amber 2.4s ease-in-out infinite!important}' +
      '[' + ATTR + '="running"]{border-radius:8px;animation:dsh-prg-green 2.4s ease-in-out infinite!important}' +
      '[' + ATTR + '="finished"]{border-radius:8px;box-shadow:inset 0 0 0 2px rgba(34,197,94,.9),0 0 10px rgba(34,197,94,.22)!important;background-color:rgba(34,197,94,.12)!important}' +
      /* blue steady ring on the currently open row */
      '[' + ATTR + '="selected"]{border-radius:8px;box-shadow:inset 0 0 0 2px rgba(65,118,230,.95),0 0 10px rgba(65,118,230,.25)!important;background-color:rgba(65,118,230,.12)!important}' +
      /* interrupted: red but STEADY, so it reads differently from breathing pending */
      '[' + ATTR + '="interrupted"]{border-radius:8px;box-shadow:inset 0 0 0 2px rgba(244,63,94,.9),0 0 10px rgba(244,63,94,.22)!important;background-color:rgba(244,63,94,.10)!important}' +
      '[' + ATTR + '="model-error"]{border-radius:8px;animation:dsh-prg-red 2.4s ease-in-out infinite!important}' +
      '@media (prefers-reduced-motion:reduce){' +
      '[' + ATTR + '="pending"]{animation:none!important;box-shadow:inset 0 0 0 2px rgba(245,158,11,.9)!important;background-color:rgba(245,158,11,.12)!important}' +
      '[' + ATTR + '="running"]{animation:none!important;box-shadow:inset 0 0 0 2px rgba(34,197,94,.36)!important;background-color:rgba(34,197,94,.06)!important}' +
      '[' + ATTR + '="model-error"]{animation:none!important;box-shadow:inset 0 0 0 2px rgba(244,63,94,.9)!important;background-color:rgba(244,63,94,.12)!important}' +
      '}'

    const MODEL_FAILURE_LIMIT = 300
    const state = { pending: new Set(), running: new Set(), finished: new Map(), revision: -1, ov: new Map(), ovRevision: -1, modelError: new Map() }
    const listeners = new Set()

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

    function ackSession(sessionId) {
      if (typeof sessionId !== 'string') return
      const now = Date.now()
      const previous = ack.get(sessionId) || 0
      // Idempotent: repeated calls (paint ticks, double clicks) stay quiet.
      if (now - previous < 1000) return
      ack.set(sessionId, now)
      try {
        const flat = {}
        ack.forEach(function (value, key) {
          flat[key] = value
        })
        window.localStorage.setItem(ACK_KEY, JSON.stringify(flat))
      } catch (error) {
        /* ignore */
      }
      // Re-render the subscribers so a row that just became "seen" drops the
      // green immediately instead of waiting for the next poll.
      notify()
    }

    function notify() {
      listeners.forEach(function (listener) {
        try {
          listener()
        } catch (error) {
          /* one bad subscriber must not stop the rest */
        }
      })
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

    function apply(payload) {
      if (!payload || typeof payload !== 'object') return
      if (typeof payload.revision === 'number' && payload.revision === state.revision) return
      if (typeof payload.revision === 'number') state.revision = payload.revision
      state.pending = setOf(payload.pending)
      state.running = setOf(payload.running)
      const finished = new Map()
      if (Array.isArray(payload.finished)) {
        payload.finished.forEach(function (item) {
          if (item && typeof item.sessionId === 'string' && typeof item.at === 'number') {
            finished.set(item.sessionId, item.at)
          }
        })
      }
      state.finished = finished
      const me = new Map()
      if (Array.isArray(payload.modelError)) {
        payload.modelError.forEach(function (item) {
          if (item && typeof item.sessionId === 'string' && typeof item.at === 'number') me.set(item.sessionId, item.at)
        })
      }
      state.modelError = me
      notify()
    }

    function applyOv(payload) {
      if (!payload || typeof payload !== 'object') return
      const sessions = payload.sessions
      if (!sessions || typeof sessions !== 'object') return
      const ov = new Map()
      Object.keys(sessions).forEach(function (id) {
        const rec = sessions[id]
        if (rec && typeof rec === 'object' && typeof rec.kind === 'string') ov.set(id, rec)
      })
      state.ov = ov
      notify()
    }

    function nextDelay() {
      try {
        return document.hidden ? POLL_HIDDEN_MS : POLL_VISIBLE_MS
      } catch (error) {
        return POLL_VISIBLE_MS
      }
    }

    function startPolling() {
      let stopped = false
      let timer
      let inFlight = false
      const tick = function () {
        if (stopped || inFlight) return
        inFlight = true
        let request
        try {
          request = fetch(ROUTE, { headers: { accept: 'application/json' }, cache: 'no-store' })
        } catch (error) {
          request = undefined
        }
        if (!request) {
          inFlight = false
          timer = setTimeout(tick, nextDelay())
          return
        }
        request
          .then(function (response) {
            return response && response.ok ? response.json() : undefined
          })
          .then(function (payload) {
            if (!stopped && payload !== undefined) apply(payload)
          })
          .catch(function () {
            /* transient: keep the previous set and retry */
          })
          .then(function () {
            inFlight = false
            if (!stopped) timer = setTimeout(tick, nextDelay())
          })
      }

      const onVisible = function () {
        try {
          if (!document.hidden) {
            if (timer !== undefined) clearTimeout(timer)
            tick()
          }
        } catch (error) {
          /* ignore */
        }
      }
      try {
        document.addEventListener('visibilitychange', onVisible)
      } catch (error) {
        /* ignore */
      }

      tick()
      return function () {
        stopped = true
        if (timer !== undefined) clearTimeout(timer)
        try {
          document.removeEventListener('visibilitychange', onVisible)
        } catch (error) {
          /* ignore */
        }
      }
    }

    function startOvPolling() {
      let stopped = false
      let timer
      let inFlight = false
      const tick = function () {
        if (stopped || inFlight) return
        inFlight = true
        let request
        try {
          request = fetch(OV_ROUTE, { headers: { accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin' })
        } catch (error) {
          request = undefined
        }
        if (!request) {
          inFlight = false
          timer = setTimeout(tick, OV_POLL_VISIBLE_MS)
          return
        }
        request
          .then(function (response) {
            return response && response.ok ? response.json() : undefined
          })
          .then(function (payload) {
            if (!stopped && payload !== undefined) applyOv(payload)
          })
          .catch(function () {
            /* overview plugin absent/disabled: stay with the three native states */
          })
          .then(function () {
            inFlight = false
            if (!stopped) timer = setTimeout(tick, document.hidden ? OV_POLL_HIDDEN_MS : OV_POLL_VISIBLE_MS)
          })
      }
      tick()
      return function () {
        stopped = true
        if (timer !== undefined) clearTimeout(timer)
      }
    }

    /** Raw state of one session, ignoring DOM selection. */
    function stateOf(sessionId) {
      if (state.pending.has(sessionId)) return 'pending'
      const failedAt = state.modelError.get(sessionId)
      if (failedAt !== undefined) {
        const finishedAt = state.finished.get(sessionId)
        if (finishedAt === undefined || failedAt > finishedAt) return 'modelError'
      }
      if (state.running.has(sessionId)) return 'running'
      // reaching here means the live host does NOT report this session running
      const ovRec = state.ov.get(sessionId)
      if (ovRec && ((ovRec.kind === 'interrupted' || ovRec.kind === 'failed') && ovRec.unread === true)) return 'interrupted'
      // A stale 'running' record means crash-leftover ONLY if this host ever
      // never saw the session run-and-end; a run that just finished is tracked
      // in `finished` atomically with `running` (same snapshot), so the window
      // between overview's 5s poll and turn/end never flashes red.
      if (ovRec && ovRec.kind === 'running' && !state.finished.has(sessionId)) return 'interrupted'
      const at = state.finished.get(sessionId)
      if (at === undefined) return 'idle'
      const ackedAt = ack.get(sessionId) || 0
      return ackedAt >= at ? 'idle' : 'finished'
    }

    function useSessionState(sessionId) {
      const pair = React.useState(0)
      const force = pair[1]
      React.useEffect(
        function () {
          const listener = function () {
            force(function (value) {
              return value + 1
            })
          }
          listeners.add(listener)
          return function () {
            listeners.delete(listener)
          }
        },
        [sessionId],
      )
      return stateOf(sessionId)
    }

    function rowOf(node) {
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
        if (row.getAttribute('aria-selected') === 'true') return true
        const current = row.getAttribute('aria-current')
        if (current === 'true' || current === 'page') return true
        const className = row.getAttribute('class') || ''
        return /(^|[\s_-])(active|selected)([\s_-]|$)/.test(className)
      } catch (error) {
        return false
      }
    }

    function RowProbe(props) {
      const sessionId = props && props.sessionId
      const kind = useSessionState(sessionId)
      const attr = kind === 'modelError' ? 'model-error' : kind
      const probe = React.useRef(null)

      React.useEffect(
        function () {
          const node = probe.current
          if (!node) return undefined
          let row = rowOf(node)
          const real = kind === 'idle' ? undefined : attr

          // Watching a Session finish counts as having seen it: acknowledge at
          // the moment the run ends while its row is the open one, so switching
          // to another row later does not resurrect the green.
          if (real === 'finished' && row && isSelectedRow(row)) ackSession(sessionId)

          const paint = function () {
            const current = rowOf(node)
            if (current && current !== row) row = current
            if (!row) return
            if (real === 'finished' && isSelectedRow(row)) ackSession(sessionId)
            try {
              if (isSelectedRow(row)) row.setAttribute(ATTR, 'selected')
              else if (real === undefined) row.removeAttribute(ATTR)
              else row.setAttribute(ATTR, real)
            } catch (error) {
              /* detached */
            }
          }

          const onOpen = function () {
            ackSession(sessionId)
            paint()
          }

          if (row) {
            try {
              row.addEventListener('pointerdown', onOpen, true)
            } catch (error) {
              /* ignore */
            }
          }
          const onDocPointer = function () {
            paint()
            // aria-selected updates when React commits; repaint shortly to catch it
            setTimeout(paint, 150)
          }
          try {
            document.addEventListener('pointerdown', onDocPointer, true)
          } catch (error) {
            /* ignore */
          }
          paint()
          const timer = setInterval(paint, REASSERT_MS)

          return function () {
            clearInterval(timer)
            try {
              document.removeEventListener('pointerdown', onDocPointer, true)
            } catch (error) {
              /* ignore */
            }
            if (row) {
              try {
                row.removeEventListener('pointerdown', onOpen, true)
                row.removeAttribute(ATTR)
              } catch (error) {
                /* detached */
              }
            }
          }
        },
        [kind, sessionId],
      )

      if (kind === 'idle' || kind === 'modelError') {
        // keep the stylesheet mounted so the blue selected ring works on plain rows too
        return h('span', { ref: probe, 'aria-hidden': 'true', style: { display: 'none' } }, [
          h('style', { key: 'style' }, CSS),
        ])
      }

      return h('span', { ref: probe, style: { display: 'inline-flex', alignItems: 'center' } }, [
        h('style', { key: 'style' }, CSS),
        h('span', {
          key: 'dot',
          title: LABEL[kind],
          'aria-label': LABEL[kind],
          role: 'img',
          style: {
            display: 'inline-block',
            width: 8,
            height: 8,
            borderRadius: '50%',
            backgroundColor: DOT_COLOR[kind],
            animation: (kind === 'finished' || kind === 'interrupted') ? 'none' : 'dsh-prg-dot 2.4s ease-in-out infinite',
          },
        }),
      ])
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(function () {
          return startPolling()
        }, 'pending-review-glow: state polling')

        ctx.effect(function () {
          return startOvPolling()
        }, 'pending-review-glow: overview polling')

        ctx.slots.inject(SLOT, function () {
          return ctx.slots.register({ name: SLOT, id: SLOT_ID, order: 50 }, RowProbe)
        })
      },
    }
  },
})
