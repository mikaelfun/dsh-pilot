// DSH Pilot bridge (DSH Host plugin): paired mobile access over HTTPS/WSS with a pinned self-signed certificate.
// Owner-only management routes live on DSH's own /api (browser cookie); the mobile
// listener accepts only paired device credentials.
import { networkInterfaces, hostname, platform, release, arch, type } from 'node:os'
import { existsSync, readFileSync } from 'node:fs'
import { createDeviceStore } from './device-store.mjs'
import { listDirs } from './dir-list.mjs'
import { createHostPreview } from './host-preview.mjs'
import { startListener } from './listener.mjs'
import { qrSvg } from './qr.mjs'
import { certCovers, createSelfSignedCert, fingerprint } from './tls-cert.mjs'
import { loadServiceAccount, sendPush } from './hw-push.mjs'
import { createNotifier, DEFAULT_PREFS } from './notifier.mjs'

export const name = 'dsh-pilot-bridge'
// Credential scope keeps the pre-rename name so existing pairings, push tokens and the pinned certificate survive.
export const STORE_SCOPE = 'dsh-mobile-bridge'
export const inject = ['connection', 'typertGateway', 'credentials']

const DEFAULTS = { host: '127.0.0.1', port: 3083, advertise: [] }

function lanAddresses() {
  const out = []
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(a.address)
  }
  return out
}

// Same contract as @deepseek-ai/dsh-credentials' credentialKey (a branded `<scope>/<id>`
// string). Not imported: a linked bundle cannot resolve Host packages from its own path.
const KEY_SEGMENT = /^[a-z][a-z0-9-]*$/u
async function loadCredentialKey() {
  return (scope, id) => {
    for (const s of [scope, id]) if (!KEY_SEGMENT.test(s)) throw new TypeError(`invalid credential key segment ${s}`)
    return `${scope}/${id}`
  }
}

/** What the phone shows as this computer's icon: OS family, container, distro. */
export function hostInfo(name, probe = { platform, release, arch, type, existsSync, readFileSync }) {
  const os = probe.platform()
  let distro = ''
  let container = ''
  if (os === 'linux') {
    try {
      const text = String(probe.readFileSync('/etc/os-release'))
      distro = /^PRETTY_NAME="?([^"\n]*)"?/mu.exec(text)?.[1] ?? /^ID=(.*)$/mu.exec(text)?.[1] ?? ''
    } catch {}
    if (probe.existsSync('/.dockerenv')) container = 'docker'
    else {
      try { if (/docker|containerd|kubepods/u.test(String(probe.readFileSync('/proc/1/cgroup')))) container = 'docker' } catch {}
    }
  }
  return { name, os, release: probe.release(), arch: probe.arch(), kernel: probe.type(), distro, container }
}

/**
 * Paired phones pin this certificate, so replacing it silently takes every phone offline.
 * Only the addresses phones actually dial (advertised + loopback) must be covered; extra
 * interfaces such as new Docker bridges or Tailscale must not trigger a new certificate.
 */
export async function loadTls(credentials, key, ips, required = ips) {
  const record = await credentials.readRecord(key)
  const stored = record?.kind === 'grant' ? record.payload : undefined
  if (stored?.certPem && stored?.keyPem && certCovers(stored.certPem, required)) return stored
  // Keep previously covered addresses so existing pairings stay valid when one interface changes.
  const keep = stored?.ips ?? []
  const all = [...new Set([...keep, ...ips])]
  const fresh = { ...createSelfSignedCert({ commonName: `DSH ${hostname()}`, ips: all, dns: ['localhost'] }), ips: all }
  await credentials.modifyRecord(key, () => ({ kind: 'grant', payload: fresh }))
  return fresh
}

