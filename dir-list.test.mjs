import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { driveRoots, listDirs } from './dir-list.mjs'

test('lists only sub-folders, sorted, dot-folders hidden', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dirlist-'))
  for (const d of ['b', 'a', '.git']) mkdirSync(join(root, d))
  writeFileSync(join(root, 'file.txt'), 'x')
  const out = await listDirs(root, { roots: [] })
  assert.equal(out.path, root)
  assert.deepEqual(out.entries.map(e => [e.name, e.hidden]), [['.git', true], ['a', false], ['b', false]])
  assert.equal(out.entries[1].path, join(root, 'a'))
})

test('empty path lists home; relative paths are refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dirlist-'))
  const out = await listDirs('', { home: root, roots: [] })
  assert.equal(out.path, root)
  await assert.rejects(listDirs('relative/dir', { roots: [] }), /absolute/u)
})

test('drive roots only on Windows', () => {
  assert.deepEqual(driveRoots('linux', () => true), [])
  assert.deepEqual(driveRoots('win32', p => p === 'C:\\' || p === 'D:\\'), ['C:\\', 'D:\\'])
})
