// what every shape draws with: units, the svg sheet, icons, an ellipse to walk text on, a deterministic line split.
// the shapes (rect.ts, seal.ts, plain.ts) build their own layout on top of this and on glyphs.ts
import { profileForModel } from '@/designer/profiles'
import { PT_TO_MM } from '@/designer/types'
import { INKS, type Kind, type StampSize } from '../kinds'
import { ICONS, type Icon } from '../icons'
import type { Block, Form } from '../form'
import type { StyleInfo } from './styles'
import { artOf, type Art } from '../art'

export const U = 10 // svg units per mm
export const MIN_CAP = 1.5 * U // the height of a letter of a 7pt font - lower than that does not come out readable
// the thinnest line the laser files take: 0.2 mm. every stroke the shapes draw is at least this wide as it lands on the stamp
export const MIN_STROKE = 2

// what a shape exports. index.ts walks the sizes and the styles; the shape only lays one style into one size.
// cap = the smallest letter height used, font = the smallest font size a line is set at (both Infinity = no text),
// rows = rows of text used (fields included)
export type Laid = { body: string; cap: number; font: number; rows: number }

// the smallest font size a line may be set at on a stamp of this kind and size: the minimum font of the site's own
// production profile for it, picked as the production engine picks it (a seal is round, the others rect; band = laid
// around a dater's date window, whose line carries design.dateBand)
export function minFont(kind: Kind, size: StampSize, band = false) {
  return profileForModel({ shape: kind === 'round' ? 'round' : 'rect', width: size.w, height: size.h, ...(band ? { dateBand: true } : {}) }).minFontPt * PT_TO_MM * U
}

// readable on this size: the smallest letter at least MIN_CAP high (a line lifted to exactly MIN_CAP lands a hair under
// it) and no line under the size's minimum font. ONE test for the shapes, the size walk and the workshop
export function readable(t: { cap: number; font: number }, floor: number) {
  return t.cap >= MIN_CAP - 0.01 && t.font >= floor - 0.01
}

// the font size a row of text is at least set at to be readable: its letters (hebrew ones, or its digits and capitals
// when it has no hebrew letter) MIN_CAP high, and never under the size's minimum font. cap1 = its letter height at size 1
export function floorFont(cap1: number, floor: number) {
  return Math.max(cap1 > 0 ? MIN_CAP / cap1 : 0, floor)
}
export type Shape = {
  looks: StyleInfo[] // the styles of the kind (styles.ts); the first one is the default
  // the blocks set into a stamp of this size, in this style. null = this style cannot hold this structure at all
  // (not "too small" - that is cap/rows, and index.ts tries a bigger size). a shape never reads form.look: the style
  // is the argument
  lay(form: Form, blocks: Block[], size: StampSize, look: string): Laid | null
}

export function n(v: number) {
  return String(+v.toFixed(2))
}

