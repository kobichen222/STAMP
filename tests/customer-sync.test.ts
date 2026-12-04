/**
 * POST and GET /api/me/ (src/lib/me-types.ts): cart and draft replaced whole, designs put and deleted one by one,
 * remembered orders attached only with their token and only when no customer has them, and the size limits.
 * Runs on a database of this file; e-mails are captured, WhatsApp does nothing, cookies live in a test jar.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDatabase } from './helpers/test-db';

const jar = vi.hoisted(() => {
  const values = new Map<string, { value: string; options?: Record<string, unknown> }>();
  return {
    values,
    api: {
      get: (name: string) => (values.has(name) ? { name, value: values.get(name)!.value } : undefined),
      set: (name: string, value: string, options?: Record<string, unknown>) => void values.set(name, { value, options }),
      delete: (o: string | { name: string }) => void values.delete(typeof o === 'string' ? o : o.name),
    },
  };
});
vi.mock('next/headers', () => ({ cookies: async () => jar.api }));
vi.mock('@/lib/mail', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/mail')>()), sendMail: vi.fn(async () => undefined) }));
vi.mock('@/server/whatsapp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/whatsapp')>()),
  whatsappCustomer: vi.fn(async () => false),
  whatsappStaff: vi.fn(async () => 0),
}));

import { GET, POST } from '@/app/api/me/route';
import { designerModelForProduct } from '@/designer/models';
import { getProduct } from '@/lib/content';
import { ME_LIMITS } from '@/lib/me-types';
import { DEVICE_COOKIE } from '@/server/customer';
import { checkoutSchema, createOrder } from '@/server/orders/service';
import type { Order } from '@/server/orders/types';
import { db } from '@/server/store/neon';
import { cleanForm } from '@/stamp-bot/form';
import { botLine } from '@/stamp-bot/order';

useTestDatabase();

const saved: Record<string, string | undefined> = {};
const CLEAR = ['RESEND_API_KEY', 'SMTP_HOST', 'GREEN_API_INSTANCE', 'MANUAL_PAYMENT_AUTO_PRODUCTION', 'VERCEL', 'PAYMENT_PROVIDER'];
beforeAll(() => {
  for (const k of CLEAR) saved[k] = process.env[k];
  for (const k of CLEAR) delete process.env[k];
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

beforeEach(() => jar.values.clear());

const line = (id: string, quantity = 1) => ({ id, productSlug: 'p', productName: 'חותמת', modelId: 'm', size: '38x14', design: { elements: [] }, previewSvg: '<svg/>', ink: 'black', quantity, unitPrice: 89, addedAt: '2026-12-01T10:00:00.000Z' });
const design = (id: string, name = 'שלי', extra: Record<string, unknown> = {}) => ({ id, name, productName: 'חותמת', size: '38x14', design: { elements: [] }, previewSvg: '<svg/>', updatedAt: '2026-12-01T10:00:00.000Z', versions: [], ...extra });

const send = (body: string) => POST(new Request('http://localhost/api/me/', { method: 'POST', headers: { 'x-forwarded-for': crypto.randomUUID() }, body }));
const post = async (body: unknown) => {
  const r = await send(JSON.stringify(body));
  return { status: r.status, body: await r.json() };
};
const read = async () => (await GET()).json();
const count = async (table: string) => Number((await (await db()).query(`select count(*)::int as n from ${table}`))[0].n);

const SLUG = 'חותמת-פרינט-20';
async function order(): Promise<Order> {
  const model = designerModelForProduct(getProduct(SLUG)!)!;
  const form = JSON.stringify(cleanForm({ tmpl: 'written', kind: 'rect', size: `${model.width}x${model.height}`, written: [{ text: 'יוסי כהן', level: 1 }] }));
  const l = botLine({ form, slug: SLUG, ink: 'black', quantity: 1 });
  if (typeof l === 'string') throw new Error(l);
  return createOrder(
    checkoutSchema.parse({
      idempotencyKey: `test-${crypto.randomBytes(6).toString('hex')}`,
      customer: { name: 'בדיקה בדיקה', phone: '0501234567', email: 'sync@example.com' },
      shipping: { method: 'pickup' },
      items: [{ productSlug: l.productSlug, design: l.design, ink: l.ink, quantity: 1 }],
    }),
  );
}

/** Switches the jar to another device: its own cookie, or none. */
const device = (cookie?: string) => {
  jar.values.clear();
  if (cookie) jar.api.set(DEVICE_COOKIE, cookie);
};
const cookieNow = () => jar.values.get(DEVICE_COOKIE)!.value;

