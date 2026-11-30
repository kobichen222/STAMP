// NOT a 'use server' file on purpose: a form -> the Stamp a card on the home page shows. shared by api.ts, order.ts
// and the evals. the bodies are read from the catalog as it is now - the caller applies the admin settings first
import crypto from 'node:crypto'
import type { Body, Remedy, Stamp, StampMark, StampStyle, StampType } from './card-types'
import { ART_LOST, isArtKey, lostArt } from './art'
import { bodiesFor } from './bodies'
import { SHAPES, drawForm, firstLook, fitSizes, fitSurfaces, qrSurfaces, surfacesOf, withLays, type Drawn } from './draw'
import { QR_ASK, QR_LONG, QR_LONG_HERE, U, qrPlace } from './draw/kit'
import { dateWindow, rectFramed } from './draw/rect'
import { LAYOUTS, QR_FAMILY, cardName, drawableProduct, familyBodies, familyByKey, familyLayouts, families, familyOf, familySurfaces, kindOn, layoutOfKind, markOf as productMark, onBodies, productSurface, sameSurface, surfaceName, type KindLayout, type Layout, type ProductFamily, type Surface } from './families'
import { asks, badIds, cleanForm, getTemplate, LIMITS, lockedLook, oddIds, slotValue, structure, WRITTEN, type Block, type Form } from './form'
import { ICON_POS_LABELS, INK_NAMES, KINDS, sizeName, type IconPos, type Ink, type Kind } from './kinds'

export const MAX_FORM = 8000 // as turn.ts reads a form from the browser

// the short hash of a drawing: what the customer saw travels as this (Stamp.hash, LineAsk.hash, design.bot.hash), and
// the order is refused when the server's drawing of the same form is no longer it
export function drawingHash(svg: string): string {
  return crypto.createHash('sha256').update(svg).digest('hex').slice(0, 16)
}

// "continue to order" of a card whose drawing changed since it was shown (the engine changed under it): the card shows
// the new drawing with this sentence
export const STAMP_CHANGED = 'החותמת עודכנה: בדקו אותה שוב לפני ההזמנה.'

// a form as JSON from the browser or a stored line (untrusted) -> the raw object, before cleanForm. null = unreadable
export function rawForm(json: unknown): Record<string, unknown> | null {
  if (typeof json !== 'string' || !json || json.length > MAX_FORM) return null
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return null
  }
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
}

export function isInk(v: unknown): v is Ink {
  return INK_NAMES.includes(v as Ink)
}

// why this drawing must not be ordered yet: one short sentence for the customer, '' = it may be ordered
export function whyNot(form: Form, d: Drawn): string {
  return blockOf(form, d).why
}

