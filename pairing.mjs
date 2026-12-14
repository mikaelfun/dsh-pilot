// Transport-independent pairing core. The Host adapter supplies a durable store
// with read(id) and create(id, record); create must reject overwrites.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

const digest = value => createHash('sha256').update(value, 'utf8').digest()
const opaqueToken = /^[A-Za-z0-9_-]{43}$/u
const deviceId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u

export class Pairing {
  #store
  #now
  #ticket = null

  constructor(store, now = Date.now) {
    this.#store = store
    this.#now = now
  }

  // Call ONLY from the trusted owner UI. A new ticket invalidates the old one.
  issue() {
    const ticket = randomBytes(32).toString('base64url')
    const expiresAt = this.#now() + 5 * 60_000
    this.#ticket = { hash: digest(ticket), expiresAt }
    return { ticket, expiresAt }
  }

  async claim(ticket, label) {
    if (typeof ticket !== 'string' || !opaqueToken.test(ticket) ||
        typeof label !== 'string' || label.trim().length === 0 || label.length > 80) return null
    const pending = this.#ticket
    if (!pending || this.#now() >= pending.expiresAt || !timingSafeEqual(digest(ticket), pending.hash)) return null
    // Burn before the first await: concurrent submissions cannot both win.
    this.#ticket = null
    const id = randomUUID()
    const secret = randomBytes(32).toString('base64url')
    await this.#store.create(id, { label: label.trim(), hash: digest(secret).toString('hex') })
    return { id, secret }
  }

  async authenticate(id, secret) {
    if (typeof id !== 'string' || !deviceId.test(id) || typeof secret !== 'string' || !opaqueToken.test(secret)) return false
    const record = await this.#store.read(id)
    if (!record || typeof record.hash !== 'string' || !/^[a-f0-9]{64}$/u.test(record.hash)) return false
    return timingSafeEqual(digest(secret), Buffer.from(record.hash, 'hex'))
  }
}
