import test from 'node:test'
import assert from 'node:assert/strict'
import { createNativePreview } from './native-preview.mjs'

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