// why this drawing must not be ordered yet, and what the card offers to fix it. why '' = it may be ordered.
// the first that holds wins - a stamp with nothing on it, a detail still missing (a placeholder printed in its place,
// or a choice the bot still asks for), a number to confirm, then a text the drawer could not set readably
export function blockOf(form: Form, d: Drawn): { why: string; remedy?: Remedy } {
  // an attached drawing that is not on the server (art.ts): drawn without it, never ordered so
  if (lostArt(form)) return { why: ART_LOST, remedy: { kind: 'art' } }
  // a QR stamp with no link yet (a QR product chosen in advance, the QR family named): it is what the stamp is for
  if (!form.qr && qrStamp(form)) return { why: QR_ASK, remedy: { kind: 'other' } }
  const blocks = structure(form)
  // a mark alone is a stamp (a signature, a finished stamp file, a QR code)
  if (!blocks.length && !form.fields.length && !form.icon && !form.art && !form.qr) return { why: 'כתבו מה יופיע על החותמת.', remedy: { kind: 'other' } }

  // a needed slot left empty prints its label as a placeholder (form.ts fillLine): those labels, and the `ask` ones
  const missing = (blocks.some((b) => b.ph) ? needLabels(form, blocks) : []).concat(asks(form))
  if (missing.length) {
    const items = [...new Set(missing)].join(', ')
    return { why: `השלימו את הפרטים החסרים: ${items}`.replace(/\.?$/, '.'), remedy: { kind: 'missing', items } } // a label may end in a dot (ע.פ.)
  }

  // a number whose check digit fails, and a checked number whose digit count is not 9: both are confirmed the same way
  const bad = badIds(form)
  const odd = oddIds(form).filter((n) => !bad.includes(n))
  if (bad.length || odd.length) {
    const why = [bad.length ? badText(bad) : '', odd.length ? oddText(odd) : ''].filter(Boolean).join(' ')
    return { why, remedy: { kind: 'confirm', numbers: [...bad, ...odd] } }
  }

  // ok = false: the text is set under the readable size or in more rows than the size holds, or no look could hold it
  // at all (the drawer's empty fallback)
  if (!d.ok && form.qr) {
    // the QR code itself: too long for every QR stamp, or - on a product or a size the customer chose - for this one
    const holds = qrSurfaces(form.qr)
    if (!holds.length) return { why: QR_LONG, remedy: { kind: 'other' } }
    const here = drawnSurface(form, d)
    if ((form.on || form.size !== 'auto') && here && !holds.some((s) => sameSurface(s, here))) return { why: QR_LONG_HERE, remedy: { kind: 'dense', bigger: !!biggerSize(form, d) } }
  }
  if (!d.ok) {
    // a product chosen in advance has one size: no bigger one to offer, the type row is the way out
    if (form.on) return { why: 'הטקסט צפוף מדי למוצר הזה: קצרו אותו או בחרו סוג אחר.', remedy: { kind: 'dense', bigger: false } }
    if (form.size === 'auto') return { why: 'יש יותר מדי טקסט לחותמת הזו: קצרו אותו או הורידו שורה.', remedy: { kind: 'other' } }
    return { why: 'הטקסט צפוף מדי למידה הזו: בחרו מידה גדולה יותר או קצרו אותו.', remedy: { kind: 'dense', bigger: !!biggerSize(form, d) } }
  }
  return { why: '' }
}

function badText(bad: string[]) {
  return bad.length > 1 ? `אשרו או תקנו את המספרים ${bad.join(', ')}.` : `אשרו או תקנו את המספר ${bad[0]}.`
}

// the number has N digits, not 9
function oddText(odd: string[]) {
  if (odd.length > 1) return `למספרים ${odd.join(', ')} אין 9 ספרות: אשרו או תקנו אותם.`
  return `למספר ${odd[0]} יש ${odd[0].replace(/\D/g, '').length} ספרות ולא 9: אשרו או תקנו אותו.`
}

// the next size up of the stamp's kind that has a product to order it on now, '' = none (the biggest size, every
// larger one without a visible product, a template that fixes the size, or a form not pinned to a size)
export function biggerSize(form: Form, d: Drawn): string {
  // not drawn in the size it is pinned to = no look of the kind could hold it at all: a larger size draws no better
  if (lockedLook(form).includes('size') || d.size !== form.size || form.on) return ''
  if (form.family) {
    // the next surface of the family of the same layout: its products are drawable, so it always has one
    const all = surfacesOf({ ...form, size: 'auto' }) ?? []
    const i = all.findIndex((s) => surfaceName(s) === d.size && s.kind === d.layout)
    const next = i < 0 ? undefined : all.slice(i + 1).find((s) => s.kind === all[i].kind)
    return next ? surfaceName(next) : ''
  }
  const sizes = KINDS[form.kind].sizes.map(sizeName)
  const at = sizes.indexOf(d.size)
  if (at < 0) return ''
  return sizes.slice(at + 1).find((s) => bodiesFor(form.kind, s).length > 0) ?? ''
}

// the labels printed as placeholders: a `need` slot with no value prints its label (form.ts fillLine)
function needLabels(form: Form, blocks: Block[]) {
  const ph = blocks.filter((b) => b.ph).map((b) => b.text)
  const labels = (getTemplate(form.tmpl)?.slots ?? []).filter((s) => s.need && !slotValue(form, s)).map((s) => s.label)
  const shown = labels.filter((l) => ph.some((t) => t.includes(l)))
  return shown.length ? shown : labels
}

function sizeFree(form: Form) {
  return !lockedLook(form).includes('size')
}