export function apply(ctx, config = {}, runtime = { loadCredentialKey, lanAddresses }) {
  const cfg = { ...DEFAULTS, ...config }
  if (cfg.disabled === true) return
  const state = { host: null, transport: null, tls: null, error: '', urls: [] }
  // When DSH (re)loads this plugin inside an HMR transaction, the AsyncLocalStorage flag
  // "inside runExclusive" would leak into the listener and every request it serves, so
  // phone-initiated settings writes, plugin installs and agent turns started from the
  // phone fail with "HMR transactions cannot be nested". Start the listener outside it.
  const hmrScope = ctx.get?.('hmr', false)?.executing
  const outsideHmr = fn => typeof hmrScope?.exit === 'function' ? hmrScope.exit(fn) : fn()
  const ready = outsideHmr(() => (async () => {
    const credentialKey = await runtime.loadCredentialKey()
    const store = createDeviceStore(ctx.credentials, credentialKey)
    const lan = runtime.lanAddresses()
    // 0.0.0.0 also serves loopback, which the Harmony emulator reaches as 10.0.2.2.
    const bound = cfg.host === '0.0.0.0' ? [...lan, '127.0.0.1'] : [cfg.host]
    const chosen = Array.isArray(cfg.advertise) && cfg.advertise.length > 0
      ? [...cfg.advertise, ...(bound.includes('127.0.0.1') ? ['127.0.0.1'] : [])]
      : bound
    const advertise = [...new Set(chosen)].filter(Boolean)
    state.tls = await loadTls(ctx.credentials, credentialKey(STORE_SCOPE, 'tls'), [...new Set(['127.0.0.1', '10.0.2.2', ...lan, ...advertise])], [...new Set(['127.0.0.1', ...advertise])])
    // Keep these dependencies optional for older profiles, and honor the same size policy as DSH's /api/file.
    state.host = createHostPreview({
      connection: ctx.connection, gateway: ctx.typertGateway, store, full: true, name: cfg.name ?? hostname(),
      fileAccess: () => ({ fs: ctx.get?.('fs'), maxBytes: ctx.get?.('attachments')?.imageLimits?.maxImageBytes }),
    })
    state.store = store
    state.push = await setupPush(ctx, { ...(cfg.push ?? {}), hostId: fingerprint(state.tls.certPem) }, store, credentialKey)
    state.transport = await startListener({
      host: state.host,
      tls: { key: state.tls.keyPem, cert: state.tls.certPem },
      listen: { host: cfg.host, port: cfg.port },
      onError: error => ctx.logger?.warn?.(error),
      deviceRoutes: async (route, deviceId, body) => {
        if (route === 'host/info') return hostInfo(state.host.name)
        if (route === 'dir/list') {
          try { return await listDirs(body.path) } catch (error) { return { error: String(error?.message ?? error) } }
        }
        return state.push.route(route, deviceId, body)
      },
    })
    // 127.0.0.1 is what the Harmony emulator reaches as 10.0.2.2.
    const shown = advertise.flatMap(ip => ip === '127.0.0.1' ? ['10.0.2.2'] : [ip])
    state.urls = shown.map(ip => `https://${ip}:${state.transport.port}`)
  })().catch(error => {
    state.error = String(error?.stack ?? error)
    ctx.logger?.warn?.(error)
    console.error('[dsh-pilot-bridge] start failed:', error)
  }))

  ctx.effect(() => async () => {
    await ready
    state.push?.stop()
    await state.transport?.close()
    await state.host?.close()
  }, 'dsh-pilot-bridge: listener')

  const json = (value, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } })
  const route = (path, handler) => ctx.connection.fetch.register({
    path, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      await ready
      if (!state.transport) return json({ error: state.error || 'not running' }, 503)
      try { return await handler(request) } catch (error) { return json({ error: String(error?.message ?? error) }, 400) }
    },
  })

  route('/api/mobile-bridge/state', async () => json({
    name: state.host.name,
    urls: state.urls,
    listen: `${cfg.host}:${state.transport.port}`,
    fingerprint: fingerprint(state.tls.certPem),
    devices: await state.store.list(),
  }))
  route('/api/mobile-bridge/pairing', async () => {
    const { ticket, expiresAt } = state.host.issue()
    const query = new URLSearchParams()
    for (const u of state.urls) query.append('u', u)
    query.set('t', ticket)
    query.set('f', fingerprint(state.tls.certPem))
    query.set('n', state.host.name)
    const link = `dshm://pair?${query}`
    return json({ link, expiresAt, qr: qrSvg(link, 'M') })
  })
  route('/api/mobile-bridge/revoke', async request => {
    const { id } = await request.json()
    await state.host.revoke(id)
    await state.push?.forget(id)
    return json({ ok: true })
  })
  // Owner-only: send a test notification to every registered device.
  route('/api/mobile-bridge/push-test', async request => json(await state.push.test(await request.json().catch(() => ({})))))

  // Host events → notifier. Listeners observe only; waterfalls always delegate with next().
  ctx.on('api-session/status', (sid, isRunning) => state.push?.notifier.status(sid, isRunning))
  ctx.on('api-session/error', (sid, message) => state.push?.notifier.error(sid, message))
  ctx.on('approval/request', function (request, next) {
    const sid = request?.agent?.id ?? request?.agent?.session?.id
    if (sid) state.push?.notifier.waiting(String(sid), 'approval', request.displayReason?.zh ?? request.reason ?? request.toolName)
    return next()
  }, true)
  ctx.on('user-questions/request', function (request, next) {
    const sid = request?.agent?.id ?? request?.agent?.session?.id
    if (sid) state.push?.notifier.waiting(String(sid), 'question')
    return next()
  }, true)
}

