import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, inject, name } from './index.mjs'

function fakeCtx() {
  const routes = new Map(), effects = [], records = new Map()
  return {
    routes, effects, records,
    ctx: {
      effect(fn) { effects.push(fn()) },
      on() { return () => true },
      connection: {
        fetch: { register(route) { routes.set(route.path, route) } },
        createSharedFetchHandler() { return { fetch: async () => new Response('x') } },
        createPeer() { const c = new AbortController(); return { signal: c.signal, dispose: async () => c.abort() } },
      },
      typertGateway: {},
      credentials: {
        async readRecord(k) { return records.get(k) },
        async modifyRecord(k, f) { records.set(k, await f(records.get(k))) },
        async deleteRecord(k) { records.delete(k) },
        async listRecords() { return [...records.keys()].map(key => ({ key, kind: 'grant' })) },
      },
    },
  }
}

test('plugin can be disabled through config', () => {
  const f = fakeCtx()
  apply(f.ctx, { disabled: true })
  assert.equal(f.effects.length, 0)
  assert.equal(name, 'dsh-pilot-bridge')
  assert.deepEqual(inject, ['connection', 'typertGateway', 'credentials'])
})

test('starts on loopback, persists its certificate, issues pairing links and shuts down', async () => {
  const f = fakeCtx()
  const runtime = { loadCredentialKey: async () => (s, i) => `${s}/${i}`, lanAddresses: () => ['192.168.1.10'] }
  apply(f.ctx, { port: 0 }, runtime)
  const post = async path => (await f.routes.get(path).fetch(new Request('http://x', { method: 'POST', body: '{}' }))).json()
  const state = await post('/api/mobile-bridge/state')
  assert.match(state.listen, /^127\.0\.0\.1:\d+$/u)
  assert.deepEqual(state.urls, [`https://10.0.2.2:${state.listen.split(':')[1]}`])
  assert.deepEqual(state.devices, [])
  const tls = f.records.get('dsh-mobile-bridge/tls').payload
  assert.ok(tls.ips.includes('192.168.1.10') && tls.ips.includes('10.0.2.2'))
  const pairing = await post('/api/mobile-bridge/pairing')
  const link = new URL(pairing.link)
  assert.equal(link.protocol, 'dshm:')
  assert.match(link.searchParams.get('t'), /^[A-Za-z0-9_-]{43}$/u)
  assert.equal(link.searchParams.get('f'), state.fingerprint)
  assert.match(pairing.qr, /^<svg /u)
  await Promise.all(f.effects.map(cleanup => cleanup()))

  // Restart reuses the stored certificate, so paired phones keep their pin.
  const g = fakeCtx()
  for (const [k, v] of f.records) g.records.set(k, v)
  apply(g.ctx, { port: 0 }, runtime)
  const again = await (await g.routes.get('/api/mobile-bridge/state').fetch(new Request('http://x', { method: 'POST' }))).json()
  assert.equal(again.fingerprint, state.fingerprint)
  await Promise.all(g.effects.map(cleanup => cleanup()))
})

test('host info reports OS family and container', async () => {
  const { hostInfo } = await import('./index.mjs')
  const linux = hostInfo('NAS', {
    platform: () => 'linux', release: () => '5.10', arch: () => 'x64', type: () => 'Linux',
    existsSync: p => p === '/.dockerenv', readFileSync: () => 'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\nID=debian\n',
  })
  assert.deepEqual(linux, { name: 'NAS', os: 'linux', release: '5.10', arch: 'x64', kernel: 'Linux', distro: 'Debian GNU/Linux 12 (bookworm)', container: 'docker' })
  const win = hostInfo('PC', { platform: () => 'win32', release: () => '10.0.26100', arch: () => 'x64', type: () => 'Windows_NT', existsSync: () => false, readFileSync: () => '' })
  assert.equal(win.os, 'win32')
  assert.equal(win.container, '')
})

test('TLS certificate survives new non-advertised interfaces', async () => {
  const { loadTls } = await import('./index.mjs')
  const records = new Map()
  const credentials = {
    readRecord: async k => records.get(k),
    modifyRecord: async (k, f) => { records.set(k, f(records.get(k))) },
  }
  const first = await loadTls(credentials, 'tls', ['127.0.0.1', '192.168.1.20'], ['127.0.0.1', '192.168.1.20'])
  const again = await loadTls(credentials, 'tls', ['127.0.0.1', '192.168.1.20', '172.30.0.1', '100.64.0.9'], ['127.0.0.1', '192.168.1.20'])
  assert.equal(again.certPem, first.certPem)
  const moved = await loadTls(credentials, 'tls', ['127.0.0.1', '192.168.1.5'], ['127.0.0.1', '192.168.1.5'])
  assert.notEqual(moved.certPem, first.certPem)
  assert.ok(moved.ips.includes('192.168.1.20'))
})
