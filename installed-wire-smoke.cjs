// Run with the installed DSH Electron runtime in Node mode. No profile boot,
// listener, signing key, or real session data is needed for this wire check.
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')

async function checkEvents(Context, HostConnectionService, TypertGatewayService) {
  const root = new Context()
  const connection = new HostConnectionService(root, [], null)
  const gateway = new TypertGatewayService(root, TypertGatewayService.Config({}))
  const { createHostPreview } = await import('./host-preview.mjs')
  const records = new Map()
  const host = createHostPreview({ connection, gateway, store: {
    async create(id, record) { assert.equal(records.has(id), false); records.set(id, record) },
    async read(id) { return records.get(id) },
    async remove(id) { records.delete(id) },
  } })
  const phones = []
  for (const label of ['phone', 'tablet']) phones.push(await host.claim(host.issue().ticket, label))
  const bearer = phone => `Bearer ${phone.id}.${phone.secret}`
  const timeout = AbortSignal.timeout(2000)
  let notify
  const event = new Promise(resolve => { notify = resolve })
  let resolveApproval, rejectApproval
  const approval = new Promise((resolve, reject) => { resolveApproval = resolve; rejectApproval = reject })
  approval.catch(() => {})
  const unregister = gateway.registerRemoteEvents(async function* (signal) {
    const ended = new Promise(resolve => signal.addEventListener('abort', () => resolve(null), { once: true }))
    if (await Promise.race([event.then(() => true), ended])) {
      const agent = {}
      yield {
        event: 'approval/request', context: { agentId: 'demo', value: root, subject: agent },
        request: { agent, toolName: 'synthetic', callId: 'test-call', reason: 'isolated smoke test' },
        resolve: resolveApproval, reject: rejectApproval,
      }
      if (!await Promise.race([approval.then(() => true, () => false), ended])) return
      yield { event: 'api-session/status', args: ['demo', true] }
    }
    await ended
  }, { home: '/synthetic-home' })
  const sessions = []
  try {
    assert.equal((await host.open('Bearer invalid', '$events', { args: {} }, timeout)).status, 401)
    assert.equal((await host.open(bearer(phones[0]), 'commands/execute', { args: {} }, timeout)).status, 404)
    for (const phone of phones) {
      const { stream, status } = await host.open(bearer(phone), '$events', { args: {} }, timeout)
      assert.equal(status, 200)
      const iterator = stream[Symbol.asyncIterator]()
      sessions.push(iterator)
    }
    const [a, b] = await Promise.all(sessions.map(s => s.next()))
    assert.equal(a.value.type, 'ready')
    assert.equal(b.value.type, 'ready')
    assert.notEqual(a.value.clientId, b.value.clientId)
    assert.equal(a.value.host.home, '/synthetic-home')
    notify()
    const [askA, askB] = await Promise.all(sessions.map(s => s.next()))
    assert.equal(askA.value.type, 'waterfall')
    assert.equal(askA.value.event, 'approval/request')
    assert.equal(askA.value.eventId, askB.value.eventId)
    const submit = async phone => (await host.fetch(new Request('https://localhost/api/$events/result', {
      method: 'POST', headers: { authorization: bearer(phone), 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', method: '$events/result', rpcId: 'answer', payload: { args: {
        clientId: b.value.clientId, eventId: askB.value.eventId,
        outcome: { kind: 'result', value: 'allowed-once' },
      } } }),
    }))).json()
    const wrong = await submit(phones[0])
    assert.equal(wrong.result.error?.code, 'gateway/interactions-forbidden')
    assert.equal((await submit(phones[1])).result.ok, true)
    assert.deepEqual(await approval, { kind: 'result', value: 'allowed-once' })
    await host.revoke(phones[0].id)
    // A native event queue may drain a frame already enqueued before revocation.
    while (!(await sessions[0].next()).done) {}
    assert.equal((await host.open(bearer(phones[0]), '$events', { args: {} }, timeout)).status, 401)
    assert.equal((await host.fetch(new Request('https://localhost/api/session/list', {
      method: 'POST', headers: { authorization: bearer(phones[0]) },
    }))).status, 401)
    assert.deepEqual((await sessions[1].next()).value, { type: 'emit', event: 'api-session/status', args: ['demo', true] })
    console.log('Installed DSH Gateway: isolated $events client IDs, Peer disposal and surviving device delivery passed')
  } finally {
    await unregister()
    await Promise.all(sessions.map(s => s.return()))
    await host.close()
    await connection.browserPeer.dispose()
  }
}

