// Local model of per-device Peer ownership. Nothing here opens a network listener.
// revoke() is for the authenticated Host owner only, never for a mobile route.
export class DevicePeers {
  #pending = new Map()
  #peers = new Map()
  #closed = false
  #closing

  constructor(pairing, store, createPeer) {
    this.pairing = pairing
    this.store = store
    this.createPeer = createPeer
  }

  #serialize(id, operation) {
    const task = (this.#pending.get(id) ?? Promise.resolve()).then(operation)
    const settled = task.then(() => {}, () => {})
    this.#pending.set(id, settled)
    return task.finally(() => {
      if (this.#pending.get(id) === settled) this.#pending.delete(id)
    })
  }

  async admit(id, secret) {
    if (this.#closed || typeof id !== 'string' || typeof secret !== 'string') return null
    return this.#serialize(id, async () => {
      if (this.#closed || !await this.pairing.authenticate(id, secret) || this.#closed) return null
      const existing = this.#peers.get(id)
      if (existing && !existing.signal.aborted) return existing
      const peer = this.createPeer()
      this.#peers.set(id, peer)
      return peer
    })
  }

  async revoke(id) {
    if (this.#closed) throw new Error('device registry closed')
    await this.#serialize(id, async () => {
      // Publish durable revocation before disconnecting. A later admission cannot
      // race an earlier credential read and resurrect the revoked device.
      await this.store.remove(id)
      const peer = this.#peers.get(id)
      await peer?.dispose()
      this.#peers.delete(id)
    })
  }

  close() {
    if (this.#closing) return this.#closing
    this.#closed = true
    this.#closing = (async () => {
      await Promise.all(this.#pending.values())
      const peers = [...this.#peers.values()]
      this.#peers.clear()
      const results = await Promise.allSettled(peers.map(async peer => peer.dispose()))
      const failures = results.filter(result => result.status === 'rejected')
      if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Peer disposal failed')
    })()
    return this.#closing
  }
}
