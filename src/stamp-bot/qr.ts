// A QR CODE ENCODER (ISO/IEC 18004), written for the bot's QR stamps: a text -> the matrix of dark modules. Pure: no
// import from the rest of the bot, no package (none may be installed for it). Only what a QR stamp needs: byte mode
// (the text as UTF-8), error correction level M, versions 1 to 10 - the smallest that holds the text. a text longer than
// version 10 holds is "too long" (null): on the biggest QR stamp a version 10 code (57 modules) is already near the
// smallest module the stamp may carry (draw/kit.ts QR_MIN_MODULE)

export const QR_MAX_VERSION = 10

// level M, per version: the error correction codewords of one block, and the blocks as [how many, data codewords each]
const BLOCKS_M: [number, [number, number][]][] = [
  [0, []], // no version 0
  [10, [[1, 16]]],
  [16, [[1, 28]]],
  [26, [[1, 44]]],
  [18, [[2, 32]]],
  [24, [[2, 43]]],
  [16, [[4, 27]]],
  [18, [[4, 31]]],
  [22, [[2, 38], [2, 39]]],
  [22, [[3, 36], [2, 37]]],
  [26, [[4, 43], [1, 44]]],
]

// the centres of the alignment patterns, per version (on both axes)
const ALIGN: number[][] = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]]

// the modules on a side of a code of this version
export function qrSize(version: number) {
  return 17 + 4 * version
}

// the data codewords a version holds at level M
function capacity(version: number) {
  return BLOCKS_M[version][1].reduce((a, [n, k]) => a + n * k, 0)
}

// the bits of the character count in byte mode: 8 up to version 9, 16 from version 10
function countBits(version: number) {
  return version < 10 ? 8 : 16
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

// the smallest version whose level M holds the text in byte mode. null = none up to QR_MAX_VERSION (or no text)
export function qrVersion(text: string): number | null {
  const n = utf8(text).length
  if (!n) return null
  for (let v = 1; v <= QR_MAX_VERSION; v++) if (4 + countBits(v) + 8 * n <= capacity(v) * 8) return v
  return null
}

// ---- GF(256), primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D) ----

const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    EXP[i] = x
    LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]
}

export function gfMul(a: number, b: number) {
  return a && b ? EXP[LOG[a] + LOG[b]] : 0
}

// the Reed-Solomon generator of n error correction codewords: (x - a^0)(x - a^1)...(x - a^(n-1)), highest power first
function generator(n: number): number[] {
  let g = [1]
  for (let i = 0; i < n; i++) {
    const a = EXP[i]
    const next = new Array<number>(g.length + 1).fill(0)
    for (let j = 0; j <= g.length; j++) next[j] = (j < g.length ? g[j] : 0) ^ (j > 0 ? gfMul(g[j - 1], a) : 0)
    g = next
  }
  return g
}

// the n error correction codewords of a block of data codewords: the remainder of data * x^n by the generator
export function rsRemainder(data: number[], n: number): number[] {
  const gen = generator(n)
  const rem = new Array<number>(n).fill(0)
  for (const d of data) {
    const f = d ^ rem[0]
    rem.shift()
    rem.push(0)
    if (f) for (let i = 0; i < n; i++) rem[i] ^= gfMul(gen[i + 1], f)
  }
  return rem
}

// ---- format and version information ----

const LEVEL_BITS = { L: 1, M: 0, Q: 3, H: 2 } as const

