// Routes a paired device's HTTP request to DSH's own shared /api handler, keeping the
// original Request (body, signal) and the device Peer. DSH validates envelopes,
// arguments and principal and frames the response.
// The allowlist is exactly what the DshConsole app calls; nothing else is reachable.
import { isAbsolute } from 'node:path'

// models/catalog is the DSH 0.3 model list; session/modelCatalog is the 0.2 name the app falls back to.
export const APP_RPC = new Set([
  'session/list', 'session/events', 'session/projections', 'session/state', 'session/modelCatalog', 'models/catalog',
  'session/prompt', 'session/cancel', 'session/selectModel', 'session/rename',
  'session/create', 'session/attachment', 'session/updateQueue', 'session/fork',
  'session/search',
  'commands/execute', 'commands/list',
  'goals/get', 'goals/edit',
  'agentPresets/list', 'agentPresets/select', 'permissionPresets/catalog',
  'workspace/archiveSession', 'workspace/unarchiveSession', 'workspace/pinSession',
  'workspace/unpinSession', 'workspace/create',
  'directoryPicker/list',
  'job/kill',
  'subagents/prompt', 'subagents/interruptByUser',
  'schedule/list', 'schedule/view', 'schedule/history', 'schedule/edit', 'schedule/run',
  // Feedback mutations can authorize uploading the conversation on the host. Mirror only.
  'messageFeedback/list',
  'settings/mutate',
  '$events/result',
])
// settings/mutate may only touch these namespaces (new-session defaults the app edits).
export const APP_SETTINGS_NS = new Set(['permission'])
export const READ_ONLY = new Set(['session/list', 'session/events', 'session/projections', 'session/state', 'session/modelCatalog', 'models/catalog'])
const uploadPath = '/api/session/uploadFileBinary'
const uploadKeys = new Set(['sessionId', 'name', 'mediaType'])

// GET|HEAD /api/file is answered here from DSH's filesystem service (the same resolve, stat,
// readBytes and access policy DSH's own handler uses) rather than by that handler: it
// redirects until `v` equals the file's current version, but Electron reports a new inode for
// every stat of a file inside app.asar, so the version never repeats and the phone fails with
// "too many redirections". The bridge doesn't need immutable URLs; send no-store instead.
const FILE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'Cache-Control': 'private, no-store',
}
const FILE_STATUS = new Map([
  ['FS_NOT_FOUND', 404], ['FS_NOT_REGULAR_FILE', 403], ['FS_PERMISSION_DENIED', 403],
  ['FS_SANDBOX_DENIED', 403], ['FS_TOO_LARGE', 413], ['FS_ABORTED', 499],
])
const TEXT = 'text/plain; charset=utf-8'
const MIME = new Map(Object.entries({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon', heic: 'image/heic',
  pdf: 'application/pdf', zip: 'application/zip', gz: 'application/gzip', json: 'application/json',
  xml: 'application/xml', html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8', csv: 'text/csv; charset=utf-8', md: 'text/markdown; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', cjs: 'text/javascript; charset=utf-8',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  txt: TEXT, log: TEXT, ts: TEXT, tsx: TEXT, jsx: TEXT, ets: TEXT, py: TEXT, sh: TEXT, ps1: TEXT,
  yml: TEXT, yaml: TEXT, toml: TEXT, ini: TEXT, json5: TEXT,
}))

function mimeOf(path) {
  const ext = /\.([^./\\]+)$/u.exec(path)?.[1]?.toLowerCase()
  return (ext && MIME.get(ext)) || 'application/octet-stream'
}

async function serveFile(request, url, fs, maxBytes) {
  const head = request.method === 'HEAD'
  const fail = (status, text) => new Response(head ? null : text, { status, headers: FILE_HEADERS })
  const path = url.searchParams.get('path')
  if (path === null || path.length === 0) return fail(400, 'missing path')
  if (path.includes('\0') || !isAbsolute(path)) return fail(400, 'absolute path required')
  try {
    const target = await fs.resolve(path, { signal: request.signal })
    const info = await fs.stat(target, request.signal)
    if (info === undefined) return fail(404, 'not found')
    if (info.type !== 'file') return fail(403, 'not a regular file')
    if (info.size !== undefined && info.size > maxBytes) return fail(413, 'file exceeds byte limit')
    const headers = { ...FILE_HEADERS, 'Content-Type': mimeOf(target.displayPath ?? path) }
    if (head) {
      if (info.size !== undefined) headers['Content-Length'] = String(info.size)
      return new Response(null, { headers })
    }
    const bytes = await fs.readBytes(target, request.signal, maxBytes)
    headers['Content-Length'] = String(bytes.byteLength)
    return new Response(bytes.slice(), { headers })
  } catch (error) {
    // FsError's class is not importable from a linked bundle; its code is the contract.
    const code = error?.code
    if (typeof code !== 'string' || !code.startsWith('FS_')) throw error
    return fail(FILE_STATUS.get(code) ?? 500, code)
  }
}

// fileAccess() returns DSH's live filesystem provider and its configured byte limit.
// Without both capabilities, keep routing to DSH itself (including older hosts).
export function createNativePreview(connection, {
  binaryUpload = false, endpoints = READ_ONLY, files = false, fileAccess,
} = {}) {
  const handler = connection.createSharedFetchHandler('/api')
  return async (request, peer) => {
    const url = new URL(request.url)
    if (!peer || !peer.signal || peer.signal.aborted) return new Response('unauthorized', { status: 401 })
    if (files && url.pathname === '/api/file') {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method not allowed', { status: 405 })
      const keys = [...url.searchParams.keys()]
      if (!keys.includes('path') || keys.some(k => k !== 'path' && k !== 'v')) return new Response('bad request', { status: 400 })
      const { fs, maxBytes } = fileAccess?.() ?? {}
      if (typeof fs?.resolve === 'function' && typeof fs.stat === 'function' && typeof fs.readBytes === 'function'
        && Number.isSafeInteger(maxBytes) && maxBytes > 0) {
        return serveFile(request, url, fs, maxBytes)
      }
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
