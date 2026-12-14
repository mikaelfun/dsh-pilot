// Compact QR Code encoder (byte mode), after Project Nayuki's reference algorithm (MIT).
// Returns a square boolean matrix; qrSvg() renders it with a 4-module quiet zone.
const ECC = { L: [0, 1], M: [1, 0], Q: [2, 3], H: [3, 2] } // [table index, format bits]
const CODEWORDS_PER_BLOCK = [
  [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
]
const NUM_BLOCKS = [
  [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
]

function rawModules(ver) {
  let r = (16 * ver + 128) * ver + 64
  if (ver >= 2) {
    const n = Math.floor(ver / 7) + 2
    r -= (25 * n - 10) * n - 55
    if (ver >= 7) r -= 36
  }
  return r
}
const dataCodewords = (ver, e) => Math.floor(rawModules(ver) / 8) - CODEWORDS_PER_BLOCK[e][ver] * NUM_BLOCKS[e][ver]

function gfMul(x, y) {
  let z = 0
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d)
    z ^= ((y >>> i) & 1) * x
  }
  return z
}
function rsDivisor(degree) {
  const r = new Array(degree).fill(0)
  r[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < r.length; j++) {
      r[j] = gfMul(r[j], root)
      if (j + 1 < r.length) r[j] ^= r[j + 1]
    }
    root = gfMul(root, 0x02)
  }
  return r
}
function rsRemainder(data, divisor) {
  const r = divisor.map(() => 0)
  for (const b of data) {
    const factor = b ^ r.shift()
    r.push(0)
    divisor.forEach((coef, i) => { r[i] ^= gfMul(coef, factor) })
  }
  return r
}

function alignmentPositions(ver) {
  if (ver === 1) return []
  const n = Math.floor(ver / 7) + 2
  const step = Math.floor((ver * 8 + n * 3 + 5) / (n * 4 - 4)) * 2
  const r = [6]
  for (let pos = ver * 4 + 10; r.length < n; pos -= step) r.splice(1, 0, pos)
  return r
}