// the 15 bits of the format information: the level and the mask, BCH (15,5) with generator 0x537, masked with
// 101010000010010. bit 14 first
export function formatBits(level: keyof typeof LEVEL_BITS, mask: number): number {
  const data = (LEVEL_BITS[level] << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  return ((data << 10) | (rem & 0x3ff)) ^ 0x5412
}

// the 18 bits of the version information (versions 7 and up): BCH (18,6) with generator 0x1F25
export function versionBits(version: number): number {
  let rem = version
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
  return (version << 12) | (rem & 0xfff)
}

// ---- the codewords ----

// the data codewords: byte mode 0100, the count, the bytes, the terminator, zero bits to a whole byte, then the pad
// bytes 11101100 and 00010001 in turn
export function dataCodewords(bytes: Uint8Array, version: number): number[] {
  const cap = capacity(version)
  const bits: number[] = []
  const push = (v: number, n: number) => {
    for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1)
  }
  push(0b0100, 4)
  push(bytes.length, countBits(version))
  for (const b of bytes) push(b, 8)
  if (bits.length > cap * 8) throw new Error('qr: the text does not fit this version')
  push(0, Math.min(4, cap * 8 - bits.length))
  while (bits.length % 8) bits.push(0)
  const out: number[] = []
  for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0))
  for (let pad = 0; out.length < cap; pad ^= 1) out.push(pad ? 0x11 : 0xec)
  return out
}

// the final sequence: the data cut into blocks, each block's error correction, then the data codewords of every block
// interleaved, then their error correction codewords interleaved
function interleaved(data: number[], version: number): number[] {
  const [ec, groups] = BLOCKS_M[version]
  const blocks: number[][] = []
  let k = 0
  for (const [n, len] of groups) {
    for (let i = 0; i < n; i++) {
      blocks.push(data.slice(k, k + len))
      k += len
    }
  }
  const ecs = blocks.map((b) => rsRemainder(b, ec))
  const out: number[] = []
  const longest = Math.max(...blocks.map((b) => b.length))
  for (let i = 0; i < longest; i++) for (const b of blocks) if (i < b.length) out.push(b[i])
  for (let i = 0; i < ec; i++) for (const e of ecs) out.push(e[i])
  return out
}

// ---- the matrix ----

export type QrCode = { version: number; size: number; mask: number; dark: boolean[][] } // dark[y][x], y down, x right

type Grid = { size: number; dark: boolean[][]; fixed: boolean[][] }

function grid(size: number): Grid {
  const row = () => new Array<boolean>(size).fill(false)
  return { size, dark: Array.from({ length: size }, row), fixed: Array.from({ length: size }, row) }
}

function put(g: Grid, x: number, y: number, dark: boolean) {
  g.dark[y][x] = dark
  g.fixed[y][x] = true
}

// the function patterns: the timing lines, the three finders with their separators, the alignment patterns, the
// places of the format information (filled per mask), the dark module, the version information
function functionPatterns(g: Grid, version: number) {
  const { size } = g
  for (let i = 0; i < size; i++) {
    put(g, 6, i, i % 2 === 0)
    put(g, i, 6, i % 2 === 0)
  }
  // a finder is 7x7 with a light ring of separator around it: dark where the distance from its centre is not 2 or 4
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx
        const y = cy + dy
        if (x < 0 || y < 0 || x >= size || y >= size) continue
        const d = Math.max(Math.abs(dx), Math.abs(dy))
        put(g, x, y, d !== 2 && d !== 4)
      }
    }
  }
  const at = ALIGN[version]
  for (let i = 0; i < at.length; i++) {
    for (let j = 0; j < at.length; j++) {
      // not over a finder
      if ((i === 0 && j === 0) || (i === 0 && j === at.length - 1) || (i === at.length - 1 && j === 0)) continue
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) put(g, at[i] + dx, at[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
    }
  }
  formatInfo(g, 0) // reserves the places; drawn again per mask
  if (version >= 7) {
    const bits = versionBits(version)
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      put(g, a, b, dark)
      put(g, b, a, dark)
    }
  }
}

// the format information of level M and this mask, in its two copies, and the dark module
function formatInfo(g: Grid, mask: number) {
  const { size } = g
  const bits = formatBits('M', mask)
  const bit = (i: number) => ((bits >>> i) & 1) === 1
  // around the top-left finder: bits 0-5 down column 8, 6 and 7 past the timing line, 8 at (7, 8), 9-14 along row 8
  for (let i = 0; i <= 5; i++) put(g, 8, i, bit(i))
  put(g, 8, 7, bit(6))
  put(g, 8, 8, bit(7))
  put(g, 7, 8, bit(8))
  for (let i = 9; i < 15; i++) put(g, 14 - i, 8, bit(i))
  // the second copy: bits 0-7 along row 8 from the right edge, bits 8-14 up column 8 to the bottom edge
  for (let i = 0; i < 8; i++) put(g, size - 1 - i, 8, bit(i))
  for (let i = 8; i < 15; i++) put(g, 8, size - 15 + i, bit(i))
  put(g, 8, size - 8, true) // the dark module
}

