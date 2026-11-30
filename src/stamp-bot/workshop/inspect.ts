// NOT a 'use server' file on purpose - server-internal (the drawer reads its fonts from disk). one form -> everything
// the engine did with it, and every flag a person checking the quality of the imprint should see (types.ts Report).
// it only LOOKS: the form is drawn by the engine's own drawForm, the size walk is the shapes' own lay, the letter sizes
// come from the opt-in trace in glyphs.ts, the ink's edge from the production converter. synchronous, no model
import { profileForModel } from '@/designer/profiles'
import { pathPoints, type Pt } from '@/designer/geometry'
import { PT_TO_MM } from '@/designer/types'
import { overflow } from '@/designer/validate'
import { bodiesFor } from '../bodies'
import { blockOf, drawnBodies, rawForm } from '../card'
import { SHAPES, drawForm, shapeAt, surfacesOf } from '../draw'
import type { Layout } from '../families'
import { MIN_CAP, U, minFont, type Laid } from '../draw/kit'
import { LIMITS, WRITTEN, asks, badIds, cleanForm, getTemplate, str, structure, type Block, type Form, type TailPart } from '../form'
import { clean, traced, unprintable, type TracedLine } from '../glyphs'
import { KINDS, sizeName, type StampSize } from '../kinds'
import { convert } from '../production'
import type { Flag, FlagLevel, LineInfo, Report, SizeTry } from './types'

const r3 = (v: number) => +v.toFixed(3)
const f2 = (v: number) => v.toFixed(2)
const MIN_CAP_MM = MIN_CAP / U

const ORDER: Record<FlagLevel, number> = { error: 0, warn: 1, info: 2 }
// errors first, then warns, then infos. stable inside a level
export function sortFlags(flags: Flag[]): Flag[] {
  return flags.map((f, i) => ({ f, i })).sort((a, b) => ORDER[a.f.level] - ORDER[b.f.level] || a.i - b.i).map((x) => x.f)
}

// ---- the size walk ----

// one size laid in one look, and the engine's own tests on it (draw/index.ts fits): the hard one (rows <= lines,
// every letter readable) and the one size 'auto' adds (rows <= easy, what the product page promises)
function trySize(form: Form, blocks: Block[], size: StampSize, look: string, layout: Layout): { t: SizeTry; laid: Laid | null } {
  const laid = shapeAt(form.kind, layout).lay(form, blocks, size, look)
  const name = sizeName(size)
  const bodies = bodiesFor(form.kind, name).map((b) => b.short)
  const base = { size: name, w: size.w, h: size.h, maxRows: size.lines, easy: size.easy, bodies }
  if (!laid) return { t: { ...base, rows: 0, capMm: 0, fits: false, why: 'המראה הזה לא יכול להחזיק את מבנה הטקסט באף מידה.' }, laid }
  const capMm = Number.isFinite(laid.cap) ? r3(laid.cap / U) : 0 // Infinity = no text at all (an icon alone)
  const floor = minFont(form.kind, size, layout === 'date')
  const manyRows = laid.rows > size.lines
  const tiny = !(laid.cap >= MIN_CAP - 0.01)
  const thin = !(laid.font >= floor - 0.01)
  const over = !manyRows && laid.rows > size.easy
  const why = [
    manyRows ? `הטקסט תופס ${laid.rows} שורות, והמידה מחזיקה עד ${size.lines}.` : '',
    tiny ? `האות הקטנה יוצאת ${f2(capMm)} מ"מ, פחות מהמינימום ${MIN_CAP_MM} מ"מ.` : '',
    thin ? `הגופן הקטן יוצא ${f2(pt(laid.font))}pt, פחות מהמינימום ${f2(pt(floor))}pt למידה הזו.` : '',
    over ? `הטקסט תופס ${laid.rows} שורות ודף המוצר מבטיח עד ${size.easy}: המידה מותרת אם הלקוח בוחר בה, ובלי מידה קבועה הבוט עובר למידה הבאה.` : '',
  ]
    .filter(Boolean)
    .join(' ')
  return { t: { ...base, rows: laid.rows, capMm, fits: !manyRows && !tiny && !thin, why }, laid }
}

