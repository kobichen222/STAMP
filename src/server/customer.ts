import 'server-only';
import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import type { CartItem } from '@/lib/cart-store';
import type { SavedDesign } from '@/lib/designs-store';
import { lineName } from '@/lib/line-name';
import { ME_LIMITS, type CheckoutDraft, type MeOrder, type MeState, type MeWrite, type MeWriteResult } from '@/lib/me-types';
import { normalizePhone } from '@/lib/phone';
import { EMAIL, saveCart, type CartSnapshotItem } from './abandoned';
import type { Order } from './orders/types';
import { db } from './store/neon';

/**
 * The customer this device is (docs/SYSTEM_PLAN.md, phase 2). The device cookie holds 32 random bytes; the server
 * keeps only their SHA-256 (s2g_sessions), so a database copy cannot be turned into a working cookie. The cookie is
 * made on the first write only: a visit alone creates nothing.
 */
export const DEVICE_COOKIE = 's2g_device';
const DEVICE_MAX_AGE = 60 * 60 * 24 * 365;

type Row = Record<string, unknown>;

const hash = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

/** The customer of this device's cookie, or null. No cookie: no database access. */
export async function currentCustomer(): Promise<string | null> {
  const token = (await cookies()).get(DEVICE_COOKIE)?.value;
  if (!token) return null;
  const sql = await db();
  const [r] = await sql`select customer_id from s2g_sessions where token_hash = ${hash(token)}`;
  return r ? String(r.customer_id) : null;
}

/** This device's customer; without one (no cookie, or a cookie whose session is gone) a new customer, session and cookie. */
export async function ensureCustomer(): Promise<string> {
  const known = await currentCustomer();
  if (known) return known;
  const id = `CUS-${crypto.randomBytes(6).toString('hex')}`;
  const token = crypto.randomBytes(32).toString('base64url');
  const sql = await db();
  await sql`with c as (insert into s2g_customers (id) values (${id}) returning id)
    insert into s2g_sessions (token_hash, customer_id) select ${hash(token)}, id from c`;
  (await cookies()).set(DEVICE_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: DEVICE_MAX_AGE,
  });
  return id;
}

/** "This is not me": the device forgets the customer. The customer's data stays on the server. */
export async function forgetDevice(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(DEVICE_COOKIE)?.value;
  if (token) {
    const sql = await db();
    await sql`delete from s2g_sessions where token_hash = ${hash(token)}`;
  }
  jar.delete({ name: DEVICE_COOKIE, path: '/' });
}

/** Phone (normalizePhone) and e-mail (trimmed, lower case) as unverified contacts of the customer. */
export async function addContacts(customerId: string, c: { phone?: string; email?: string }): Promise<void> {
  const phone = normalizePhone(c.phone);
  const email = c.email?.trim().toLowerCase() || null;
  if (!phone && !email) return;
  const sql = await db();
  await sql`insert into s2g_customer_contacts (customer_id, kind, value)
    select ${customerId}::text, x.kind, x.value from (values ('phone', ${phone}::text), ('email', ${email}::text)) x(kind, value)
    where x.value is not null
    on conflict do nothing`;
}

