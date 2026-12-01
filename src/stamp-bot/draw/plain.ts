// the square stamp (a centered stack in a frame) and the status stamp (the word IS the stamp: big and black,
// what else the customer asked for small under it, the fields to fill in by hand at the bottom).
// the stack itself is the seal's (seal.ts), set into a rectangle instead of an ellipse. ONE structure each (styles.ts:
// one style each): the square in a single frame, the status stamp in a double one
import type { StampSize } from '../kinds'
import type { Block, Form } from '../form'
import { MIN_STROKE, QR_EDGE, U, bigEnough, ink, markOf, minFont, mostRows, n, readable, type Laid, type Mark, type Shape } from './kit'
import { BORDERS, ISIZE, MARGIN, bestSplit, fieldItem, iconItem, stack, textItem, type Item, type Sizes, type Text, type Tried } from './seal'
import { STYLES, type StyleInfo } from './styles'

type Frame = keyof typeof BORDERS

const SQUARE_SIZES: Sizes = {
  head: { rel: 1.5, weight: 'bold' },
  status: { rel: 1.5, weight: 'black' },
  role: { rel: 1.1, weight: 'bold' },
  org: { rel: 1.1, weight: 'bold' },
  sub: { rel: 1, weight: 'regular' },
  id: { rel: 1, weight: 'regular' },
  contact: { rel: 1, weight: 'regular' },
  extra: { rel: 1, weight: 'regular' },
  top: { rel: 0.85, weight: 'regular' }, // the small line over everything: the first row
}
// the word of a status stamp, and the head of one the customer wrote line by line, is the stamp
const STATUS_SIZES: Sizes = { ...SQUARE_SIZES, head: { rel: 2.2, weight: 'black' }, status: { rel: 2.2, weight: 'black' } }

const SIDE_ICON = 0.3 // an icon beside the text takes at most this much of the width
// pad = of the smaller side, cap = the biggest letter, of the height. air = how much the gaps may open.
// icon = the side of an icon on a row of its own, in font sizes of a detail line - beside the word of a status it stays smaller
const PART = { square: { pad: 0.05, cap: 0.22, air: 1.2, icon: 2.4 }, status: { pad: 0.09, cap: 0.62, air: 0.6, icon: 1.6 } }

function plain(looks: StyleInfo[], frame: Frame, sizes: Sizes, status: boolean): Shape {
  const part = status ? PART.status : PART.square
  return {
    looks,
    lay(form: Form, blocks: Block[], size: StampSize): Laid | null {
      const w = size.w * U
      const h = size.h * U
      let cx = w / 2
      const cy = h / 2
      // a small stamp gets a lighter frame, down to what rubber can still hold
      const bs = Math.min(1, Math.max(0.6, Math.min(w, h) / 300))
      const A = w / 2 - MARGIN * bs
      const B = h / 2 - MARGIN * bs
      const color = ink(form)

      let body = ''
      let edge = 0
      for (const [inset, sw] of BORDERS[frame]) {
        const i = inset * bs
        const s = Math.max(MIN_STROKE, sw * bs)
        body += `<rect x="${n(cx - A + i)}" y="${n(cy - B + i)}" width="${n((A - i) * 2)}" height="${n((B - i) * 2)}" rx="${n(Math.max(2, 14 * bs - i))}" fill="none" stroke="${color}" stroke-width="${n(s)}"/>`
        edge = i + s / 2
      }
      const pad = Math.max(8, Math.min(w, h) * part.pad)
      let W = (A - edge - pad) * 2
      const H = (B - edge - pad) * 2

      // the word first (a status stamp), then the lines in their order. the small lines over everything stay over it
      const texts: Text[] = blocks.map((b) => ({ text: b.text, slot: b.slot, parts: b.parts }))
      const word = texts.findIndex((t) => t.slot !== 'top')
      if (status && word >= 0 && texts[word].slot !== 'status' && texts[word].slot !== 'head') texts[word] = { ...texts[word], slot: 'status' }
      const mark = markOf(form)
      // a QR code: no frame (it would stand in the code's light margin), laid by its own rule
      if (mark?.kind === 'qr') return layQr(form, texts, size, mark, sizes, part, MARGIN * bs + pad)
      const pos = mark ? form.iconPos : null
      const hasText = texts.length + form.fields.length > 0

      // the mark beside the text: a box as high as the area and a part of its width. with no text beside it, it takes
      // a row of its own
      if (mark && (pos === 'right' || pos === 'left') && hasText) {
        const s = mark.fit(W * SIDE_ICON * ISIZE[form.iconSize], H)
        const mw = mark.w * s
        const gap = W * 0.04
        const x = pos === 'right' ? cx + W / 2 - mw / 2 : cx - W / 2 + mw / 2
        body += mark.svg(x, cy - mark.inkH(s) / 2, s)
        cx += ((pos === 'right' ? -1 : 1) * (mw + gap)) / 2
        W -= mw + gap
      }
      const row = !!mark && !((pos === 'right' || pos === 'left') && hasText)

      const room = (y: number) => (y >= H / 2 ? 0 : W)
      const lay = (list: Text[]): Tried => {
        const items: Item[] = []
        // the small lines over everything first, over an icon on a row of its own too
        for (const t of list) if (t.slot === 'top') items.push(textItem(form, t.text, t.slot, sizes))
        if (mark && row && pos !== 'bottom') items.push(iconItem(form, mark, part.icon))
        for (const t of list) if (t.slot !== 'top') items.push(textItem(form, t.text, t.slot, sizes))
        for (const f of form.fields) items.push(fieldItem(form, f, 1))
        if (mark && row && pos === 'bottom') items.push(iconItem(form, mark, part.icon))
        const st = stack(items, cx, cy, room, H * part.cap, part.air, H / 2)
        return { body: st.body, cap: st.cap, font: st.font, rows: list.length + form.fields.length }
      }
      const got = bestSplit(form, texts, sizes, minFont(form.kind, size), (cap) => mostRows(H, cap), W, lay)
      return { body: body + got.body, cap: got.cap, font: got.font, rows: got.rows }
    },
  }
}

