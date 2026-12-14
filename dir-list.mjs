// Folder browser for paired phones. DSH's own directoryPicker/list only exists when the
// Host composed the "browse" picker; a desktop DSH bound to loopback picks "native"
// (an OS dialog on the computer's screen), which a phone cannot use. A paired device
// can already run commands through DSH, so listing folder names exposes nothing new.
import { readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

const MAX = 2000

/** Existing drive roots on Windows (C:\, D:\ …); empty elsewhere. */
export function driveRoots(os = platform(), exists = existsSync) {
  if (os !== 'win32') return []
  const out = []
  for (let c = 65; c <= 90; c++) {
    const root = `${String.fromCharCode(c)}:\\`
    if (exists(root)) out.push(root)
  }
  return out
}

/**
 * Direct sub-folders of `path` (home when empty), sorted by name, dot-folders marked hidden.
 * Same shape as directoryPicker/list: { path, home, entries: [{ name, path, hidden }], roots }.
 */
export async function listDirs(path, deps = {}) {
  const home = deps.home ?? homedir()
  const os = deps.os ?? platform()
  const raw = typeof path === 'string' && path.trim().length > 0 ? path.trim() : home
  // "C:" alone means the drive's current dir to node; the phone means its root.
  const fixed = os === 'win32' && /^[A-Za-z]:$/u.test(raw) ? `${raw}\\` : raw
  if (!isAbsolute(fixed)) throw new Error(`not an absolute path: ${raw}`)
  const dir = resolve(fixed)
  const items = await (deps.readdir ?? readdir)(dir, { withFileTypes: true })
  const entries = items
    .filter(d => d.isDirectory())
    .map(d => ({ name: d.name, path: join(dir, d.name), hidden: d.name.startsWith('.') || d.name.startsWith('$') }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return {
    path: dir,
    home,
    entries: entries.slice(0, MAX),
    truncated: entries.length > MAX,
    roots: deps.roots ?? driveRoots(os),
  }
}
