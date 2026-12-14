import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:https'
import { X509Certificate, createPrivateKey } from 'node:crypto'
import { certCovers, createSelfSignedCert, fingerprint } from './tls-cert.mjs'

test('self-signed certificate is valid X.509, covers its IPs and works for a pinned TLS client', async () => {
  const { keyPem, certPem } = createSelfSignedCert({ ips: ['127.0.0.1', '192.168.1.10'] })
  const cert = new X509Certificate(certPem)
  assert.ok(cert.verify(cert.publicKey))
  assert.ok(cert.checkPrivateKey(createPrivateKey(keyPem)))
  assert.match(cert.subjectAltName, /IP Address:192\.168\.1\.10/u)
  assert.ok(certCovers(certPem, ['127.0.0.1', '192.168.1.10']))
  assert.equal(certCovers(certPem, ['10.0.0.1']), false)
  assert.match(fingerprint(certPem), /^[0-9a-f]{64}$/u)

  const server = createServer({ key: keyPem, cert: certPem }, (_req, res) => res.end('ok'))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const body = await new Promise((resolve, reject) => {
      request({ host: '127.0.0.1', port: server.address().port, ca: certPem }, res => {
        let text = ''
        res.on('data', c => { text += c }).on('end', () => resolve(text))
      }).on('error', reject).end()
    })
    assert.equal(body, 'ok')
  } finally {
    server.close()
  }
})
