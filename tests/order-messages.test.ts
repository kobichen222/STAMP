/**
 * Order messages (s2g_messages, docs/ORDER_MODEL.md section 4, R13): each key is claimed by one sender, sent at most
 * once, a failed one is sent again by the next attempt (resend, the next payment failure), and a reminder that should
 * not go out is simply not claimed. Behaviour changes stated here: a failed 'payment.failed:staff' alert is retried;
 * a reminder skipped for an unsubscribed customer leaves no message row (it used to be recorded as if sent).
 * Runs on a database of this file; e-mails are captured, WhatsApp does nothing.
 */
import crypto from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDatabase } from './helpers/test-db';

const ctl = vi.hoisted(() => ({ mails: [] as { to?: string[]; subject: string; html: string }[], failStaff: 0 }));
vi.mock('@/lib/mail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mail')>()),
  sendMail: vi.fn(async (m: { to?: string[]; subject: string; html: string }) => {
    // the next `failStaff` studio e-mails fail (a mail provider outage)
    if (!m.to && ctl.failStaff > 0) {
      ctl.failStaff--;
      throw new Error('mail provider down');
    }
    ctl.mails.push(m);
  }),
}));
const wa = vi.hoisted(() => ({ customer: vi.fn(async () => true), staff: vi.fn(async () => 1) }));
vi.mock('@/server/whatsapp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/whatsapp')>()),
  whatsappCustomer: wa.customer,
  whatsappStaff: wa.staff,
}));

import { designerModelForProduct } from '@/designer/models';
import { getProduct } from '@/lib/content';
import { GET as restoreLink } from '@/app/api/cart-lead/route';
import { listCarts, saveCart, sweepAbandoned, unsubscribeCart } from '@/server/abandoned';
import { write } from '@/server/customer';
import { closeLocalPool } from '@/server/store/local-pg';
import { notify } from '@/server/notifications';
import { alertPaymentFailedOnce, checkoutSchema, createOrder, loadOrder, resendOrderEmails } from '@/server/orders/service';
import type { Order } from '@/server/orders/types';
import { db } from '@/server/store/neon';
import { listMessages } from '@/server/store/orders';
import { cleanForm } from '@/stamp-bot/form';
import { botLine } from '@/stamp-bot/order';

useTestDatabase();

const saved: Record<string, string | undefined> = {};
const CLEAR = ['RESEND_API_KEY', 'SMTP_HOST', 'GREEN_API_INSTANCE', 'GREEN_API_TOKEN', 'WHATSAPP_ADMIN_TO', 'WHATSAPP_CUSTOMER', 'MANUAL_PAYMENT_AUTO_PRODUCTION', 'VERCEL', 'PAYMENT_PROVIDER'];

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

beforeEach(() => {
  ctl.mails.length = 0;
  ctl.failStaff = 0;
  wa.customer.mockClear();
  wa.staff.mockClear();
});

const SLUG = 'חותמת-פרינט-20';

/** A card order (Tranzila by default) or a manual one (announced at once), with its own e-mail. */
async function order(manual = false, email = `c-${crypto.randomBytes(4).toString('hex')}@example.com`): Promise<Order> {
  const model = designerModelForProduct(getProduct(SLUG)!)!;
  const form = JSON.stringify(cleanForm({ tmpl: 'written', kind: 'rect', size: `${model.width}x${model.height}`, written: [{ text: 'יוסי כהן', level: 1 }] }));
  const l = botLine({ form, slug: SLUG, ink: 'black', quantity: 1 });
  if (typeof l === 'string') throw new Error(l);
  if (manual) process.env.PAYMENT_PROVIDER = 'manual';
  try {
    return await createOrder(
      checkoutSchema.parse({
        idempotencyKey: `test-${crypto.randomBytes(6).toString('hex')}`,
        customer: { name: 'בדיקה בדיקה', phone: '0501234567', email },
        shipping: { method: 'pickup' },
        items: [{ productSlug: l.productSlug, design: l.design, ink: l.ink, quantity: 1 }],
      }),
    );
  } finally {
    delete process.env.PAYMENT_PROVIDER;
  }
}

const statusOf = async (id: string, key: string) => (await listMessages(id)).find((m) => m.key === key)?.status;