/** GET /api/me/: the customer's cart, draft, designs and orders. A customer that is gone reads as unknown. */
export async function getState(customerId: string): Promise<MeState> {
  const sql = await db();
  const [customer, designs, orders, items] = (await sql.transaction([
    sql.query(`select cart, draft from s2g_customers where id = $1`, [customerId]),
    sql.query(`select design from s2g_designs where customer_id = $1 order by updated_at desc`, [customerId]),
    sql.query(`select id, token, created_at, total, status, ship_method from s2g_orders where customer_id = $1 and deleted_at is null order by created_at desc`, [customerId]),
    sql.query(
      `select i.order_id, i.id, i.product_name, i.card_name, i.size, i.quantity from s2g_order_items i join s2g_orders o on o.id = i.order_id
       where o.customer_id = $1 and o.deleted_at is null order by i.order_id, i.position`,
      [customerId],
    ),
  ])) as Row[][];
  const c = customer[0];
  if (!c) return { known: false };
  const lines = new Map<string, MeOrder['items']>();
  for (const i of items) {
    const list = lines.get(String(i.order_id)) ?? [];
    list.push({ id: String(i.id), name: lineName({ productName: String(i.product_name), cardName: i.card_name as string | null }), size: String(i.size), quantity: Number(i.quantity) });
    lines.set(String(i.order_id), list);
  }
  return {
    known: true,
    customerId,
    cart: (Array.isArray(c.cart) ? c.cart : []) as CartItem[],
    draft: (c.draft as CheckoutDraft | null) ?? null,
    designs: designs.map((r) => r.design as SavedDesign),
    orders: orders.map((o) => ({
      id: String(o.id),
      token: String(o.token ?? ''),
      createdAt: new Date(o.created_at as string).toISOString(),
      total: Number(o.total),
      status: String(o.status),
      shippingMethod: (o.ship_method as string | null) ?? null,
      items: lines.get(String(o.id)) ?? [],
    })),
  };
}

/** A write the server refuses as a whole (the route answers with `status`). */
export class MeWriteError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/**
 * POST /api/me/: cart and draft replaced whole, designs put or deleted one by one (a design without a usable id or
 * over ME_LIMITS.designChars is refused alone, by its id), remembered orders attached when the token matches and the
 * order has no customer. One transaction; then the cart reminder row (remind()).
 */
export async function write(customerId: string, w: MeWrite): Promise<MeWriteResult> {
  if (w.cart && w.cart.length > ME_LIMITS.cartLines) throw new MeWriteError(`more than ${ME_LIMITS.cartLines} cart lines`);
  const rejected: string[] = [];
  const puts = new Map<string, SavedDesign>();
  for (const d of w.designs?.put ?? []) {
    const id = (d as { id?: unknown } | null)?.id;
    if (typeof id !== 'string') continue; // nothing to name it by
    if (!id || id.length > 80 || JSON.stringify(d).length > ME_LIMITS.designChars) rejected.push(id);
    else puts.set(id, d);
  }
  const deletes = (w.designs?.delete ?? []).filter((id) => typeof id === 'string');
  const orders = (w.orders ?? []).filter((o) => typeof o?.id === 'string' && typeof o?.token === 'string');

  const sql = await db();
  const queries = [];
  if (w.cart) queries.push(sql.query(`update s2g_customers set cart = $2::jsonb where id = $1`, [customerId, JSON.stringify(w.cart)]));
  if (w.draft) queries.push(sql.query(`update s2g_customers set draft = $2::jsonb where id = $1`, [customerId, JSON.stringify(w.draft)]));
  if (puts.size) {
    queries.push(
      sql.query(
        `insert into s2g_designs (customer_id, id, design) select $1, d->>'id', d from jsonb_array_elements($2::jsonb) d
         on conflict (customer_id, id) do update set design = excluded.design, updated_at = now()`,
        [customerId, JSON.stringify([...puts.values()])],
      ),
    );
  }
  if (deletes.length) queries.push(sql.query(`delete from s2g_designs where customer_id = $1 and id = any($2::text[])`, [customerId, deletes]));
  const attachAt = queries.length;
  if (orders.length) {
    queries.push(
      sql.query(
        `update s2g_orders o set customer_id = $1 from unnest($2::text[], $3::text[]) as x(id, token)
         where o.id = x.id and o.token = x.token and o.customer_id is null and o.deleted_at is null returning o.id`,
        [customerId, orders.map((o) => o.id), orders.map((o) => o.token)],
      ),
    );
  }
  const results = queries.length ? ((await sql.transaction(queries)) as Row[][]) : [];
  const attached = orders.length ? results[attachAt].map((r) => String(r.id)) : [];

  await remind(customerId, w).catch((e) => console.error('[me] cart reminder', e));
  return { ok: true, customerId, rejected, attached };
}

