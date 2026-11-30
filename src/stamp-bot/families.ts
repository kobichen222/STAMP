// the products a customer may CHOOSE for a stamp, beyond the 12 bodies the bot proposes by itself (bodies.ts): a product
// picked in advance on its product page (form.on), and the product FAMILIES a customer may name in words (form.family).
// everything here is read from the catalog at call time (getProduct / visibleProducts: the admin's hidden and added
// products included), never from a hand-written list. kinds.ts and bodies.ts stay static: this file is the only place
// the drawing of a form reads the live catalog, and only for a form that chose a product
import { designerModelForProduct, parseMaxLines } from '@/designer/models'
import { CATEGORIES } from '@/lib/categories'
import { getProduct, site, visibleProducts } from '@/lib/content'
import type { Product } from '@/lib/types'
import type { Body } from './card-types'
import { BODY_IDS, KIND_SIZES, bodyById } from './bodies'
import type { Kind, StampSize } from './kinds' // type-only: kinds.ts imports bodies.ts, which this file imports

// the layout a product is drawn in. status is not one: it is a template's kind, drawn on a rect product. 'date' is a
// dater's: the rect column split around the date window (draw/rect.ts layDate). it is no kind of its own - a rect or a
// status form is laid in it - and the bot never proposes it by itself: it is reached only through a dater product or
// the daters' family
export type KindLayout = 'rect' | 'round' | 'square'
export type Layout = KindLayout | 'date'
// the layouts that are kinds: the automatic choice and the kinds the card's row "חותמת" offers
export const LAYOUTS: KindLayout[] = ['rect', 'round', 'square']
// one stamp area of the catalog: its layout and its size. lines / easy as kinds.ts StampSize: the 12 bodies' own rows
// when the area is one of theirs, else the most rows the product pages of that area promise (Infinity = no page says:
// the readable test alone decides)
export type Surface = { kind: Layout; size: StampSize }
// key: what form.family stores and the model writes. label: the name in the prompt, and on the card unless the family
// has a card name of its own (cardName)
// id = the catalog category it is; slugs / titles = its drawable products, in the catalog's order
// name = the catalog category's own name: the words the shop itself calls the family by ("חותמת תאריך / תאריכון"),
// which the model reads next to the label so a customer who uses any of them is understood
export type ProductFamily = { key: string; id: number; label: string; name: string; surfaces: Surface[]; slugs: string[]; titles: string[] }

const QR_CATEGORY = 36 // the QR stamps: a stamp with a QR code (form.qr) is ordered on them only, and they take only one
// the family of the QR stamps: a form with a QR is drawn in it, whatever else it named (form.ts cleanForm)
export const QR_FAMILY = `cat-${QR_CATEGORY}`

// a family whose catalog name is a model code or a long phrase is named on the card by what it is: PRINT S are the
// taller rect stamps, the daters are "תאריכון". every product of it carries that one name (the chip adds the size when
// two share it, the heading always writes it). the label stays the catalog's (the prompt and the customer's words use
// it); only the card reads these
const CARD_NAMES: Record<string, string> = { 'cat-25': 'מלבן גבוה', 'cat-28': 'תאריכון' }

// a family whose products are one theme in several shapes is named on the card by the theme and the shape, as the 12
// bodies are ("עגול 40"): "ספרים עגול 30", "QR מלבן". the shape and the number come from the product's surface, not its
// title, so a product added to the family later is named by the same rule
const THEMES: Record<string, string> = { 'cat-31': 'ספרים', 'cat-33': 'חתונה', [QR_FAMILY]: 'QR' }
const SHAPE_WORDS: Record<KindLayout, string> = { rect: 'מלבן', square: 'מרובע', round: 'עגול' }

// a family's name on the card: its card name, else its label
export function cardName(f: ProductFamily): string {
  return CARD_NAMES[f.key] ?? f.label
}

const name = (s: StampSize) => `${s.w}x${s.h}`