describe('POST then GET', () => {
  it('cart, draft and designs come back as written; cart and draft are replaced whole', async () => {
    const draft = { name: 'דנה לוי', phone: '050-1234567', email: 'dana@example.com', company: 'לוי בע"מ', companyId: '512345678', street: 'הרצל 1', city: 'תל אביב', zip: '6100000', b2b: true };
    const w = await post({ cart: [line('c-1'), line('c-2', 3)], draft, designs: { put: [design('d-1'), design('d-2')] } });
    expect(w).toEqual({ status: 200, body: { ok: true, customerId: expect.any(String), rejected: [], attached: [] } });
    let s = await read();
    expect(s).toMatchObject({ known: true, customerId: w.body.customerId, cart: [line('c-1'), line('c-2', 3)], draft, orders: [] });
    expect(s.designs.map((d: { id: string }) => d.id).sort()).toEqual(['d-1', 'd-2']);

    // the cart and the draft are replaced, not merged; a design put again is updated, one deleted is gone
    await post({ cart: [line('c-3')], draft: { name: 'דנה' }, designs: { put: [design('d-1', 'חדש')], delete: ['d-2', 'not-there'] } });
    s = await read();
    expect(s.cart).toEqual([line('c-3')]);
    expect(s.draft).toEqual({ name: 'דנה' });
    expect(s.designs).toEqual([design('d-1', 'חדש')]);

    // an emptied cart is kept empty
    await post({ cart: [] });
    expect((await read()).cart).toEqual([]);
  });

  it('unknown draft fields are not stored', async () => {
    await post({ draft: { name: 'א', notes: 'not kept', poNumber: '7' } });
    expect((await read()).draft).toEqual({ name: 'א' });
  });
});

describe('attaching remembered orders', () => {
  it('attaches only an order whose token matches and that has no customer; GET lists it with its lines', async () => {
    const [mine, other, taken] = [await order(), await order(), await order()];

    // another device takes `taken` first
    device();
    expect((await post({ orders: [{ id: taken.id, token: taken.token }] })).body.attached).toEqual([taken.id]);
    const otherCustomer = (await read()).customerId;

    device();
    const r = await post({
      orders: [
        { id: mine.id, token: mine.token },
        { id: other.id, token: 'x'.repeat(other.token.length) },
        { id: taken.id, token: taken.token },
        { id: 'ORD-NONE', token: 'nothing' },
      ],
    });
    expect(r.body.attached).toEqual([mine.id]);
    const s = await read();
    expect(s.orders).toEqual([
      { id: mine.id, token: mine.token, createdAt: new Date(mine.createdAt).toISOString(), total: mine.total, status: mine.status, shippingMethod: mine.shipping.method, items: [{ id: '1', name: expect.any(String), size: mine.items[0].size, quantity: 1 }] },
    ]);
    expect(s.orders[0].items[0].name).toContain(mine.items[0].productName);

    const owners = await (await db()).query(`select id, customer_id from s2g_orders where id = any($1::text[]) order by id`, [[mine.id, other.id, taken.id]]);
    expect(Object.fromEntries(owners.map((o) => [o.id, o.customer_id]))).toEqual({ [mine.id]: r.body.customerId, [other.id]: null, [taken.id]: otherCustomer });

    // attaching again changes nothing and attaches nothing
    expect((await post({ orders: [{ id: mine.id, token: mine.token }] })).body.attached).toEqual([]);
  }, 60_000);

  it('a customer sees only its own orders', async () => {
    const o = await order();
    device();
    await post({ orders: [{ id: o.id, token: o.token }] });
    const owner = cookieNow();
    device();
    await post({ cart: [] });
    expect((await read()).orders).toEqual([]);
    device(owner);
    expect((await read()).orders.map((x: { id: string }) => x.id)).toEqual([o.id]);
  }, 60_000);
});

describe('limits', () => {
  it(`a cart over ${ME_LIMITS.cartLines} lines is refused whole, before any customer is made`, async () => {
    await db();
    const before = await count('s2g_customers');
    const r = await post({ cart: Array.from({ length: ME_LIMITS.cartLines + 1 }, (_, i) => line(`c-${i}`)) });
    expect(r.status).toBe(400);
    expect(jar.values.has(DEVICE_COOKIE)).toBe(false);
    expect(await count('s2g_customers')).toBe(before);
    expect((await post({ cart: Array.from({ length: ME_LIMITS.cartLines }, (_, i) => line(`c-${i}`)) })).status).toBe(200);
  });

  it('a body over the limit is refused with 413, a body that is not JSON or not the shape with 400', async () => {
    expect((await send(JSON.stringify({ draft: { name: 'x'.repeat(ME_LIMITS.bodyChars) } }))).status).toBe(413);
    expect((await send('{not json')).status).toBe(400);
    expect((await post({ cart: 'nope' })).status).toBe(400);
    expect((await post({ checkout: false })).status).toBe(400);
    expect((await post({ orders: [{ id: 1, token: 'x' }] })).status).toBe(400);
  });

  it('a design too large or with a bad id is refused alone; the rest of the write goes through', async () => {
    const big = design('d-big', 'גדול', { previewSvg: 'x'.repeat(ME_LIMITS.designChars) });
    const longId = design('d'.repeat(81));
    const r = await post({ cart: [line('c-1')], designs: { put: [big, longId, design(''), design('d-ok')] } });
    expect(r.status).toBe(200);
    expect(r.body.rejected).toEqual(['d-big', 'd'.repeat(81), '']);
    const s = await read();
    expect(s.designs.map((d: { id: string }) => d.id)).toEqual(['d-ok']);
    expect(s.cart).toEqual([line('c-1')]);
  });
});
