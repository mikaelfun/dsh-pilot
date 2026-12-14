import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeviceStore } from './device-store.mjs'
import { DevicePeers } from './device-peers.mjs'
import { Pairing } from './pairing.mjs'

function fixture() {
  const records = new Map()
  const credentials = {
    async readRecord(key) { return records.get(key) },
    async modifyRecord(key, change) { records.set(key, await change(records.get(key))) },
    async deleteRecord(key) { records.delete(key) },
  }
  const store = createDeviceStore(credentials, (scope, id) => `${scope}/${id}`)
  const pairing = new Pairing(store)
  const makePeers = (auth = pairing) => new DevicePeers(auth, store, () => {
    const controller = new AbortController()
    return { signal: controller.signal, async dispose() { controller.abort() } }
  })
  const claim = label => pairing.claim(pairing.issue().ticket, label)
  return { records, store, pairing, makePeers, claim }
}

test('credentials adapter stores only scoped grants and cannot overwrite them', async () => {
  const { claim, records, store } = fixture()
  const device = await claim('phone')
  const [key, record] = [...records][0]
  assert.equal(key, `dsh-mobile-bridge/device-${device.id}`)
  assert.equal(record.kind, 'grant')
  assert.equal(record.payload.label, 'phone')
  assert.doesNotMatch(JSON.stringify(record), new RegExp(device.secret))
  await assert.rejects(store.create(device.id, { label: 'other', hash: 'changed' }), /already exists/)
  assert.equal(await store.read(device.id), record.payload)
  await assert.rejects(store.read('../dsh'), /invalid device id/)
})

test('same device reuses its Peer; revoking aborts its active stream without affecting others', async () => {
  const { claim, store, makePeers } = fixture()
  const a = await claim('phone'), b = await claim('tablet')
  const peers = makePeers()
  const ap = await peers.admit(a.id, a.secret), bp = await peers.admit(b.id, b.secret)
  assert.notEqual(ap, bp)
  assert.equal(await peers.admit(a.id, a.secret), ap)
  assert.equal(await peers.admit(a.id, b.secret), null)
  const streamEnded = new Promise(resolve => ap.signal.addEventListener('abort', resolve, { once: true }))
  await peers.revoke(a.id)
  assert.ok(ap.signal.aborted)
  await streamEnded
  assert.equal(await peers.admit(a.id, a.secret), null)
  assert.equal(await peers.admit(b.id, b.secret), bp)
  await peers.close()
  assert.ok(bp.signal.aborted)
  assert.equal(await peers.admit(b.id, b.secret), null)
  const restarted = makePeers(new Pairing(store))
  assert.equal(await restarted.admit(a.id, a.secret), null)
  assert.ok(await restarted.admit(b.id, b.secret))
  await restarted.close()
})

test('queued admission after revocation cannot reuse the old Peer', async () => {
  const { claim, pairing, makePeers } = fixture()
  const device = await claim('phone')
  let release
  const held = new Promise(resolve => { release = resolve })
  const peers = makePeers({ async authenticate(id, secret) {
    const accepted = await pairing.authenticate(id, secret)
    await held
    return accepted
  } })
  const before = peers.admit(device.id, device.secret)
  const revocation = peers.revoke(device.id)
  const after = peers.admit(device.id, device.secret)
  release()
  const old = await before
  await revocation
  assert.ok(old.signal.aborted)
  assert.equal(await after, null)
  await peers.close()
})
