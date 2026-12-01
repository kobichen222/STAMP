// the RECTANGULAR stamp - the everyday one. ONE structure: the lines one under another, centred, the head's lines over
// the details; the card's frame toggle (form.frame) adds a single frame. a style (styles.ts) is the numbers it is laid
// with, never another layout. nothing about the design comes from the text: the lines have a fixed hierarchy by slot, a
// long line gets narrower letters a little, a long head splits into two rows, any row still too long breaks into as
// many rows as it needs, and past that the stamp gets bigger (index.ts walks the sizes)
import { dateBandRect } from '@/designer/validate'
import type { Design } from '@/designer/types'
import { linePath, setLine } from '../glyphs'
import type { StampSize } from '../kinds'
import type { Block, Form, IconSize, Slot } from '../form'
import { IDEAL_CAP, MIN_CAP, MIN_STROKE, QR_EDGE, U, bigEnough, breakLine, breakToFit, floorFont, ink, markOf, minFont, mostRows, n, readable, roomy, splitLine, type Laid, type Mark, type Shape } from './kit'
import { RECT_STYLES, STYLES, type Pair, type RectStyle } from './styles'

type Weight = 'regular' | 'bold' | 'black'

// every look is ink on paper only: the laser files are filled ink shapes, so nothing may paint letters white over ink

// the classes of lines. every line of a class has ONE size. top = the small line over everything (בס"ד, a title over
// the name): a row of its own, first
type Cls = 'head' | 'sub' | 'role' | 'detail' | 'top' | 'icon'
type TextCls = Exclude<Cls, 'icon'>
const CLS: Record<Slot, TextCls> = { head: 'head', status: 'head', sub: 'sub', role: 'role', org: 'role', id: 'detail', contact: 'detail', extra: 'detail', top: 'top' }
// how tall the letters of a class are seen, in heights of a detail line. seen = digits and latin capitals included:
// they stand a quarter taller than hebrew letters, and a number line set like the head would look as big as it
// a pair is [tight, full]: the design is drawn as full as its style starts it, and eases toward tight only as far as it
// takes to keep the details readable - many lines on a small stamp, the way a stamp shop sets them. the head's place is
// the style's (styles.ts)
const REL: Record<Exclude<TextCls, 'head'>, Pair> = { sub: [1.1, 1.2], role: [1.05, 1.1], detail: [1, 1], top: [0.85, 0.9] }
const WEIGHT: Record<TextCls, Weight> = { head: 'bold', sub: 'bold', role: 'bold', detail: 'regular', top: 'regular' }
const HEAD_TRACK = 0.015 // the air between the letters of the head, in font sizes
const NARROW = 0.86 // how narrow the letters of a long line may get. past that the lines of its class get smaller, all together
const MAX_UNIT = 0.25 // the seen height of a detail line, of the height of the area. one word alone is big, and still does not swell to all of it
const GROUP: Pair = [1.15, 1.7] // the gap between the head's lines and the details, in gaps of two lines
const MAX_AIR = 0.6 // how much the gaps may open to fill a stamp the text does not reach the edges of
const FIELD = { blank: 5.5, gap: 0.4 } // a field: the line to write on and the gap before it, in font sizes
const ICON_ROW: Pair = [1.2, 1.7] // an icon on a row of its own: its box, in font sizes of the head
const SIDE_ICON = 0.28 // an icon beside the text: its box, of the width
const ISIZE: Record<IconSize, number> = { s: 0.75, m: 1, l: 1.3 }
const GROW = 1.03 // a style that grows its details breaks a detail row only when that makes the smallest detail letter this much taller
const GROW_STEPS = 4

// a line measured at font size 1. sx = how narrow its letters are drawn
type Row = { w: number; cap: number; seen: number; up: number; down: number; cls: Cls; text: boolean; draw: (x: number, top: number, size: number, sx: number) => string }
// body = the row the details start at. k = how full the design is drawn, 0 = tight. s = the style's numbers.
// mark = the form's mark (kit.ts markOf)
type Opts = { body: number; k: number; s: RectStyle; mark: Mark | null }
// a column at a unit: size and sx per row, gap under every row but the last, pre/post = ink over the first / under the last.
// cap = its smallest letter, font = its smallest font size. pinch = the width holds a class of lines under the height
// its place in the hierarchy gives it: only then can breaking a row leave the letters bigger
type Col = { size: number[]; sx: number[]; gap: number[]; pre: number; post: number; h: number; w: number; cap: number; font: number; pinch: boolean }

