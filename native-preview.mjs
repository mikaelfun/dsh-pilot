// Routes a paired device's HTTP request to DSH's own shared /api handler, keeping the
// original Request (body, signal) and the device Peer. DSH validates envelopes,
// arguments and principal and frames the response.
// The allowlist is exactly what the DshConsole app calls; nothing else is reachable.
export const APP_RPC = new Set([
  'session/list', 'session/events', 'session/projections', 'session/modelCatalog',
  'session/prompt', 'session/cancel', 'session/selectModel', 'session/rename',
  'session/create', 'session/attachment', 'session/updateQueue', 'session/fork',
  'commands/execute', 'commands/list',
  'goals/get', 'goals/edit',
  'agentPresets/list', 'agentPresets/select', 'permissionPresets/catalog',
  'workspace/archiveSession', 'workspace/unarchiveSession', 'workspace/pinSession',
  'workspace/unpinSession', 'workspace/create',
  'directoryPicker/list',
  'settings/mutate',
  '$events/result',
])
// settings/mutate may only touch these namespaces (new-session defaults the app edits).
export const APP_SETTINGS_NS = new Set(['permission'])
const READ_ONLY = new Set(['session/list', 'session/events', 'session/projections', 'session/modelCatalog'])
const uploadPath = '/api/session/uploadFileBinary'
const uploadKeys = new Set(['sessionId', 'name', 'mediaType'])

export function createNativePreview(connection, { binaryUpload = false, endpoints = READ_ONLY, files = false } = {}) {
  const handler = connection.createSharedFetchHandler('/api')
  return async (request, peer) => {
    const url = new URL(request.url)
    if (!peer || !peer.signal || peer.signal.aborted) return new Response('unauthorized', { status: 401 })
    if (files && url.pathname === '/api/file') {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method not allowed', { status: 405 })
      const keys = [...url.searchParams.keys()]
      if (!keys.includes('path') || keys.some(k => k !== 'path' && k !== 'v')) return new Response('bad request', { status: 400 })
      return handler.fetch(request, peer)
    }
    const upload = binaryUpload && url.pathname === uploadPath
    const endpoint = url.pathname.startsWith('/api/') ? url.pathname.slice(5) : ''
    if (!upload && (!endpoints.has(endpoint) || url.search !== '')) return new Response('not found', { status: 404 })
    if (request.method !== 'POST') return new Response('method not allowed', { status: 405, headers: { Allow: 'POST' } })
    if (upload) {
      const seen = new Set()
      for (const [key, value] of url.searchParams) {
        if (!uploadKeys.has(key) || seen.has(key) || value.trim() === '') return new Response('invalid upload query', { status: 400 })
        seen.add(key)
      }
      if (!seen.has('sessionId') || !seen.has('name')) return new Response('missing upload fields', { status: 400 })
      if (request.headers.get('content-type')?.toLowerCase() !== 'application/octet-stream') {
        return new Response('expected binary body', { status: 415 })
      }
    }
    if (endpoint === 'settings/mutate') {
      let ns
      try {
        ns = (await request.clone().json())?.payload?.args?.ns
      } catch {
        return new Response('bad request', { status: 400 })
      }
      if (typeof ns !== 'string' || !APP_SETTINGS_NS.has(ns)) return new Response('settings namespace not allowed', { status: 403 })
    }
    return handler.fetch(request, peer)
  }
}
