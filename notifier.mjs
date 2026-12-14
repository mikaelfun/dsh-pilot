// Decides which DSH events deserve a phone notification and when to stay quiet.
// Pure logic: the caller wires Host events in and gives a `deliver(device, message)` out.
//
// Rules (borrowed from Claude Remote Control / Happy):
//  - waiting: an approval or question for the user → notify immediately (per device opt-in `waiting`).
//  - done:    a session went running → idle (not a subagent) → notify after 8 s settle, unless it
//             started running again meanwhile (per device opt-in `done`).
//  - error:   api-session/error → notify (with `done`).
//  - quiet when that device's app is in the foreground (it reports foreground heartbeats),
//  - one notification per session per 60 s (later ones in the window are merged/dropped),
//  - never for sessions the user is looking at on the phone right now.

export const DEFAULT_PREFS = { waiting: true, done: true }

export function createNotifier({ deliver, titleOf, isSubagent = () => false, now = Date.now, settleMs = 8000, windowMs = 60_000, log = () => {} }) {
  /** deviceId → { token, prefs, foregroundUntil, viewing } */
  const devices = new Map()
  const lastSent = new Map() // `${deviceId}|${sid}` → time
  const settle = new Map() // sid → timer
  const running = new Set()

  const quiet = (d, sid) => now() < d.foregroundUntil || (d.viewing === sid && now() < d.foregroundUntil + 5000)

  async function fanout(kind, sid, build) {
    for (const [id, d] of devices) {
      if (!d.token) continue
      const want = kind === 'waiting' ? d.prefs.waiting : d.prefs.done
      if (!want) continue
      if (quiet(d, sid)) { log(`skip ${kind} ${sid}: app in foreground on ${id.slice(0, 8)}`); continue }
      const key = `${id}|${sid}`
      if (kind !== 'waiting' && now() - (lastSent.get(key) ?? -Infinity) < windowMs) { log(`skip ${kind} ${sid}: merged`); continue }
      lastSent.set(key, now())
      try { await deliver(id, d.token, await build()) } catch (e) { log(`deliver failed ${String(e?.message ?? e)}`) }
    }
  }

  return {
    devices,
    /** Device registration / update from the app (token, prefs). */
    register(deviceId, { token, prefs }) {
      const d = devices.get(deviceId) ?? { token: '', prefs: { ...DEFAULT_PREFS }, foregroundUntil: 0, viewing: '' }
      if (typeof token === 'string') d.token = token
      if (prefs && typeof prefs === 'object') d.prefs = { ...d.prefs, ...prefs }
      devices.set(deviceId, d)
      return d
    },
    forget(deviceId) { devices.delete(deviceId) },
    /** App heartbeat while in foreground: suppress notifications for `ttlMs`. */
    foreground(deviceId, sessionId = '', ttlMs = 45_000) {
      const d = devices.get(deviceId)
      if (!d) return
      d.foregroundUntil = ttlMs > 0 ? now() + ttlMs : 0
      d.viewing = sessionId
    },
    status(sid, isRunning) {
      if (isRunning) {
        running.add(sid)
        clearTimeout(settle.get(sid))
        settle.delete(sid)
        return
      }
      if (!running.delete(sid) || isSubagent(sid)) return
      clearTimeout(settle.get(sid))
      settle.set(sid, setTimeout(() => {
        settle.delete(sid)
        if (running.has(sid)) return
        void fanout('done', sid, async () => ({ title: '任务已完成', body: `「${await titleOf(sid)}」已执行完成，点击查看结果。`, sid, kind: 'done' }))
      }, settleMs))
    },
    error(sid, message) {
      if (isSubagent(sid)) return
      void fanout('error', sid, async () => ({ title: '任务出错', body: `「${await titleOf(sid)}」出错：${String(message ?? '').slice(0, 80)}`, sid, kind: 'error' }))
    },
    waiting(sid, kind, detail) {
      void fanout('waiting', sid, async () => ({
        title: kind === 'question' ? '任务在问你问题' : '任务需要你确认',
        body: `「${await titleOf(sid)}」${kind === 'question' ? '有问题等你回答' : `正在等你批准：${String(detail ?? '').slice(0, 60)}`}，点击查看并处理。`,
        sid, kind: 'waiting',
      }))
    },
    stop() { for (const t of settle.values()) clearTimeout(t); settle.clear() },
  }
}