// the drawing a card shows for a clean form - the ONE place that decides it, so the card, "continue to order" (order.ts
// botLine) and a cart line opened back (unpinned) can never disagree. drawForm, except that a form left to the automatic
// size, drawn in a size with no visible product, is drawn in the next size the text fits that has one. nothing is
// pinned in the form itself: the card keeps 'auto', so a correction can still grow or shrink it
// d = the form's drawForm, when the caller has it already
export function cardDraw(form: Form, d: Drawn = drawForm(form)): Drawn {
  // a chosen product's surface, or a family's, always has a product: it is drawn from the drawable ones
  if (chosen(form) || form.size !== 'auto' || !sizeFree(form) || bodiesFor(form.kind, d.size).length) return d
  const order = KINDS[form.kind].sizes.map(sizeName)
  const at = order.indexOf(d.size)
  const next = fitSizes(form).find((s) => order.indexOf(s) > at && bodiesFor(form.kind, s).length > 0)
  if (!next) return d
  const n = drawForm(cleanForm({ ...form, size: next }))
  return n.ok ? n : d
}

// the size the card draws this text in when the customer did not choose one
function autoSize(form: Form): string {
  return form.size === 'auto' ? cardDraw(form).size : cardDraw(cleanForm({ ...form, size: 'auto' })).size
}

// the products the customer may order THIS text on (Stamp.bodies): those of the size it is drawn in, of the size 'auto'
// gives, and of the size just under that the text also fits (fitSizes) - which exists only when the smaller size holds
// the text but beyond what its product pages promise, or has no product. sizes small to big, inside a size cheapest
// first. a template that fixes the size offers that size only
export function offered(form: Form, d: Drawn): Body[] {
  // a product chosen in advance: it and its family's other products of its surface
  if (form.on) return onBodies(form.on)
  // a family: the products of every surface of it the text fits, and of the one it is drawn in; small to big, cheapest
  // first inside a surface. a size pinned by a template: only the drawn one
  const fam = form.family ? familyByKey(form.family) : null
  if (fam) {
    const here = drawnSurface(form, d)
    const fit = sizeFree(form) ? (fitSurfaces({ ...form, size: 'auto' }) ?? []) : []
    return familySurfaces(fam, form.kind)
      .filter((s) => (here && sameSurface(s, here)) || fit.some((x) => sameSurface(x, s)))
      .flatMap((s) => familyBodies(fam, s))
  }
  const sizes = new Set([d.size])
  if (sizeFree(form)) {
    const auto = form.size === 'auto' ? d.size : autoSize(form)
    sizes.add(auto)
    const fit = fitSizes(form)
    const at = fit.indexOf(auto)
    if (at > 0) sizes.add(fit[at - 1])
  }
  const order = KINDS[form.kind].sizes.map(sizeName)
  return [...sizes]
    .sort((a, b) => order.indexOf(a) - order.indexOf(b))
    .flatMap((size) => bodiesFor(form.kind, size).map((b) => ({ ...b, size })))
}

// the form chose a product: one picked in advance, or a family named in words
export function chosen(form: Form) {
  return !!(form.on || form.family)
}

// the surface a stamp that chose a product came out in. null = no product chosen
function drawnSurface(form: Form, d: Drawn): Surface | null {
  return (surfacesOf({ ...form, size: 'auto' }) ?? []).find((s) => surfaceName(s) === d.size && s.kind === d.layout) ?? null
}

// the products THIS drawing (its size, its layout) may be ordered on now: the bodies of its kind and size, or those of
// the chosen product's surface. cheapest first, the chosen product first
export function drawnBodies(form: Form, d: Drawn): Body[] {
  if (!chosen(form)) return bodiesFor(form.kind, d.size)
  return offered(form, d).filter((b) => b.size === d.size && (b.kind ?? d.layout) === d.layout)
}

// any form (untrusted) -> clean, drawn in one look and one size, with the products it can be ordered on. a form that
// chose a family takes the kind it came out in, so the card, a correction and a cart line read it as drawn, and it
// stays in that layout from then on (families.ts familySurfaces): the type row moves it to another. the kind is written
// back only when the form with it draws the very same stamp - a walk over all the family's layouts may have reached a
// surface that the walk over that layout alone would pass by (a text that fits a smaller one of it only by lines)
export function toStamp(raw: unknown): Stamp {
  return withLays(() => stampOf(raw)) // one card's many walks lay each size and look once
}

