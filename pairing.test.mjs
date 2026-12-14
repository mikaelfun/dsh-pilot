import test from 'node:test'
import assert from 'node:assert/strict'
import { Pairing } from './pairing.mjs'

function fixture() {
  const records = new Map()
  let now = 1000
  const store = {
    async create(id, record) {
      assert.equal(records.has(id), false)
      records.set(id, record)
    },
    async read(id) { return records.get(id) },
  }
  return { store, records, create: () => new Pairing(store, () => now), advance: ms => { now += ms } }
}

test('tickets expire at the deadline, rotate, and can only be claimed once', async () => {
  const f = fixture(), pairing = f.create()
  const old = pairing.issue()
  const expired = pairing.issue()
  assert.equal(await pairing.claim(old.ticket, 'phone'), null)
  f.advance(300_000)
  assert.equal(await pairing.claim(expired.ticket, 'phone'), null)
  const fresh = pairing.issue()
  const claims = await Promise.all([pairing.claim(fresh.ticket, 'phone'), pairing.claim(fresh.ticket, 'tablet')])
  assert.equal(claims.filter(Boolean).length, 1)
})

test('device secrets survive pairing instance replacement and are independently revocable', async () => {
  const f = fixture(), pairing = f.create()
  const phone = await pairing.claim(pairing.issue().ticket, 'phone')
  const tablet = await pairing.claim(pairing.issue().ticket, 'tablet')
  const restarted = f.create()
  assert.ok(await restarted.authenticate(phone.id, phone.secret))
  assert.equal(await restarted.authenticate(phone.id, tablet.secret), false)
  assert.equal(await restarted.authenticate('../phone', phone.secret), false)
  assert.notEqual(f.records.get(phone.id).hash, phone.secret)
  f.records.delete(phone.id)
  assert.equal(await restarted.authenticate(phone.id, phone.secret), false)
  assert.ok(await restarted.authenticate(tablet.id, tablet.secret))
})

test('a storage failure is not reported as a successful pairing', async () => {
  const f = fixture()
  const pairing = new Pairing({ ...f.store, async create() { throw new Error('store unavailable') } })
  const { ticket } = pairing.issue()
  await assert.rejects(pairing.claim(ticket, 'phone'), /store unavailable/)
  assert.equal(await pairing.claim(ticket, 'phone'), null)
})
