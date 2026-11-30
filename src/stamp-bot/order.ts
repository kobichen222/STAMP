// A stamp of the bot as a line of the site: the Design envelope that carries the bot's form, and the checks the
// server runs on it. NOT a 'use server' file. the line is the form PINNED to the size and look it was drawn in, with
// the hash of the drawing the customer saw: the checkout redraws it and refuses it when the drawing is another one.
// the order then keeps the drawing itself (design.bot.svg, service.ts createOrder), and production never redraws it
import type { Design, StampModel } from '@/designer/types'
import { designerModelForProduct, formatSize } from '@/designer/models'
import { getProduct } from '@/lib/content'
import type { Product } from '@/lib/types'
import type { CartLine, LineAsk } from './card-types'
import { MAX_FORM, STAMP_CHANGED, cardDraw, drawingHash, drawnBodies, isInk, rawForm, whyNot } from './card'
import { drawForm, type Drawn } from './draw'
import { familyOf, markOf, productLayout } from './families'
import { cleanForm, type Form } from './form'
import { ART_LOST, lostArt } from './art'

const MAX_QTY = 500

// the checkout of a cart line whose drawing is no longer the one it was put in the cart with: said on that line
export const LINE_CHANGED = 'החותמת עודכנה מאז שנכנסה לסל: פתחו אותה ב"עריכה" בסל ובדקו אותה שוב.'

// '38x14' -> [38, 14]
function dims(size: string): [number, number] | null {
  const m = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/.exec(size)
  return m ? [Number(m[1]), Number(m[2])] : null
}

function shapeOf(form: Form): Design['shape'] {
  return form.kind === 'round' ? 'round' : 'rect'
}

// ONE answer to "may this drawing of this form be ordered on this product" - botLine, botDrawing and so the checkout's
// assertBotLine all ask it, so a crafted request cannot put a drawing on a body it was not drawn for. the size and the
// layout must be the product's; same size and layout is not enough: a dater takes only a drawing laid around its date
// window (drawn.layout 'date', which no other product's layout is), and a QR product only a stamp with a QR code - and a
// stamp with a QR code goes on a QR product only (the owner's decision: the same surfaces are sold without a QR for
// much less). a stamp drawn for a chosen product goes on that product or another of its family on the same surface;
// one drawn in a family, on a product of that family
export function orderableOn(form: Form, drawn: Drawn, product: Product): boolean {
  const model = designerModelForProduct(product)
  const wh = dims(drawn.size)
  const layout = productLayout(product)
  if (!model || !wh || !layout || (markOf(product) === 'qr') !== !!form.qr) return false
  if (Math.abs(model.width - wh[0]) > 0.01 || Math.abs(model.height - wh[1]) > 0.01) return false
  if (model.shape !== (drawn.kind === 'round' ? 'round' : 'rect') || layout !== drawn.layout) return false
  if (form.on && product.slug !== form.on && !familyOf(form.on)?.slugs.includes(product.slug)) return false
  if (!form.on && form.family && familyOf(product.slug)?.key !== form.family) return false
  return true
}

// the clean form of a bot line, ready to draw: parsed from design.bot.form, colour taken from design.inkColor,
// size and look as pinned when the line was built. throws when the design is not a readable bot line
export function botForm(design: Design): Form {
  const raw = rawForm(design?.bot?.form)
  if (!raw) throw new Error('not a bot line: design.bot.form is missing or unreadable')
  if (!isInk(design.inkColor)) throw new Error(`not a bot line: unknown ink "${String(design.inkColor)}"`)
  return cleanForm({ ...raw, color: design.inkColor })
}