function sum(list: number[]) {
  return list.reduce((a, b) => a + b, 0)
}

function at(p: Pair, k = 1) {
  return p[0] + (p[1] - p[0]) * k
}

function textRow(form: Form, text: string, cls: TextCls): Row {
  const weight = WEIGHT[cls]
  const track = cls === 'head' ? HEAD_TRACK : 0
  const m = setLine(text, form.font, weight, 1, track)
  return {
    w: m.w,
    cap: m.cap,
    seen: /[0-9A-Z]/.test(text) ? Math.max(m.cap, setLine('0', form.font, weight, 1).cap) : m.cap,
    up: m.up,
    down: m.down,
    cls,
    text: true,
    draw: (x, top, s, sx) => `<path d="${linePath(setLine(text, form.font, weight, s, track * s * sx, sx), (gx) => ({ x: x + gx, y: top + m.cap * s, a: 0 }))}"/>`,
  }
}

// a label on the right and a blank line to write on, left of it - at the size of the details
function fieldRow(form: Form, field: string): Row {
  const label = field.replace(/:$/, '') + ':'
  const m = setLine(label, form.font, 'bold', 1)
  const fw = m.w + FIELD.gap + FIELD.blank
  return {
    w: fw,
    cap: m.cap,
    seen: m.cap,
    up: m.up,
    down: Math.max(m.down, 0.1),
    cls: 'detail',
    text: true,
    draw: (x, top, s, sx) => {
      const l = setLine(label, form.font, 'bold', s, 0, sx)
      const w = fw * s * sx
      const y = top + m.cap * s
      const text = linePath(l, (gx) => ({ x: x + w / 2 - l.w / 2 + gx, y, a: 0 }))
      return `<path d="${text}"/><path d="M${n(x - w / 2)} ${n(y)}H${n(x - w / 2 + FIELD.blank * s * sx)}" fill="none" stroke="${ink(form)}" stroke-width="${n(Math.max(MIN_STROKE, s * 0.07))}"/>`
    },
  }
}

// the mark on a row of its own: the row's size is the mark's unit (kit.ts Mark)
function markRow(m: Mark): Row {
  return { w: m.w, cap: m.inkH(1), seen: 1, up: 0, down: 0, cls: 'icon', text: false, draw: (x, top, s) => m.svg(x, top, s) }
}

// the rows of the stamp in groups: the small lines over everything, the head's lines (head, its second name,
// positions) and the details under them. texts[i] = the rows block i is set on (one, or the rows it was broken into)
function rowsOf(form: Form, blocks: Block[], texts: string[][]) {
  const tops: Row[] = []
  const heads: Row[] = []
  const dets: Row[] = []
  blocks.forEach((b, i) => {
    const cls = CLS[b.slot]
    const rows = texts[i].map((t) => textRow(form, t, cls)).filter((r) => r.w > 0)
    // the details start at the first number, contact or free line; what follows stays with them
    if (cls === 'top') tops.push(...rows)
    else if (dets.length || cls === 'detail') dets.push(...rows)
    else heads.push(...rows)
  })
  for (const f of form.fields) dets.push(fieldRow(form, f))
  return { tops, heads, dets }
}