describe('notify and resend', () => {
  it('each recipient gets "order received" once; resend sends nothing more', async () => {
    const o = await order(true);
    expect(o.notificationsSent).toEqual(expect.arrayContaining(['order.created:customer', 'order.created:staff']));
    const sent = ctl.mails.length;
    expect(sent).toBeGreaterThanOrEqual(2);
    expect(await resendOrderEmails(o, 'admin')).toBe(0);
    expect(await notify(o, 'order.created')).toEqual([]);
    expect(ctl.mails.length).toBe(sent);
    expect((await loadOrder(o.id))!.audit.filter((a) => a.action === 'emails_resent').map((a) => a.note)).toEqual(['0 נשלחו']);
  }, 60_000);

  it('a failed studio e-mail is recorded as failed, and resend sends it (only it)', async () => {
    ctl.failStaff = 1;
    const o = await order(true);
    expect(await statusOf(o.id, 'order.created:staff')).toBe('failed');
    expect(await statusOf(o.id, 'order.created:customer')).toBe('sent');
    expect((await listMessages(o.id)).find((m) => m.key === 'order.created:staff')?.error).toContain('mail provider down');
    ctl.mails.length = 0;
    expect(await resendOrderEmails((await loadOrder(o.id))!, 'admin')).toBe(1);
    expect(ctl.mails).toHaveLength(1);
    expect(ctl.mails[0].to).toBeUndefined();
    expect(await statusOf(o.id, 'order.created:staff')).toBe('sent');
    expect((await loadOrder(o.id))!.notificationsSent).toEqual(expect.arrayContaining(['order.created:staff']));
  }, 60_000);

  it('two notify calls at once send each message once', async () => {
    const o = await order();
    const [a, b] = await Promise.all([notify(o, 'order.created'), notify(o, 'order.created')]);
    expect([...a, ...b].sort()).toEqual(['order.created:customer', 'order.created:staff']);
    expect(ctl.mails).toHaveLength(2);
  }, 60_000);

  it('WhatsApp not configured: no WhatsApp message is claimed', async () => {
    const o = await order(true);
    expect((await listMessages(o.id)).some((m) => m.channel === 'whatsapp')).toBe(false);
    expect(wa.customer).not.toHaveBeenCalled();
    expect(wa.staff).not.toHaveBeenCalled();
  }, 60_000);

  it('WhatsApp configured: the customer and staff messages are claimed and recorded with their old ids', async () => {
    process.env.GREEN_API_INSTANCE = '1';
    process.env.GREEN_API_TOKEN = 't';
    process.env.WHATSAPP_ADMIN_TO = '0527654321';
    try {
      const o = await order(true);
      expect(o.notificationsSent).toEqual(expect.arrayContaining(['order.created:customer:wa', 'order.created:staff:wa']));
      expect(wa.customer).toHaveBeenCalledTimes(1);
      expect(wa.staff).toHaveBeenCalledTimes(1);
    } finally {
      delete process.env.GREEN_API_INSTANCE;
      delete process.env.GREEN_API_TOKEN;
      delete process.env.WHATSAPP_ADMIN_TO;
    }
  }, 60_000);
});

describe('payment.failed:staff', () => {
  const alerts = () => ctl.mails.filter((m) => m.subject.startsWith('⚠ תשלום נכשל'));

  it('the notify and return routes report the same decline at once: one alert', async () => {
    const o = await order();
    const sent = await Promise.all([alertPaymentFailedOnce(o, '004', 'תשובת טרנזילה'), alertPaymentFailedOnce(o, '004', 'חזרה מדף התשלום')]);
    expect(sent.filter(Boolean)).toHaveLength(1);
    expect(alerts()).toHaveLength(1);
    expect(await alertPaymentFailedOnce(o, '004', 'תשובת טרנזילה')).toBe(false);
    expect(alerts()).toHaveLength(1);
  }, 60_000);

  it('a failed alert is sent again on the next failure (it used to be lost)', async () => {
    const o = await order();
    ctl.failStaff = 1;
    expect(await alertPaymentFailedOnce(o, '004', 'תשובת טרנזילה')).toBe(false);
    expect(await statusOf(o.id, 'payment.failed:staff')).toBe('failed');
    expect(await alertPaymentFailedOnce(o, '036', 'תשובת טרנזילה')).toBe(true);
    expect(await statusOf(o.id, 'payment.failed:staff')).toBe('sent');
    expect(alerts()).toHaveLength(1);
  }, 60_000);
});

