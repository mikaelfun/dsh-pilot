import test from 'node:test'
import assert from 'node:assert/strict'
import { APP_RPC, READ_ONLY, createNativePreview } from './native-preview.mjs'

function fixture() {
  const calls = []
  const dispatch = createNativePreview({
    createSharedFetchHandler(channel) {
      assert.equal(channel, '/api')
      return { async fetch(request, peer) {
        calls.push({ request, peer })
        const body = await request.json()
        return Response.json({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value: { items: [] } } })
      } }
    },
  })
  return { calls, dispatch }
}

const req = (path, method = 'POST') => new Request(`http://localhost${path}`, {
  method,
  ...(method === 'POST' ? {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', method: 'session/list', rpcId: 'demo', payload: { args: { _request: {} } } }),
  } : {}),
})

test('read-only request, response envelope and device Peer pass through unchanged', async () => {
  const { dispatch, calls } = fixture()
  const request = req('/api/session/list')
  const peer = { signal: new AbortController().signal }
  const response = await dispatch(request, peer)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).rpcId, 'demo')
  assert.equal(calls[0].request, request)
  assert.equal(calls[0].peer, peer)
})

test('rejects unmanaged operations, wrong methods and revoked Peers before dispatch', async () => {
  const { dispatch, calls } = fixture()
  const controller = new AbortController()
  const peer = { signal: controller.signal }
  for (const path of ['/api/commands/execute', '/api/file', '/api/session/list/extra', '/api/session/list?x=1']) {
    assert.equal((await dispatch(req(path), peer)).status, 404)
  }
  assert.equal((await dispatch(req('/api/session/list', 'GET'), peer)).status, 405)
  assert.equal((await dispatch(req('/api/session/list'))).status, 401)
  controller.abort()
  assert.equal((await dispatch(req('/api/session/list'), peer)).status, 401)
  assert.equal(calls.length, 0)
})

const settingsReq = ns => new Request('http://localhost/api/settings/mutate', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ type: 'client-request', method: 'settings/mutate', rpcId: 's',
    payload: { args: { ns, ops: [{ op: 'set', path: ['defaultPreset'], value: 'workspace-write' }] } } }),
})

test('settings/mutate only reaches allowed namespaces, body still readable downstream', async () => {
  const calls = []
  const dispatch = createNativePreview({
    createSharedFetchHandler() {
      return { async fetch(request) {
        const body = await request.json()
        calls.push(body.payload.args.ns)
        return Response.json({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value: {} } })
      } }
    },
  }, { endpoints: new Set(['settings/mutate']) })
  const peer = { signal: new AbortController().signal }
  assert.equal((await dispatch(settingsReq('permission'), peer)).status, 200)
  assert.equal((await dispatch(settingsReq('llm-pi-ai'), peer)).status, 403)
  assert.equal((await dispatch(settingsReq(undefined), peer)).status, 403)
  assert.deepEqual(calls, ['permission'])
})

test('DSH 0.3 model catalog is reachable next to the 0.2 name', async () => {
  assert.ok(APP_RPC.has('models/catalog') && APP_RPC.has('session/modelCatalog'))
  assert.ok(READ_ONLY.has('models/catalog'))
  const { dispatch, calls } = fixture()
  const response = await dispatch(req('/api/models/catalog'), { signal: new AbortController().signal })
  assert.equal(response.status, 200)
  assert.equal(calls.length, 1)
})

test('mobile parity endpoints are app-only and do not widen read-only mode', async () => {
  const added = [
    'session/search', 'job/kill', 'subagents/prompt', 'subagents/interruptByUser',
    'schedule/list', 'schedule/view', 'schedule/history', 'schedule/edit', 'schedule/run',
    'messageFeedback/list',
  ]
  for (const endpoint of added) {
    assert.ok(APP_RPC.has(endpoint), endpoint)
    assert.ok(!READ_ONLY.has(endpoint), endpoint)
  }
  for (const endpoint of ['schedule/create', 'schedule/catalog', 'subagents/selectModelByUser', 'sidechat/fork',
    'messageFeedback/put', 'messageFeedback/delete']) {
    assert.ok(!APP_RPC.has(endpoint), endpoint)
  }
})

// A filesystem service whose stat reports a new version every call, like a file inside
// Electron's app.asar (a fresh inode per stat). DSH's own /api/file redirects forever on it.
function asarFs(files) {
  let inode = 0
  const fs = {
    reads: 0,
    async resolve(path) { return { targetKey: path, displayPath: path } },
    async stat(target) {
      const content = files[target.targetKey]
      if (content === undefined) return undefined
      inode++
      if (content === null) return { type: 'directory', version: `1:${inode}:0` }
      return { type: 'file', size: Buffer.byteLength(content), version: `1:${inode}:${Buffer.byteLength(content)}` }
    },
    async readBytes(target, signal, maxBytes) {
      fs.reads++
      assert.ok(signal instanceof AbortSignal)
      assert.ok(maxBytes > 0)
      return new Uint8Array(Buffer.from(files[target.targetKey]))
    },
  }
  return fs
}

