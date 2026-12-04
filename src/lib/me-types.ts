/**
 * The contract of /api/me/ between the browser sync (src/lib/server-sync.ts) and the server
 * (src/app/api/me/route.ts, src/server/customer.ts). The browser keeps a working copy; the server keeps the data.
 */
import type { CartItem } from './cart-store';
import type { SavedDesign } from './designs-store';

/** What the checkout keeps between visits. Not stored: poNumber, notes, shipping method, coupon. */
export interface CheckoutDraft {
  name?: string;
  phone?: string;
  email?: string;
  company?: string;
  companyId?: string;
  street?: string;
  city?: string;
  zip?: string;
  b2b?: boolean;
}

/** An order as "my orders" lists it: no drawing; the picture comes from /api/orders/{id}/preview/?t=…&i=…&format=png. */
export interface MeOrder {
  id: string;
  token: string;
  createdAt: string;
  total: number;
  status: string;
  /** For the status label: a pickup order that is ready reads "ready for pickup". */
  shippingMethod: string | null;
  items: { id: string; name: string; size: string; quantity: number }[];
}

/** GET /api/me/. Without the device cookie the server answers `{ known: false }` and does not touch the database. */
export type MeState =
  | { known: false }
  | { known: true; customerId: string; cart: CartItem[]; draft: CheckoutDraft | null; designs: SavedDesign[]; orders: MeOrder[] };

/**
 * POST /api/me/: one write with any mix of these. The first write creates the customer, the device row and the
 * cookie. `cart` and `draft` replace the stored ones whole; designs are put or deleted one by one.
 * `orders` attaches orders this browser remembers (id + token) when the token matches and the order has no customer.
 * `checkout: true` says the checkout was opened with a valid email and a non-empty cart (saves the cart reminder row).
 */
export interface MeWrite {
  cart?: CartItem[];
  draft?: CheckoutDraft;
  designs?: { put?: SavedDesign[]; delete?: string[] };
  orders?: { id: string; token: string }[];
  checkout?: true;
}

/** The answer to POST /api/me/. `rejected`: design ids refused (too large or invalid); `attached`: order ids now this customer's. */
export interface MeWriteResult {
  ok: true;
  customerId: string;
  rejected: string[];
  attached: string[];
}

/** Limits shared by both sides. */
export const ME_LIMITS = {
  cartLines: 50,
  /** One design (with its versions), as JSON characters. To be confirmed by measuring a design with 20 versions and a logo. */
  designChars: 3_000_000,
  /** One whole POST body, as characters. */
  bodyChars: 8_000_000,
} as const;