// a column at the unit u = the seen height of a detail line. a class takes the height of its place in the hierarchy,
// or a smaller one when its longest line does not fit the width W even with narrow letters
function setCol(form: Form, list: Row[], W: number, u: number, o: Opts): Col {
  const last = list.length - 1
  const wide = list.map((r) => r.w)
  const of = (c: Cls) => list.filter((r) => r.cls === c)
  const has = (c: Cls) => of(c).length > 0
  const seen = (c: Cls) => Math.max(...of(c).map((r) => r.seen))
  // the seen height that lets the longest line of the class fit
  const room = (c: Cls) => (has(c) ? (W / (Math.max(...wide.filter((_, i) => list[i].cls === c)) * NARROW)) * seen(c) : Infinity)

  const { k, s } = o
  const head = Math.min(u * at(s.head, k), room('head'))
  const top = has('head') ? head : Infinity
  const sub = Math.min(u * at(REL.sub, k), room('sub'), top / at(s.over.sub, k))
  const role = Math.min(u * at(REL.role, k), room('role'), top / at(s.over.role, k), has('sub') ? sub : Infinity)
  const detail = Math.min(u, room('detail'), top / at(s.over.detail, k), has('role') ? role : Infinity, has('sub') ? sub : Infinity)
  const small = Math.min(u * at(REL.top, k), room('top'), top / at(s.over.top, k))
  const font = (v: number, c: Cls) => (has(c) ? v / seen(c) : 0)
  // a mark on a row of its own: a box as high as an icon's and as wide as the column
  const icon = o.mark ? o.mark.fit(W, (has('head') ? font(head, 'head') : (u * at(s.head, k)) / 0.6) * at(ICON_ROW, k) * ISIZE[form.iconSize]) : 0
  const sizes: Record<Cls, number> = { head: font(head, 'head'), sub: font(sub, 'sub'), role: font(role, 'role'), detail: font(detail, 'detail'), top: font(small, 'top'), icon }

  const size = list.map((r) => sizes[r.cls])
  const sx = list.map((_, i) => Math.min(1, W / (wide[i] * size[i])))
  const gap = list.slice(1).map((r, i) => {
    const mean = Math.sqrt(size[i] * size[i + 1])
    // never less than what keeps a ק from touching a ל under it
    const g = Math.max(mean * s.lead, list[i].down * size[i] + r.up * size[i + 1] + mean * 0.06)
    if (i + 1 === o.body) return g * at(GROUP, k)
    return g
  })
  const pre = list[0].up * size[0]
  const post = list[last].down * size[last]
  const h = pre + sum(list.map((r, i) => r.cap * size[i])) + sum(gap) + post
  const w = Math.max(...list.map((_, i) => wide[i] * size[i] * sx[i]))
  return {
    size,
    sx,
    gap,
    pre,
    post,
    h,
    w,
    cap: Math.min(...list.map((r, i) => (r.text ? r.cap * size[i] : Infinity))),
    font: Math.min(...list.map((r, i) => (r.text ? size[i] : Infinity))),
    pinch: room('head') < u * at(s.head, k) || room('sub') < u * at(REL.sub, k) || room('role') < u * at(REL.role, k) || room('detail') < u || room('top') < u * at(REL.top, k),
  }
}

// the biggest unit the test passes at, to 2^-steps of hi
function most(hi: number, ok: (u: number) => boolean, steps = 40) {
  let lo = 0
  for (let i = 0; i < steps; i++) {
    const u = (lo + hi) / 2
    if (ok(u)) lo = u
    else hi = u
  }
  return lo
}

// the gaps of a column open up to take the height it does not reach, up to `part` of what they are
function air(col: Col, H: number, part: number): Col {
  const all = sum(col.gap)
  const add = Math.min(H - col.h, all * part)
  if (add <= 0 || !all) return col
  return { ...col, gap: col.gap.map((g) => g + (add * g) / all), h: col.h + add }
}

// x = the center of the column
function drawCol(list: Row[], col: Col, x: number, cy: number) {
  let body = ''
  let y = cy - col.h / 2 + col.pre
  list.forEach((r, i) => {
    body += r.draw(x, y, col.size[i], col.sx[i])
    y += r.cap * col.size[i] + (col.gap[i] || 0)
  })
  return body
}

// the design drawn as full as its style starts it when that keeps the text readable, else as full as it can be and
// still keep it readable. readable here = the smallest letter at least MIN_CAP and the smallest font at least the
// size's floor, exactly (the size's own test, kit.ts readable, lets a line land a hair under them). a style that starts
// at the tight end has nothing to ease
function tight<T extends { cap: number; font: number }>(set: (k: number) => T, floor: number, start: number, steps = 40): T {
  const ok = (t: T) => t.cap >= MIN_CAP && t.font >= floor
  const full = set(start)
  if (ok(full) || start <= 0) return full
  return set(most(start, (k) => ok(set(k)), steps))
}