/** @param {string} text @param {'L'|'M'|'Q'|'H'} level @param {number} [forcedMask] */
export function encodeQr(text, level = 'M', forcedMask) {
  const [e, formatBitsOf] = ECC[level]
  const data = [...new TextEncoder().encode(text)]
  let ver = 1
  for (; ; ver++) {
    if (ver > 40) throw new RangeError('text too long for a QR code')
    const cap = dataCodewords(ver, e) * 8
    if (4 + (ver < 10 ? 8 : 16) + data.length * 8 <= cap) break
  }
  const bits = []
  const push = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1) }
  push(4, 4)
  push(data.length, ver < 10 ? 8 : 16)
  for (const b of data) push(b, 8)
  const capBits = dataCodewords(ver, e) * 8
  push(0, Math.min(4, capBits - bits.length))
  push(0, (8 - bits.length % 8) % 8)
  for (let pad = 0xec; bits.length < capBits; pad ^= 0xec ^ 0x11) push(pad, 8)
  const codewords = []
  for (let i = 0; i < bits.length; i += 8) codewords.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0))

  // Split into blocks, append ECC, interleave.
  const numBlocks = NUM_BLOCKS[e][ver], eccLen = CODEWORDS_PER_BLOCK[e][ver]
  const raw = Math.floor(rawModules(ver) / 8)
  const shortBlocks = numBlocks - raw % numBlocks, shortLen = Math.floor(raw / numBlocks)
  const divisor = rsDivisor(eccLen)
  const blocks = []
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const dat = codewords.slice(k, k + shortLen - eccLen + (i < shortBlocks ? 0 : 1))
    k += dat.length
    const block = dat.concat(rsRemainder(dat, divisor))
    if (i < shortBlocks) block.splice(shortLen - eccLen, 0, 0)
    blocks.push(block)
  }
  const interleaved = []
  for (let i = 0; i < blocks[0].length; i++) {
    blocks.forEach((b, j) => { if (i !== shortLen - eccLen || j >= shortBlocks) interleaved.push(b[i]) })
  }

  const size = ver * 4 + 17
  const mod = Array.from({ length: size }, () => new Array(size).fill(false))
  const fn = Array.from({ length: size }, () => new Array(size).fill(false))
  const set = (x, y, dark) => { mod[y][x] = dark; fn[y][x] = true }
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0) }
  const finder = (x, y) => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy)), xx = x + dx, yy = y + dy
      if (xx >= 0 && xx < size && yy >= 0 && yy < size) set(xx, yy, d !== 2 && d !== 4)
    }
  }
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4)
  const align = alignmentPositions(ver), na = align.length
  for (let i = 0; i < na; i++) for (let j = 0; j < na; j++) {
    if ((i === 0 && j === 0) || (i === 0 && j === na - 1) || (i === na - 1 && j === 0)) continue
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(align[i] + dx, align[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
  }
  const drawFormat = mask => {
    const d = formatBitsOf << 3 | mask
    let rem = d
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
    const bitsF = (d << 10 | rem) ^ 0x5412
    const b = i => ((bitsF >>> i) & 1) !== 0
    for (let i = 0; i <= 5; i++) set(8, i, b(i))
    set(8, 7, b(6)); set(8, 8, b(7)); set(7, 8, b(8))
    for (let i = 9; i < 15; i++) set(14 - i, 8, b(i))
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, b(i))
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, b(i))
    set(8, size - 8, true)
  }
  drawFormat(0)
  if (ver >= 7) {
    let rem = ver
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
    const v = ver << 12 | rem
    for (let i = 0; i < 18; i++) {
      const bit = ((v >>> i) & 1) !== 0, a = size - 11 + i % 3, b = Math.floor(i / 3)
      set(a, b, bit); set(b, a, bit)
    }
  }
  // Place data bits in the zigzag order.
  let i = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j, upward = ((right + 1) & 2) === 0, y = upward ? size - 1 - vert : vert
      if (!fn[y][x] && i < interleaved.length * 8) {
        mod[y][x] = ((interleaved[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0
        i++
      }
    }
  }
  const applyMask = m => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if (fn[y][x]) continue
      const inv = [(x + y) % 2 === 0, y % 2 === 0, x % 3 === 0, (x + y) % 3 === 0,
        (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, x * y % 2 + x * y % 3 === 0,
        (x * y % 2 + x * y % 3) % 2 === 0, ((x + y) % 2 + x * y % 3) % 2 === 0][m]
      if (inv) mod[y][x] = !mod[y][x]
    }
  }
  const penalty = () => {
    let r = 0
    const runPenalty = line => {
      let s = 0, run = 1
      for (let k = 1; k <= line.length; k++) {
        if (k < line.length && line[k] === line[k - 1]) run++
        else { if (run >= 5) s += run - 2; run = 1 }
      }
      const str = line.map(v => v ? 1 : 0).join('')
      for (let k = 0; k + 11 <= str.length; k++) {
        const w = str.slice(k, k + 11)
        if (w === '10111010000' || w === '00001011101') s += 40
      }
      return s
    }
    // Finder-like patterns adjacent to the edge count when the outside is treated as light.
    for (let y = 0; y < size; y++) r += runPenalty(mod[y]) + runPenaltyEdge(mod[y])
    for (let x = 0; x < size; x++) { const col = mod.map(row => row[x]); r += runPenalty(col) + runPenaltyEdge(col) }
    for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {
      const c = mod[y][x]
      if (c === mod[y][x + 1] && c === mod[y + 1][x] && c === mod[y + 1][x + 1]) r += 3
    }
    let dark = 0
    for (const row of mod) for (const v of row) if (v) dark++
    const total = size * size
    r += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10
    return r
  }
  // Patterns that touch the symbol border (light quiet zone outside).
  const runPenaltyEdge = line => {
    const s = line.map(v => v ? 1 : 0).join('')
    let p = 0
    if (s.startsWith('1011101') ) p += 40
    if (s.endsWith('1011101')) p += 40
    return p
  }
  let mask = forcedMask
  if (mask === undefined) {
    let best = Infinity
    for (let m = 0; m < 8; m++) {
      applyMask(m); drawFormat(m)
      const p = penalty()
      if (p < best) { best = p; mask = m }
      applyMask(m)
    }
  }
  applyMask(mask)
  drawFormat(mask)
  return mod
}

export function qrSvg(text, level = 'M') {
  const m = encodeQr(text, level)
  const n = m.length + 8
  let path = ''
  m.forEach((row, y) => row.forEach((dark, x) => { if (dark) path += `M${x + 4} ${y + 4}h1v1h-1z` }))
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path fill="#000" d="${path}"/></svg>`
}