function stampOf(raw: unknown): Stamp {
  const clean = cleanForm(raw)
  const d = cardDraw(clean)
  const back = chosen(clean) && d.kind !== clean.kind ? cleanForm({ ...clean, kind: d.kind }) : null
  const form = back && drawForm(back).svg === d.svg ? back : clean
  const { why, remedy } = blockOf(form, d)
  // the frame toggle: a plain rect stamp's (a dater has no frame, nor a stamp with a QR code)
  const frame = d.kind === 'rect' && d.layout === 'rect' && !form.qr ? rectFramed(form) : null
  const bodies = offered(form, d)
  const types = typesOf(form, d, bodies)
  const styles = stylesOf(form, d)
  const mark = markRow(form, d)
  const band = d.layout === 'date' ? bandOf(d.size) : null
  const qr = qrRow(form, d)
  return {
    svg: d.svg,
    form: JSON.stringify(form),
    kind: form.kind,
    size: d.size,
    ink: form.color,
    frame,
    bodies,
    ...(types.length ? { types } : {}),
    ...(styles.length ? { styles } : {}),
    ...(mark ? { mark } : {}),
    ...(band ? { band } : {}),
    ...(qr ? { qr } : {}),
    hash: drawingHash(d.svg),
    orderable: !why,
    why,
    ...(remedy ? { remedy } : {}),
  }
}

// a dater's date window as fractions of a stamp of this size ('41x24'): where the card shows a sample date
function bandOf(size: string): Stamp['band'] | null {
  const [w, h] = size.split('x').map(Number)
  if (!(w > 0) || !(h > 0)) return null
  const b = dateWindow({ w, h })
  return { x: b.x / w, y: b.y / h, w: b.w / w, h: b.h / h }
}

// ---- the style row: the same text in another style of its kind ----

// the row "סגנון": every style of the stamp's kind (draw/styles.ts), by its name, the current one on. nothing is drawn
// to decide the list: a style is drawn when it is clicked (restyled). on the rare text both styles draw alike (one
// detail line with no head) the click changes nothing - cheaper than drawing every style of every stamp to hide a
// chip there. [] = no row: a kind with one style, a stamp that does not draw ok, a template that locks the look, or a
// form laid in another kind than its own (a family walked into another layout: the style would be cleaned by the
// form's kind)
export function stylesOf(form: Form, d: Drawn): StampStyle[] {
  const looks = SHAPES[d.kind].looks
  if (looks.length < 2 || !d.ok || form.kind !== d.kind || lockedLook(form).includes('look')) return []
  return looks.map((l) => ({ id: l.id, label: l.label, on: l.id === d.look }))
}

// a style of the row clicked: the same text redrawn in that style of its kind, no model call - everything else of the
// form kept (the product chosen, the family, the size, the frame). the default style is kept as '' in the form. null =
// a form that cannot be read, a template that locks the look, a style that is not one of the kind's
export function restyled(form: unknown, id: unknown): Stamp | null {
  const raw = rawForm(form)
  if (!raw || typeof id !== 'string') return null
  const f = cleanForm(raw)
  const looks = SHAPES[f.kind].looks
  if (!looks.some((l) => l.id === id) || lockedLook(f).includes('look')) return null
  return toStamp({ ...raw, look: id === looks[0].id ? '' : id })
}

// ---- the attached drawing (art.ts): attached, moved, sized, removed - no model call ----

const DATE_PLACES: IconPos[] = ['top', 'bottom']

// the card's row for the attached drawing: where it may stand on the kind it is drawn in (KINDS iconPos, by their Hebrew
// names) and how big it is. a drawing with no text to stand by is the whole stamp: no places. null = no drawing, or one
// that is not loaded (the stamp says to attach it again)
function markRow(form: Form, d: Drawn): StampMark | null {
  if (!form.art || lostArt(form)) return null
  const alone = !structure(form).length && !form.fields.length
  // a dater sets the mark on a row of its own, over the rows or under them (draw/rect.ts layDate)
  const places = alone ? [] : d.layout === 'date' ? DATE_PLACES : KINDS[d.kind].iconPos
  const at = places.includes(form.iconPos) ? form.iconPos : places[0]
  return { places: places.map((p) => ({ key: p, label: ICON_POS_LABELS[p], on: p === at })), size: form.iconSize }
}