function fileFixture({ fs, maxFileBytes = 50 * 1024 * 1024, fileAccess = () => ({ fs, maxBytes: maxFileBytes }) }) {
  const calls = []
  const dispatch = createNativePreview({
    createSharedFetchHandler() {
      return { async fetch(request) {
        calls.push(request.url)
        return new Response(null, { status: 302, headers: { Location: '?path=x&v=1' } })
      } }
    },
  }, { files: true, endpoints: new Set(), fileAccess })
  return { calls, dispatch, peer: { signal: new AbortController().signal } }
}

const fileReq = (path, { method = 'GET', extra = '' } = {}) =>
  new Request(`http://localhost/api/file?path=${encodeURIComponent(path)}${extra}`, { method })

test('/api/file is served from the filesystem service even when the version changes on every stat', async () => {
  const fs = asarFs({ '/opt/dsh/resources/app.asar/package.json': '{"name":"dsh"}' })
  const { dispatch, calls, peer } = fileFixture({ fs })
  for (const extra of ['', '&v=1:1:14']) {
    const response = await dispatch(fileReq('/opt/dsh/resources/app.asar/package.json', { extra }), peer)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), '{"name":"dsh"}')
    assert.equal(response.headers.get('content-type'), 'application/json')
    assert.equal(response.headers.get('content-length'), '14')
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(response.headers.get('location'), null)
  }
  assert.equal(fs.reads, 2)
  assert.deepEqual(calls, [])
})

test('/api/file HEAD reports the size without reading; unknown types are octet-stream', async () => {
  const fs = asarFs({ '/work/blob.bin': 'abcdef' })
  const { dispatch, peer } = fileFixture({ fs })
  const response = await dispatch(fileReq('/work/blob.bin', { method: 'HEAD' }), peer)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-length'), '6')
  assert.equal(response.headers.get('content-type'), 'application/octet-stream')
  assert.equal(response.body, null)
  assert.equal(fs.reads, 0)
})

test('/api/file maps missing, directory, oversize and bad requests before reading', async () => {
  const fs = asarFs({ '/work/dir': null, '/work/big.txt': 'x'.repeat(32) })
  const { dispatch, calls, peer } = fileFixture({ fs, maxFileBytes: 16 })
  assert.equal((await dispatch(fileReq('/work/missing.txt'), peer)).status, 404)
  assert.equal((await dispatch(fileReq('/work/dir'), peer)).status, 403)
  assert.equal((await dispatch(fileReq('/work/big.txt'), peer)).status, 413)
  assert.equal((await dispatch(fileReq('relative/a.txt'), peer)).status, 400)
  assert.equal((await dispatch(fileReq('/work/a\0b'), peer)).status, 400)
  assert.equal((await dispatch(fileReq('/work/big.txt', { extra: '&x=1' }), peer)).status, 400)
  assert.equal((await dispatch(new Request('http://localhost/api/file?v=1'), peer)).status, 400)
  assert.equal((await dispatch(fileReq('/work/big.txt', { method: 'POST' }), peer)).status, 405)
  const head = await dispatch(fileReq('/work/missing.txt', { method: 'HEAD' }), peer)
  assert.equal(head.status, 404)
  assert.equal(head.body, null)
  assert.equal(fs.reads, 0)
  assert.deepEqual(calls, [])
})

test('/api/file maps filesystem error codes and rethrows other failures', async () => {
  const failing = code => ({
    async resolve() { throw Object.assign(new Error(code), { code }) },
    async stat() { return undefined },
    async readBytes() { return new Uint8Array() },
  })
  const expected = { FS_NOT_FOUND: 404, FS_SANDBOX_DENIED: 403, FS_PERMISSION_DENIED: 403, FS_TOO_LARGE: 413, FS_ABORTED: 499, FS_IO_ERROR: 500 }
  for (const [code, status] of Object.entries(expected)) {
    const { dispatch, peer } = fileFixture({ fs: failing(code) })
    const response = await dispatch(fileReq('/work/a.txt'), peer)
    assert.equal(response.status, status, code)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
  }
  const { dispatch, peer } = fileFixture({ fs: failing(undefined) })
  await assert.rejects(dispatch(fileReq('/work/a.txt'), peer))
})

test('/api/file falls back to DSH when its filesystem service or byte limit is unavailable', async () => {
  for (const fileAccess of [() => undefined, () => ({ fs: {} }), () => ({ fs: asarFs({}) })]) {
    const { dispatch, calls, peer } = fileFixture({ fileAccess })
    assert.equal((await dispatch(fileReq('/work/a.txt'), peer)).status, 302)
    assert.equal(calls.length, 1)
  }
  // A getter is read per request, so a provider that appears later is used.
  let live
  const { dispatch, calls, peer } = fileFixture({ fileAccess: () => live })
  assert.equal((await dispatch(fileReq('/work/a.txt'), peer)).status, 302)
  live = { fs: asarFs({ '/work/a.txt': 'hi' }), maxBytes: 16 }
  const response = await dispatch(fileReq('/work/a.txt'), peer)
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'hi')
  assert.equal(calls.length, 1)
})