// a font size in svg units -> points
const pt = (size: number) => size / U / PT_TO_MM

// ---- the lines as they print ----

// the traced lines that are in the finished drawing, in the order they are drawn. the trace also holds every line the
// engine set while it tried other sizes and looks: a path that is not in the svg was not printed
function printed(svg: string, lines: TracedLine[]) {
  const seen = new Map<string, { l: TracedLine; at: number }>()
  for (const l of lines) {
    if (seen.has(l.d)) continue
    const at = svg.indexOf(`d="${l.d}"`)
    if (at >= 0) seen.set(l.d, { l, at })
  }
  return [...seen.values()].sort((a, b) => a.at - b.at).map((x) => x.l)
}

// every block -> the printed lines it became: one, the two halves of a line split in two, or the rows a long line was
// broken into (drawn one after another, joined by a space or, between parts, by a bar). null = not found
function matchLines(blocks: Block[], lines: TracedLine[]): (TracedLine[] | null)[] {
  const pool = [...lines]
  const take = (l: TracedLine) => pool.splice(pool.indexOf(l), 1)[0]
  const got: (TracedLine[] | null)[] = blocks.map(() => null)
  blocks.forEach((b, i) => {
    const l = pool.find((x) => x.text === clean(b.text))
    if (l) got[i] = [take(l)]
  })
  blocks.forEach((b, i) => {
    if (got[i]) return
    const c = clean(b.text)
    for (const a of pool) {
      const z = pool.find((x) => x !== a && (a.text + ' ' + x.text === c || x.text + ' ' + a.text === c))
      if (z) {
        got[i] = [take(a), take(z)]
        return
      }
    }
  })
  blocks.forEach((b, i) => {
    if (got[i]) return
    const c = clean(b.text)
    for (const sep of [' ', ' | ']) {
      for (let s = 0; s < pool.length; s++) {
        let text = pool[s].text
        let e = s
        while (text !== c && c.startsWith(text + sep) && e + 1 < pool.length) text += sep + pool[++e].text
        if (text === c && e > s) {
          got[i] = pool.slice(s, e + 1)
          got[i]!.forEach(take)
          return
        }
      }
    }
  })
  return got
}

function lineInfo(b: Block, got: TracedLine[] | null): LineInfo {
  const base = { text: b.text, slot: b.slot, ph: !!b.ph }
  if (!got) return { ...base, capMm: null, pt: null, narrow: null }
  return {
    ...base,
    capMm: r3(Math.min(...got.map((l) => l.cap)) / U),
    pt: +(Math.min(...got.map((l) => l.size)) / U / PT_TO_MM).toFixed(2),
    narrow: r3(Math.min(...got.map((l) => l.sx))),
  }
}

// ---- the ink's edge ----

// the smallest distance between the ink and the edge of the imprint, mm, through the production converter
// (production.ts convert, the same chain the laser files take) and the designer's own edge test (validate.ts overflow).
// the frame lines are left out, as the site's own safe-area check leaves out the border: a frame is drawn on the edge
// on purpose. what is measured is the text, the icons, the rules and the bars inside it. null = nothing to measure
function inkMargin(svg: string, shape: 'rect' | 'round', w: number, h: number): number | null {
  try {
    const inside = svg.replace(/<(?:rect|ellipse)\b[^>]*\bfill="none"[^>]*\/>/g, '')
    const pts: Pt[] = convert(inside, shape).items.flatMap((it) => (it.kind === 'path' ? pathPoints(it.path) : []))
    if (!pts.length) return null
    return r3(-overflow({ shape, width: w, height: h }, pts, 0))
  } catch {
    return null
  }
}

// ---- values the form cut ----

type Cut = { label: string; full: number; max: number }