// on a square stamp with text, the share of the height a QR code starts at before it gives room to the text
const QR_SHARE = 0.6

// a square (or status) stamp with a QR code and no frame. alone: the code in the middle, as big as the stamp lets it be.
// with text: the code on a row of its own over the text (under it when the customer asked for the bottom), centred, as
// big as leaves the text readable from QR_SHARE of the height down to its smallest side; the text past its light
// margin. a wide stamp (a status stamp on the rect QR stamp) has the code beside the text, as a rect stamp has it.
// inset = how far the text keeps from the stamp's edge
function layQr(form: Form, texts: Text[], size: StampSize, mark: Mark, sizes: Sizes, part: { cap: number; air: number }, inset: number): Laid {
  const w = size.w * U
  const h = size.h * U
  const e = QR_EDGE * U
  const most = mark.fit(w - 2 * e, h - 2 * e)
  if (!texts.length && !form.fields.length) {
    const body = mark.svg(w / 2, (h - most) / 2, most)
    return bigEnough(mark, most) ? { body, cap: Infinity, font: Infinity, rows: 0 } : { body, cap: Infinity, font: Infinity, rows: 0, short: true }
  }
  const floor = minFont(form.kind, size)
  const maxCap = (h - 2 * inset) * part.cap
  const rows = texts.length + form.fields.length
  // the code drawn, and the text set in the box x0..x1, y0..y1 beside it
  const withText = (code: string, x0: number, x1: number, y0: number, y1: number): Laid => {
    const W = x1 - x0
    const H = y1 - y0
    if (!(H > 0) || !(W > 0)) return { body: code, cap: 0, font: 0, rows }
    const room = (y: number) => (y >= H / 2 ? 0 : W)
    const lay = (list: Text[]): Tried => {
      const items: Item[] = []
      for (const t of list) if (t.slot === 'top') items.push(textItem(form, t.text, t.slot, sizes))
      for (const t of list) if (t.slot !== 'top') items.push(textItem(form, t.text, t.slot, sizes))
      for (const f of form.fields) items.push(fieldItem(form, f, 1))
      const st = stack(items, (x0 + x1) / 2, (y0 + y1) / 2, room, maxCap, part.air, H / 2)
      return { body: st.body, cap: st.cap, font: st.font, rows: list.length + form.fields.length }
    }
    const got = bestSplit(form, texts, sizes, floor, (cap) => mostRows(H, cap), W, lay)
    return { ...got, body: code + got.body }
  }
  if (w > h) {
    const left = form.iconPos === 'left'
    const q = mark.quiet(most)
    const x = left ? e : w - e - most
    const got = withText(mark.svg(x + most / 2, (h - most) / 2, most), left ? Math.max(inset, x + most + q) : inset, left ? w - inset : Math.min(w - inset, x - q), inset, h - inset)
    return bigEnough(mark, most) ? got : { ...got, short: true }
  }
  const bottom = form.iconPos === 'bottom'
  // the code at side s, and the text set in what is left under it (or over it)
  const at = (s: number): Laid => {
    const q = mark.quiet(s)
    const code = mark.svg(w / 2, bottom ? h - e - s : e, s)
    return withText(code, inset, w - inset, bottom ? inset : e + s + q, bottom ? h - e - s - q : h - inset)
  }
  if (!bigEnough(mark, most)) return { ...at(most), short: true }
  const fits = (l: Laid) => readable(l, floor)
  const least = mark.fit(mark.min, mark.min)
  const start = Math.max(mark.fit(most, (h - 2 * e) * QR_SHARE), least)
  const big = at(start)
  if (fits(big) || start <= least) return big
  // the biggest side between the smallest and the start at which the text holds (the code's own fit snaps each try)
  let lo = least
  let hi = start
  if (!fits(at(lo))) return big
  for (let i = 0; i < 12 && hi - lo > 1; i++) {
    const mid = mark.fit((lo + hi) / 2, (lo + hi) / 2)
    if (mid <= lo || mid >= hi) break
    if (fits(at(mid))) lo = mid
    else hi = mid
  }
  return at(lo)
}

export const SQUARE: Shape = plain(STYLES.square, 'single', SQUARE_SIZES, false)
export const STATUS: Shape = plain(STYLES.status, 'double', STATUS_SIZES, true)
