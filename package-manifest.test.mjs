import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const read = path => readFileSync(join(root, path), 'utf8')

test('bundle manifest is inert, localized, and ships exactly the runtime it imports', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.name, '@mikaelfun/dsh-pilot-bridge')
  assert.equal(pkg.private, undefined)
  // Row id stays unprefixed so existing profile overrides (`- id: dsh-pilot-bridge`) keep applying.
  assert.match(read('cordis.patch.yml'), /id: dsh-pilot-bridge\s+name: '@mikaelfun\/dsh-pilot-bridge'\s+config: \{\}/u)
  for (const file of pkg.files.filter(file => !file.includes('*'))) assert.ok(existsSync(join(root, file)), file)
  for (const locale of ['en', 'zh']) {
    const meta = JSON.parse(read(`locale/${locale}.json`)).meta
    assert.ok(meta.title)
    assert.match(meta.description, /127\.0\.0\.1/u)
  }
  const runtime = pkg.files.filter(file => file.endsWith('.mjs'))
  for (const file of runtime) {
    for (const [, dependency] of read(file).matchAll(/from '\.\/([^']+)'/gu)) assert.ok(runtime.includes(dependency), `${file} -> ${dependency}`)
  }
  assert.equal(runtime.some(file => file.endsWith('.test.mjs')), false)
  const icon = read('icon.svg')
  assert.ok(statSync(join(root, 'icon.svg')).size < 256 * 1024)
  assert.match(icon, /^<svg [^>]*width="36" height="36" viewBox="0 0 36 36"/u)
  assert.doesNotMatch(icon, /<(?:script|style|image|foreignObject|text)\b|\son\w+=/u)
})