describe('payment.reminder', () => {
  const reminders = (id: string) => ctl.mails.filter((m) => m.subject === `ההזמנה ${id} מחכה לתשלום`);
  /** The order was created half an hour ago (the reminder waits 20 minutes). */
  const age = async (o: Order) => {
    const sql = await db();
    await sql`update s2g_orders set created_at = now() - interval '30 minutes' where id = ${o.id}`;
  };

  it('an unpaid card order gets one reminder, ever', async () => {
    const o = await order();
    await age(o);
    await sweepAbandoned(true);
    expect(reminders(o.id)).toHaveLength(1);
    expect(await statusOf(o.id, 'payment.reminder')).toBe('sent');
    await sweepAbandoned(true);
    expect(reminders(o.id)).toHaveLength(1);
  }, 60_000);

  it('a customer who asked to stop gets none, and no message row is left (the next sweep looks again)', async () => {
    const email = `stop-${crypto.randomBytes(4).toString('hex')}@example.com`;
    const cart = crypto.randomBytes(12).toString('hex');
    await saveCart({ id: cart, email, items: [{ productName: 'חותמת', modelId: 'm', size: '38x14', design: {}, ink: 'black', quantity: 1, unitPrice: 89 }] });
    expect(await unsubscribeCart(cart)).toBe(true);
    const o = await order(false, email);
    await age(o);
    await sweepAbandoned(true);
    expect(reminders(o.id)).toHaveLength(0);
    expect(await statusOf(o.id, 'payment.reminder')).toBeUndefined();
  }, 60_000);

  it('two unpaid orders of one person: only the newest is reminded', async () => {
    const email = `two-${crypto.randomBytes(4).toString('hex')}@example.com`;
    const older = await order(false, email);
    const newer = await order(false, email);
    const sql = await db();
    await sql`update s2g_orders set created_at = now() - interval '40 minutes' where id = ${older.id}`;
    await age(newer);
    await sweepAbandoned(true);
    expect(reminders(newer.id)).toHaveLength(1);
    expect(reminders(older.id)).toHaveLength(0);
    // the next sweep: the older one is still not reminded (the newer one's reminder was sent)
    await sweepAbandoned(true);
    expect(reminders(older.id)).toHaveLength(0);
    expect(await statusOf(older.id, 'payment.reminder')).toBeUndefined();
  }, 60_000);
});

/**
 * The cart reminder row kept by the server from the customer's own writes (POST /api/me/ -> write(), customer.ts),
 * and "stop reminders" kept on the e-mail contact (s2g_customer_contacts.reminders_off_at).
 */