// a product's layout: a dater (a rect model with a date band) is date, a round model is round, a rect model as wide as
// it is high is square, any other rect is rect. a round model with a date band has no layout: nothing lays one
function layoutOf(p: Product): Layout | null {
  const m = designerModelForProduct(p)
  if (!m || !(m.width > 0) || !(m.height > 0)) return null
  if (m.dateBand) return m.shape === 'rect' ? 'date' : null
  return m.shape === 'round' ? 'round' : m.width === m.height ? 'square' : 'rect'
}

// what a product's stamp must carry besides text: 'date' = a dater's date band, 'qr' = a QR code. '' = nothing
export function markOf(p: Product): '' | 'date' | 'qr' {
  if (designerModelForProduct(p)?.dateBand) return 'date'
  return p.categoryIds.includes(QR_CATEGORY) ? 'qr' : ''
}

// the layout a product's stamp is laid in. null = it has no stamp area
export function productLayout(p: Product): Layout | null {
  return layoutOf(p)
}

// the bot can draw this product: visible, priced, with a stamp area, in a layout the drawer has (a dater in the date
// layout; a QR product with the code as the stamp's mark: draw/kit.ts markOf)
function canDraw(p: Product | undefined): p is Product {
  if (!p || p.hidden || typeof p.price !== 'number' || !(p.price > 0)) return false
  return layoutOf(p) !== null
}

// ONE answer to "can the bot draw a stamp for this product": the product page uses it to choose between designing in
// the chat and ordering by phone, and cleanForm keeps a form's `on` only when it holds
export function drawable(slug: unknown): boolean {
  return typeof slug === 'string' && slug.length > 0 && slug.length <= 200 && canDraw(getProduct(slug))
}

// the product of a drawable slug, under its catalog spelling. null = not drawable now
export function drawableProduct(slug: unknown): Product | null {
  if (typeof slug !== 'string' || !slug || slug.length > 200) return null
  const p = getProduct(slug)
  return canDraw(p) ? p : null
}

// the 12 bodies' slugs: a category that holds one of them is what the bot proposes by itself, not a family
function mainSlugs() {
  return new Set(BODY_IDS.map((id) => bodyById(id)!.slug))
}

// the surface of a drawable product. rows: of the 12 bodies when the area is one of theirs; else the most rows the
// pages of the drawable products of that very area and layout promise. a dater's page counts the rows of its stamp,
// while the two areas around the window hold what is readable in them: there the promise is only what the walk of the
// family prefers (easy), and the readable test alone caps the rows (lines)
function surfaceOf(p: Product, all: Product[]): Surface {
  const kind = layoutOf(p)!
  const m = designerModelForProduct(p)!
  const own = kind === 'date' ? undefined : KIND_SIZES[kind].find((s) => s.w === m.width && s.h === m.height)
  if (own) return { kind, size: own }
  const rows = all
    .filter((q) => layoutOf(q) === kind && sameArea(q, m.width, m.height))
    .map((q) => parseMaxLines(q.rowsCount ?? null))
    .filter((r): r is number => r !== undefined && r > 0)
  const easy = rows.length ? Math.max(...rows) : Infinity // no page says: no row cap
  return { kind, size: { w: m.width, h: m.height, lines: kind === 'date' ? Infinity : easy, easy } }
}

function sameArea(p: Product, w: number, h: number) {
  const m = designerModelForProduct(p)
  return !!m && m.width === w && m.height === h
}

// the catalog as this file reads it, worked out once per state of the catalog: a form is cleaned and drawn many times
// per card, and the admin's settings change the products only now and then. the key holds everything read here
type Read = { key: string; drawn: Product[]; surfaces: Map<string, Surface>; families: ProductFamily[] }
let memo: Read | null = null

function read(): Read {
  const visible = visibleProducts()
  const key = visible.map((p) => [p.slug, p.title, p.price, p.stampArea, p.rowsCount, p.categoryIds.join(',')].join('\u0001')).join('\u0002')
  if (memo && memo.key === key) return memo
  const drawn = visible.filter(canDraw)
  const surfaces = new Map(drawn.map((p) => [p.slug, surfaceOf(p, drawn)]))
  memo = { key, drawn, surfaces, families: familiesOf(drawn, surfaces) }
  return memo
}