// a drawing attached to a stamp (key = its key in the store, the caller loaded it), or taken off it (key ''). form ''
// = a new stamp of the drawing alone, on the product the customer came from (on, untrusted: cleanForm keeps it only when
// the bot can draw it) - a signature, a finished stamp file. attaching clears a library icon: one mark per stamp.
// null = a form that cannot be read, a key that is not one, or nothing to attach to a new stamp
export function withArt(form: unknown, key: unknown, on?: unknown): Stamp | null {
  if (key !== '' && !isArtKey(key)) return null
  if (form === '') return key ? toStamp({ tmpl: WRITTEN, art: key, on }) : null
  const raw = rawForm(form)
  if (!raw) return null
  return toStamp(key ? { ...raw, art: key, icon: '' } : { ...raw, art: '' })
}

// the attached drawing (or the QR code) moved (pos: a place of the kind) or sized (size: 's' | 'm' | 'l'; '' = as it
// is). cleanForm keeps what the kind takes. null = a form that cannot be read
export function remarked(form: unknown, pos: unknown, size: unknown): Stamp | null {
  const raw = rawForm(form)
  if (!raw || typeof pos !== 'string' || typeof size !== 'string') return null
  return toStamp({ ...raw, iconPos: pos, iconSize: size || raw.iconSize })
}

// ---- the QR code (qr.ts): set and cleared by the customer's words only (turn.ts); placed here ----

// the form is drawn for the QR stamps: a QR product chosen in advance, or their family
function qrStamp(form: Form) {
  const p = form.on ? drawableProduct(form.on) : null
  return p ? productMark(p) === 'qr' : form.family === QR_FAMILY
}

// where a QR code may stand, by the shape it is laid with (draw/rect.ts, plain.ts, seal.ts): beside the text on a rect
// stamp (and a status stamp, which stands on the rect QR stamp only), on a row over or under it on a square one, in the
// centre of a seal - one place, no row
const QR_PLACES: Record<Kind, IconPos[]> = { rect: ['right', 'left'], status: ['right', 'left'], square: ['top', 'bottom'], round: [] }

// the card's QR data: the text the code holds, where the drawing has the code (read back from the drawing itself:
// draw/kit.ts qrPlace) as fractions of the stamp's width and height with its modules on a side, and the places it may
// stand in. null = no QR code on the form
function qrRow(form: Form, d: Drawn): Stamp['qr'] | null {
  if (!form.qr) return null
  const at = qrPlace(d.svg)
  const [w, h] = d.size.split('x').map(Number)
  if (!at || !(w > 0) || !(h > 0)) return { text: form.qr, places: [] }
  const side = at.m * at.n
  const places = QR_PLACES[d.kind]
  const on = places.includes(form.iconPos) ? form.iconPos : places[0]
  return {
    text: form.qr,
    box: { x: at.x / (w * U), y: at.y / (h * U), w: side / (w * U), h: side / (h * U) },
    n: at.n,
    places: places.length > 1 ? places.map((p) => ({ key: p, label: ICON_POS_LABELS[p], on: p === on })) : [],
  }
}

// ---- the types of the row "חותמת": the same text in another kind or family ----

// the type keys: a kind ('rect' | 'round' | 'square'); a family's key when all its surfaces are of one layout; a
// family's key and a layout ('cat-31:square') when it has surfaces of several - each layout of it is a type of its own
function typeKeys(fams: ProductFamily[]): string[] {
  return [...LAYOUTS, ...fams.flatMap((f) => (familyLayouts(f).length > 1 ? familyLayouts(f).map((l) => `${f.key}:${l}`) : [f.key]))]
}

function familyType(f: ProductFamily, layout: Layout): string {
  return familyLayouts(f).length > 1 ? `${f.key}:${layout}` : f.key
}

