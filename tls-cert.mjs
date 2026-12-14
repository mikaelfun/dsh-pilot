// Minimal self-signed ECDSA P-256 certificate generator (no OpenSSL needed, works on
// Windows and in the NAS container). The phone pins this exact certificate.
import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto'
import { isIPv4 } from 'node:net'

const len = n => n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff])
const tlv = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), len(body.length), body]) }
const seq = (...p) => tlv(0x30, ...p)
const set = (...p) => tlv(0x31, ...p)
const octets = b => tlv(0x04, b)
const bits = b => tlv(0x03, Buffer.from([0]), b)
const ctx = (n, ...p) => tlv(0xa0 + n, ...p)
function oid(text) {
  const [a, b, ...rest] = text.split('.').map(Number)
  const out = [a * 40 + b]
  for (let v of rest) {
    const stack = [v & 0x7f]
    while ((v = Math.floor(v / 128)) > 0) stack.unshift((v & 0x7f) | 0x80)
    out.push(...stack)
  }
  return tlv(0x06, Buffer.from(out))
}
function int(buf) {
  let b = Buffer.from(buf)
  while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) b = b.subarray(1)
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b])
  return tlv(0x02, b)
}
function utc(date) {
  const p = n => String(n).padStart(2, '0')
  const s = `${p(date.getUTCFullYear() % 100)}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`
  return tlv(0x17, Buffer.from(s, 'ascii'))
}
const name = cn => seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn, 'utf8')))))

/** @returns {{ keyPem: string, certPem: string }} */
export function createSelfSignedCert({ commonName = 'DSH mobile bridge', ips = ['127.0.0.1'], dns = [], years = 10, now = new Date() } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const alg = seq(oid('1.2.840.10045.4.3.2'))
  const san = [
    ...dns.map(d => tlv(0x82, Buffer.from(d, 'ascii'))),
    ...ips.filter(ip => isIPv4(ip)).map(ip => tlv(0x87, Buffer.from(ip.split('.').map(Number)))),
  ]
  const ext = (id, critical, value) => seq(oid(id), ...(critical ? [tlv(0x01, Buffer.from([0xff]))] : []), octets(value))
  const notAfter = new Date(now); notAfter.setUTCFullYear(notAfter.getUTCFullYear() + years)
  const notBefore = new Date(now.getTime() - 86_400_000)
  const tbs = seq(
    ctx(0, int(Buffer.from([2]))),
    int(Buffer.concat([Buffer.from([0x01]), randomBytes(15)])),
    alg, name(commonName), seq(utc(notBefore), utc(notAfter)), name(commonName),
    publicKey.export({ type: 'spki', format: 'der' }),
    ctx(3, seq(
      ext('2.5.29.19', true, seq(tlv(0x01, Buffer.from([0xff])))),
      ext('2.5.29.15', true, tlv(0x03, Buffer.from([2, 0x84]))),
      ext('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))),
      ext('2.5.29.17', false, seq(...san)),
    )),
  )
  const der = seq(tbs, alg, bits(sign('sha256', tbs, { key: privateKey, dsaEncoding: 'der' })))
  const certPem = `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/gu).join('\n')}\n-----END CERTIFICATE-----\n`
  return { keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }), certPem }
}

/** Whether a stored certificate still covers every address the listener announces. */
export function certCovers(certPem, ips) {
  try {
    const cert = new X509Certificate(certPem)
    if (Date.parse(cert.validTo) < Date.now() + 30 * 86_400_000) return false
    const san = cert.subjectAltName ?? ''
    return ips.every(ip => san.includes(`IP Address:${ip}`))
  } catch { return false }
}

export const fingerprint = certPem => createHash('sha256').update(new X509Certificate(certPem).raw).digest('hex')
