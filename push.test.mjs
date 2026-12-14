import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, verify, constants } from 'node:crypto'
import { buildBody, buildJwt, sendPush } from './hw-push.mjs'
import { createNotifier } from './notifier.mjs'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const sa = { projectId: '1', keyId: 'k', subAccount: 's', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) }

test('jwt is PS256 with kid/iss/aud', () => {
  const jwt = buildJwt(sa, 1_000_000)
  const [h, p, s] = jwt.split('.')
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { kid: 'k', typ: 'JWT', alg: 'PS256' })
  const payload = JSON.parse(Buffer.from(p, 'base64url'))
  assert.equal(payload.iss, 's')
  assert.equal(payload.exp - payload.iat, 3600)
  assert.ok(verify('RSA-SHA256', Buffer.from(`${h}.${p}`), { key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(s, 'base64url')))
})

test('body carries category, click data, test flag', () => {
  const b = buildBody({ tokens: ['t'], title: 'a', body: 'b', data: { sessionId: 'x' }, test: true })
  assert.equal(b.payload.notification.category, 'WORK')
  assert.deepEqual(b.payload.notification.clickAction, { actionType: 0, data: { sessionId: 'x' } })
  assert.equal(b.pushOptions.testMessage, true)
})

test('test messages go one token per request; invalid tokens reported', async () => {
  const calls = []
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body)
    calls.push(body.target.token)
    const bad = body.target.token[0] === 'bad'
    return { ok: true, status: 200, json: async () => bad ? { code: '80300007', msg: 'all tokens invalid' } : { code: '80000000', msg: 'Success' } }
  }
  const r = await sendPush(sa, { tokens: ['good', 'bad'], title: 't', body: 'b', test: true }, { fetchImpl })
  assert.deepEqual(calls, [['good'], ['bad']])
  assert.equal(r.sent, 1)
  assert.deepEqual(r.invalid, ['bad'])
})

test('notifier: done after settle, quiet in foreground, merged in window, waiting immediate', async () => {
  let t = 0
  const sent = []
  const n = createNotifier({ deliver: async (id, token, m) => sent.push([id, m.kind, m.sid]), titleOf: async () => 'T', now: () => t, settleMs: 5, windowMs: 60_000 })
  n.register('d1', { token: 'x' })
  n.status('s1', true); n.status('s1', false)
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(sent, [['d1', 'done', 's1']])
  // second completion within window → merged
  n.status('s1', true); n.status('s1', false)
  await new Promise(r => setTimeout(r, 20))
  assert.equal(sent.length, 1)
  // restarting before settle cancels
  t = 100_000
  n.status('s2', true); n.status('s2', false); n.status('s2', true)
  await new Promise(r => setTimeout(r, 20))
  assert.equal(sent.length, 1)
  // foreground suppresses
  n.foreground('d1', '', 10_000)
  n.waiting('s3', 'approval', 'rm')
  await new Promise(r => setTimeout(r, 5))
  assert.equal(sent.length, 1)
  n.foreground('d1', '', 0)
  n.waiting('s3', 'approval', 'rm')
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(sent.at(-1), ['d1', 'waiting', 's3'])
  // prefs off
  n.register('d1', { prefs: { done: false } })
  t = 300_000
  n.status('s4', true); n.status('s4', false)
  await new Promise(r => setTimeout(r, 20))
  assert.equal(sent.length, 2)
  n.stop()
})