// the type a key names, as the raw form to redraw: the chosen product let go, the size and the look back to automatic.
// null = no such kind, family, or layout of the family
function typeRaw(raw: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const base = { ...raw, on: '', size: 'auto', look: '', frame: '' }
  if ((LAYOUTS as string[]).includes(key)) return { ...base, kind: key, family: '', named: false }
  const [fk, layout] = key.split(':')
  const f = familyByKey(fk)
  if (!f) return null
  // another layout of the family the customer asked for stays their own choice; any other family is a click
  const named = ownFamily(cleanForm(raw)) === f.key
  if (layout === undefined) return { ...base, family: f.key, named }
  return (familyLayouts(f) as string[]).includes(layout) ? { ...base, family: f.key, kind: layout, named } : null
}

// the family the customer asked for themselves: the one named in words (form.named), or the family of the product
// they came from (form.on, when it is of a family). '' = none: the stamp's type is the bot's choice or a click on the row
function ownFamily(form: Form): string {
  return form.on ? (familyOf(form.on)?.key ?? '') : form.named ? form.family : ''
}

// the shape the customer asked for in words ("חותמת עגולה") on a stamp of no family and no product chosen in advance.
// '' = none
function ownLayout(form: Form): KindLayout | '' {
  return form.named && !form.on && !form.family ? layoutOfKind(form.kind) : ''
}

// the layout of a type of the row: a kind's own, the one a family's key names, or a one-layout family's
function typeLayout(key: string, fams: ProductFamily[]): Layout | undefined {
  if ((LAYOUTS as string[]).includes(key)) return key as Layout
  const [fk, layout] = key.split(':')
  const f = fams.find((x) => x.key === fk)
  return (layout as Layout | undefined) ?? (f ? familyLayouts(f)[0] : undefined)
}

// the key of the type a stamp is of now: its chosen product's family (in the product's layout), or the product's layout
// when it has no family; its family (in the layout it came out in); or its kind
function typeKey(form: Form, d: Drawn): string {
  const layout = d.layout
  const f = form.on ? familyOf(form.on) : form.family ? familyByKey(form.family) : null
  if (f) return familyType(f, layout)
  return form.on ? (productSurface(form.on)?.kind ?? layout) : layout
}

const KIND_LABEL = (k: KindLayout) => KINDS[k].label

// the product the card selects on a drawing: the first offered body of the size and layout drawn, else the first offered
// body - as the card itself picks one (components/home/stamp-card-logic.ts pickBody and drawnHere). undefined = none
function selected(bs: Body[], d: Drawn): Body | undefined {
  return bs.find((b) => b.size === d.size && (b.kind ?? d.layout) === d.layout) ?? bs[0]
}

// a type's chip text: for a kind, the short name of the product the card selects in it ("עגול 40"), else the kind's
// name; for a family, its card name (families.ts cardName); for a layout of a family of several, that and the kind's
function typeLabel(key: string, fams: ProductFamily[], b: Body | undefined): string {
  if ((LAYOUTS as string[]).includes(key)) return b?.short ?? KIND_LABEL(key as KindLayout)
  const [fk, layout] = key.split(':')
  const f = fams.find((x) => x.key === fk)
  if (!f) return key
  const name = cardName(f)
  return layout && (LAYOUTS as string[]).includes(layout) ? `${name} ${KIND_LABEL(layout as KindLayout)}` : name
}