type Area = { cx: number; cy: number; W: number; H: number }
// a lay as the layout knows it: the stamp, and the letter heights of its classes - head = the biggest letter of the
// head's lines (0 = none), detail = the smallest letter of the detail lines (Infinity = none) - and the rows each block
// was set on
// pinch = the column's (Col.pinch); none was laid = not held back by the width
export type RectLay = Laid & { head: number; detail: number; texts: string[][]; pinch?: boolean }
type Out = { body: string; cap: number; font: number; rows: number; head: number; detail: number; pinch: boolean }

// the lines one under another, as big as the area lets them be. the small lines over everything come first
function stack(form: Form, s: RectStyle, tops: Row[], heads: Row[], dets: Row[], a: Area, floor: number): Out {
  const mark = markOf(form)
  const own = mark && (form.iconPos === 'top' || form.iconPos === 'bottom') ? markRow(mark) : null
  const lead = own && form.iconPos === 'top' ? 1 : 0
  const list = [...tops, ...(own && lead ? [own] : []), ...heads, ...dets, ...(own && !lead ? [own] : [])]
  const body = heads.length && dets.length ? tops.length + lead + heads.length : 0
  const full = (k: number) => {
    const ok: Opts = { body, k, s, mark }
    return setCol(form, list, a.W, most(a.H * MAX_UNIT, (u) => setCol(form, list, a.W, u, ok).h <= a.H), ok)
  }
  const col = air(tight(full, floor, s.start), a.H, MAX_AIR)
  const caps = (c: Cls) => list.flatMap((r, i) => (r.cls === c ? [r.cap * col.size[i]] : []))
  return {
    body: drawCol(list, col, a.cx, a.cy),
    cap: col.cap,
    font: col.font,
    rows: tops.length + heads.length + dets.length,
    head: Math.max(0, ...caps('head')),
    detail: Math.min(...caps('detail')),
    pinch: col.pinch,
  }
}

// the frame (the card's toggle: a single one) and the area inside it the text is set in
function frameOf(form: Form, size: StampSize) {
  const framed = rectFramed(form)
  const w = size.w * U
  const h = size.h * U
  const bs = Math.min(1, Math.max(0.6, Math.min(w, h) / 300)) // a small stamp gets a lighter frame, down to what rubber holds
  const m = 4 * bs
  let body = ''
  let edge = -m
  if (framed) {
    const s = Math.max(MIN_STROKE, 6 * bs)
    body += `<rect x="${n(m)}" y="${n(m)}" width="${n(w - 2 * m)}" height="${n(h - 2 * m)}" rx="${n(Math.max(2, 14 * bs))}" fill="none" stroke="${ink(form)}" stroke-width="${n(s)}"/>`
    edge = s / 2
  }
  // the margins grow with the stamp. a frame is printed, so the text keeps further away from it
  const pad = framed ? [h * 0.085, h * 0.065] : [h * 0.07, h * 0.06]
  const area: Area = { cx: w / 2, cy: h / 2, W: w - 2 * (m + edge + pad[0]), H: h - 2 * (m + edge + pad[1]) }
  return { body, area }
}

