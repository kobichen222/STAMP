// What the server hands a stamp card on the home page. Types only, on purpose: the browser imports this file, and
// anything it imported at runtime (the kinds table reads the whole catalog) would ship too. Type imports are erased.
import type { Design } from '@/designer/types'

// one body the customer can order the stamp on: a catalog product whose stamp area is `size`
// short = the name on the card's chip in the row "חותמת" ("מלבן 30"), size = '38x14'. kind = the layout of that size ('rect' | 'round' | 'square'),
// set on the products of a family (stamp-bot/families.ts), whose sizes may be of several layouts ('date' = a dater's);
// unset = the stamp's kind
export type Body = { slug: string; title: string; short: string; price: number; size: string; kind?: string }

// one entry of the types of the card's row "חותמת" (card.ts typesOf), in the row's fixed order: a kind ('rect' |
// 'round' | 'square'), a product family (its key, families.ts), or one layout of a family that has several
// ('cat-31:square'). label = the name of the type as one chip: for a kind, the short name of the product the card
// selects once the stamp is of it ("עגול 40"); for a family, its card name ("מלבן גבוה", "תאריכון"; with the kind's
// name for a family of several layouts). price = the price of that product (the one the card selects once the stamp
// is of this type), on = the stamp is of it now.
// bodies = on a kind the stamp is not of: the bodies the text is offered on once it is of that kind, each with its
// layout - the row lists them as it does when the stamp is of the kind, so choosing a kind never folds another's
// chips. missing = the current type (its bodies are Stamp.bodies) or a family (one chip until it is chosen)
export type StampType = { key: string; label: string; price: number; on: boolean; bodies?: Body[] }

// one entry of the card's row "סגנון" (card.ts stylesOf): a style of the stamp's kind (stamp-bot/draw/styles.ts), by
// its name - the card writes the styles as words, so no drawing travels with them and none is made to list them.
// on = the stamp is drawn in it now
export type StampStyle = { id: string; label: string; on: boolean }

// the drawing the customer attached to the stamp (a logo, a signature: stamp-bot/art.ts), as the card offers to move and
// size it (card.ts markRow). places = where it may stand on this kind, with their Hebrew names, the current one on;
// [] = it is the whole stamp (no text to stand by). size = 's' | 'm' | 'l'
export type StampMark = { places: { key: string; label: string; on: boolean }[]; size: string }

export type Stamp = {
  svg: string
  form: string // the clean form as JSON - sent back with the next correction and with an ink change
  kind: string // 'rect' | 'status' | 'round' | 'square'
  size: string // the size it was drawn in, '38x14'
  ink: string // a key of the site's INK_COLORS
  frame: boolean | null // a rect stamp: drawn with a frame or not. null = not the customer's choice (always framed)
  // the visible products the customer may order THIS text on, with a price, cheapest size first: those of the size it
  // is drawn in, of the size 'auto' gives, and of the fitting size just under that (card.ts offered). a body of another
  // size than `size` is ordered only after the form is redrawn pinned to it. empty = nothing to order right now
  bodies: Body[]
  // the types the same text draws in (card.ts typesOf), the current one among them, in the order the row "חותמת"
  // lists them: the current type as its bodies, another kind as its own bodies, another family as one chip. missing
  // or no other type than the current = the row lists the bodies only (a template that locks the kind, or nothing
  // else draws it)
  types?: StampType[]
  // every style of the stamp's kind, the current one among them (card.ts stylesOf). missing = no style row (a kind
  // with one style, a template that locks the look, a stamp that does not draw ok)
  styles?: StampStyle[]
  // the attached drawing, when the stamp has one and it is loaded. missing = none (or one that was not found: then the
  // stamp is not orderable and its remedy says to attach it again)
  mark?: StampMark
  // a dater's date window, as fractions of the stamp's width and height (x, y from its left and top edges): the card shows
  // a sample date there on screen only - it is never part of `svg`, which becomes the production drawing.
  // missing = not a dater. its presence also says the stamp stands on a dater's body (Body.kind 'date')
  band?: { x: number; y: number; w: number; h: number }
  // the stamp's QR code (stamp-bot/qr.ts). text = what it holds, exactly as the customer wrote it: the card shows it,
  // since a code cannot be checked by looking at it. box = where the drawing has the code, as fractions of the stamp's
  // width and height (x, y from its left and top edges), n = its modules on a side - both missing when no code could be
  // drawn (the text is too long: the stamp is not orderable). places = where it may stand on this kind, by their Hebrew
  // names, the current one on; [] = one place only. missing = the stamp has no QR code (and takes a logo instead)
  qr?: { text: string; box?: { x: number; y: number; w: number; h: number }; n?: number; places: { key: string; label: string; on: boolean }[] }
  orderable: boolean // false = this drawing must not be ordered yet (text too crowded, a detail still missing, a number to confirm)
  why: string // when not orderable: one short Hebrew sentence for the customer saying what to fix. '' otherwise
  remedy?: Remedy // when not orderable: what the card offers under `why` to fix it
  // a lawyer's or a doctor's stamp (templates "lawyer", "doctor") whose licence slot is empty: the card offers to add the
  // number ("להוסיף מספר רישיון?"). an offer only: it never blocks the order. missing = nothing to offer
  license?: true
}

// what a card that cannot be ordered offers under its reason (card.ts blockOf):
//  missing - the details to fill in, as the reason names them ("שם, טלפון"): the correction box asks for them
//  confirm - the numbers to confirm as they stand: a button confirms them without the model
//  dense   - the text is crowded in the size it is pinned to; bigger = a larger size with a product exists to redraw in
//  other   - too much text for the kind, or nothing to print: only the correction box
//  art     - the attached drawing was not found on the server: the card's attach button attaches it again
export type Remedy = { kind: 'missing'; items: string } | { kind: 'confirm'; numbers: string[] } | { kind: 'dense'; bigger: boolean } | { kind: 'other' } | { kind: 'art' }

// one turn of one stamp's conversation. stamp is null when the bot only answered in words.
// same = the stamp did not change this turn (the bot answered a question, asked one, or could not read the message):
// `stamp` is the one the customer sent, and the card shows `text` with its answer box open
export type CardResult = { err: true; msg: string } | { err: false; text: string; stamp: Stamp | null; same?: true }

// "continue to order": what the browser asks for per card, and the cart line the server builds for it.
// the line is built on the server because only it can redraw the form and read the catalog
export type LineAsk = { form: string; slug: string; ink: string; quantity: number }
// the same ask with the id of the card it came from, so a stamp that cannot be ordered is marked on its own card
export type OrderAsk = LineAsk & { id: string }
// msg = why that card's stamp cannot be ordered
export type CardMiss = { id: string; msg: string }

export type CartLine = {
  productSlug: string
  productName: string // the catalog title: the studio, the reports and the order keep it
  // the body's name on the card (Body.short, "עגול 40"): the cart and the checkout name the line by it before the
  // catalog title (lib/line-name.ts). missing = the same as the title. shown only: the order takes its own from the slug
  cardName?: string
  modelId: string
  size: string // as the site prints a product's size
  design: Design // the envelope: product size and shape, no elements, no border, inkColor, and bot.form
  previewSvg: string // the bot's drawing, in the chosen ink
  ink: Design['inkColor']
  quantity: number
  unitPrice: number // the product's list price; the cart prices the line through the site's engine
}

// cards: the stamps that did not go through, by card. msg: the line under the summary bar
export type LinesResult = { err: true; msg: string; cards?: CardMiss[] } | { err: false; lines: CartLine[] }