// the types of the row "חותמת", in the row's fixed order: the kinds rect, round and square and every family, each
// listed when the same text draws ok in it in its default look (so a click draws exactly what was weighed) and its
// drawing is not one already listed; the current type always, in its place. label and price are of the product the
// card selects once the stamp is of the type (selected). a kind the stamp is not of carries the bodies the text is
// offered on in it (StampType.bodies): the row shows them as when the stamp is of that kind, so the same chips stand
// in the same places whichever is chosen. a dater is a different product, offered only to a
// stamp that asks for a date: the daters' family is listed for a status stamp or one with a hand-fill line for a date
// (docs/HOME_PAGE.md: the dater is offered in the row to the customer who asked for a place for a date). a family the
// customer asked for themselves (ownFamily) is not the bot's guess: while the text draws ok in it the row lists that
// family alone (its other layouts are types of it), and the other types come back only as the way out of a text that
// does not fit it. so is a shape asked for in words (ownLayout): the row lists only the types of that shape - its
// bodies, and a family whose stamps are of it. [] = a template that locks the kind, or nothing to print
export function typesOf(form: Form, d: Drawn, bodies: Body[]): StampType[] {
  if (lockedLook(form).includes('kind')) return []
  if (!structure(form).length && !form.fields.length && !form.icon && !form.art && !form.qr) return []
  const raw = JSON.parse(JSON.stringify(form)) as Record<string, unknown>
  const current = typeKey(form, d)
  const fams = families()
  const entry = (key: string, bs: Body[], at: Drawn, on: boolean): StampType => {
    const b = selected(bs, at)
    // another kind's bodies say their layout: the stamp's own kind is not theirs
    const own = !on && (LAYOUTS as string[]).includes(key) ? { bodies: bs.map((x) => ({ ...x, kind: key })) } : {}
    return { key, label: typeLabel(key, fams, b), price: b?.price ?? 0, on, ...own }
  }
  const asksDate = form.kind === 'status' || form.fields.some((x) => x.includes('תאריך'))
  const seen = new Set([d.svg])
  const out: StampType[] = []
  const keys = typeKeys(fams)
  // the other layouts of the stamp's own family are weighed first: a books square stamp draws like the square body of
  // its size, and the customer who chose the books stamps must still find it in the row. the row keeps its own order
  const fk = current.split(':')[0]
  const mine = keys.filter((k) => k !== current && k.split(':')[0] === fk && !(LAYOUTS as string[]).includes(k))
  const alone = d.ok && ownFamily(form) === fk // the family the customer asked for, and the text fits it
  const shape = d.ok ? ownLayout(form) : '' // the shape the customer asked for, and the text fits it
  for (const key of [...mine, ...keys.filter((k) => !mine.includes(k))]) {
    if (key === current) {
      out.push(entry(key, bodies, d, true))
      continue
    }
    if (alone && !mine.includes(key)) continue
    if (shape && typeLayout(key, fams) !== shape) continue
    // the QR stamps take only a stamp with a QR code: a stamp with none is not offered on them (its text alone could
    // not be ordered there)
    if (!form.qr && key.split(':')[0] === QR_FAMILY) continue
    // the daters: only to a stamp that asks for a date (above)
    const kf = fams.find((x) => x.key === key.split(':')[0])
    if (kf && !asksDate && familyLayouts(kf).includes('date')) continue
    const next = typeRaw(raw, key)
    if (!next) continue
    const f = cleanForm(next)
    const t = firstLook(f)
    if (!t || !t.ok || seen.has(t.svg)) continue
    const c = cardDraw(f, t) // the drawing a click makes: this one, or the next size that has a product
    if (!c.ok || seen.has(c.svg)) continue
    const bs = offered(f, c)
    if (!bs.length) continue
    seen.add(c.svg)
    out.push(entry(key, bs, c, false))
  }
  return out.sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key))
}

// a type of the row "חותמת" clicked: the same text redrawn in that kind or family, no model call - the chosen product let go,
// the size automatic, the default look. null = a form that cannot be read, a template that locks the kind, an unknown key
// size = the size of the body clicked, when the chip was a body of another kind ("מלבן 20" on a round stamp): a size
// the type does not draw in by itself is redrawn in as a click on that body there (resized); one the text is not
// offered in leaves the type's own drawing
export function retyped(form: unknown, key: unknown, size?: unknown): Stamp | null {
  const raw = rawForm(form)
  if (!raw || typeof key !== 'string' || key.length > 40) return null
  if (lockedLook(cleanForm(raw)).includes('kind')) return null
  const next = typeRaw(raw, key)
  if (!next) return null
  const s = toStamp(next)
  return typeof size === 'string' && size !== s.size ? (resized(s.form, size) ?? s) : s
}