// texts[i] = the rows block i is set on
function layOnce(form: Form, blocks: Block[], size: StampSize, s: RectStyle, texts: string[][], floor: number): RectLay {
  const { body: frame, area } = frameOf(form, size)
  const { tops, heads, dets } = rowsOf(form, blocks, texts)
  const mark = markOf(form)
  if (mark?.kind === 'qr') return layQr(form, s, tops, heads, dets, size, mark, floor, texts)
  const side = !!mark && (form.iconPos === 'right' || form.iconPos === 'left')
  let body = frame
  let a = area

  if (!tops.length && !heads.length && !dets.length) {
    // no text: the mark alone is the stamp
    if (!mark) return { body, cap: Infinity, font: Infinity, rows: 0, head: 0, detail: Infinity, texts }
    const sz = mark.fit(a.W * 0.8 * ISIZE[form.iconSize], a.H * 0.8 * ISIZE[form.iconSize])
    return { body: body + mark.svg(a.cx, a.cy - mark.inkH(sz) / 2, sz), cap: Infinity, font: Infinity, rows: 0, head: 0, detail: Infinity, texts }
  }

  if (mark && side) {
    // beside the text: a box as high as the area and a part of its width
    const sz = mark.fit(a.W * SIDE_ICON * ISIZE[form.iconSize], a.H)
    const mw = mark.w * sz
    const gap = a.W * 0.04
    const right = form.iconPos === 'right'
    body += mark.svg(right ? a.cx + a.W / 2 - mw / 2 : a.cx - a.W / 2 + mw / 2, a.cy - mark.inkH(sz) / 2, sz)
    a = { ...a, cx: a.cx + ((right ? -1 : 1) * (mw + gap)) / 2, W: a.W - mw - gap }
  }

  const out = stack(form, s, tops, heads, dets, a, floor)
  return { ...out, body: body + out.body, texts }
}

// where a QR code stands on a rect stamp: as high as the stamp lets it be (its edge QR_EDGE from the stamp's), at the
// side the customer chose - the right unless the left - and the area the text is set in beside it, the code's light
// margin away (the stamp's own edge needs none: beyond it is paper). no frame: a stamp with a QR has none (form.ts)
function qrPlan(form: Form, size: StampSize, mark: Mark) {
  const w = size.w * U
  const h = size.h * U
  const e = QR_EDGE * U
  const side = mark.fit(w - 2 * e, h - 2 * e)
  const right = form.iconPos !== 'left'
  const x0 = right ? w - e - side : e
  const q = mark.quiet(side)
  const { area } = frameOf(form, size)
  const L = right ? area.cx - area.W / 2 : Math.max(area.cx - area.W / 2, x0 + side + q)
  const R = right ? Math.min(area.cx + area.W / 2, x0 - q) : area.cx + area.W / 2
  return { side, x: x0 + side / 2, top: (h - side) / 2, area: { cx: (L + R) / 2, cy: area.cy, W: Math.max(0, R - L), H: area.H } }
}

// a rect stamp with a QR code: the code beside the text, or alone in the middle. short = the code is under its
// smallest side on this size
function layQr(form: Form, s: RectStyle, tops: Row[], heads: Row[], dets: Row[], size: StampSize, mark: Mark, floor: number, texts: string[][]): RectLay {
  const p = qrPlan(form, size, mark)
  const short = !bigEnough(mark, p.side)
  if (!tops.length && !heads.length && !dets.length) {
    const h = size.h * U
    const w = size.w * U
    return { body: mark.svg(w / 2, (h - p.side) / 2, p.side), cap: Infinity, font: Infinity, rows: 0, head: 0, detail: Infinity, texts, short }
  }
  const code = mark.svg(p.x, p.top, p.side)
  const rows = tops.length + heads.length + dets.length
  if (!(p.area.W > 0)) return { body: code, cap: 0, font: 0, rows, head: 0, detail: 0, texts, short: true }
  // the text column, with no mark of its own: the code is the stamp's mark
  const out = stack({ ...form, qr: '' }, s, tops, heads, dets, p.area, floor)
  return { ...out, body: code + out.body, texts, short }
}

// whether a rect stamp is drawn with a frame: the card's toggle. no style has a frame of its own
export function rectFramed(form: Form) {
  return form.frame === 'single'
}

