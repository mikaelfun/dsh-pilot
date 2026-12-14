// Huawei Push Kit (HarmonyOS NEXT) sender: service-account JWT (PS256) → REST v3 messages:send.
// The service-account JSON is read from a caller-chosen path on the Host and never sent to devices.
import { createPrivateKey, sign, constants } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const AUD = 'https://oauth-login.cloud.huawei.com/oauth2/v3/token'
const API = 'https://push-api.cloud.huawei.com/v3'
const OK = '80000000'

/** Load and validate a service-account file; returns null when absent or incomplete. */
export async function loadServiceAccount(path) {
  if (!path) return null
  let raw
  try { raw = JSON.parse(await readFile(path, 'utf8')) } catch { return null }
  const sa = {
    projectId: String(raw.project_id ?? ''),
    keyId: String(raw.key_id ?? ''),
    subAccount: String(raw.sub_account ?? ''),
    privateKey: String(raw.private_key ?? '').replaceAll('\\n', '\n'),
  }
  return sa.projectId && sa.keyId && sa.subAccount && sa.privateKey.includes('PRIVATE KEY') ? sa : null
}

const b64 = value => Buffer.from(value).toString('base64url')

/** Self-signed access token for push-api (valid up to one hour). */
export function buildJwt(sa, now = Date.now()) {
  const iat = Math.floor(now / 1000)
  const input = `${b64(JSON.stringify({ kid: sa.keyId, typ: 'JWT', alg: 'PS256' }))}.${b64(JSON.stringify({ aud: AUD, iss: sa.subAccount, iat, exp: iat + 3600 }))}`
  const sig = sign('RSA-SHA256', Buffer.from(input), {
    key: createPrivateKey(sa.privateKey), padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32,
  })
  return `${input}.${b64(sig)}`
}

/**
 * Message body for one notification. `data` rides on clickAction so the app opens the right session.
 * category WORK = 工作事项提醒 (the self-classification right applied for); until it is approved
 * set `test` so the message bypasses the 2–5/day marketing quota.
 */
export function buildBody({ tokens, title, body, data = {}, test = false, category = 'WORK', notifyId }) {
  const notification = {
    category, title, body,
    clickAction: { actionType: 0, data },
    foregroundShow: false,
  }
  if (Number.isInteger(notifyId)) notification.notifyId = notifyId
  return {
    payload: { notification },
    target: { token: tokens },
    pushOptions: { testMessage: test, ttl: 86400 },
  }
}

/**
 * Send to up to 1000 tokens. Test messages accept one token per request, so they are sent one by one.
 * Returns { ok, sent, invalid: [tokens Huawei rejected], error }.
 */
export async function sendPush(sa, message, { fetchImpl = fetch, now = Date.now } = {}) {
  const tokens = [...new Set(message.tokens)].filter(Boolean)
  if (tokens.length === 0) return { ok: false, sent: 0, invalid: [], error: 'no device token' }
  const jwt = buildJwt(sa, now())
  const url = `${API}/${encodeURIComponent(sa.projectId)}/messages:send`
  const batches = message.test ? tokens.map(t => [t]) : [tokens]
  let sent = 0
  const invalid = []
  let error = ''
  for (const batch of batches) {
    let res, json = {}
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}`, 'push-type': '0' },
        body: JSON.stringify(buildBody({ ...message, tokens: batch })),
        signal: AbortSignal.timeout(10_000),
      })
      json = await res.json().catch(() => ({}))
    } catch (e) {
      error = String(e?.message ?? e)
      continue
    }
    const code = String(json.code ?? res.status)
    if (res.ok && code === OK) { sent += batch.length; continue }
    // Partial success: msg is a JSON string listing illegal tokens.
    let detail
    try { detail = JSON.parse(json.msg) } catch {}
    if (detail && typeof detail === 'object') {
      sent += Number(detail.success) || 0
      for (const v of Object.values(detail.illegalTokens ?? {})) if (Array.isArray(v)) invalid.push(...v)
    }
    if (code === '80300007') invalid.push(...batch) // all tokens invalid
    error = `${code} ${json.msg ?? ''}`.trim()
  }
  return { ok: sent > 0, sent, invalid: [...new Set(invalid)], error }
}