// the surface a drawable product is drawn in. null = not drawable now
export function productSurface(slug: unknown): Surface | null {
  const p = drawableProduct(slug)
  return p ? (read().surfaces.get(p.slug) ?? null) : null
}

export function sameSurface(a: Surface, b: Surface) {
  return a.kind === b.kind && a.size.w === b.size.w && a.size.h === b.size.h
}

// small to big by the area of the stamp; a round one is a circle
function area(s: Surface) {
  return s.kind === 'round' ? (Math.PI * s.size.w * s.size.w) / 4 : s.size.w * s.size.h
}

// the words of a title with where each ends: a word ends at a space or a dash ("PRINT S-200" is PRINT, S, 200)
function words(title: string) {
  return [...title.matchAll(/[^\s-]+/g)].map((m) => ({ w: m[0], end: (m.index ?? 0) + m[0].length }))
}

// a family's name: the short name of the site's landing category for exactly that catalog category, else the words
// every product title of it starts with (two characters at least), else the catalog category's own name
function labelOf(id: number, catName: string, ps: Product[]): string {
  const landing = CATEGORIES.find((c) => c.wpCategoryIds?.length === 1 && c.wpCategoryIds[0] === id)
  if (landing) return landing.short
  const lists = ps.map((p) => words(p.title))
  let k = 0
  while (lists.every((l) => k < l.length && l[k].w === lists[0][k].w)) k++
  const prefix = k ? ps[0].title.slice(0, lists[0][k - 1].end) : ''
  return prefix.length >= 2 ? prefix : catName
}

// the product families: every catalog category none of whose drawable products is one of the 12 bodies, with at
// least one drawable product. today that is PRINT S, the daters, the pens, the books stamps and the wedding stamp
export function families(): ProductFamily[] {
  return read().families
}

function familiesOf(all: Product[], of: Map<string, Surface>): ProductFamily[] {
  const main = mainSlugs()
  const out: ProductFamily[] = []
  for (const c of site.categories) {
    const ps = all.filter((p) => p.categoryIds.includes(c.id))
    if (!ps.length || ps.some((p) => main.has(p.slug))) continue
    const surfaces: Surface[] = []
    for (const p of ps) {
      const s = of.get(p.slug)!
      if (!surfaces.some((x) => sameSurface(x, s))) surfaces.push(s)
    }
    surfaces.sort((a, b) => area(a) - area(b)) // stable: an equal area keeps the catalog's order
    out.push({ key: `cat-${c.id}`, id: c.id, label: labelOf(c.id, c.name, ps), name: c.name, surfaces, slugs: ps.map((p) => p.slug), titles: ps.map((p) => p.title) })
  }
  return out
}

export function familyByKey(key: unknown): ProductFamily | null {
  return typeof key === 'string' && key ? (families().find((f) => f.key === key) ?? null) : null
}

// the family a product is in, null = none (one of the 12 bodies' categories, or not drawable)
export function familyOf(slug: unknown): ProductFamily | null {
  const p = drawableProduct(slug)
  return p ? (families().find((f) => f.slugs.includes(p.slug)) ?? null) : null
}

// the name on a product's chip: a body's own short name; the card name of its family when it has one (every PRINT S
// product is "מלבן גבוה": the card tells them apart by size); the theme of its family and the shape of its surface
// (THEMES: a square or round one with its side, a rect one without - the heading and the chip write its size); else
// its title without the words every stamp title has
function shortOf(p: Product, s: Surface) {
  const body = BODY_IDS.map((id) => bodyById(id)!).find((b) => b.slug === p.slug)
  if (body) return body.short
  const f = read().families.find((x) => x.slugs.includes(p.slug)) // as familyOf: the first family that holds it
  if (f && Object.hasOwn(CARD_NAMES, f.key)) return CARD_NAMES[f.key]
  if (f && Object.hasOwn(THEMES, f.key) && s.kind !== 'date') {
    const shape = `${THEMES[f.key]} ${SHAPE_WORDS[s.kind]}`
    return s.kind === 'rect' ? shape : `${shape} ${s.size.w}`
  }
  const short = p.title
    .split(' ')
    .filter((w) => w !== 'חותמת' && w !== 'אישית' && w !== 'דגם')
    .join(' ')
  return short || p.title
}

