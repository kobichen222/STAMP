// NOT a 'use server' file on purpose - server-internal. text becomes glyph OUTLINES from the bundled fonts:
// a <text> element is drawn with whatever font the viewer's machine has, so its width is never known in advance
// and nothing can be fitted to a circle. outlines look identical everywhere and are what a stamp maker needs
import fs from 'fs'
import path from 'path'
import { parse, type Font, type PathCommand } from 'opentype.js'
import type { Family } from './kinds'
import { quotes } from './norm'

export type Weight = 'regular' | 'bold' | 'black'

const FILES = { sans: 'Heebo', serif: 'FrankRuhlLibre' }
const WEIGHTS = { regular: 'Regular', bold: 'Bold', black: 'Black' }
// the letters the two families have no glyph for: Rubik's Cyrillic subset (from @fontsource/rubik), one per weight
const FALLBACK = 'Rubik-Cyrillic'
const FAMILIES = Object.keys(FILES) as Family[]
const ALL_WEIGHTS = Object.keys(WEIGHTS) as Weight[]
const HEB = /[א-ת]/
// scripts of joined letters written right to left of their own (Arabic and its kin): no font here sets them right -
// a letter drawn alone, in the wrong order, is a wrong word. they never print, whatever font is added
const NEVER = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Mandaic}\p{Script=Samaritan}]/u

// everything in em. y grows DOWN, the baseline is y = 0
type Glyph = { cmds: PathCommand[]; adv: number; top: number; bot: number }
type Face = { font: Font; glyphs: Map<string, Glyph | null>; cap: number; num: number }

// x = the CENTER of the glyph, measured from the center of the line. sx = how narrow the letters are, 1 = as the font drew them
export type Line = { w: number; size: number; sx: number; cap: number; up: number; down: number; glyphs: { g: Glyph; x: number }[] }
// where the baseline point under a glyph's center lies, and the angle the glyph stands at
export type Place = (x: number) => { x: number; y: number; a: number }

const faces = new Map<string, Face>()

function load(file: string, main: boolean) {
  let f = faces.get(file)
  if (!f) {
    const buf = fs.readFileSync(path.join(process.cwd(), 'src', 'stamp-bot', 'fonts', file))
    f = { font: parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer), glyphs: new Map(), cap: 0, num: 0 }
    // the letter heights a line is measured by come from the line's own family
    if (main) {
      f.cap = glyph(f, 'ה')!.top
      f.num = glyph(f, '1')!.top
    }
    faces.set(file, f)
  }
  return f
}

function face(family: Family, weight: Weight) {
  return load(`${FILES[family]}-${WEIGHTS[weight]}.ttf`, true)
}

function fallback(weight: Weight) {
  return load(`${FALLBACK}-${WEIGHTS[weight]}.woff`, false)
}

// the glyph a line of this family and weight draws a character with: its own font, then the sans one, then the
// fallback. null = it does not print. setLine and unprintable both ask here, so they can never disagree
function find(family: Family, weight: Weight, ch: string) {
  if (NEVER.test(ch)) return null
  return glyph(face(family, weight), ch) || glyph(face('sans', weight), ch) || glyph(fallback(weight), ch)
}

function glyph(f: Face, ch: string) {
  let g = f.glyphs.get(ch)
  if (g !== undefined) return g

  const raw = f.font.charToGlyph(ch)
  if (raw.index === 0) g = null // the font has no such character
  else {
    const box = raw.getBoundingBox()
    const em = f.font.unitsPerEm
    g = { cmds: raw.getPath(0, 0, 1).commands, adv: (raw.advanceWidth ?? 0) / em, top: Math.max(0, box.y2 / em), bot: Math.max(0, -box.y1 / em) }
  }
  f.glyphs.set(ch, g)
  return g
}