describe('cart reminders from the customer', () => {
  const line = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    productSlug: 'p',
    productName: 'חותמת',
    modelId: 'm',
    size: '38x14',
    design: { elements: [] },
    previewSvg: '<svg/>',
    ink: 'black',
    quantity: 2,
    unitPrice: 89,
    addedAt: '2026-12-01T10:00:00.000Z',
    ...extra,
  });
  // the browser's cart lines and drafts, as POST /api/me/ passes them on
  type W = Parameters<typeof write>[1];
  const put = (id: string, w: object) => write(id, w as W);
  const customer = async () => {
    const id = `CUS-${crypto.randomBytes(6).toString('hex')}`;
    await (await db()).query(`insert into s2g_customers (id) values ($1)`, [id]);
    return id;
  };
  const email = (p: string) => `${p}-${crypto.randomBytes(4).toString('hex')}@example.com`;
  const rowsOf = async (customerId: string) => (await db()).query(`select * from s2g_carts where customer_id = $1 order by updated_at`, [customerId]);
  const leadOf = async (customerId: string) => (await (await db()).query(`select cart_lead_id from s2g_customers where id = $1`, [customerId]))[0].cart_lead_id;
  const cartMails = (to: string) => ctl.mails.filter((m) => m.subject.startsWith('שכחת משהו?') && m.to?.includes(to));
  const age = async (cartId: string) => (await db()).query(`update s2g_carts set updated_at = now() - interval '30 minutes' where id = $1`, [cartId]);

  it('a draft with an e-mail and a cart saves the row, with the customer', async () => {
    const id = await customer();
    const to = email('draft');
    await put(id, { cart: [line('c-1'), line('c-2', { design: { elements: [], bot: { form: '{}' } }, previewSvg: '<svg>bot</svg>' })] });
    expect(await rowsOf(id)).toHaveLength(0);
    await put(id, { draft: { name: 'דנה לוי', phone: '0501234567', email: ` ${to.toUpperCase()} ` } });
    const [row] = await rowsOf(id);
    expect(row).toMatchObject({ id: await leadOf(id), email: to, name: 'דנה לוי', phone: '0501234567', customer_id: id, sent_at: null, converted_order: null });
    expect(row.id).toMatch(/^[\w-]{16,64}$/);
    expect(Number(row.total)).toBe(356);
    expect(row.items.map((i: { productName: string }) => i.productName)).toEqual(['חותמת', 'חותמת']);
    expect(row.items[0].previewSvg).toBe('<svg/>');
    expect(row.items[1].previewSvg).toBeUndefined(); // a bot drawing is not kept
  });

  it('a cart alone never starts a row; it updates the live one', async () => {
    const id = await customer();
    await put(id, { cart: [line('c-1')] });
    await put(id, { draft: { name: 'בלי מייל' } });
    await put(id, { draft: { name: 'מייל שבור', email: 'name@example' } });
    expect(await rowsOf(id)).toHaveLength(0);
    // the draft has an e-mail but the cart is empty: nothing to remind
    const empty = await customer();
    await put(empty, { draft: { email: email('empty') } });
    expect(await rowsOf(empty)).toHaveLength(0);

    await put(id, { draft: { name: 'דנה', email: email('live') } });
    expect(await rowsOf(id)).toHaveLength(1);
    await put(id, { cart: [line('c-1'), line('c-2'), line('c-3')] });
    const rows = await rowsOf(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].items).toHaveLength(3);
    expect(Number(rows[0].total)).toBe(534);
  });

  it('`checkout: true` saves the row; a row already sent or converted gets a new id', async () => {
    const id = await customer();
    await put(id, { cart: [line('c-1')] });
    const sql = await db();
    await sql.query(`update s2g_customers set draft = $2::jsonb where id = $1`, [id, JSON.stringify({ email: email('checkout') })]);
    await put(id, { checkout: true });
    const first = await leadOf(id);
    expect((await rowsOf(id)).map((r) => r.id)).toEqual([first]);

    await sql.query(`update s2g_carts set sent_at = now() where id = $1`, [first]);
    await put(id, { cart: [line('c-1'), line('c-2')] }); // the cart alone: the sent row is not touched
    expect((await rowsOf(id))[0].items).toHaveLength(1);
    await put(id, { checkout: true });
    const second = await leadOf(id);
    expect(second).not.toBe(first);
    expect(second).toMatch(/^[\w-]{16,64}$/);
    const rows = await rowsOf(id);
    expect(rows.map((r) => r.id)).toEqual([first, second]);
    expect(rows[0].items).toHaveLength(1);
    expect(rows[1].items).toHaveLength(2);

    await sql.query(`update s2g_carts set converted_order = 'ORD-X' where id = $1`, [second]);
    await put(id, { checkout: true });
    expect(await leadOf(id)).not.toBe(second);
    expect(await rowsOf(id)).toHaveLength(3);
  });

  it('stop is kept on the contact: every customer with that e-mail stops, and the sweep sends nothing', async () => {
    const to = email('two');
    const [a, b] = [await customer(), await customer()];
    const sql = await db();
    for (const c of [a, b]) await sql.query(`insert into s2g_customer_contacts (customer_id, kind, value) values ($1, 'email', $2)`, [c, to]);
    const cart = crypto.randomBytes(12).toString('hex');
    await saveCart({ id: cart, email: to, items: [line('c-1')], customerId: a });
    expect(await unsubscribeCart(cart)).toBe(true);
    const contacts = await sql.query(`select customer_id, reminders_off_at from s2g_customer_contacts where kind = 'email' and value = $1 order by customer_id`, [to]);
    expect(contacts.map((c) => c.customer_id)).toEqual([a, b].sort());
    expect(contacts.every((c) => c.reminders_off_at)).toBe(true);
    expect((await listCarts(500)).find((c) => c.id === cart)?.unsubscribed).toBe(true);

    const free = email('free'); // the same sweep reminds an e-mail that did not stop
    const control = crypto.randomBytes(12).toString('hex');
    await saveCart({ id: control, email: free, items: [line('c-1')], customerId: b });
    await age(cart);
    await age(control);
    await sweepAbandoned(true);
    expect(cartMails(to)).toHaveLength(0);
    expect(cartMails(free)).toHaveLength(1);
    // and a later row of that e-mail is not reminded either
    const later = crypto.randomBytes(12).toString('hex');
    await saveCart({ id: later, email: to, items: [line('c-1')], customerId: b });
    await age(later);
    await sweepAbandoned(true);
    expect(cartMails(to)).toHaveLength(0);
  });

  it('stop with no contact yet: made at the row\'s customer, or at a new customer for a row without one', async () => {
    const sql = await db();
    const c = await customer();
    const withOwner = email('owner');
    const cart = crypto.randomBytes(12).toString('hex');
    await saveCart({ id: cart, email: withOwner, items: [line('c-1')], customerId: c });
    expect(await unsubscribeCart(cart)).toBe(true);
    expect(await sql.query(`select customer_id, reminders_off_at is not null as off from s2g_customer_contacts where value = $1`, [withOwner])).toEqual([{ customer_id: c, off: true }]);

    const orphan = email('orphan');
    const old = crypto.randomBytes(12).toString('hex');
    await saveCart({ id: old, email: orphan, items: [line('c-1')] });
    expect(await unsubscribeCart(old)).toBe(true);
    const [made] = await sql.query(
      `select k.customer_id, k.reminders_off_at is not null as off, exists (select 1 from s2g_customers x where x.id = k.customer_id) as customer
       from s2g_customer_contacts k where k.kind = 'email' and k.value = $1`,
      [orphan],
    );
    expect(made).toMatchObject({ customer_id: expect.stringMatching(/^CUS-[0-9a-f]{12}$/), off: true, customer: true });
    expect(await unsubscribeCart('not-a-row-0000000000')).toBe(false);
  });

  it('an old restore link still brings the cart back', async () => {
    const cart = crypto.randomBytes(12).toString('hex');
    await saveCart({ id: cart, email: email('restore'), items: [line('c-1')] });
    const r = await restoreLink(new Request(`http://localhost/api/cart-lead/?c=${cart}`));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, items: [{ productName: 'חותמת', quantity: 2 }] });
    expect((await restoreLink(new Request('http://localhost/api/cart-lead/?c=nothing-here-00000000'))).status).toBe(404);
  });
});

