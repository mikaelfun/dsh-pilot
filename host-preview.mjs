// Ties pairing, device Peers, DSH's native /api handler and wireStream together.
// The transport (listener.mjs) is responsible for TLS; management methods are Host-only.
import { Pairing } from './pairing.mjs'
import { DevicePeers } from './device-peers.mjs'
import { APP_RPC, READ_ONLY, createNativePreview } from './native-preview.mjs'

const streamEndpoints = new Set(['$events', 'session/follow', 'workspace/follow'])
const appStreamEndpoints = new Set([...streamEndpoints, 'job/list', 'job/follow'])
const bearerPattern = /^Bearer ([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/u

export function createHostPreview({ connection, gateway, store, binaryUpload = false, full = false, name = 'DSH', fileAccess }) {
  const pairing = new Pairing(store)
  const peers = new DevicePeers(pairing, store, () => connection.createPeer({
    principal: { kind: 'owner' }, interactions: 'answer',
  }))
  const dispatch = full
    ? createNativePreview(connection, { binaryUpload: true, endpoints: APP_RPC, files: true, fileAccess })
    : createNativePreview(connection, { binaryUpload, endpoints: new Set([...READ_ONLY, '$events/result']) })
  const allowedStreams = full ? appStreamEndpoints : streamEndpoints
  let closing = false
  const admit = credential => {
    const match = typeof credential === 'string' && bearerPattern.exec(credential)
    return match ? peers.admit(match[1], match[2]) : Promise.resolve(null)
  }
  return {
    name,
    // Host-only. Callers must authorize the local owner before using these.
    issue() {
      if (closing) throw new Error('device registry closed')
      return pairing.issue()
    },
    claim: (ticket, label) => closing ? Promise.resolve(null) : pairing.claim(ticket, label),
    revoke: id => peers.revoke(id),
    close() { closing = true; return peers.close() },
    async fetch(request) {
      const peer = await admit(request.headers.get('authorization'))
      if (!peer || peer.signal.aborted) return new Response('unauthorized', { status: 401 })
      return dispatch(request, peer)
    },
    /** Device id for a valid, unrevoked bearer credential (for device-scoped bridge routes). */
    async deviceOf(authorization) {
      const match = typeof authorization === 'string' && bearerPattern.exec(authorization)
      if (!match) return null
      const peer = await peers.admit(match[1], match[2])
      return peer && !peer.signal.aborted ? match[1] : null
    },
    async authorizeStream(authorization) {
      const peer = await admit(authorization)
      return peer && !peer.signal.aborted ? peer.signal : null
    },
    async open(authorization, endpoint, payload, signal) {
      if (!allowedStreams.has(endpoint)) return { status: 404 }
      const peer = await admit(authorization)
      if (!peer || peer.signal.aborted) return { status: 401 }
      const lifetime = AbortSignal.any([signal, peer.signal])
      const stream = await gateway.wireStream.open(endpoint, payload, undefined, peer, lifetime)
      return { status: 200, stream, signal: lifetime }
    },
  }
}
