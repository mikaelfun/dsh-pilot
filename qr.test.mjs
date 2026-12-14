import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { encodeQr, qrSvg } from './qr.mjs'

// Cross-check against the widely used `qrcode` package when it happens to be installed
// (it ships with another bundle in this profile); otherwise only structure is checked.
let reference
try { reference = createRequire(join(homedir(), '.dsh/profiles/desktop/node_modules/'))('qrcode') } catch {}

const samples = [
  'hi',
  'dshm://pair?u=https%3A%2F%2F192.168.1.10%3A3083&t=abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ&f=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef&n=%E5%8F%B0%E5%BC%8F%E6%9C%BA',
  'x'.repeat(300),
]

test('QR matrices match the reference encoder for every mask', { skip: !reference && 'qrcode package not installed' }, () => {
  for (const text of samples) for (const level of ['L', 'M', 'Q', 'H']) for (let mask = 0; mask < 8; mask++) {
    // Force byte mode; the reference otherwise optimizes into mixed segments.
    const ref = reference.create([{ data: Buffer.from(text, 'utf8'), mode: 'byte' }], { errorCorrectionLevel: level, maskPattern: mask }).modules
    const ours = encodeQr(text, level, mask)
    assert.equal(ours.length, ref.size, `${level}/${mask} size`)
    for (let y = 0; y < ref.size; y++) for (let x = 0; x < ref.size; x++) {
      assert.equal(ours[y][x], !!ref.get(y, x), `${text.length}/${level}/${mask} at ${x},${y}`)
    }
  }
})

test('svg renders a square with quiet zone', () => {
  const svg = qrSvg(samples[1])
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 (\d+) \1"/u)
  assert.throws(() => encodeQr('x'.repeat(4000)), /too long/u)
})