export function bodyOf(p: Product, s: Surface): Body {
  return { slug: p.slug, title: p.title, short: shortOf(p, s), price: p.price as number, size: name(s.size), kind: s.kind }
}

// the drawable products of a family on one of its surfaces, in the catalog's order
function onSurface(f: ProductFamily, s: Surface): Product[] {
  const { drawn, surfaces } = read()
  return f.slugs.map((slug) => drawn.find((p) => p.slug === slug)).filter((p): p is Product => !!p && sameSurface(surfaces.get(p.slug)!, s))
}

// the catalog sells some bodies twice, once more under a lawyer's title ("חותמת עט כסף קלאסי לעורך דין"): the same
// stamp on the same surface at the same price. the card lists such a body once. the plain product a product is a twin
// of: one of the same family and surface (ps) whose title is its title without the lawyer's words, at the same price.
// undefined = it is no twin. the twin stays orderable (order.ts orderableOn reads the family's slugs, not this list)
const LAWYER = ' לעורך דין'
function plainOf(q: Product, ps: Product[]): Product | undefined {
  if (!q.title.includes(LAWYER)) return undefined
  const plain = q.title.replace(LAWYER, '')
  return ps.find((p) => p !== q && p.title === plain && p.price === q.price)
}

// the products of a family on one of its surfaces, a body sold twice listed once (plainOf), cheapest first (stable: an
// equal price keeps the catalog's order)
export function familyBodies(f: ProductFamily, s: Surface): Body[] {
  const ps = onSurface(f, s)
  return ps
    .filter((p) => !plainOf(p, ps))
    .map((p) => bodyOf(p, s))
    .sort((a, b) => a.price - b.price)
}

// the products a stamp drawn for a chosen product may be ordered on: that product first, then the other products of
// its family on the same surface, cheapest first (three pens of one size). a twin chosen on its own page is offered
// itself, without the plain product it duplicates (plainOf). [] = the product is not drawable now
export function onBodies(slug: string): Body[] {
  const p = drawableProduct(slug)
  if (!p) return []
  const s = productSurface(p.slug)!
  const f = familyOf(p.slug)
  const plain = f ? plainOf(p, onSurface(f, s))?.slug : undefined
  const rest = f ? familyBodies(f, s).filter((b) => b.slug !== p.slug && b.slug !== plain) : []
  return [bodyOf(p, s), ...rest]
}

// the layout a kind is drawn in by itself: a status stamp stands on a rect product
export function layoutOfKind(kind: Kind): KindLayout {
  return kind === 'status' ? 'rect' : kind
}

// a form of this kind may be laid on a surface of this layout: its own layout, and a rect or status form on a dater
export function layoutTakes(layout: Layout, kind: Kind): boolean {
  return layout === layoutOfKind(kind) || (layout === 'date' && layoutOfKind(kind) === 'rect')
}

// the kind a form of this kind is laid as on a surface of this layout: a status stamp stays status on a rect or a date
// surface; any other form takes the surface's kind, rect on a dater
export function kindOn(layout: Layout, kind: Kind): Kind {
  if (kind === 'status' && layoutTakes(layout, 'status')) return 'status'
  return layout === 'date' ? 'rect' : layout
}

// the surfaces a family may draw a form of this kind in: a status stamp only on its rect (or date) ones; a kind the
// family has surfaces of (a round books stamp), only those - the kind the customer asked for, or the one the stamp came
// out in; a kind it has none of (the default rect on the books stamps, any kind on the daters), all of them
export function familySurfaces(f: ProductFamily, kind: Kind | null): Surface[] {
  if (kind === 'status') return f.surfaces.filter((s) => layoutTakes(s.kind, 'status'))
  const own = kind ? f.surfaces.filter((s) => s.kind === kind) : []
  return own.length ? own : f.surfaces
}

// the layouts a family has surfaces of, in the order of its surfaces (small to big)
export function familyLayouts(f: ProductFamily): Layout[] {
  return [...new Set(f.surfaces.map((s) => s.kind))]
}

export function surfaceName(s: Surface) {
  return name(s.size)
}