/** The reminder's copy of a cart line, as the checkout used to send it (a bot drawing alone is too large to keep). */
function snapshot(cart: CartItem[]): CartSnapshotItem[] {
  return cart
    .filter((i) => i && typeof i.productName === 'string')
    .map((i) => ({
      productSlug: i.productSlug,
      productName: i.productName,
      modelId: i.modelId,
      size: i.size,
      design: i.design,
      ink: i.ink,
      bodyColor: i.bodyColor,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      addons: i.addons as Record<string, number> | undefined,
      previewSvg: !i.design?.bot && typeof i.previewSvg === 'string' && i.previewSvg.length < 80000 ? i.previewSvg : undefined,
    }));
}

/**
 * The cart reminder row (s2g_carts, abandoned.ts), kept by the server from the customer's own cart and draft:
 * - a draft with a valid e-mail and a non-empty cart, or `checkout: true` (the checkout opened): saveCart with the
 *   customer's cart_lead_id, or a new id when there is none or its row was already sent or converted;
 * - a cart alone updates the live row when there is one, and never starts one: a returning customer who only adds
 *   a stamp to the cart did not "start an order".
 */
async function remind(customerId: string, w: MeWrite): Promise<void> {
  const fromDraft = !!w.draft && EMAIL.test(w.draft.email?.trim() ?? '');
  if (!fromDraft && !w.checkout && !w.cart) return;
  const sql = await db();
  const [c] = await sql`select c.cart, c.draft, c.cart_lead_id, l.id as lead, (l.sent_at is not null or l.converted_order is not null) as lead_done
    from s2g_customers c left join s2g_carts l on l.id = c.cart_lead_id where c.id = ${customerId}`;
  if (!c) return;
  const cart = (Array.isArray(c.cart) ? c.cart : []) as CartItem[];
  const items = snapshot(cart);
  if (!items.length) return;
  const total = cart.reduce((s, i) => s + (Number(i.unitPrice) || 0) * (Number(i.quantity) || 0), 0);
  if (fromDraft || w.checkout) {
    const draft = (c.draft ?? {}) as CheckoutDraft;
    const email = draft.email?.trim() ?? '';
    if (!EMAIL.test(email)) return;
    let id = c.cart_lead_id && !c.lead_done ? String(c.cart_lead_id) : '';
    if (!id) {
      id = `cl-${crypto.randomBytes(12).toString('hex')}`;
      await sql`update s2g_customers set cart_lead_id = ${id} where id = ${customerId}`;
    }
    await saveCart({ id, email, name: draft.name?.trim() || undefined, phone: draft.phone?.trim() || undefined, items, total: total || undefined, customerId });
  } else if (c.lead && !c.lead_done) {
    await sql`update s2g_carts set items = ${JSON.stringify(items)}::jsonb, total = ${total || null}, updated_at = now()
      where id = ${String(c.cart_lead_id)} and sent_at is null and converted_order is null`;
  }
}

/**
 * POST /api/orders/: the new order becomes this device's customer's (a cookie is made when there is none), its phone
 * and e-mail become the customer's contacts and the server cart is emptied, in one statement. Only an order without
 * a customer is taken: a retry of the same checkout from another device does not move it, and leaves that device's
 * customer as it was.
 */
export async function takeOrder(order: Pick<Order, 'id' | 'customer'>): Promise<void> {
  const customerId = await ensureCustomer();
  const sql = await db();
  await sql`with o as (
      update s2g_orders set customer_id = ${customerId} where id = ${order.id} and customer_id is null returning id
    ), mine as (
      select 1 from o union all select 1 from s2g_orders where id = ${order.id} and customer_id = ${customerId}
    ), k as (
      insert into s2g_customer_contacts (customer_id, kind, value)
      select ${customerId}::text, x.kind, x.value from (values ('phone', ${normalizePhone(order.customer.phone)}::text), ('email', ${order.customer.email?.trim().toLowerCase() || null}::text)) x(kind, value)
      where x.value is not null and exists (select 1 from mine)
      on conflict do nothing
    ), e as (
      update s2g_customers set cart = '[]'::jsonb where id = ${customerId} and exists (select 1 from mine)
    )
    select exists (select 1 from mine) as mine`;
}