/** The old s2g_carts with its `unsubscribed` flag, as production has it before phase 2: the first db() converts it. */
describe('the old "unsubscribed" column becomes reminders_off_at on contacts', () => {
  useTestDatabase();

  const OLD_CARTS = `create table s2g_carts (
    id               text primary key,
    email            text not null,
    name             text,
    phone            text,
    items            jsonb not null,
    total            numeric(10,2),
    updated_at       timestamptz not null default now(),
    sent_at          timestamptz,
    converted_order  text,
    unsubscribed     boolean not null default false
  )`;
  let base = '';
  const extraUrls: string[] = [];

  /** db() again as a cold start would (a new URL for the same schema, so the memoized run does not apply). */
  async function coldStart() {
    const u = new URL(base);
    u.searchParams.set('application_name', `cold${extraUrls.length}`);
    extraUrls.push(u.toString());
    process.env.DATABASE_URL = u.toString();
    try {
      await db();
    } finally {
      process.env.DATABASE_URL = base;
    }
  }

  beforeAll(async () => {
    base = process.env.DATABASE_URL!;
    const client = new pg.Client({ connectionString: base });
    await client.connect();
    try {
      await client.query(OLD_CARTS);
      await client.query(`insert into s2g_carts (id, email, items, unsubscribed) values
        ('old-cart-000000000001', 'Stop@Example.com', '[]', true),
        ('old-cart-000000000002', 'stop@example.com', '[]', true),
        ('old-cart-000000000003', 'keep@example.com', '[]', false)`);
    } finally {
      await client.end();
    }
  });

  afterAll(async () => {
    for (const u of extraUrls) await closeLocalPool(u);
  });

  it('one customer and contact per stopped e-mail, the column dropped, and two more boots change nothing', async () => {
    const sql = await db();
    const column = () => sql.query(`select 1 from information_schema.columns where table_schema = current_schema() and table_name = 's2g_carts' and column_name = 'unsubscribed'`);
    const contacts = () =>
      sql.query(`select k.value, k.reminders_off_at is not null as off, c.id is not null as customer from s2g_customer_contacts k left join s2g_customers c on c.id = k.customer_id order by k.value`);
    expect(await column()).toHaveLength(0);
    expect(await contacts()).toEqual([{ value: 'stop@example.com', off: true, customer: true }]);
    const carts = await listCarts();
    expect(Object.fromEntries(carts.map((c) => [c.id, c.unsubscribed]))).toEqual({ 'old-cart-000000000001': true, 'old-cart-000000000002': true, 'old-cart-000000000003': false });

    await coldStart();
    await coldStart();
    expect(await column()).toHaveLength(0);
    expect(await contacts()).toEqual([{ value: 'stop@example.com', off: true, customer: true }]);
    expect(Number((await sql.query(`select count(*)::int as n from s2g_customers`))[0].n)).toBe(1);
  });
});
