import test from 'node:test'
import assert from 'node:assert/strict'
import { createHostPreview } from './host-preview.mjs'

function fixture(full) {
  const records = new Map()
  const opened = []
  const host = createHostPreview({
    full,
    connection: {
      createSharedFetchHandler: () => ({ fetch() { throw new Error('unexpected HTTP dispatch') } }),
      createPeer() {
        const lifetime = new AbortController()
        return { signal: lifetime.signal, dispose: () => lifetime.abort() }
      },
    },
    gateway: { wireStream: { open(endpoint, payload, _scope, peer, signal) {
      opened.push({ endpoint, payload, peer, signal })
      return (async function* () { yield { type: 'rows', jobs: [] } })()
    } } },
    store: {
      async create(id, record) { records.set(id, record) },
      async read(id) { return records.get(id) },
      async revoke(id) { records.delete(id) },
    },
  })
  return { host, opened }
}

test('job streams are forwarded only for paired devices in full mode', async t => {
  for (const full of [false, true]) {
    const { host, opened } = fixture(full)
    t.after(() => host.close())
    const phone = await host.claim(host.issue().ticket, 'phone')
    const auth = `Bearer ${phone.id}.${phone.secret}`
    const controller = new AbortController()
    for (const endpoint of ['job/list', 'job/follow']) {
      const payload = { args: { request: { sessionId: 'session-fixture' } } }
      assert.equal((await host.open(undefined, endpoint, payload, controller.signal)).status, full ? 401 : 404)
      const result = await host.open(auth, endpoint, payload, controller.signal)
      assert.equal(result.status, full ? 200 : 404)
      if (full) assert.deepEqual(opened.at(-1), { endpoint, payload, peer: opened[0].peer, signal: result.signal })
    }
    assert.equal(opened.length, full ? 2 : 0)
    assert.equal((await host.open(auth, 'job/kill', {}, controller.signal)).status, 404)
    assert.equal((await host.open(auth, 'session/follow', {}, controller.signal)).status, 200)
    controller.abort()
    assert.ok(opened.every(call => call.signal.aborted))
  }
})