// the blocks laid into a stamp of this size in this style (an unknown id = the default), with the letter heights the
// layout set them at. RECT.lay is this, without the measures. date = laid around a dater's date window (layDate): no
// frame, and the floor of the dater's production profile. no size has a number of rows of its own: the readable test
// alone says what it holds, and `lines` (the rows the text area could ever hold readably, kit.ts mostRows) only stops
// the breaking of rows early
export function layRect(form: Form, blocks: Block[], size: StampSize, look: string, date = false): RectLay {
  const s = RECT_STYLES.find((x) => x.id === look) ?? RECT_STYLES[0]
  const f = date ? { ...form, frame: '' as const } : form
  const floor = minFont(f.kind, size, date)
  const rows = (cap: number) => (date ? dateRows(f, size, cap) : mostRows(frameOf(f, size).area.H, cap))
  const lines = rows(MIN_CAP)
  const lay = (texts: string[][]) => (date ? layDate : layOnce)(f, blocks, size, s, texts, floor)
  const fits = (laid: Laid) => laid.rows <= lines && readable(laid, floor)
  // a dater whose rows are too many for the height of its areas even at any width: breaking a row only adds one
  if (date && !readable(layDate(f, blocks, size, s, blocks.map((b) => [b.text]), floor, true), floor)) return lay(blocks.map((b) => [b.text]))
  const got = settle(f, blocks, size, floor, lay, fits, lines, rows(IDEAL_CAP))
  return s.grow && fits(got) ? grown(blocks, floor, lay, got) : got
}

// the rows as they hold: each block on one row; a head too long for one row on two; then a row of any class still too
// long broken into as many rows as it needs, never past `lines`. the rows are broken toward the IDEAL letter, not only
// the readable one (Yehuda, 2026-12-01): the first of these lays whose smallest letter is at its ideal height
// (kit.ts roomy) is taken, so a long row breaks in this size before the stamp goes up a size; when none gets there,
// the first readable one, as before. top = the rows the area could ever hold at the ideal letter (as `lines` at the
// readable one): a readable lay with that many rows already is not broken further, nor one the width does not hold
// back (RectLay.pinch) - there one more row only leaves every letter smaller
function settle(form: Form, blocks: Block[], size: StampSize, floor: number, lay: (texts: string[][]) => RectLay, fits: (l: Laid) => boolean, lines: number, top: number): RectLay {
  const ideal = (l: Laid) => fits(l) && roomy(l)
  const one = lay(blocks.map((b) => [b.text]))
  // breaking only ever adds rows: past the rows the area could ever hold (lines) already, nothing below can fit
  if (ideal(one) || one.rows > lines) return one
  let held = fits(one) ? one : null
  if (held && (one.rows >= top || !one.pinch)) return held
  // a head too long for one row goes on two, before anything gets smaller
  const head = blocks.find((b) => b.slot === 'head')
  if (head && splitLine(head.text)) {
    const two = lay(blocks.map((b) => (CLS[b.slot] === 'head' ? splitLine(b.text) || [b.text] : [b.text])))
    if (ideal(two)) return two
    if (fits(two)) held ??= two
  }
  // then a row of any class that is still too long breaks into as many rows as it needs: the same size with one
  // more row comes before the next size. a row is measured at its smallest readable letter, with narrow letters
  const wide = (b: Block, row: string) => {
    const cls = CLS[b.slot]
    const m = setLine(row, form.font, WEIGHT[cls], 1, cls === 'head' ? HEAD_TRACK : 0)
    return m.w * floorFont(m.cap, floor) * NARROW
  }
  const mark = markOf(form)
  const room = mark?.kind === 'qr' ? qrPlan(form, size, mark).area.W : frameOf(form, size).area.W
  // with a readable lay in hand the rows are broken for the ideal letter only, no further than it could ever stand
  const broke = held ? breakToFit(blocks, wide, room, lay, ideal, top) : breakToFit(blocks, wide, room, lay, fits, lines, { ok: ideal, lines: top })
  return broke && ideal(broke) ? broke : (held ?? broke ?? one)
}

// a style that grows its details: a detail row (slots id, contact, extra) is broken into one more row while that makes
// the smallest detail letter at least GROW taller, at most GROW_STEPS times, each step taking the row that gains the
// most. the stamp stays readable
function grown(blocks: Block[], floor: number, lay: (texts: string[][]) => RectLay, base: RectLay): RectLay {
  let best = base
  for (let step = 0; step < GROW_STEPS; step++) {
    let pick: RectLay | null = null
    for (let i = 0; i < blocks.length; i++) {
      if (CLS[blocks[i].slot] !== 'detail') continue
      const more = breakLine(blocks[i], best.texts[i].length + 1)
      if (!more) continue
      const l = lay(best.texts.map((t, j) => (j === i ? more : t)))
      if (!readable(l, floor)) continue
      if (l.detail >= best.detail * GROW && (!pick || l.detail > pick.detail)) pick = l
    }
    if (!pick) break
    best = pick
  }
  return best
}