// every string of the RAW input that cleanForm cuts to its length limit, among the values that print
function cutValues(raw: Record<string, unknown>, form: Form): Cut[] {
  const out: Cut[] = []
  const check = (label: string, v: unknown, max: number) => {
    const full = str(v, Infinity).length
    if (full > max) out.push({ label, full, max })
  }
  // the items of a list cleanForm keeps: the first `max` that are not empty (form.ts strs)
  const kept = (v: unknown, max: number) => (Array.isArray(v) ? v : []).filter((x) => str(x)).slice(0, max)
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

  const tpl = getTemplate(form.tmpl)
  const slots = obj(raw.slots)
  for (const s of tpl?.slots ?? []) if (!s.options) check(s.label, slots[s.key], s.type === 'number' ? 24 : LIMITS.text)

  const tail = obj(raw.tail)
  const takes = (p: TailPart) => !!tpl?.tail.includes(p)
  if (takes('address')) check('כתובת', tail.address, LIMITS.text)
  if (takes('email')) check('אימייל', tail.email, LIMITS.text)
  if (takes('web')) check('אתר', tail.web, LIMITS.text)
  if (takes('phones')) kept(tail.phones, LIMITS.phones).forEach((p) => check('טלפון', p, LIMITS.text))
  if (takes('extra')) kept(tail.extra, LIMITS.extra).forEach((x) => check('שורה נוספת', x, LIMITS.text))
  if (form.tmpl === WRITTEN || takes('fields')) kept(raw.fields, LIMITS.fields).forEach((x) => check('שדה למילוי', x, LIMITS.text))
  if (form.tmpl === WRITTEN) {
    const written = (Array.isArray(raw.written) ? raw.written : []).map((x) => (typeof x === 'string' ? x : obj(x).text)).filter((t) => str(t))
    written.slice(0, LIMITS.written).forEach((t, i) => check(`שורה ${i + 1}`, t, LIMITS.text))
  }
  return out
}

// ---- the report ----

