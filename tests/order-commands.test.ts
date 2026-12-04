/**
 * The order's domain commands on the store (docs/ORDER_MODEL.md sections 2-3): each takes the order the caller saw (or
 * its id), wins or loses a compare-and-set, runs the long work outside it, and returns the order as stored. Behaviour
 * changes stated here: a lost race returns 'already' / null / a conflict instead of overwriting, and line ids are never
 * renumbered. Runs on a database of this file; e-mails are captured, WhatsApp does nothing.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDatabase } from './helpers/test-db';

const { mails } = vi.hoisted(() => ({ mails: [] as { to?: string[]; subject: string; html: string }[] }));
vi.mock('@/lib/mail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mail')>()),
  sendMail: vi.fn(async (m: { to?: string[]; subject: string; html: string }) => {
    mails.push(m);
  }),
}));
vi.mock('@/server/whatsapp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/whatsapp')>()),
  whatsappCustomer: vi.fn(async () => false),
  whatsappStaff: vi.fn(async () => 0),
}));

import { designerModelForProduct } from '@/designer/models';
import { getProduct } from '@/lib/content';
import { applyOrderEdit, applyStatus, checkoutSchema, confirmPayment, createOrder, customerDecision, failPayment, loadOrder } from '@/server/orders/service';
import type { Order } from '@/server/orders/types';
import { OrderConflictError } from '@/server/store/orders';
import { cleanForm } from '@/stamp-bot/form';
import { botLine } from '@/stamp-bot/order';

useTestDatabase();

const saved: Record<string, string | undefined> = {};
const CLEAR = ['RESEND_API_KEY', 'SMTP_HOST', 'GREEN_API_INSTANCE', 'MANUAL_PAYMENT_AUTO_PRODUCTION', 'VERCEL', 'ZIGZAG_AUTO_SHIP', 'PAYMENT_PROVIDER'];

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
  mails.length = 0;
});

const SLUG = 'חותמת-פרינט-20';

function lineOf(text: string) {
  const model = designerModelForProduct(getProduct(SLUG)!)!;
  const form = JSON.stringify(cleanForm({ tmpl: 'written', kind: 'rect', size: `${model.width}x${model.height}`, written: [{ text, level: 1 }, { text: 'רואה חשבון', level: 3 }] }));
  const l = botLine({ form, slug: SLUG, ink: 'black', quantity: 1 });
  if (typeof l === 'string') throw new Error(l);
  return { productSlug: l.productSlug, design: l.design, ink: l.ink, quantity: 1 };
}

/** A card order (Tranzila by default), or a manual one, with one line per text. */
async function order(texts = ['יוסי כהן'], manual = false): Promise<Order> {
  if (manual) process.env.PAYMENT_PROVIDER = 'manual';
  try {
    return await createOrder(
      checkoutSchema.parse({
        idempotencyKey: `test-${crypto.randomBytes(6).toString('hex')}`,
        customer: { name: 'בדיקה בדיקה', phone: '0501234567', email: 'customer@example.com' },
        shipping: { method: 'pickup' },
        items: texts.map(lineOf),
      }),
    );
  } finally {
    delete process.env.PAYMENT_PROVIDER;
  }
}

describe('createOrder', () => {
  it('lines get ids 1..n and rev 1; the same idempotency key returns the same order', async () => {
    const o = await order(['יוסי כהן', 'דנה לוי']);
    expect(o.items.map((i) => [i.id, i.rev])).toEqual([
      ['1', 1],
      ['2', 1],
    ]);
    expect(o.version).toBeGreaterThanOrEqual(1);
    const input = checkoutSchema.parse({ idempotencyKey: o.idempotencyKey, customer: o.customer, shipping: { method: 'pickup' }, items: [lineOf('משה')] });
    expect((await createOrder(input)).id).toBe(o.id);
  }, 60_000);
});

describe('confirmPayment', () => {
  it('two notifications at once: one pays, the other finds it paid; one reward, one e-mail per recipient', async () => {
    const o = await order();
    const results = await Promise.all([confirmPayment(o, { amount: o.total, actor: 'tranzila' }), confirmPayment(o, { amount: o.total, actor: 'tranzila' })]);
    expect(results.map((r) => r.result).sort()).toEqual(['already', 'paid']);
    const stored = (await loadOrder(o.id))!;
    expect(stored.paymentStatus).toBe('paid');
    expect(stored.status).toBe('READY_FOR_PRODUCTION');
    expect(stored.rewardCode).toMatch(/^S2G\d+-/);
    expect(stored.audit.filter((a) => a.action === 'reward_issued')).toHaveLength(1);
    expect(stored.audit.filter((a) => a.action === 'payment')).toHaveLength(1);
    // announce: one customer "order received", one studio copy; one reward e-mail
    expect(mails.filter((m) => m.to?.[0] === 'customer@example.com' && m.subject.includes(`ההזמנה ${o.id} התקבלה`))).toHaveLength(1);
    expect(mails.filter((m) => !m.to && m.subject.startsWith(`[${o.id}]`) && m.subject.includes('הזמנה חדשה'))).toHaveLength(1);
    expect(mails.filter((m) => m.subject.startsWith('מתנה:'))).toHaveLength(1);
    expect(stored.notificationsSent).toEqual(expect.arrayContaining(['order.created:customer', 'order.created:staff', 'order.reward:customer']));
  }, 60_000);

  it('a repeated notification for a paid order changes nothing', async () => {
    const o = await order();
    const first = await confirmPayment(o, { amount: o.total, actor: 'tranzila' });
    expect(first.result).toBe('paid');
    const again = await confirmPayment(o, { amount: o.total, actor: 'tranzila' });
    expect(again.result).toBe('already');
    expect(again.order.version).toBe((await loadOrder(o.id))!.version);
  }, 60_000);
});