// the codewords placed in the two-column zigzag from the bottom right, up and down, skipping the vertical timing column
// and every function module. the remainder bits stay light
function place(g: Grid, words: number[]) {
  const { size } = g
  let i = 0
  const total = words.length * 8
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    const up = ((right + 1) & 2) === 0
    for (let v = 0; v < size; v++) {
      const y = up ? size - 1 - v : v
      for (let j = 0; j < 2; j++) {
        const x = right - j
        if (g.fixed[y][x]) continue
        g.dark[y][x] = i < total && ((words[i >>> 3] >>> (7 - (i & 7))) & 1) === 1
        i++
      }
    }
  }
}

// the eight mask patterns, x = column, y = row
const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
]

function masked(g: Grid, mask: number): Grid {
  const out: Grid = { size: g.size, dark: g.dark.map((r) => [...r]), fixed: g.fixed.map((r) => [...r]) }
  const m = MASKS[mask]
  for (let y = 0; y < g.size; y++) for (let x = 0; x < g.size; x++) if (!g.fixed[y][x] && m(x, y)) out.dark[y][x] = !out.dark[y][x]
  formatInfo(out, mask)
  return out
}

// the standard penalty of a masked symbol: runs of five or more of one colour (3 + 1 per module over five), 2x2 blocks
// of one colour (3 each), a finder-like 1:1:3:1:1 with four light modules on one side (40 each; outside the symbol is
// light), and the balance of dark and light (10 per 5% away from half)
export function penalty(dark: boolean[][]): number {
  const n = dark.length
  let score = 0
  const line = (get: (i: number) => boolean) => {
    let run = 1
    for (let i = 1; i <= n; i++) {
      if (i < n && get(i) === get(i - 1)) run++
      else {
        if (run >= 5) score += 3 + run - 5
        run = 1
      }
    }
    const light = (a: number, b: number) => {
      for (let i = Math.max(a, 0); i < Math.min(b, n); i++) if (get(i)) return false
      return true
    }
    const finder = [true, false, true, true, true, false, true]
    for (let i = 0; i + 7 <= n; i++) {
      if (!finder.every((d, k) => get(i + k) === d)) continue
      if (light(i - 4, i) || light(i + 7, i + 11)) score += 40
    }
  }
  for (let y = 0; y < n; y++) line((x) => dark[y][x])
  for (let x = 0; x < n; x++) line((y) => dark[y][x])
  for (let y = 0; y + 1 < n; y++) {
    for (let x = 0; x + 1 < n; x++) {
      const c = dark[y][x]
      if (dark[y][x + 1] === c && dark[y + 1][x] === c && dark[y + 1][x + 1] === c) score += 3
    }
  }
  let count = 0
  for (const row of dark) for (const d of row) if (d) count++
  score += Math.floor((Math.abs(count * 2 - n * n) * 10) / (n * n)) * 10
  return score
}

// the text as a QR code: byte mode (UTF-8), level M, the smallest version that holds it, the mask of the lowest
// penalty (the first of equal ones). null = no text, or longer than version QR_MAX_VERSION holds
export function qrEncode(text: string): QrCode | null {
  const version = qrVersion(text)
  if (!version) return null
  const words = interleaved(dataCodewords(utf8(text), version), version)
  const g = grid(qrSize(version))
  functionPatterns(g, version)
  place(g, words)
  let best: { mask: number; g: Grid; score: number } | null = null
  for (let mask = 0; mask < 8; mask++) {
    const m = masked(g, mask)
    const score = penalty(m.dark)
    if (!best || score < best.score) best = { mask, g: m, score }
  }
  return { version, size: g.size, mask: best!.mask, dark: best!.g.dark }
}
