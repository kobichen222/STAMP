// the form to the finished stamp: ONE way in for every shape. it walks the sizes of the kind (the one the customer
// chose, or small to big until the text fits and stays readable) and the styles (the asked one, then the others of the
// kind before it gives up; form.look holds a style id, styles.ts). the shapes only lay one style into one size. a form
// with no product chosen (on and family both '') reads only the form and the static catalogue (kinds.ts / bodies.ts),
// never a live setting: the same form is always the same stamp. a form that chose a product walks that product's surface, or its family's (families.ts)
import { KINDS, sizeName, type Kind, type StampSize } from '../kinds'
import { WRITTEN, badIds, cleanForm, structure, type Block, type Form, type Shown } from '../form'
import { QR_FAMILY, familyByKey, familySurfaces, kindOn, layoutOfKind, layoutTakes, productSurface, surfaceName, type Layout, type Surface } from '../families'
import { QR_LONG, minFont, qrCodeOf, readable, roomy, sheet, type Laid, type Shape } from './kit'
import { ART_LOST, lostArt } from '../art'
import { DATE, RECT } from './rect'
import { ROUND } from './seal'
import { SQUARE, STATUS } from './plain'

export const SHAPES: Record<Kind, Shape> = { rect: RECT, round: ROUND, square: SQUARE, status: STATUS }

// the shape a form of this kind is laid with on a surface of this layout: its kind's own, or the dater's layout (a rect
// or a status form around the date window: rect.ts DATE)
export function shapeAt(kind: Kind, layout: Layout): Shape {
  return layout === 'date' ? DATE : SHAPES[kind]
}

// kind = the kind it was drawn as: the form's own, or the kind laid on the chosen product's (or family's) surface.
// layout = the layout it was laid in: its kind's own, or the surface's ('date' = around a dater's window). what the
// drawing may be ordered on is decided by it (order.ts orderableOn)
export type Drawn = { svg: string; size: string; look: string; warn: string; ok: boolean; kind: Kind; layout: Layout }

// the text laid in this size holds: every letter readable on it (kit.ts readable) - the ONE rule of what a size
// holds; no size has a number of rows of its own. band = laid around a dater's window: the floor of the dater's
// production profile
export function fits(laid: Laid | null, kind: Kind, size: StampSize, band = false): laid is Laid {
  return !!laid && readable(laid, minFont(kind, size, band))
}

// the lay the automatic walk takes among those that hold the text, small to big: the first whose smallest letter is at
// its ideal height (kit.ts IDEAL_CAP), else the one with the biggest letters (of equals the smallest size) - a text no
// size sets at the ideal comes out as near it as it gets. the smaller sizes it holds in are offered beside it
// (fitSizes). -1 = none holds it
function pick(list: (Laid | null)[], holds: (l: Laid | null, i: number) => boolean): number {
  let best = -1
  for (let i = 0; i < list.length; i++) {
    const l = list[i]
    if (!l || !holds(l, i)) continue
    if (roomy(l)) return i
    if (best < 0 || l.cap > list[best]!.cap + 0.01) best = i
  }
  return best
}

function title(blocks: Block[], form: Form) {
  return [...blocks.map((b) => b.text), ...form.fields].join(' | ')
}

type Pick = { laid: Laid; size: StampSize; ok: boolean }

// one style laid into one size. a shape reads the form (never its size, product, family or look), the blocks made from
// it, the size and the style: inside withLays the result is kept by those, so the many walks one card makes (the stamp,
// its sizes, the types and the styles of its rows) lay each of them once. outside it nothing is kept: a drawing is made
// as always
let lays: Map<string, Laid | null> | null = null

function layOne(form: Form, blocks: Block[], size: StampSize, look: string, layout: Layout = layoutOfKind(form.kind)): Laid | null {
  const shape = shapeAt(form.kind, layout)
  if (!lays) return shape.lay(form, blocks, size, look)
  const key = JSON.stringify([{ ...form, size: '', look: '', on: '', family: '' }, size.w, size.h, look, layout])
  if (!lays.has(key)) lays.set(key, shape.lay(form, blocks, size, look))
  return lays.get(key)!
}

// fn run with the lays kept (see layOne). synchronous; a call inside another shares its store
export function withLays<T>(fn: () => T): T {
  if (lays) return fn()
  lays = new Map()
  try {
    return fn()
  } finally {
    lays = null
  }
}

// one look, the sizes walked. size 'auto': the size `pick` takes - the first where the letters are at their ideal
// height, and the smaller ones the text holds in are offered (fitSizes). a pinned size: only it.
// not ok = the last size tried. null = the look cannot hold this structure in any size
function inLook(form: Form, blocks: Block[], look: string): Pick | null {
  const sizes = KINDS[form.kind].sizes
  const chosen = sizes.find((s) => sizeName(s) === form.size)
  if (chosen) {
    const l = layOne(form, blocks, chosen, look)
    return l && { laid: l, size: chosen, ok: fits(l, form.kind, chosen) }
  }
  const laid = sizes.map((s) => layOne(form, blocks, s, look))
  if (laid.some((l) => !l)) return null
  const i = pick(laid, (l, j) => fits(l, form.kind, sizes[j]))
  const at = i < 0 ? sizes.length - 1 : i
  return { laid: laid[at]!, size: sizes[at], ok: i >= 0 }
}

