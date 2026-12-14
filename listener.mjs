// HTTPS + WSS listener for paired mobile devices.
// Unauthenticated: GET /pair/cert (public certificate), POST /pair (one-time ticket).
// Device bearer: WS /api/remote.mux, POST /api/<ns>/<method>, GET|HEAD /api/file.
import { createServer } from 'node:https'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { attachPreviewMux } from './mux-preview.mjs'
import { acceptUpgrade } from './ws-lite.mjs'

const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'set-cookie', 'upgrade', 'proxy-connection'])
const FORWARD = ['content-type', 'accept', 'range', 'if-none-match', 'if-modified-since']
const LIMITS = { rpc: 8 * 1024 * 1024, upload: 64 * 1024 * 1024 }

async function readBody(req, max) {
  const declared = req.headers['content-length']
  if (declared !== undefined && Number(declared) > max) return null
  const parts = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > max) return null
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}

export async function startListener({ host, tls, listen, onError = () => {}, now = Date.now, deviceRoutes }) {
  const sockets = new Set()
  const failures = { count: 0, until: 0 }
  let closing
  const server = createServer({ ...tls, requestTimeout: 0, headersTimeout: 20_000 }, async (req, res) => {
    const life = new AbortController()
    res.once('close', () => life.abort())
    const reply = (status, body = '', type = 'text/plain; charset=utf-8') => {
      if (res.headersSent) return res.destroy()
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', Connection: 'close' }).end(body)
    }
    try {
      const url = new URL(req.url ?? '/', 'https://bridge.invalid')
      if (closing) return reply(503)
      if (req.headers.origin !== undefined) return reply(403, 'browsers are not accepted')
      if (url.pathname === '/pair/cert' && req.method === 'GET') return reply(200, tls.cert, 'application/x-pem-file')
      if (url.pathname === '/pair' && req.method === 'POST') {
        if (now() < failures.until) return reply(429, 'too many attempts')
        const body = await readBody(req, 4096)
        let parsed
        try { parsed = JSON.parse(String(body)) } catch {}
        const device = parsed && await host.claim(parsed.ticket, parsed.label)
        if (!device) {
          if (++failures.count >= 10) { failures.until = now() + 60_000; failures.count = 0 }
          return reply(401, 'pairing code expired or already used')
        }
        failures.count = 0
        return reply(200, JSON.stringify({ deviceId: device.id, secret: device.secret, name: host.name }), 'application/json')
      }
      // Device-scoped bridge routes (push registration, foreground heartbeat): JSON in, JSON out.
      if (url.pathname.startsWith('/bridge/') && req.method === 'POST' && deviceRoutes) {
        const deviceId = await host.deviceOf(req.headers.authorization)
        if (!deviceId) return reply(401, 'device not paired or revoked')
        const body = await readBody(req, 16 * 1024)
        let parsed = {}
        try { parsed = body && body.length ? JSON.parse(String(body)) : {} } catch { return reply(400, 'bad json') }
        const out = await deviceRoutes(url.pathname.slice('/bridge/'.length), deviceId, parsed)
        if (out === undefined) return reply(404)
        return reply(200, JSON.stringify(out), 'application/json')
      }
      if (!url.pathname.startsWith('/api/')) return reply(404)
      const upload = url.pathname === '/api/session/uploadFileBinary'
      const file = url.pathname === '/api/file'
      if (!(req.method === 'POST' || (file && (req.method === 'GET' || req.method === 'HEAD')))) return reply(405)
      const peer = await host.authorizeStream(req.headers.authorization)
      if (life.signal.aborted) return
      if (!peer || peer.aborted) return reply(401, 'device not paired or revoked')
      const signal = AbortSignal.any([peer, life.signal])
      const destroy = () => res.destroy()
      signal.addEventListener('abort', destroy, { once: true })
      try {
        const body = req.method === 'POST' ? await readBody(req, upload ? LIMITS.upload : LIMITS.rpc) : undefined
        if (body === null) return reply(413)
        if (signal.aborted) return
        const headers = { authorization: req.headers.authorization }
        for (const name of FORWARD) if (typeof req.headers[name] === 'string') headers[name] = req.headers[name]
        const response = await host.fetch(new Request(`https://127.0.0.1${req.url}`, { method: req.method, signal, body, headers }))
        if (signal.aborted) { await response.body?.cancel(); return }
        const out = { 'Cache-Control': 'no-store' }
        response.headers.forEach((value, name) => { if (!HOP.has(name)) out[name] = value })
        res.writeHead(response.status, out)
        if (response.body && req.method !== 'HEAD') await pipeline(Readable.fromWeb(response.body), res, { signal })
        else { await response.body?.cancel(); res.end() }
      } finally {
        signal.removeEventListener('abort', destroy)
      }
    } catch (error) {
      if (life.signal.aborted) return
      reply(500)
      onError(error)
    }
  })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  server.on('upgrade', async (req, socket, head) => {
    const reject = (status, text) => socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    socket.on('error', () => socket.destroy())
    if (closing || req.method !== 'GET' || req.url !== '/api/remote.mux') return reject(404, 'Not Found')
    // No Origin check here: native clients (libwebsockets) send one, and browsers cannot set
    // the Authorization header on a WebSocket, so a page can never present a device credential.
    try {
      const authorization = req.headers.authorization
      const signal = await host.authorizeStream(authorization)
      if (closing || socket.destroyed) return socket.destroy()
      if (!signal || signal.aborted) return reject(401, 'Unauthorized')
      const ws = acceptUpgrade(req, socket, head)
      if (ws) attachPreviewMux(ws, host, authorization, signal)
    } catch (error) {
      socket.destroy()
      onError(error)
    }
  })
  function close() {
    if (closing) return closing
    closing = new Promise(resolve => server.close(() => resolve()))
    for (const socket of sockets) socket.destroy()
    return closing
  }
  try {
    const listening = once(server, 'listening')
    server.listen(listen.port, listen.host)
    await listening
  } catch (error) {
    await close()
    throw error
  }
  server.on('error', onError)
  return { port: server.address().port, close }
}
