// Minimal RFC 6455 server side: text/binary frames, fragmentation, ping/pong, close.
// No extensions are negotiated. Enough for the bridge mux; avoids depending on the
// host's private `ws` copy, whose location differs between Desktop and NAS installs.
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

export class LiteSocket extends EventEmitter {
  readyState = 1
  #socket
  #maxPayload
  #buffer = Buffer.alloc(0)
  #fragments = []
  #fragmentType = 0
  #alive = true
  #timer

  constructor(socket, maxPayload, heartbeatMs) {
    super()
    this.#socket = socket
    this.#maxPayload = maxPayload
    socket.setNoDelay(true)
    socket.on('data', chunk => this.#onData(chunk))
    socket.on('error', error => this.emit('error', error))
    socket.once('close', () => this.#closed())
    this.#timer = setInterval(() => {
      if (!this.#alive) return this.terminate()
      this.#alive = false
      this.#write(0x9, Buffer.alloc(0))
    }, heartbeatMs)
    this.#timer.unref?.()
  }

  get bufferedAmount() { return this.#socket.writableLength }

  send(data, callback) {
    if (this.readyState !== 1) return callback?.(new Error('socket not open'))
    this.#write(0x1, Buffer.from(data, 'utf8'), callback)
  }

  close(code = 1000) {
    if (this.readyState !== 1) return
    const payload = Buffer.alloc(2)
    payload.writeUInt16BE(code)
    this.#write(0x8, payload)
    this.readyState = 2
    this.#socket.end()
  }

  terminate() {
    if (this.readyState === 3) return
    this.readyState = 2
    this.#socket.destroy()
  }

  #closed() {
    if (this.readyState === 3) return
    this.readyState = 3
    clearInterval(this.#timer)
    this.emit('close')
  }

  #write(opcode, payload, callback) {
    const n = payload.length
    const head = n < 126 ? Buffer.from([0x80 | opcode, n])
      : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 0xff])
        : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b })()])
    this.#socket.write(Buffer.concat([head, payload]), callback)
  }

  #fail(code) {
    this.close(code)
    setTimeout(() => this.terminate(), 1000).unref?.()
  }

  #onData(chunk) {
    this.#alive = true
    this.#buffer = this.#buffer.length ? Buffer.concat([this.#buffer, chunk]) : chunk
    while (this.readyState === 1) {
      const b = this.#buffer
      if (b.length < 2) return
      const fin = (b[0] & 0x80) !== 0
      const opcode = b[0] & 0x0f
      if ((b[0] & 0x70) !== 0 || (b[1] & 0x80) === 0) return this.#fail(1002)
      let len = b[1] & 0x7f, off = 2
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4 }
      else if (len === 127) {
        if (b.length < 10) return
        const big = b.readBigUInt64BE(2)
        if (big > BigInt(this.#maxPayload)) return this.#fail(1009)
        len = Number(big); off = 10
      }
      if (len > this.#maxPayload) return this.#fail(1009)
      if (b.length < off + 4 + len) return
      const mask = b.subarray(off, off + 4)
      const payload = Buffer.from(b.subarray(off + 4, off + 4 + len))
      for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3]
      this.#buffer = b.subarray(off + 4 + len)
      if (opcode === 0x8) { this.close(); this.#socket.destroy(); return }
      if (opcode === 0x9) { this.#write(0xa, payload); continue }
      if (opcode === 0xa) continue
      if (opcode === 0x0) {
        if (!this.#fragmentType) return this.#fail(1002)
        this.#fragments.push(payload)
      } else if (opcode === 0x1 || opcode === 0x2) {
        if (this.#fragmentType) return this.#fail(1002)
        this.#fragmentType = opcode
        this.#fragments = [payload]
      } else return this.#fail(1002)
      const total = this.#fragments.reduce((n, p) => n + p.length, 0)
      if (total > this.#maxPayload) return this.#fail(1009)
      if (fin) {
        const data = Buffer.concat(this.#fragments)
        const binary = this.#fragmentType === 0x2
        this.#fragments = []
        this.#fragmentType = 0
        this.emit('message', data, binary)
      }
    }
  }
}

/** Complete the HTTP upgrade; returns null after rejecting a malformed request. */
export function acceptUpgrade(req, socket, head, { maxPayload = 64 * 1024, heartbeatMs = 15_000 } = {}) {
  const key = req.headers['sec-websocket-key']
  if (req.headers.upgrade?.toLowerCase() !== 'websocket' || typeof key !== 'string' || req.headers['sec-websocket-version'] !== '13') {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    return null
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  const ws = new LiteSocket(socket, maxPayload, heartbeatMs)
  if (head?.length) socket.unshift(head)
  return ws
}