function drawn(form: Form, blocks: Block[], look: string, p: Pick): Drawn {
  const chosen = form.size !== 'auto' && KINDS[form.kind].sizes.some((s) => sizeName(s) === form.size)
  const warn = p.ok ? '' : chosen ? 'הטקסט צפוף מדי למידה הזו. כדאי לבחור מידה גדולה יותר או לקצר' : 'יש יותר מדי טקסט לחותמת מהסוג הזה. כדאי לקצר או להוריד שורה'
  return { svg: sheet(form, p.size, title(blocks, form), p.laid.body), size: sizeName(p.size), look, warn, ok: p.ok, kind: form.kind, layout: layoutOfKind(form.kind) }
}

// the looks of the form's kind in the order they are tried: the asked one (or the default), then the others
function looksOf(form: Form) {
  const shape = SHAPES[form.kind]
  const asked = shape.looks.some((l) => l.id === form.look) ? form.look : shape.looks[0].id
  return [asked, ...shape.looks.map((l) => l.id).filter((id) => id !== asked)]
}

// a form whose attached drawing is not loaded (art.ts) is drawn without it, and is never ok: a stamp never goes out
// silently without its logo. nor without its QR code: a text too long for any code (qr.ts) draws none. every drawing
// that may be ordered passes through here
function held(form: Form, d: Drawn): Drawn {
  if (lostArt(form)) return { ...d, ok: false, warn: ART_LOST }
  return form.qr && !qrCodeOf(form.qr) ? { ...d, ok: false, warn: QR_LONG } : d
}

export function drawForm(form: Form): Drawn {
  return held(form, drawAny(form))
}

function drawAny(form: Form): Drawn {
  const surfaces = surfacesOf(form)
  if (surfaces) return drawOn(form, surfaces)
  const blocks = structure(form)
  // when the asked look holds the text in no size, the other looks of the kind are tried before a stamp that does not
  // fit is returned; then it is the asked look's (or, when it cannot hold this structure at all, the next one's)
  let first: Drawn | null = null
  for (const look of looksOf(form)) {
    const p = inLook(form, blocks, look)
    if (!p) continue
    const d = drawn(form, blocks, look, p)
    if (d.ok) return d
    first ??= d
  }
  if (first) return first
  const size = KINDS[form.kind].sizes[0]
  return { svg: sheet(form, size, title(blocks, form), ''), size: sizeName(size), look: looksOf(form)[0], warn: 'לא הצלחתי לסדר את הטקסט בחותמת מהסוג הזה', ok: false, kind: form.kind, layout: layoutOfKind(form.kind) }
}

// ---- a chosen product ----

// the surfaces a form that chose a product is drawn in, small to big: the product's own (on), or its family's - all of
// them, or the one the size is pinned to. null = no product chosen: the kind's own sizes (today's path)
export function surfacesOf(form: Form): Surface[] | null {
  if (form.on) {
    const s = productSurface(form.on)
    return s ? [s] : null
  }
  const fam = form.family ? familyByKey(form.family) : null
  if (!fam) return null
  const all = familySurfaces(fam, form.kind)
  if (!all.length) return null
  const pinned = all.filter((s) => surfaceName(s) === form.size && layoutTakes(s.kind, form.kind))
  return pinned.length ? pinned : all
}

// the form as it is laid on one surface: of the kind laid there (a status stamp stays status on a rect one or a dater,
// any other form is rect on a dater), its icon place kept when that kind takes it, its frame toggle when the surface
// is a plain rect one (a dater has no frame)
function formAt(form: Form, s: Surface): Form {
  const kind = kindOn(s.kind, form.kind)
  const def = KINDS[kind]
  return { ...form, kind, iconPos: def.iconPos.includes(form.iconPos) ? form.iconPos : def.iconPos[0], frame: kind === 'rect' && s.kind === 'rect' ? form.frame : '' }
}

