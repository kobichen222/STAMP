import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDatabase } from './helpers/test-db';

// Nothing leaves the test: e-mails are captured (and can be made to fail), WhatsApp does nothing.
const { mails, mailState } = vi.hoisted(() => ({
  mails: [] as { to?: string[]; subject: string; html: string }[],
  mailState: { fail: false },
}));
vi.mock('@/lib/mail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mail')>()),
  sendMail: vi.fn(async (m: { to?: string[]; subject: string; html: string }) => {
    if (mailState.fail) throw new Error('mail down');
    mails.push(m);
  }),
}));
vi.mock('@/server/whatsapp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/whatsapp')>()),
  whatsappCustomer: vi.fn(async () => false),
  whatsappStaff: vi.fn(async () => 0),
}));

import { checkoutSchema, createOrder } from '@/server/orders/service';
import type { Order } from '@/server/orders/types';
import { getOrder, listMessages } from '@/server/store/orders';
import { cleanForm } from '@/stamp-bot/form';
import { botLine } from '@/stamp-bot/order';
import { getProduct } from '@/lib/content';
import { designerModelForProduct } from '@/designer/models';
import { POST as notifyRoute } from '@/app/api/payments/tranzila/notify/route';
import { GET as returnRoute } from '@/app/api/payments/tranzila/return/route';
import { GET as preview } from '@/app/api/orders/[id]/preview/route';
import { POST as decide } from '@/app/api/orders/[id]/route';

useTestDatabase();

const saved: Record<string, string | undefined> = {};
// card payments (Tranzila is the default provider), no real mail / WhatsApp / ZigZag
const CLEAR = ['RESEND_API_KEY', 'SMTP_HOST', 'GREEN_API_INSTANCE', 'MANUAL_PAYMENT_AUTO_PRODUCTION', 'VERCEL', 'PAYMENT_PROVIDER', 'ZIGZAG_AUTO_SHIP'];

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
  mailState.fail = false;
});

const SLUG = 'חותמת-פרינט-20';

function input() {
  const product = getProduct(SLUG);
  const model = product && designerModelForProduct(product);
  if (!model) throw new Error(`no product ${SLUG}`);
  const form = JSON.stringify(cleanForm({ tmpl: 'written', kind: 'rect', size: `${model.width}x${model.height}`, written: [{ text: 'יוסי כהן', level: 1 }, { text: 'רואה חשבון', level: 3 }] }));
  const l = botLine({ form, slug: SLUG, ink: 'blue', quantity: 1 });
  if (typeof l === 'string') throw new Error(l);
  return checkoutSchema.parse({
    idempotencyKey: `test-${crypto.randomBytes(6).toString('hex')}`,
    customer: { name: 'בדיקה בדיקה', phone: '0501234567', email: 'customer@example.com' },
    shipping: { method: 'courier', address: { street: 'הרצל 1', city: 'תל אביב' } },
    items: [{ productSlug: l.productSlug, design: l.design, ink: l.ink, quantity: 1 }],
  });
}

/** Tranzila's server notification, posted as a form. */
const notify = (o: Order, fields: Record<string, string>) =>
  notifyRoute(
    new Request('http://localhost/api/payments/tranzila/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ order_id: o.id, otk: o.token, ...fields }).toString(),
    }),
  );

/** The customer coming back from the payment page (result=success|fail). */
const back = (o: Order, result: 'success' | 'fail', fields: Record<string, string> = {}) =>
  returnRoute(new Request(`http://localhost/api/payments/tranzila/return?${new URLSearchParams({ result, order_id: o.id, otk: o.token, ...fields })}`));

const alertsFor = (o: Order) => mails.filter((m) => m.subject.includes('תשלום נכשל') && m.subject.includes(o.id));
const message = async (o: Order, key: string) => (await listMessages(o.id)).find((m) => m.key === key);
const fresh = async (o: Order) => (await getOrder(o.id))!;