export function esc(s: string) {
  return s.replace(/[<>&"]/g, (ch) => `&#${ch.charCodeAt(0)};`)
}

export function ink(form: Form) {
  return INKS[form.color]
}

// the sheet: real size in mm * U, the ink color on everything, the text in the title for screen readers
export function sheet(form: Form, size: StampSize, title: string, body: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size.w * U} ${size.h * U}" role="img"><title>${esc(title)}</title><g fill="${ink(form)}">${body}</g></svg>`
}

function iconOf(form: Form): Icon | null {
  return ICONS[form.icon] ?? null
}

// the height of the ink of the form's icon drawn in a box of side s (0 = no icon)
export function iconInkH(form: Form, s: number) {
  const ic = iconOf(form)
  return ic ? (s * (ic.y[1] - ic.y[0])) / 100 : 0
}

// the form's icon. x = its center, top = where its ink starts, s = the side of its box
export function iconSvg(form: Form, x: number, top: number, s: number) {
  const ic = iconOf(form)
  if (!ic) return ''
  const k = +n(s / 100) // the scale exactly as the transform writes it
  // the outline is drawn in the icon's 100 box, so on the stamp it is sw * k wide: a small icon gets a bolder outline,
  // never thinner than MIN_STROKE. rounded up, so the written number never lands under the floor
  const sw = k > 0 ? Math.max(ic.sw ?? 0, Math.ceil((MIN_STROKE / k) * 100) / 100) : (ic.sw ?? 0)
  return (
    `<g transform="translate(${n(x - s / 2)} ${n(top - (s * ic.y[0]) / 100)}) scale(${k})">` +
    (ic.fill ? `<path d="${ic.fill}"/>` : '') +
    (ic.stroke ? `<path d="${ic.stroke}" fill="none" stroke="${ink(form)}" stroke-width="${n(sw)}" stroke-linecap="round" stroke-linejoin="round"/>` : '') +
    '</g>'
  )
}

// ---- the stamp's mark ----
// what the shapes draw in the places an icon stands (KINDS[kind].iconPos), or alone on the whole stamp when there is no
// text: a library icon, or a drawing the customer attached (art.ts). the shapes give it a box and it fits itself in,
// keeping its own proportions; they never ask which kind of mark it is, except where a kind places it otherwise.
// a library icon's unit is the side of its square box, exactly as the shapes always laid it, so its svg stays the same
export type Mark = {
  kind: 'icon' | 'art'
  w: number // its width at unit 1
  inkH(s: number): number // the height of its ink at unit s
  fit(bw: number, bh: number): number // the unit it is drawn at in a box bw wide and bh high: the biggest that fits
  svg(x: number, top: number, s: number): string // drawn at unit s: x = its centre, top = where its ink starts
}

// the form's mark: its attached drawing when that is loaded, else its library icon. null = none (a drawing that is
// not loaded draws nothing: the stamp is not orderable, art.ts lostArt)
export function markOf(form: Form): Mark | null {
  if (form.art) {
    const a = artOf(form.art)
    return a ? artMark(a) : null
  }
  if (!iconOf(form)) return null
  return { kind: 'icon', w: 1, inkH: (s) => iconInkH(form, s), fit: (bw, bh) => Math.min(bw, bh), svg: (x, top, s) => iconSvg(form, x, top, s) }
}

// an attached drawing: its unit is its width. filled with the ink, its holes by even-odd as the editor fills a traced
// logo (designer/render.ts)
function artMark(a: Art): Mark {
  return {
    kind: 'art',
    w: 1,
    inkH: (s) => s * a.ratio,
    fit: (bw, bh) => Math.min(bw, bh / a.ratio),
    svg: (x, top, s) => {
      const k = +n(s) // the scale exactly as the transform writes it
      return `<g transform="translate(${n(x - k / 2)} ${n(top)}) scale(${k})"><path d="${a.d}" fill-rule="evenodd"/></g>`
    },
  }
}

// an ellipse walked by arc length: s = 0 at the top, growing clockwise. nx, ny = the outward normal
export function curve(cx: number, cy: number, a: number, b: number) {
  const N = 720
  const step = (2 * Math.PI) / N
  const len = [0]
  for (let i = 0; i < N; i++) {
    const t = (i + 0.5) * step
    len.push(len[i] + Math.hypot(a * Math.cos(t), b * Math.sin(t)) * step)
  }
  const total = len[N]

  function at(s: number) {
    s = ((s % total) + total) % total
    let lo = 0
    let hi = N
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (len[mid] <= s) lo = mid
      else hi = mid
    }
    const t = (lo + (s - len[lo]) / (len[hi] - len[lo])) * step
    const nx = b * Math.sin(t)
    const ny = -a * Math.cos(t)
    const nl = Math.hypot(nx, ny)
    return { x: cx + a * Math.sin(t), y: cy - b * Math.cos(t), nx: nx / nl, ny: ny / nl }
  }

  return { total, at }
}

