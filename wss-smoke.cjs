// Loopback end-to-end check against the installed DSH runtime (synthetic handlers only):
// HTTPS pairing, bearer RPC, binary upload, WSS mux, revocation and shutdown.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { request: httpsRequest } = require('node:https')
const { createRequire } = require('node:module')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')

async function main() {
  const anchor = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const load = name => import(pathToFileURL(anchor.resolve(name)).href)
  const { WebSocket } = createRequire(anchor.resolve('@deepseek-ai/dsh-api-gateway'))('ws')
  const { Context } = await load('@deepseek-ai/cordis')
  const { HostConnectionService } = await load('@deepseek-ai/dsh-client-connection')
  const { TypertGatewayService } = await load('@deepseek-ai/dsh-api-gateway')
  const { createHostPreview } = await import('./host-preview.mjs')
  const { startListener } = await import('./listener.mjs')
  const { createSelfSignedCert } = await import('./tls-cert.mjs')
  const root = new Context()
  const connection = new HostConnectionService(root, [], null)
  const gateway = new TypertGatewayService(root, TypertGatewayService.Config({}))
  const unregister = gateway.registerRemoteEvents(async function* (signal) {
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
  }, { home: '/synthetic-home' })
  connection.rpc.intercept('/api', e => e === 'session/list', async () => ({ ok: true, value: { items: [{ sessionId: 'synthetic' }] } }))
  const binary = Buffer.from([0, 0xff, 0x80, 10])
  let uploads = 0
  connection.fetch.register({ path: '/api/session/uploadFileBinary', methods: ['POST'], requestBody: 'streaming', async fetch(request) {
    assert.deepEqual(Buffer.from(await request.arrayBuffer()), binary)
    uploads++
    return Response.json({ ok: true, value: { receiptId: 'loopback-test' } })
  } })
  const records = new Map()
  const host = createHostPreview({ connection, gateway, full: true, name: 'test', store: {
    async create(id, record) { assert.equal(records.has(id), false); records.set(id, record) },
    async read(id) { return records.get(id) },
    async remove(id) { records.delete(id) },
  } })
  const { keyPem, certPem } = createSelfSignedCert()
  let serverError
  const transport = await startListener({ host, tls: { key: keyPem, cert: certPem }, listen: { host: '127.0.0.1', port: 0 }, onError(e) { serverError ??= e } })
  const sockets = []
  const call = (method, path, { body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = httpsRequest({ host: '127.0.0.1', port: transport.port, ca: certPem, method, path, headers }, res => {
      const parts = []
      res.on('data', c => parts.push(c)).once('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts).toString('utf8') }))
    })
    req.once('error', reject)
    req.end(body)
  })
  try {
    assert.equal((await call('GET', '/pair/cert')).body, certPem)
    const pair = async label => {
      const { ticket } = host.issue()
      const r = await call('POST', '/pair', { body: JSON.stringify({ ticket, label }), headers: { 'content-type': 'application/json' } })
      assert.equal(r.status, 200)
      const d = JSON.parse(r.body)
      assert.equal((await call('POST', '/pair', { body: JSON.stringify({ ticket, label }) })).status, 401)
      return { ...d, auth: `Bearer ${d.deviceId}.${d.secret}` }
    }
    const a = await pair('phone'), b = await pair('tablet')
    const rpc = auth => call('POST', '/api/session/list', { headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'r', method: 'session/list', payload: { args: { _request: {} } } }) })
    assert.equal(JSON.parse((await rpc(a.auth)).body).result.value.items[0].sessionId, 'synthetic')
    assert.equal((await call('POST', '/api/terminal/create', { headers: { authorization: a.auth } })).status, 404)
    const up = await call('POST', '/api/session/uploadFileBinary?sessionId=demo&name=t.bin', { body: binary,
      headers: { authorization: b.auth, 'content-type': 'application/octet-stream' } })
    assert.equal(JSON.parse(up.body).value.receiptId, 'loopback-test')

    const url = `wss://127.0.0.1:${transport.port}/api/remote.mux`
    const connect = async auth => {
      const ws = new WebSocket(url, { ca: certPem, headers: { authorization: auth }, perMessageDeflate: false })
      sockets.push(ws)
      ws.on('error', () => {})
      await once(ws, 'open')
      const msg = once(ws, 'message')
      ws.send(JSON.stringify({ type: 'open', streamId: 's1', endpoint: '$events', payload: { args: {} } }))
      const frame = JSON.parse(String((await msg)[0]))
      assert.equal(frame.value.type, 'ready')
      return ws
    }
    const wa = await connect(a.auth), wb = await connect(b.auth)
    const closed = once(wa, 'close')
    await host.revoke(a.deviceId)
    await closed
    assert.equal(wb.readyState, WebSocket.OPEN)
    assert.equal((await rpc(a.auth)).status, 401)
    const refused = new WebSocket(url, { ca: certPem, headers: { authorization: a.auth } })
    sockets.push(refused)
    refused.on('error', () => {})
    await assert.rejects(once(refused, 'open'), /401/)
    assert.equal(uploads, 1)
    assert.equal(serverError, undefined)
    const stopped = once(wb, 'close')
    await Promise.all([transport.close(), stopped])
    console.log('Listener: HTTPS pairing, bearer RPC allowlist, upload, WSS mux (ws-lite), revocation and shutdown passed')
  } finally {
    for (const ws of sockets) ws.terminate()
    await host.close()
    await unregister()
    await connection.browserPeer.dispose()
    await transport.close()
  }
}
const watchdog = setTimeout(() => { console.error('timed out'); process.exit(1) }, 10000)
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => clearTimeout(watchdog))