describe('failPayment', () => {
  it('keeps the decline code, a report without a code keeps it, and a paid order is never touched', async () => {
    let o = await order();
    o = await failPayment(o, 'tranzila', 'Response 004', '004');
    expect([o.status, o.paymentStatus, o.lastPaymentCode]).toEqual(['PAYMENT_FAILED', 'failed', '004']);
    o = await failPayment(o, 'customer', 'חזרה מדף התשלום');
    expect(o.lastPaymentCode).toBe('004');
    o = await failPayment(o, 'tranzila', 'Response 036', '036');
    expect(o.lastPaymentCode).toBe('036');
    const paid = (await confirmPayment(o, { amount: o.total, actor: 'tranzila' })).order;
    expect(paid.paymentStatus).toBe('paid');
    // a late decline report (from the stale snapshot) does not unpay it
    const after = await failPayment(o, 'tranzila', 'Response 004', '004');
    expect(after.paymentStatus).toBe('paid');
    expect(after.status).not.toBe('PAYMENT_FAILED');
  }, 60_000);
});

describe('staff edit', () => {
  it('removing a line keeps the other line\'s id (no renumbering) and gives it a new rev', async () => {
    const o = await order(['יוסי כהן', 'דנה לוי'], true);
    const second = o.items[1];
    const { order: after, changes } = await applyOrderEdit(o.id, o.version, { customer: { name: o.customer.name, phone: o.customer.phone, email: o.customer.email }, shipping: { method: 'pickup' }, items: [{ id: '2', quantity: 1, ink: 'black' }] }, 'admin');
    expect(changes.some((c) => c.startsWith('הוסר:'))).toBe(true);
    expect(after.items.map((i) => i.id)).toEqual(['2']);
    expect(after.items[0].rev).toBe(second.rev + 1);
    expect(after.items[0].design.bot?.form).toBe(second.design.bot?.form);
    // the line had files, so they were rebuilt under its new rev
    for (const f of after.items[0].files) expect(f.path.startsWith(`${o.id}/2.${after.items[0].rev}/`)).toBe(true);
  }, 60_000);

  it('a form opened before another change is refused (OrderConflictError) and writes nothing', async () => {
    const o = await order(['יוסי כהן'], true);
    await applyOrderEdit(o.id, o.version, { customer: { name: o.customer.name, phone: o.customer.phone }, shipping: { method: 'pickup' }, items: [{ id: '1', quantity: 2, ink: 'black' }] }, 'admin');
    const before = JSON.stringify(await loadOrder(o.id));
    await expect(applyOrderEdit(o.id, o.version, { customer: { name: o.customer.name, phone: o.customer.phone }, shipping: { method: 'pickup' }, items: [{ id: '1', quantity: 5, ink: 'black' }] }, 'admin')).rejects.toBeInstanceOf(OrderConflictError);
    expect(JSON.stringify(await loadOrder(o.id))).toBe(before);
  }, 60_000);
});

describe('customerDecision', () => {
  async function awaiting(): Promise<Order> {
    const o = await order(['יוסי כהן'], true);
    return (await applyStatus(o, 'AWAITING_APPROVAL', 'admin', undefined, { force: true })).order;
  }

  it('staff moved the order first: the customer\'s answer is refused (null) and nothing is written', async () => {
    const o = await awaiting();
    expect(o.status).toBe('AWAITING_APPROVAL');
    await applyStatus(o, 'CANCELLED', 'admin');
    expect(await customerDecision(o, 'change', 'תקנו בבקשה')).toBeNull();
    const stored = (await loadOrder(o.id))!;
    expect(stored.status).toBe('CANCELLED');
    expect(stored.audit.some((a) => a.action === 'change_request')).toBe(false);
  }, 60_000);

  it('two answers at once: exactly one is taken; a change request writes its event', async () => {
    const o = await awaiting();
    const [a, b] = await Promise.all([customerDecision(o, 'approve'), customerDecision(o, 'change', 'שם אחר')]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const stored = (await loadOrder(o.id))!;
    if (a) expect(stored.status).toBe('READY_FOR_PRODUCTION');
    else {
      expect(stored.status).toBe('CHANGE_REQUESTED');
      expect(stored.audit.filter((x) => x.action === 'change_request').map((x) => x.note)).toEqual(['שם אחר']);
    }
  }, 60_000);
});