export const RECT: Shape = {
  looks: STYLES.rect,
  lay(form, blocks, size, look) {
    const { body, cap, font, rows, short } = layRect(form, blocks, size, look)
    return short ? { body, cap, font, rows, short } : { body, cap, font, rows }
  },
}

// ---- the dater: the same column, cut in two around the date window ----

// the air between the ink and the date window: well past the 0.2 mm the preflight lets an element reach into it
// (validate.ts), so no rounding ever trips it
const WINDOW_GAP = 0.6 * U
// the unit of a dater's column found to 2^-24 of its bound: far under a hundredth of a mm, at a fraction of the work
const DATE_STEPS = 24

// a dater's date window, in mm: the shared core's one formula (validate.ts dateBandRect) - the whole width, centred
// vertically. until the real windows are measured every dater has this one
export function dateWindow(size: { w: number; h: number }) {
  return dateBandRect({ width: size.w, height: size.h } as Design)
}

// the two areas of a dater: over the window and under it, inside the margins of an unframed rect stamp
function dateAreas(form: Form, size: StampSize): [Area, Area] {
  const { area } = frameOf(form, size)
  const win = dateWindow(size)
  const top = area.cy - area.H / 2
  const bottom = area.cy + area.H / 2
  const y0 = win.y * U - WINDOW_GAP
  const y1 = (win.y + win.h) * U + WINDOW_GAP
  return [
    { cx: area.cx, cy: (top + y0) / 2, W: area.W, H: y0 - top },
    { cx: area.cx, cy: (y1 + bottom) / 2, W: area.W, H: bottom - y1 },
  ]
}

// more rows than this never fit a dater readably: a row takes at least a readable letter and a gap, so the rows are
// never broken past it (an upper bound - the readable test decides below it)
function dateRows(form: Form, size: StampSize, cap = MIN_CAP) {
  return dateAreas(form, size).reduce((n, a) => n + mostRows(a.H, cap), 0)
}

// rows from..to of a laid column, as a column of their own: the same sizes, the gaps between them, their own ink over
// the first and under the last
function part(list: Row[], col: Col, from: number, to: number): Col {
  const rows = list.slice(from, to)
  const size = col.size.slice(from, to)
  const sx = col.sx.slice(from, to)
  const gap = col.gap.slice(from, to - 1)
  const pre = rows[0].up * size[0]
  const post = rows[rows.length - 1].down * size[rows.length - 1]
  return {
    size,
    sx,
    gap,
    pre,
    post,
    h: pre + sum(rows.map((r, i) => r.cap * size[i])) + sum(gap) + post,
    w: Math.max(...rows.map((r, i) => r.w * size[i] * sx[i])),
    cap: Math.min(...rows.map((r, i) => (r.text ? r.cap * size[i] : Infinity))),
    font: Math.min(...rows.map((r, i) => (r.text ? size[i] : Infinity))),
    pinch: col.pinch,
  }
}