describe('tranzila notify: an approved payment', () => {
  it('marks the order paid once, and a repeated notification sends nothing again', async () => {
    const o = await createOrder(input());
    expect(o.paymentStatus).toBe('pending');
    const r = await notify(o, { Response: '000', sum: String(o.total), index: '123', ConfirmationCode: '0000001' });
    expect(r.status).toBe(200);
    const paid = await fresh(o);
    expect(paid.paymentStatus).toBe('paid');
    expect(paid.status).not.toBe('PAYMENT_PENDING');
    expect(paid.paymentRef).toContain('Tranzila 123');
    expect(paid.audit.filter((a) => a.action === 'payment')).toHaveLength(1);

    const sent = mails.length;
    await notify(o, { Response: '000', sum: String(o.total), index: '123', ConfirmationCode: '0000001' });
    expect(mails.length).toBe(sent);
    const again = await fresh(o);
    expect(again.audit.filter((a) => a.action === 'payment')).toHaveLength(1);
    expect(again.notificationsSent.filter((k) => k === 'order.created:staff')).toHaveLength(1);
  });

  it('two notifications at the same moment: one wins the payment, the studio gets one "new order" e-mail', async () => {
    const o = await createOrder(input());
    const before = mails.length;
    await Promise.all([notify(o, { Response: '000', sum: String(o.total) }), notify(o, { Response: '000', sum: String(o.total) })]);
    const paid = await fresh(o);
    expect(paid.paymentStatus).toBe('paid');
    expect(paid.audit.filter((a) => a.action === 'payment')).toHaveLength(1);
    expect(paid.notificationsSent).toContain('order.created:staff');
    // every e-mail went out once: one mail per sent e-mail key, no key twice
    expect(new Set(paid.notificationsSent).size).toBe(paid.notificationsSent.length);
    expect(mails.length - before).toBe(paid.notificationsSent.filter((k) => !k.endsWith(':wa')).length);
  });

  it('another amount is refused: not paid, the studio is alerted', async () => {
    const o = await createOrder(input());
    await notify(o, { Response: '000', sum: String(o.total + 10) });
    const stored = await fresh(o);
    expect(stored.paymentStatus).not.toBe('paid');
    expect(stored.audit.some((a) => a.action === 'payment_rejected')).toBe(true);
    expect(alertsFor(o)).toHaveLength(1);
  });

  it('a wrong token changes nothing', async () => {
    const o = await createOrder(input());
    const r = await notify({ ...o, token: 'x'.repeat(o.token.length) }, { Response: '000', sum: String(o.total) });
    expect(await r.text()).toBe('unknown order');
    expect((await fresh(o)).paymentStatus).toBe('pending');
  });

  it('the proof link names the line by its id (old e-mailed i=1 still works)', async () => {
    const o = await createOrder(input());
    await notify(o, { Response: '000', sum: String(o.total) });
    const paid = await fresh(o);
    expect(paid.items[0].id).toBe('1');
    const req = (q: string) => preview(new Request(`http://localhost/api/orders/${o.id}/preview/?${q}`), { params: Promise.resolve({ id: o.id }) });
    expect((await req(`t=${o.token}&i=1`)).status).toBe(200);
    expect((await req(`t=${o.token}`)).status).toBe(200);
    expect((await req(`t=${o.token}&i=2`)).status).toBe(404);
    expect((await req(`t=wrong&i=1`)).status).toBe(404);
  });
});

describe('tranzila notify / return: a declined payment', () => {
  it('fails the order with the code and alerts the studio once per order', async () => {
    const o = await createOrder(input());
    await notify(o, { Response: '004', sum: String(o.total) });
    const failed = await fresh(o);
    expect(failed.status).toBe('PAYMENT_FAILED');
    expect(failed.paymentStatus).toBe('failed');
    expect(failed.lastPaymentCode).toBe('004');
    expect(alertsFor(o)).toHaveLength(1);
    expect((await message(o, 'payment.failed:staff'))?.status).toBe('sent');

    await notify(o, { Response: '036', sum: String(o.total) });
    expect((await fresh(o)).lastPaymentCode).toBe('036');
    expect(alertsFor(o)).toHaveLength(1);
  });

  it('notify and the customer\'s return at the same moment: one alert', async () => {
    const o = await createOrder(input());
    const [, page] = await Promise.all([notify(o, { Response: '004', sum: String(o.total) }), back(o, 'fail', { Response: '004' })]);
    expect(await page.text()).toContain('pay=failed');
    expect((await fresh(o)).status).toBe('PAYMENT_FAILED');
    expect(alertsFor(o)).toHaveLength(1);
  });

  it('an alert whose e-mail failed is sent on the next failure (behavior change: it used to be lost)', async () => {
    const o = await createOrder(input());
    mailState.fail = true;
    await notify(o, { Response: '004', sum: String(o.total) });
    expect(alertsFor(o)).toHaveLength(0);
    expect((await message(o, 'payment.failed:staff'))?.status).toBe('failed');

    mailState.fail = false;
    await back(o, 'fail', { Response: '004' });
    expect(alertsFor(o)).toHaveLength(1);
    expect((await message(o, 'payment.failed:staff'))?.status).toBe('sent');
  });

  it('a return after a successful notify does not fail a paid order and sends no alert', async () => {
    const o = await createOrder(input());
    await notify(o, { Response: '000', sum: String(o.total) });
    const page = await back(o, 'fail', { Response: '004' });
    expect(await page.text()).toContain('pay=failed');
    const stored = await fresh(o);
    expect(stored.paymentStatus).toBe('paid');
    expect(stored.status).not.toBe('PAYMENT_FAILED');
    expect(alertsFor(o)).toHaveLength(0);
  });

  it('a successful return changes nothing and sends the customer to the order page', async () => {
    const o = await createOrder(input());
    const page = await back(o, 'success');
    const html = await page.text();
    expect(html).toContain(`/order/${o.id}/`);
    expect(html).toContain('new=1');
    expect((await fresh(o)).status).toBe('PAYMENT_PENDING');
  });
});

describe('customer proof decision', () => {
  it('answers 409 for an order that is not waiting for approval', async () => {
    const o = await createOrder(input());
    const r = await decide(
      new Request(`http://localhost/api/orders/${o.id}/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: o.token, action: 'approve' }) }),
      { params: Promise.resolve({ id: o.id }) },
    );
    expect(r.status).toBe(409);
    expect((await fresh(o)).status).toBe('PAYMENT_PENDING');
  });
});
