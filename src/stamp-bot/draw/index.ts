// the form to the finished stamp: ONE way in for every shape. it walks the sizes of the kind (the one the customer
// chose, or small to big until the text fits and stays readable) and the looks (the asked one, then the others of the
// kind before it gives up). the shapes only lay one look into one size. it reads only the form and the static
// catalogue (kinds.ts / bodies.ts), never a live setting: the same form is always the same stamp
import { KINDS, sizeName, type Kind, type StampSize } from '../kinds'
import { WRITTEN, badIds, cleanForm, structure, type Block, type Form, type Shown } from '../form'
import { minFont, readable, sheet, type Laid, type Shape } from './kit'
import { RECT } from './rect'
import { ROUND } from './seal'
import { SQUARE, STATUS } from './plain'

export const SHAPES: Record<Kind, Shape> = { rect: RECT, round: ROUND, square: SQUARE, status: STATUS }

export type Drawn = { svg: string; size: string; look: string; warn: string; ok: boolean }

// the text laid in this size holds: no more than `rows` rows, every letter readable on it (kit.ts readable)
export function fits(laid: Laid | null, kind: Kind, size: StampSize, rows = size.lines): laid is Laid {
  return !!laid && laid.rows <= rows && readable(laid, minFont(kind, size))
}

function title(blocks: Block[], form: Form) {
  return [...blocks.map((b) => b.text), ...form.fields].join(' | ')
}

type Pick = { laid: Laid; size: StampSize; ok: boolean }

// one look, the sizes walked. size 'auto': the first size where the text fits in the rows its product pages promise
// (easy), else the first where it fits at all (lines) - a text that fits a size only above what its product page
// promises comes out in the next size, and the smaller one is offered (fitSizes). a pinned size: only it, by lines.
// not ok = the last size tried. null = the look cannot hold this structure in any size
function inLook(form: Form, blocks: Block[], look: string): Pick | null {
  const sizes = KINDS[form.kind].sizes
  const chosen = sizes.find((s) => sizeName(s) === form.size)
  const laid = new Map<StampSize, Laid | null>()
  const lay = (s: StampSize) => {
    if (!laid.has(s)) laid.set(s, SHAPES[form.kind].lay(form, blocks, s, look))
    return laid.get(s)!
  }
  if (chosen) {
    const l = lay(chosen)
    return l && { laid: l, size: chosen, ok: fits(l, form.kind, chosen) }
  }
  for (const rule of ['easy', 'lines'] as const) {
    for (const size of sizes) {
      const l = lay(size)
      if (!l) return null
      if (fits(l, form.kind, size, size[rule])) return { laid: l, size, ok: true }
    }
  }
  const last = sizes[sizes.length - 1]
  return { laid: lay(last)!, size: last, ok: false }
}

function drawn(form: Form, blocks: Block[], look: string, p: Pick): Drawn {
  const chosen = form.size !== 'auto' && KINDS[form.kind].sizes.some((s) => sizeName(s) === form.size)
  const warn = p.ok ? '' : chosen ? 'הטקסט צפוף מדי למידה הזו. כדאי לבחור מידה גדולה יותר או לקצר' : 'יש יותר מדי טקסט לחותמת מהסוג הזה. כדאי לקצר או להוריד שורה'
  return { svg: sheet(form, p.size, title(blocks, form), p.laid.body), size: sizeName(p.size), look, warn, ok: p.ok }
}

// the looks of the form's kind in the order they are tried: the asked one (or the default), then the others
function looksOf(form: Form) {
  const shape = SHAPES[form.kind]
  const asked = shape.looks.some((l) => l.id === form.look) ? form.look : shape.looks[0].id
  return [asked, ...shape.looks.map((l) => l.id).filter((id) => id !== asked)]
}

export function drawForm(form: Form): Drawn {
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
  return { svg: sheet(form, size, title(blocks, form), ''), size: sizeName(size), look: looksOf(form)[0], warn: 'לא הצלחתי לסדר את הטקסט בחותמת מהסוג הזה', ok: false }
}

// every size of the form's kind the text fits in by the hard rule (rows <= lines, every letter readable), small to
// big: the sizes where the form pinned to that size draws ok, in the look drawForm gives it there (the asked look,
// or the next one that holds the text in that size). so picking one of them never draws a stamp that does not fit.
// the form's own size is not read. [] = none
export function fitSizes(form: Form): string[] {
  return KINDS[form.kind].sizes.map(sizeName).filter((size) => drawForm({ ...form, size }).ok)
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
