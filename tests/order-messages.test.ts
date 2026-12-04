/**
 * Order messages (s2g_messages, docs/ORDER_MODEL.md section 4, R13): each key is claimed by one sender, sent at most
 * once, a failed one is sent again by the next attempt (resend, the next payment failure), and a reminder that should
 * not go out is simply not claimed. Behaviour changes stated here: a failed 'payment.failed:staff' alert is retried;
 * a reminder skipped for an unsubscribed customer leaves no message row (it used to be recorded as if sent).
 * Runs on a database of this file; e-mails are captured, WhatsApp does nothing.
 */
import crypto from 'node:crypto';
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
import { saveCart, sweepAbandoned, unsubscribeCart } from '@/server/abandoned';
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