// the surfaces walked as the automatic walk walks a kind's sizes: the one `pick` takes, small to big. the looks: every
// surface in its asked look (or its kind's default) first, then every surface in its kind's next look, and so on.
// not ok = the asked look on the last surface that could hold it. passes = how many looks deep to go (1 = the asked)
function drawOn(form: Form, surfaces: Surface[], passes = Infinity): Drawn {
  const blocks = structure(form)
  const at = surfaces.map((s) => ({ s, f: formAt(form, s) }))
  const looks = at.map((a) => looksOf(a.f))
  const memo = new Map<string, Laid | null>()
  const lay = (j: number, look: string) => {
    const key = `${j}:${look}`
    if (!memo.has(key)) memo.set(key, layOne(at[j].f, blocks, at[j].s.size, look, at[j].s.kind))
    return memo.get(key)!
  }
  const out = (j: number, look: string, laid: Laid, ok: boolean): Drawn => {
    const { s, f } = at[j]
    const warn = ok ? '' : surfaces.length === 1 ? 'הטקסט צפוף מדי למידה הזו. כדאי לבחור סוג אחר או לקצר' : 'יש יותר מדי טקסט לחותמת מהסוג הזה. כדאי לקצר או להוריד שורה'
    return { svg: sheet(f, s.size, title(blocks, form), laid.body), size: sizeName(s.size), look, warn, ok, kind: f.kind, layout: s.kind }
  }
  let first: Drawn | null = null
  const depth = Math.min(passes, Math.max(...looks.map((l) => l.length)))
  for (let i = 0; i < depth; i++) {
    const laid = at.map((_, j) => (looks[j][i] === undefined ? null : lay(j, looks[j][i])))
    const got = pick(laid, (l, j) => fits(l, at[j].f.kind, at[j].s.size, at[j].s.kind === 'date'))
    if (got >= 0) return out(got, looks[got][i], laid[got]!, true)
    if (first) continue
    for (let j = at.length - 1; j >= 0; j--) {
      const look = looks[j][i]
      const l = look === undefined ? null : lay(j, look)
      if (l) {
        first = out(j, look, l, false)
        break
      }
    }
  }
  if (first) return first
  const { s, f } = at[0]
  return { svg: sheet(f, s.size, title(blocks, form), ''), size: sizeName(s.size), look: looks[0][0], warn: 'לא הצלחתי לסדר את הטקסט בחותמת מהסוג הזה', ok: false, kind: f.kind, layout: s.kind }
}

// the surfaces of a form that chose a product the text is readable in, small to big: those where the form pinned to
// the surface draws ok. [] = none; null = no product chosen
export function fitSurfaces(form: Form): Surface[] | null {
  const all = surfacesOf({ ...form, size: 'auto' })
  return all && all.filter((s) => held(form, drawOn(form, [s])).ok)
}

// every size of the form's kind the text fits in (every letter readable), small to
// big: the sizes where the form pinned to that size draws ok, in the look drawForm gives it there (the asked look,
// or the next one that holds the text in that size). so picking one of them never draws a stamp that does not fit.
// the form's own size is not read. [] = none. a form that chose a product: the names of its surfaces that fit
export function fitSizes(form: Form): string[] {
  const chosen = fitSurfaces(form)
  if (chosen) return [...new Set(chosen.map(surfaceName))]
  return KINDS[form.kind].sizes.map(sizeName).filter((size) => drawForm({ ...form, size }).ok)
}

// the same text drawn in its asked look (or its kind's default) only, never another look: the quick test of whether it
// draws ok at all. null = the asked look draws it nowhere. when it draws ok, drawForm draws the very same stamp
export function firstLook(form: Form): Drawn | null {
  const surfaces = surfacesOf(form)
  if (surfaces) return held(form, drawOn(form, surfaces, 1))
  const blocks = structure(form)
  const look = looksOf(form)[0]
  const p = inLook(form, blocks, look)
  return p && held(form, drawn(form, blocks, look, p))
}

// what the screen gets: the stamp, every look of its kind drawn with the same text, and the numbers to ask about
export function showForm(raw: unknown): Shown {
  const form = cleanForm(raw)
  const d = drawForm(form)
  const blocks = structure(form)
  const looks = SHAPES[form.kind].looks.map((l) => {
    const p = inLook(form, blocks, l.id)
    return { id: l.id, label: l.label, svg: p ? drawn(form, blocks, l.id, p).svg : '' }
  })
  return { svg: d.svg, size: d.size, look: d.look, warn: d.warn, route: form.tmpl === WRITTEN ? 'written' : 'catalog', form: JSON.stringify(form), looks, bad: badIds(form) }
}

// ---- the QR stamps ----

// the surfaces of the QR stamps that hold the code of this text with nothing beside it, small to big: those where it
// stands at its smallest module at least. [] = none (too long for every QR stamp, or no QR stamp is sold now)
export function qrSurfaces(qr: string): Surface[] {
  const fam = familyByKey(QR_FAMILY)
  if (!fam || !qrCodeOf(qr)) return []
  return fam.surfaces.filter((s) => drawOn(cleanForm({ tmpl: WRITTEN, qr, kind: kindOn(s.kind, 'rect') }), [s]).ok)
}

// the kind a form of a family comes out in when every surface of the family is walked, whatever its own kind: the
// kind laid on the first surface that holds it (turn.ts gives a stamp that has just got its QR code the smallest QR
// stamp it fits, of any layout). null = no family, a status stamp, or no surface holds it
export function walkedKind(form: Form): Kind | null {
  const fam = !form.on && form.family ? familyByKey(form.family) : null
  if (!fam || form.kind === 'status') return null
  const d = held(form, drawOn({ ...form, size: 'auto' }, fam.surfaces))
  return d.ok ? d.kind : null
}
