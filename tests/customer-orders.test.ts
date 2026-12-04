/**
 * POST /api/orders/ and the device's customer (docs/SYSTEM_PLAN.md phase 2): the new order takes the customer (a
 * cookie is made when there is none), its phone and e-mail become the customer's contacts and the server cart is
 * emptied; a retry with the same key from another device moves nothing. Manual payment, e-mails captured, WhatsApp
 * off, cookies in a test jar, after() run at once.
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
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (f: () => unknown) => void Promise.resolve().then(f).catch(() => undefined),
}));
vi.mock('@/lib/mail', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/mail')>()), sendMail: vi.fn(async () => undefined) }));
vi.mock('@/server/whatsapp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/whatsapp')>()),
  whatsappCustomer: vi.fn(async () => false),
  whatsappStaff: vi.fn(async () => 0),
}));

import { GET as me, POST as meWrite } from '@/app/api/me/route';
import { POST as checkout } from '@/app/api/orders/route';
import { designerModelForProduct } from '@/designer/models';
import { getProduct } from '@/lib/content';
import { DEVICE_COOKIE } from '@/server/customer';
import { db } from '@/server/store/neon';
import { cleanForm } from '@/stamp-bot/form';
import { botLine } from '@/stamp-bot/order';

useTestDatabase();

const saved: Record<string, string | undefined> = {};
const CLEAR = ['RESEND_API_KEY', 'SMTP_HOST', 'GREEN_API_INSTANCE', 'MANUAL_PAYMENT_AUTO_PRODUCTION', 'VERCEL', 'PAYMENT_PROVIDER'];
beforeAll(() => {
  for (const k of CLEAR) saved[k] = process.env[k];
  for (const k of CLEAR) delete process.env[k];
  process.env.PAYMENT_PROVIDER = 'manual';
});
afterAll(() => {
  delete process.env.PAYMENT_PROVIDER;
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

beforeEach(() => jar.values.clear());

const SLUG = 'חותמת-פרינט-20';
const LINE = { id: 'c-1', productSlug: 'p', productName: 'חותמת', modelId: 'm', size: '38x14', design: { elements: [] }, previewSvg: '<svg/>', ink: 'black', quantity: 1, unitPrice: 89, addedAt: '2026-12-01T10:00:00.000Z' };

function body(key = `test-${crypto.randomBytes(6).toString('hex')}`) {
  const model = designerModelForProduct(getProduct(SLUG)!)!;
  const form = JSON.stringify(cleanForm({ tmpl: 'written', kind: 'rect', size: `${model.width}x${model.height}`, written: [{ text: 'יוסי כהן', level: 1 }] }));
  const l = botLine({ form, slug: SLUG, ink: 'black', quantity: 1 });
  if (typeof l === 'string') throw new Error(l);
  return {
    idempotencyKey: key,
    customer: { name: 'בדיקה בדיקה', phone: '050-123-4567', email: ' Buyer@Example.com ' },
    shipping: { method: 'pickup' },
    items: [{ productSlug: l.productSlug, design: l.design, ink: l.ink, quantity: 1 }],
  };
}

const placeOrder = async (b: object) => {
  const r = await checkout(new Request('http://localhost/api/orders/', { method: 'POST', headers: { 'x-forwarded-for': crypto.randomUUID() }, body: JSON.stringify(b) }));
  expect(r.status).toBe(200);
  return (await r.json()) as { id: string; token: string };
};
const write = async (b: object) =>
  (await (await meWrite(new Request('http://localhost/api/me/', { method: 'POST', headers: { 'x-forwarded-for': crypto.randomUUID() }, body: JSON.stringify(b) }))).json()) as { customerId: string };
const read = async () => (await me()).json();
const ownerOf = async (id: string) => (await (await db()).query(`select customer_id from s2g_orders where id = $1`, [id]))[0].customer_id;
const contactsOf = async (customerId: string) =>
  (await (await db()).query(`select kind, value, verified_at from s2g_customer_contacts where customer_id = $1 order by kind`, [customerId])).map((r) => ({ ...r }));
const cartOf = async (customerId: string) => (await (await db()).query(`select cart from s2g_customers where id = $1`, [customerId]))[0].cart;

describe('an order and the device customer', () => {
  it('the order becomes the customer\'s, its phone and e-mail become unverified contacts, and the server cart empties', async () => {
    const { customerId } = await write({ cart: [LINE] });
    expect(await cartOf(customerId)).toEqual([LINE]);
    const o = await placeOrder(body());
    expect(await ownerOf(o.id)).toBe(customerId);
    expect(await contactsOf(customerId)).toEqual([
      { kind: 'email', value: 'buyer@example.com', verified_at: null },
      { kind: 'phone', value: '0501234567', verified_at: null },
    ]);
    expect(await cartOf(customerId)).toEqual([]);
    expect((await read()).orders.map((x: { id: string }) => x.id)).toEqual([o.id]);

    // a second order with the same phone and e-mail adds no contact twice
    const again = await placeOrder(body());
    expect(await ownerOf(again.id)).toBe(customerId);
    expect(await contactsOf(customerId)).toHaveLength(2);
  }, 60_000);

  it('an order from a device without a cookie makes the customer and the cookie', async () => {
    const o = await placeOrder(body());
    const cookie = jar.values.get(DEVICE_COOKIE);
    expect(cookie?.value).toBeTruthy();
    const s = await read();
    expect(s.known).toBe(true);
    expect(await ownerOf(o.id)).toBe(s.customerId);
    expect(s.orders.map((x: { id: string }) => x.id)).toEqual([o.id]);
  }, 60_000);

  it('a retry with the same key from another device does not move the order, and leaves that customer as it was', async () => {
    const b = body();
    const first = await write({ cart: [] });
    const o = await placeOrder(b);
    expect(await ownerOf(o.id)).toBe(first.customerId);

    jar.values.clear();
    const second = await write({ cart: [LINE] });
    const retry = await placeOrder(b);
    expect(retry.id).toBe(o.id);
    expect(await ownerOf(o.id)).toBe(first.customerId);
    expect(await cartOf(second.customerId)).toEqual([LINE]);
    expect(await contactsOf(second.customerId)).toEqual([]);
    // and the other customer's order is not listed here
    expect((await read()).orders).toEqual([]);
  }, 60_000);
});
