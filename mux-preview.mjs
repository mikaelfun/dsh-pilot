// DshConsole's current downstream-only mux subset. The listener must authenticate
// the upgrade first and configure ws maxPayload; this does not implement uplink.
export function attachPreviewMux(ws, host, authorization, peerSignal) {
  const lifetime = new AbortController()
  const streams = new Map()
  const terminate = () => { lifetime.abort(); ws.terminate() }
  const close = () => {
    lifetime.abort()
    peerSignal.removeEventListener('abort', terminate)
  }
  ws.once('close', close)
  ws.on('error', terminate)
  peerSignal.addEventListener('abort', terminate, { once: true })
  if (peerSignal.aborted) return terminate()

  function send(frame) {
    if (lifetime.signal.aborted || peerSignal.aborted || ws.readyState !== 1) return false
    const data = JSON.stringify(frame)
    if (ws.bufferedAmount + Buffer.byteLength(data) > 8 * 1024 * 1024) {
      terminate()
      return false
    }
    ws.send(data, error => { if (error) terminate() })
    return true
  }

  async function pump(message, signal) {
    const streamId = message.streamId
    try {
      const admission = await host.open(authorization, message.endpoint, message.payload, signal)
      if (admission.status !== 200) {
        if (!signal.aborted) send({ type: 'error', streamId, error: { code: `http/${admission.status}`, message: 'stream unavailable' } })
        return
      }
      for await (const value of admission.stream) {
        if (signal.aborted || !send({ type: 'item', streamId, value })) break
      }
      if (!signal.aborted) send({ type: 'end', streamId })
    } catch (error) {
      if (!signal.aborted) send({ type: 'error', streamId, error: { code: 'stream/failed', message: 'stream rejected' } })
    }
  }

  ws.on('message', (data, binary) => {
    if (lifetime.signal.aborted || peerSignal.aborted) return
    let m
    try { if (!binary) m = JSON.parse(String(data)) } catch {}
    if (!m || typeof m.streamId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/u.test(m.streamId)) return terminate()
    if (m.type === 'cancel') {
      streams.get(m.streamId)?.abort()
      return
    }
    if (m.type !== 'open' || typeof m.endpoint !== 'string' || streams.has(m.streamId) || streams.size >= 32) return terminate()
    const controller = new AbortController()
    streams.set(m.streamId, controller)
    void pump(m, AbortSignal.any([lifetime.signal, peerSignal, controller.signal]))
      .finally(() => streams.delete(m.streamId)).catch(terminate)
  })
}