// the quote marks read as norm.ts reads them (the form and the checks read them the same way), then " and ' after a
// hebrew letter become the hebrew marks: בע''מ, בע"מ and בע״מ are one outline
export function clean(text: string) {
  return quotes(text)
    .replace(/[֑-ׇ‎‏‪-‮]/g, '') // nikud and direction marks
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([א-ת])"(?=[א-ת])/g, '$1״') // עו"ד - a real gershayim, not an inch mark
    .replace(/([א-ת])'/g, '$1׳')
}

// the characters of a text that no bundled font prints (after clean()), each once, in order. [] = all of it prints.
// a character must print in every family and weight a line may be set in: a value with one of these is never put on a
// stamp (turn.ts), so a missing glyph can never come out as a hole
export function unprintable(text: string): string[] {
  const out: string[] = []
  for (const ch of clean(text)) {
    if (out.includes(ch)) continue
    let ok = printable.get(ch)
    if (ok === undefined) {
      ok = FAMILIES.every((f) => ALL_WEIGHTS.every((w) => !!find(f, w, ch)))
      printable.set(ch, ok)
    }
    if (!ok) out.push(ch)
  }
  return out
}
const printable = new Map<string, boolean>()

const MIRROR: Record<string, string> = { '(': ')', ')': '(', '[': ']', ']': '[', '<': '>', '>': '<' }
// a number or a phrase of letters that are not hebrew (latin, cyrillic, greek...) stays readable left to right, inner
// separators included: 02-6251234, 050 123 4567, Cohen & Co, Иван Петров
const LTR = String.raw`(?:[0-9]|(?![\p{Script=Hebrew}\p{Script=Arabic}])\p{L})`
const LTR_RUN = new RegExp(String.raw`${LTR}+(?:[ .,:/\-'@&+]+${LTR}+)*`, 'gu')

// logical order -> the order on paper, left to right
function visual(text: string) {
  if (!HEB.test(text)) return [...text]

  const out: string[] = []
  let last = 0
  const rtl = (s: string) => out.unshift(...[...s].reverse().map((ch) => MIRROR[ch] || ch))
  for (const m of text.matchAll(LTR_RUN)) {
    rtl(text.slice(last, m.index))
    out.unshift(...m[0])
    last = m.index + m[0].length
  }
  rtl(text.slice(last))
  return out
}

export function setLine(text: string, family: Family, weight: Weight, size: number, track = 0, sx = 1): Line {
  const f = face(family, weight)
  const glyphs: Line['glyphs'] = []
  let x = 0
  let top = 0
  let bot = 0

  text = clean(text)
  for (const ch of visual(text)) {
    const g = find(family, weight, ch)
    if (!g) {
      trace?.missing.push({ text, ch })
      continue
    }
    glyphs.push({ g, x: x + (g.adv * size * sx) / 2 })
    x += g.adv * size * sx + track
    top = Math.max(top, g.top)
    bot = Math.max(bot, g.bot)
  }

  const w = Math.max(0, x - track)
  for (const gl of glyphs) gl.x -= w / 2
  const cap = (HEB.test(text) ? f.cap : f.num) * size
  if (trace) trace.texts.set(seqKey(trace, glyphs), text)
  return { w, size, sx, cap, up: Math.max(0, top * size - cap), down: bot * size, glyphs }
}

// ---- an OPT-IN trace for the stamp workshop (workshop/inspect.ts) ----
// what every line that became a path was set at, and the characters no font had a glyph for (setLine skips them).
// it is off unless traced() runs, and it only RECORDS: a drawing is byte for byte the same with it on or off
export type TracedLine = { d: string; text: string; size: number; sx: number; cap: number; curved: boolean } // text = after clean()
export type MissingGlyph = { text: string; ch: string }
type Trace = { lines: TracedLine[]; missing: MissingGlyph[]; texts: Map<string, string>; ids: Map<Glyph, number> }
let trace: Trace | null = null

// a line by its glyphs in order: a line re-spaced on a ring (seal.ts spread) is a new object with the same glyphs
function seqKey(t: Trace, glyphs: Line['glyphs']) {
  return glyphs
    .map(({ g }) => {
      let id = t.ids.get(g)
      if (id === undefined) t.ids.set(g, (id = t.ids.size))
      return id
    })
    .join(',')
}

// runs fn with the trace on. nested calls each get their own record
export function traced<T>(fn: () => T): { out: T; lines: TracedLine[]; missing: MissingGlyph[] } {
  const prev = trace
  const t: Trace = { lines: [], missing: [], texts: new Map(), ids: new Map() }
  trace = t
  try {
    return { out: fn(), lines: t.lines, missing: t.missing }
  } finally {
    trace = prev
  }
}

function num(v: number) {
  return String(+v.toFixed(2))
}

// the whole line as ONE path. every glyph is rotated around its own center, so on a curve each letter stands upright on it
export function linePath(line: Line, place: Place) {
  let d = ''
  let curved = false
  for (const { g, x } of line.glyphs) {
    if (!g.cmds.length) continue
    const p = place(x)
    if (p.a) curved = true
    const cos = Math.cos(p.a) * line.size
    const sin = Math.sin(p.a) * line.size
    const half = g.adv / 2
    const pt = (gx: number, gy: number) => num(p.x + (gx - half) * line.sx * cos - gy * sin) + ' ' + num(p.y + (gx - half) * line.sx * sin + gy * cos)

    for (const c of g.cmds) {
      if (c.type === 'Z') d += 'Z'
      else if (c.type === 'Q') d += `Q${pt(c.x1, c.y1)} ${pt(c.x, c.y)}`
      else if (c.type === 'C') d += `C${pt(c.x1, c.y1)} ${pt(c.x2, c.y2)} ${pt(c.x, c.y)}`
      else d += c.type + pt(c.x, c.y)
    }
  }
  if (trace && d) trace.lines.push({ d, text: trace.texts.get(seqKey(trace, line.glyphs)) ?? '', size: line.size, sx: line.sx, cap: line.cap, curved })
  return d
}