// a dater: the rows in the customer's order, the first `cut` of them over the date window and the rest under it, each
// part centred in its area; nothing is drawn in the window, and nothing has a frame. ONE column is set for all the
// rows (setCol: one size per class of line, the same width), as big as lets both parts fit their areas, eased as rect
// eases. the cut: among the cuts that keep the stamp readable, the one whose smallest letter can be biggest (weighed at
// the tight end), a tie going to the cut nearest the middle (then the one with more rows over the window). one row
// stands over the window. the mark stands on a row of its own: first, or last when it is asked at the bottom - never
// beside the rows, so it never reaches into the window. free = the width left out: what the height alone allows
function layDate(form: Form, blocks: Block[], size: StampSize, s: RectStyle, texts: string[][], floor: number, free = false): RectLay {
  const [A0, B] = dateAreas(form, size)
  const A = free ? { ...A0, W: Infinity } : A0
  const { tops, heads, dets } = rowsOf(form, blocks, texts)
  const mark = markOf(form)
  const own = mark ? markRow(mark) : null
  const last = !!own && form.iconPos === 'bottom'
  const lead = own && !last ? 1 : 0
  const list = [...tops, ...(own && lead ? [own] : []), ...heads, ...dets, ...(own && last ? [own] : [])]
  const rows = tops.length + heads.length + dets.length
  if (!list.length) return { body: '', cap: Infinity, font: Infinity, rows: 0, head: 0, detail: Infinity, texts }
  const body = heads.length && dets.length ? tops.length + lead + heads.length : 0
  const n = list.length
  // a line is never bigger than on a rect stamp of the same size: the areas only bound the column from below that
  const hi = frameOf(form, size).area.H * MAX_UNIT
  // the column cut after row `cut`, drawn k full (rect.ts tight), as big as both parts fit
  const colAt = (cut: number, k: number) => {
    const o: Opts = { body, k, s, mark }
    const both = (c: Col) => part(list, c, 0, cut).h <= A.H && (cut === n || part(list, c, cut, n).h <= B.H)
    return setCol(form, list, A.W, most(hi, (u) => both(setCol(form, list, A.W, u, o)), DATE_STEPS), o)
  }
  // the cuts are weighed at the tight end, where the smallest letter is as big as the cut lets it be
  const mid = (cut: number) => Math.abs(cut - n / 2)
  const better = (a: { cut: number; col: Col }, b: { cut: number; col: Col }) => {
    const ra = readable(a.col, floor)
    if (ra !== readable(b.col, floor)) return ra
    if (Math.abs(a.col.cap - b.col.cap) > 1e-6 * b.col.cap) return a.col.cap > b.col.cap
    return mid(a.cut) !== mid(b.cut) ? mid(a.cut) < mid(b.cut) : a.cut > b.cut
  }
  // only the cuts around the balance are weighed: the parts' heights at one unit say where the two areas fill alike, and
  // the smallest letter falls away from there on both sides (the width does not depend on the cut)
  const ref = setCol(form, list, A.W, hi, { body, k: 0, s, mark })
  const load = (cut: number) => Math.max(part(list, ref, 0, cut).h / A.H, cut === n ? 0 : part(list, ref, cut, n).h / B.H)
  const all = n === 1 ? [1] : Array.from({ length: n - 1 }, (_, i) => i + 1)
  const least = Math.min(...all.map(load))
  const near = all.filter((c) => [c - 1, c, c + 1].some((x) => all.includes(x) && load(x) <= least + 1e-9))
  let best: { cut: number; col: Col } | null = null
  for (const cut of near) {
    const t = { cut, col: colAt(cut, 0) }
    if (!best || better(t, best)) best = t
  }
  if (!best) throw new Error('date layout: no cut') // near always holds the balance itself
  const { cut } = best
  // then drawn as full as its style starts it while it stays readable; a cut not readable even at the tight end stays there
  const col = readable(best.col, floor) && s.start > 0 ? tight((k) => colAt(cut, k), floor, s.start, DATE_STEPS) : best.col
  const over = air(part(list, col, 0, cut), A.H, MAX_AIR)
  const under = cut < n ? air(part(list, col, cut, n), B.H, MAX_AIR) : null
  const caps = (c: Cls) => list.flatMap((r, i) => (r.cls === c ? [r.cap * col.size[i]] : []))
  return {
    body: drawCol(list.slice(0, cut), over, A.cx, A.cy) + (under ? drawCol(list.slice(cut), under, B.cx, B.cy) : ''),
    cap: col.cap,
    font: col.font,
    rows,
    head: Math.max(0, ...caps('head')),
    detail: Math.min(...caps('detail')),
    texts,
    pinch: col.pinch,
  }
}

// the layout of a dater's stamp (draw/index.ts lays a rect or a status form on a date surface with it). the styles are
// rect's: the same records of numbers, laid around the window
export const DATE: Shape = {
  looks: STYLES.rect,
  lay(form, blocks, size, look) {
    const { body, cap, font, rows } = layRect(form, blocks, size, look, true)
    return { body, cap, font, rows }
  },
}