export function inspect(input: unknown): Report {
  // a form as JSON (what the page sends back) or the object itself
  const raw: Record<string, unknown> = (typeof input === 'string' ? rawForm(input) : input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : null) ?? {}
  const form = cleanForm(raw)
  const blocks = structure(form)

  // the drawing, with the trace on: it only records, the drawing is the one drawForm always makes
  const { out: d, lines: setLines } = traced(() => drawForm(form))
  // a form that chose a product walks its surfaces of the layout it came out in; the size walk is shown as laid there
  const surfaces = surfacesOf(form)
  const drawnAs: Form = { ...form, kind: d.kind }
  const sizes = surfaces ? surfaces.filter((s) => s.kind === d.layout).map((s) => s.size) : KINDS[form.kind].sizes
  const size = sizes.find((s) => sizeName(s) === d.size) ?? sizes[0]
  const pinned = form.size !== 'auto'
  const shape = SHAPES[d.kind]
  const look = d.look
  const lookLabel = shape.looks.find((l) => l.id === look)?.label ?? ''
  const { why } = blockOf(form, d)

  const walk = sizes.map((s) => trySize(drawnAs, blocks, s, look, d.layout))
  const tries = walk.map((x) => x.t)
  const here = walk[sizes.indexOf(size)]
  const laid = here.laid
  const auto = pinned ? drawForm({ ...form, size: 'auto' }) : d
  const autoSize = auto.ok ? auto.size : ''

  const got = matchLines(blocks, printed(d.svg, setLines))
  const lines = blocks.map((b, i) => lineInfo(b, got[i]))
  const pts = lines.map((l) => l.pt).filter((p): p is number => p !== null)
  const minPt = pts.length ? Math.min(...pts) : null
  const minCapMm = laid && Number.isFinite(laid.cap) ? r3(laid.cap / U) : 0

  const prodShape = d.kind === 'round' ? 'round' : 'rect' // order.ts shapeOf
  const marginMm = inkMargin(d.svg, prodShape, size.w, size.h)
  const profile = profileForModel({ shape: prodShape, width: size.w, height: size.h, ...(d.layout === 'date' ? { dateBand: true } : {}) }) // as production-engine.ts picks it

  const flags: Flag[] = []
  const flag = (code: Flag['code'], level: FlagLevel, text: string) => flags.push({ code, level, text })

  // errors
  if (!d.ok) {
    const reason = here.t.why || d.warn
    if (pinned) flag('dense', 'error', `במידה ${d.size} שנבחרה הטקסט לא נכנס בצורה קריאה. ${reason}`)
    else flag('no-fit', 'error', `אף מידה של החותמת הזו לא מחזיקה את הטקסט. במידה הגדולה ${d.size}: ${reason}`)
  }
  for (const g of glyphFlags(blocks, form.fields)) flag('glyph', 'error', g)
  for (const c of cutValues(raw, form)) flag('cut', 'error', `"${c.label}" נחתך: ${c.full} תווים, נשארו ${c.max} (נחתכו ${c.full - c.max}).`)
  for (const b of blocks.filter((x) => x.ph)) flag('placeholder', 'error', `חסר פרט: במקומו מודפס "${b.text}".`)
  const asked = asks(form)
  if (asked.length) flag('placeholder', 'error', `הבוט עדיין שואל על: ${asked.join(', ')}.`)
  const bad = badIds(form)
  if (bad.length) flag('bad-number', 'error', `ספרת הביקורת לא תקינה ולא אושרה: ${bad.join(', ')}.`)
  if (!drawnBodies(form, d).length) flag('no-product', 'error', `אין מוצר גלוי במידה ${d.size}, ולכן אי אפשר להזמין אותה.`)

  // warns: the rules the site itself states
  for (const l of lines) {
    if (l.pt !== null && l.pt < profile.minFontPt - 0.05) {
      flag('small-letter', 'warn', `השורה "${l.text}" יוצאת ${l.pt.toFixed(1)}pt, מתחת למינימום ${profile.minFontPt}pt לחותמת במידה ${d.size}.`)
    }
  }
  if (marginMm !== null && marginMm < profile.safeMargin - 0.05) {
    flag('margin', 'warn', `הדיו מגיע ${f2(marginMm)} מ"מ מהקצה, פחות מ-${profile.safeMargin} מ"מ שוליים שהמידה הזו דורשת.`)
  }
  // the product page's promise is the size's easy: 'auto' never comes out above it, so this is a size the customer
  // chose, which the drawer allows up to its lines
  if (laid && laid.rows > size.easy) {
    flag('rows-over-catalog', 'warn', `החותמת תופסת ${laid.rows} שורות, ודף המוצר במידה ${d.size} מבטיח עד ${size.easy} (מותר עד ${size.lines} כשהלקוח בוחר במידה הזו).`)
  }

  return {
    form: JSON.stringify(form),
    svg: d.svg,
    kind: form.kind,
    size: d.size,
    w: size.w,
    h: size.h,
    look,
    lookLabel,
    pinned,
    autoSize,
    ok: d.ok,
    orderable: !why,
    why,
    tries,
    lines,
    minCapMm,
    minPt,
    marginMm,
    flags: sortFlags(flags),
  }
}

// the characters no bundled font prints (glyphs.ts unprintable, the same test the turn keeps them off the stamp by),
// by the printed line they are in
function glyphFlags(blocks: Block[], fields: string[]): string[] {
  const out: string[] = []
  const texts = [...blocks.map((b) => b.text), ...fields.map((f) => f.replace(/:$/, '') + ':')]
  for (const t of texts) {
    const here = unprintable(t)
    if (!here.length) continue
    out.push(`בשורה "${t}" אין בגופן צורה ל-${here.map((ch) => `"${ch}"`).join(', ')}, ולכן ${here.length > 1 ? 'הם לא יודפסו' : 'הוא לא יודפס'}.`)
  }
  return out
}