// the same text redrawn for a body of another size the card offers ("מלבן 20" on a stamp drawn on 47x18), no model
// call: pinned to that size, or let loose again ('auto') when it is the size the card draws by itself. null = a form
// that cannot be read, or a size this text is not offered in. kind = the layout of that body's size, for a family
// whose sizes are of several layouts; unset = the stamp's own
export function resized(form: unknown, size: unknown, kind?: unknown): Stamp | null {
  const raw = rawForm(form)
  if (!raw || typeof size !== 'string') return null
  const f = cleanForm(raw)
  if (!sizeFree(f)) return null
  if (f.on) return null // one size only
  if (f.family) {
    // the layout of that body's size: one of the family's, else the one the stamp's kind is laid in there
    const layouts: string[] = familyByKey(f.family) ? familyLayouts(familyByKey(f.family)!) : []
    const own = layouts.includes(layoutOfKind(f.kind)) ? layoutOfKind(f.kind) : cardDraw(f).layout
    const k = (typeof kind === 'string' && ([...LAYOUTS, 'date'] as string[]).includes(kind) ? kind : own) as Layout
    const auto = cardDraw(cleanForm({ ...f, size: 'auto' }))
    if (size === auto.size && k === auto.layout) return toStamp({ ...raw, size: 'auto' })
    if (!offered(f, cardDraw(f)).some((b) => b.size === size && b.kind === k)) return null
    return toStamp({ ...raw, size, kind: kindOn(k, f.kind) })
  }
  if (size === autoSize(f)) return toStamp({ ...raw, size: 'auto' })
  if (!offered(f, cardDraw(f)).some((b) => b.size === size)) return null
  return toStamp({ ...raw, size })
}

// the numbers the card asks about, confirmed as they stand ("המספר נכון"), no model call: the same change a turn makes
// when the customer says yes (turn.ts: the digits go into `confirmed`, nothing on the stamp changes). null = unreadable
export function confirmedStamp(form: unknown): Stamp | null {
  const raw = rawForm(form)
  if (!raw) return null
  const f = cleanForm(raw)
  const add = [...badIds(f), ...oddIds(f)].map((n) => n.replace(/\D/g, '')).filter((n) => !f.confirmed.includes(n))
  return toStamp({ ...raw, confirmed: [...f.confirmed, ...new Set(add)].slice(-LIMITS.confirmed) })
}

// the same stamp in the next size up that has a product ("מידה גדולה יותר"), no model call. null = a form that cannot
// be read, or no larger size to go to
export function biggerStamp(form: unknown): Stamp | null {
  const raw = rawForm(form)
  if (!raw) return null
  const f = cleanForm(raw)
  const size = biggerSize(f, drawForm(f))
  return size ? toStamp({ ...raw, size }) : null
}

// the same stamp with or without a single frame, no model call. rect only; null = a form that cannot be read
export function reframed(form: unknown, on: unknown): Stamp | null {
  const raw = rawForm(form)
  if (!raw || typeof on !== 'boolean') return null
  return toStamp({ ...raw, frame: on ? 'single' : 'none' })
}

// a cart line's form (pinned to the size and look it was ordered in, order.ts) opened back as a card, no model call.
// the size and then the look are let loose again ('auto', the default look) when that draws the very same stamp, so a
// correction can grow or reshape it as on a card the bot drew; otherwise it stays pinned. null = unreadable form or ink
export function unpinned(form: unknown, ink: unknown): Stamp | null {
  const raw = rawForm(form)
  if (!raw || !isInk(ink)) return null
  const pinned = cleanForm({ ...raw, color: ink })
  const d = cardDraw(pinned)
  for (const loose of [{ size: 'auto', look: '' }, { size: 'auto' }]) {
    const f = cleanForm({ ...pinned, ...loose })
    const l = cardDraw(f)
    if (l.size === d.size && l.look === d.look && l.svg === d.svg) return toStamp(f)
  }
  return toStamp(pinned)
}

// the same stamp in another ink, no model call. null = a form that cannot be read or an ink the site does not sell.
// a template that locks the colour keeps it: cleanForm decides, and `ink` says what came out
export function reinked(form: unknown, ink: unknown): Stamp | null {
  const raw = rawForm(form)
  if (!raw || !isInk(ink)) return null
  return toStamp({ ...raw, color: ink })
}