async function main() {
  const anchor = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const load = name => import(pathToFileURL(anchor.resolve(name)).href)
  const { Context } = await load('@deepseek-ai/cordis')
  const { TypertGatewayService } = await load('@deepseek-ai/dsh-api-gateway')
  const { HostConnectionService } = await load('@deepseek-ai/dsh-client-connection')
  const { credentialKey } = await load('@deepseek-ai/dsh-credentials')
  const { createDeviceStore } = await import('./device-store.mjs')
  const idStartingWithDigit = '12345678-0000-4000-8000-0123456789ab'
  const store = createDeviceStore({ async readRecord(key) {
    assert.equal(key, `dsh-mobile-bridge/device-${idStartingWithDigit}`)
    return { kind: 'grant', payload: { label: 'synthetic' } }
  } }, credentialKey)
  assert.equal((await store.read(idStartingWithDigit)).label, 'synthetic')
  const { createNativePreview } = await import('./native-preview.mjs')
  const root = new Context()
  // The shared Fetch seam doesn't mint or validate browser cookies. Keep that
  // path unavailable and give the test only a local, disposable Peer.
  const connection = new HostConnectionService(root, [], null)
  const peer = connection.createPeer({ principal: { kind: 'owner' }, interactions: 'answer' })
  let calls = 0
  try {
    connection.rpc.intercept('/api', endpoint => endpoint === 'session/list', async (endpoint, payload, signal, caller) => {
      calls++
      assert.equal(caller, peer)
      assert.equal(signal.aborted, false)
      assert.deepEqual(payload, { args: { _request: {} } })
      return { ok: true, value: { items: [] } }
    })
    const dispatch = createNativePreview(connection)
    const request = method => new Request('http://localhost/api/session/list', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', method, rpcId: 'smoke', payload: { args: { _request: {} } } }),
    })
    const good = await dispatch(request('session/list'), peer)
    assert.deepEqual(await good.json(), { type: 'server-response', rpcId: 'smoke', result: { ok: true, value: { items: [] } } })
    const bad = await dispatch(request('session/events'), peer)
    assert.equal((await bad.json()).result.error.code, 'gateway/bad-request')
    assert.equal(calls, 1)
    const path = '/api/session/uploadFileBinary'
    const bytes = Uint8Array.of(0, 0xff, 0x80, 10)
    let uploads = 0
    connection.fetch.register({ path, methods: ['POST'], requestBody: 'streaming', async fetch(request) {
      uploads++
      assert.equal(new URL(request.url).searchParams.get('name'), '测试.bin')
      assert.deepEqual(new Uint8Array(await request.arrayBuffer()), bytes)
      return Response.json({ ok: true, value: { receiptId: 'synthetic-receipt' } })
    } })
    const upload = (query = 'sessionId=demo&name=' + encodeURIComponent('测试.bin')) => new Request(`http://localhost${path}?${query}`, {
      method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes,
    })
    const withUpload = createNativePreview(connection, { binaryUpload: true })
    assert.equal((await dispatch(upload(), peer)).status, 404)
    assert.equal((await withUpload(upload('sessionId=demo&name=a&name=b'), peer)).status, 400)
    assert.equal((await withUpload(upload('sessionId=demo&name=a&unexpected=x'), peer)).status, 400)
    assert.equal((await withUpload(upload(), null)).status, 401)
    assert.equal((await withUpload(upload(), { signal: peer.signal, principal: { kind: 'guest' } })).status, 403)
    assert.deepEqual(await (await withUpload(upload(), peer)).json(), { ok: true, value: { receiptId: 'synthetic-receipt' } })
    assert.equal(uploads, 1)
    console.log('Installed DSH Fetch: owner-only binary upload route preserved bytes and receipt framing (synthetic handler)')
    await peer.dispose()
    assert.equal((await dispatch(request('session/list'), peer)).status, 401)
    console.log('Installed DSH Fetch wire: native envelope, method validation and disposed Peer check passed (no real sessions)')
  } finally {
    await peer.dispose()
    await connection.browserPeer.dispose()
  }
  await checkEvents(Context, HostConnectionService, TypertGatewayService)
}
main().catch(error => { console.error(error); process.exitCode = 1 })