/** Push registrations live in the credential store next to the device record (`push-<deviceId>`). */
async function setupPush(ctx, cfg, store, credentialKey) {
  const log = message => ctx.logger?.info?.(`[push] ${message}`)
  const sa = await loadServiceAccount(cfg.serviceAccount)
  const test = cfg.test !== false
  const keyOf = id => credentialKey(STORE_SCOPE, `push-${id}`)
  const titles = new Map()
  const titleOf = async sid => {
    try {
      // Optional services (not injected): only used for notification titles.
      const row = ctx.get?.('sessions')?.get?.(sid)
      const title = row ? ctx.get?.('sessionProjections')?.snapshot?.(row, ['title'])?.values?.title : undefined
      if (title) titles.set(sid, String(title))
    } catch {}
    return titles.get(sid) ?? '会话'
  }
  const subagent = sid => {
    try { return Boolean(ctx.get?.('sessions')?.get?.(sid)?.header?.parentSession) } catch { return false }
  }
  const notifier = createNotifier({
    titleOf, isSubagent: subagent, log,
    deliver: async (deviceId, token, msg) => {
      if (!sa) { log(`no service account configured; would send "${msg.title}"`); return }
      const result = await sendPush(sa, {
        tokens: [token], title: msg.title, body: msg.body, test,
        data: { sessionId: msg.sid, kind: msg.kind, host: cfg.hostId ?? '' },
      })
      log(`${msg.kind} ${msg.sid} → ${deviceId.slice(0, 8)}: ${result.ok ? 'sent' : result.error}`)
      if (result.invalid.includes(token)) {
        notifier.register(deviceId, { token: '' })
        await ctx.credentials.modifyRecord(keyOf(deviceId), cur => cur && ({ ...cur, payload: { ...cur.payload, token: '' } })).catch(() => {})
      }
    },
  })
  // Restore registrations of still-paired devices.
  for (const device of await store.list()) {
    const record = await ctx.credentials.readRecord(keyOf(device.id)).catch(() => undefined)
    if (record?.kind === 'grant') notifier.register(device.id, record.payload)
  }
  const persist = (id, d) => ctx.credentials.modifyRecord(keyOf(id), () => ({ kind: 'grant', payload: { token: d.token, prefs: d.prefs } }))
  return {
    notifier,
    stop: () => notifier.stop(),
    async forget(id) {
      notifier.forget(id)
      await ctx.credentials.deleteRecord(keyOf(id)).catch(() => {})
    },
    /** Device routes: register {token, prefs}; foreground {sessionId, ttlMs}; status. */
    async route(route, deviceId, body) {
      if (route === 'push/register') {
        const token = typeof body.token === 'string' ? body.token.slice(0, 512) : undefined
        const prefs = body.prefs && typeof body.prefs === 'object'
          ? { waiting: body.prefs.waiting !== false, done: body.prefs.done !== false } : undefined
        const d = notifier.register(deviceId, { token, prefs })
        await persist(deviceId, d)
        return { ok: true, configured: Boolean(sa), test, prefs: d.prefs }
      }
      if (route === 'push/foreground') {
        notifier.foreground(deviceId, typeof body.sessionId === 'string' ? body.sessionId : '', Number(body.ttlMs ?? 45_000))
        return { ok: true }
      }
      if (route === 'push/status') {
        const d = notifier.devices.get(deviceId)
        return { configured: Boolean(sa), test, registered: Boolean(d?.token), prefs: d?.prefs ?? DEFAULT_PREFS }
      }
      return undefined
    },
    /** Test notification; optional { sessionId, device } targets one session/device to check tap-through. */
    async test({ sessionId, device } = {}) {
      if (!sa) return { ok: false, error: 'service account not configured' }
      const out = []
      const sid = typeof sessionId === 'string' ? sessionId : ''
      const data = sid ? { sessionId: sid, kind: 'test', host: cfg.hostId ?? '' } : { kind: 'test' }
      const body = sid ? `点这条应直接打开会话「${await titleOf(sid)}」。` : '收到这条说明推送已接通。'
      for (const [id, d] of notifier.devices) {
        if (!d.token) continue
        if (typeof device === 'string' && device && !id.startsWith(device)) continue
        const r = await sendPush(sa, { tokens: [d.token], title: 'DSH 推送测试', body, test, data })
        out.push({ device: id.slice(0, 8), ok: r.ok, error: r.error })
      }
      return { ok: out.some(r => r.ok), devices: out }
    },
  }
}
