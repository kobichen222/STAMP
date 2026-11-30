// The card name of an order line, worked out on the server: the name the bot card gave the product the stamp is
// ordered on ("עגול 40"), which the customer reads before the catalog title from the cart on (lib/line-name.ts).
// The cart lives in the browser, so a name it sends is never printed: the checkout, the staff's replacement of a line
// and the abandoned-cart e-mail all ask here, from the product slug, as they take productName from the catalog.
// Server only: it reads the catalog (families.ts)
import type { Design } from '@/designer/types'
import { bodyOf, drawableProduct, productSurface } from './families'

// the card name of a product, as the card's row "חותמת" names its chip (Body.short). '' = none: the product is not
// drawable now, or its card name is its catalog title
export function cardNameOf(slug: unknown): string {
  const p = drawableProduct(slug)
  const s = p ? productSurface(p.slug) : null
  if (!p || !s) return ''
  const short = bodyOf(p, s).short.trim()
  return short && short !== p.title ? short : ''
}

// the card name of a line: only a line made on the bot card (design.bot) has one. a line designed in the editor is
// named by its catalog title alone, whatever product it is on
export function lineCardName(slug: unknown, design: unknown): string {
  const bot = design && typeof design === 'object' ? (design as Partial<Design>).bot : undefined
  return bot && typeof bot === 'object' ? cardNameOf(slug) : ''
}