// words that never start a line of their own: they belong to the word before them
const TAIL = /^(בע"מ|בעמ|ושות'|ושות|\(\d{4}\)|LTD\.?|Ltd\.?|Inc\.?|&)$/

// a line too long for one row, split in two the same way every time: at the space nearest the middle,
// never leaving בע"מ / ושות' / (1998) / LTD at the start of a row and never a word of one letter alone.
// null = it has no place to split
export function splitLine(text: string): [string, string] | null {
  const words = text.split(' ')
  let best: [string, string] | null = null
  let bestD = Infinity
  for (let i = 1; i < words.length; i++) {
    if (TAIL.test(words[i])) continue
    const a = words.slice(0, i).join(' ')
    const b = words.slice(i).join(' ')
    if (a.replace(/[^\p{L}\p{N}]/gu, '').length < 2 || b.replace(/[^\p{L}\p{N}]/gu, '').length < 2) continue
    const d = Math.abs(a.length - b.length)
    if (d < bestD) {
      best = [a, b]
      bestD = d
    }
  }
  return best
}

// ---- breaking a row of any class into as many rows as it needs ----
// splitLine above is the first, older step of the shapes (a long head on two rows, the seal's longest line in two):
// the drawings it made are kept as they are. breakLine is what comes after it, when that step is not enough

// a word that never starts a row: it belongs to the word before it. a mark with no letter (a dash, &, |) never stands
// at a break, on either side
const STICKS = /^(בע"מ|בע״מ|בעמ|ושות'|ושות׳|ושות|\(\d{4}\)|LTD|Ltd|Inc)[.,;:)]*$/i
const MARK = /^[^\p{L}\p{N}]+$/u
// a number never starts a row: a label and its number stay together (טל. 050-1234567, ח.פ. 512345675, רח' הרצל 15),
// and so do the groups of one number written with spaces (050 123 4567)
const NUM = /^[(+]?\p{N}/u
const BAR = ' | '

function letters(s: string) {
  return s.replace(/[^\p{L}\p{N}]/gu, '').length
}

// a short word (one or two letters, no digit) belongs to the word next to it: it never ends a row, nor stands alone
function short(w: string) {
  return !/\p{N}/u.test(w) && letters(w) > 0 && letters(w) <= 2
}

export type Breakable = { text: string; parts?: string[] }

// the units a row breaks between: the block's own parts (the phones: one part per phone with its label), the parts a
// bar sets apart, or the words
function unitsOf(b: Breakable): { units: string[]; join: string; free: boolean } {
  if (b.parts && b.parts.length > 1) return { units: b.parts, join: BAR, free: true }
  if (b.text.includes(BAR)) return { units: b.text.split(BAR), join: BAR, free: true }
  return { units: b.text.split(' '), join: ' ', free: false }
}

// the text broken into exactly n rows, the same way every time. between parts: anywhere between them. between words:
// never before a number or a word that sticks to the one before it, never leaving a short word or a mark at a break,
// never a row of fewer than two letters. the best way: the fewest rows that do not fit (`fit`, when given), then a
// comma before a space, then the longest row as short as it can be (the space nearest an even split), then the
// earliest break. null = no such way
export function breakLine(b: Breakable, n: number, fit?: (row: string) => boolean): string[] | null {
  const { units, join, free } = unitsOf(b)
  if (n < 2 || units.length < n) return n === 1 ? [b.text] : null
  const at = (i: number) => {
    // a break before unit i
    if (free) return true
    const w = units[i]
    const prev = units[i - 1]
    return !STICKS.test(w) && !NUM.test(w) && !MARK.test(w) && !MARK.test(prev) && !short(prev)
  }
  const rowOk = (row: string[]) => free || (letters(row.join(' ')) >= 2 && !(row.length === 1 && short(row[0])))
  type Score = [number, number, number]
  const less = (a: Score, b: Score) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
  const memo = new Map<string, { s: Score; cuts: number[] } | null>()
  const fitted = new Map<string, boolean>()
  const score = (row: string[]): Score => {
    const text = row.join(join)
    let ok = fitted.get(text)
    if (ok === undefined) fitted.set(text, (ok = !fit || fit(text)))
    return [ok ? 0 : 1, 0, text.length]
  }
  // the rows from unit `from` to the end, in k rows
  const best = (from: number, k: number): { s: Score; cuts: number[] } | null => {
    const key = from + ',' + k
    if (memo.has(key)) return memo.get(key)!
    let out: { s: Score; cuts: number[] } | null = null
    if (k === 1) {
      const row = units.slice(from)
      out = rowOk(row) ? { s: score(row), cuts: [] } : null
    } else {
      for (let i = from + 1; i <= units.length - k + 1; i++) {
        if (!at(i)) continue
        const row = units.slice(from, i)
        if (!rowOk(row)) continue
        const rest = best(i, k - 1)
        if (!rest) continue
        const own = score(row)
        const comma = !free && /,$/.test(units[i - 1]) ? 0 : 1
        const s: Score = [own[0] + rest.s[0], comma + rest.s[1], Math.max(own[2], rest.s[2])]
        if (!out || less(s, out.s) < 0) out = { s, cuts: [i, ...rest.cuts] }
      }
    }
    memo.set(key, out)
    return out
  }
  const got = best(0, n)
  if (!got) return null
  const edges = [0, ...got.cuts, units.length]
  return edges.slice(1).map((e, i) => units.slice(edges[i], e).join(join))
}

// a shape's rows broken until the stamp fits this size, before the size is given up: each step breaks the row that is
// widest at its smallest readable letter into one more row, and lays again. the first lay that fits is taken; the rows
// never go past `lines`. wide(b, row) = the row's width at its smallest readable letter, room = the width there is
// for a row (a row wider than it does not fit even at that letter). null = no way of breaking fits
export function breakToFit<B extends Breakable, T extends { rows: number }>(
  blocks: B[],
  wide: (b: B, row: string) => number,
  room: number,
  lay: (rows: string[][]) => T,
  ok: (t: T) => boolean,
  lines: number,
): T | null {
  const rows = blocks.map((b) => [b.text])
  const count = blocks.map(() => 1)
  const widths = blocks.map(() => new Map<string, number>())
  const width = (i: number, row: string) => {
    let w = widths[i].get(row)
    if (w === undefined) widths[i].set(row, (w = wide(blocks[i], row)))
    return w
  }
  for (let step = 0; step < 64; step++) {
    let pick = -1
    let next: string[] | null = null
    let widest = 0
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i]
      const w = Math.max(...rows[i].map((r) => width(i, r)))
      if (w <= widest) continue
      const more = breakLine(b, count[i] + 1, (r) => width(i, r) <= room)
      if (!more) continue
      pick = i
      next = more
      widest = w
    }
    if (pick < 0 || !next) return null
    rows[pick] = next
    count[pick]++
    const t = lay(rows)
    if (t.rows > lines) return null
    if (ok(t)) return t
  }
  return null
}