// one card -> the cart line for it, or a short Hebrew sentence saying why it cannot be ordered
export function botLine(ask: LineAsk): CartLine | string {
  const raw = rawForm(ask?.form)
  if (!raw) return 'לא הצלחנו לקרוא את החותמת. נסו ליצור אותה שוב.'
  if (!isInk(ask.ink)) return 'צבע הדיו הזה לא זמין.'
  const form = cleanForm({ ...raw, color: ask.ink })
  if (form.color !== ask.ink) return 'צבע הדיו הזה לא זמין לחותמת הזו.' // a template that locks its colour
  // its attached drawing is not on the server: said as it is, not as a drawing that changed
  if (lostArt(form)) return ART_LOST

  // drawn as the card draws it. a drawing that is not the one the customer saw is not ordered (api.ts shows the new one)
  const d = cardDraw(form)
  if (typeof ask.hash === 'string' && ask.hash && ask.hash !== drawingHash(d.svg)) return STAMP_CHANGED
  const why = whyNot(form, d)
  if (why) return why

  // pinned: the size, look and kind it came out in. the drawer is deterministic, so the pinned form draws the same stamp
  const pinned = cleanForm({ ...form, size: d.size, look: d.look, kind: d.kind })
  const p = drawForm(pinned)
  if (p.size !== d.size || p.look !== d.look || p.svg !== d.svg || whyNot(pinned, p)) return 'לא הצלחנו להכין את החותמת להזמנה. נסו שוב.'
  const json = JSON.stringify(pinned)
  if (json.length > MAX_FORM) return 'החותמת ארוכה מדי להזמנה. קצרו את הטקסט.'

  // the body: one of the products this drawing is offered on, visible and priced now
  const body = drawnBodies(pinned, p).find((b) => b.slug === ask.slug)
  const product = body ? getProduct(body.slug) : undefined
  const model = product ? designerModelForProduct(product) : null
  const wh = dims(p.size)
  if (!body || !product || !model || !wh) return 'הדגם הזה לא זמין לחותמת במידה הזו.'
  if (Math.abs(model.width - wh[0]) > 0.01 || Math.abs(model.height - wh[1]) > 0.01 || model.shape !== shapeOf(pinned)) return 'הדגם הזה לא מתאים למידה של החותמת.'
  if (!orderableOn(pinned, p, product)) return 'הדגם הזה לא מתאים למידה של החותמת.'

  const q = Math.round(Number(ask.quantity))
  const quantity = Number.isFinite(q) ? Math.min(MAX_QTY, Math.max(1, q)) : 1
  const ink = pinned.color
  const design: Design = {
    version: 1,
    modelId: body.slug,
    shape: shapeOf(pinned),
    width: model.width,
    height: model.height,
    border: { style: 'none', thickness: 0, inset: 0, gap: 0 },
    elements: [],
    inkColor: ink,
    // a dater's line says so from the product, never from the browser: the preflight keeps its window clear and the
    // production profile is the dater's (approved by the customer). createOrder sets it again from the product
    ...(model.dateBand ? { dateBand: true } : {}),
    bot: { form: json, hash: drawingHash(p.svg) },
  }
  // the name the card showed the body by goes with the line, so the cart names it as the card did; the catalog title
  // stays the line's productName
  const cardName = body.short.trim()
  return {
    productSlug: body.slug,
    productName: body.title,
    ...(cardName && cardName !== body.title ? { cardName } : {}),
    modelId: body.slug,
    size: formatSize(model),
    design,
    previewSvg: p.svg,
    ink,
    quantity,
    unitPrice: body.price,
  }
}

// the checkout's drawing of a bot line, checked against the product it was ordered on and against the drawing the
// customer put in the cart (design.bot.hash, when the line has one): { svg } = fine, the drawing to freeze into the
// order; { err } = the Hebrew error for the customer (the drawing changed since, the redraw came out in another size
// or shape than the product, or the drawing is not orderable on that product: orderableOn). product = the catalog
// product the line is ordered on; unset = the model's own (designerModelForProduct carries its slug)
export function botDrawing(design: Design, model: StampModel, product?: Product): { svg: string } | { err: string } {
  let form: Form
  try {
    form = botForm(design)
  } catch {
    return { err: 'לא הצלחנו לקרוא את החותמת שבהזמנה. צרו אותה שוב.' }
  }
  if (lostArt(form)) return { err: ART_LOST } // the caller did not load it, or it is not on the server
  const d = drawForm(form)
  const seen = design.bot?.hash
  if (typeof seen === 'string' && seen && seen !== drawingHash(d.svg)) return { err: LINE_CHANGED }
  const wh = dims(d.size)
  if (!wh || Math.abs(wh[0] - model.width) > 0.01 || Math.abs(wh[1] - model.height) > 0.01) return { err: 'החותמת לא מתאימה למידה של הדגם שנבחר.' }
  if (shapeOf(form) !== model.shape) return { err: 'החותמת לא מתאימה לצורה של הדגם שנבחר.' }
  const on = product ?? getProduct(model.productSlug ?? model.id)
  if (!on || !orderableOn(form, d, on)) return { err: 'הדגם הזה לא מתאים למידה של החותמת.' }
  const why = whyNot(form, d)
  return why ? { err: why } : { svg: d.svg }
}

// the same check, as a message: null = fine
export function checkBotDesign(design: Design, model: StampModel, product?: Product): string | null {
  const got = botDrawing(design, model, product)
  return 'err' in got ? got.err : null
}
