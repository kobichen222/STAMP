import { beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/test-db';
import type { Design } from '@/designer/types';
import type { Order, OrderItem } from '@/server/orders/types';
import { db } from '@/server/store/neon';
import {
  addEvent,
  addStaffNote,
  claimMessages,
  claimShipment,
  confirmPaid,
  CouponUsedError,
  failPaymentCas,
  finishMessages,
  getOrder,
  getOrderByIdempotencyKey,
  insertOrder,
  issueReward,
  listDeleted,
  listEvents,
  listOrders,
  OrderConflictError,
  purge,
  recordItemFiles,
  replaceItem,
  restore,
  saveStaffEdit,
  setTracking,
  softDelete,
  toggleUrgent,
  toStoreError,
  transitionStatus,
  type StaffEdit,
} from '@/server/store/orders';

useTestDatabase();

let seq = 0;
const editorDesign = (text: string) =>
  ({
    version: 1,
    modelId: 'print-30',
    shape: 'rect',
    width: 30,
    height: 10,
    border: { style: 'rect', thickness: 0.3, inset: 0.5, gap: 0 },
    elements: [{ id: 'e1', type: 'text', text }],
    inkColor: 'black',
  }) as unknown as Design;

const botDesign = (line: string) =>
  ({
    version: 1,
    modelId: 'round-40',
    shape: 'circle',
    width: 40,
    height: 40,
    border: { style: 'none', thickness: 0, inset: 0, gap: 0 },
    elements: [],
    inkColor: 'blue',
    bot: { form: JSON.stringify({ lines: [line] }), svg: '<svg/>' },
  }) as unknown as Design;

function item(id: string, design: Design, over: Partial<OrderItem> = {}): OrderItem {
  return {
    id,
    rev: 1,
    productSlug: 'print-30',
    productName: 'חותמת מלבנית 30',
    size: '30x10',
    width: 30,
    height: 10,
    ink: 'black',
    quantity: 1,
    unitPrice: 89.9,
    total: 89.9,
    priceLines: [{ label: 'בסיס', amount: 89.9 }],
    designVersionId: `DV-${id}`,
    design,
    profileId: 'standard',
    mirror: false,
    preflight: { ready: false, score: 0, errors: [], warnings: [] },
    files: [],
    ...over,
  };
}

function makeOrder(over: Partial<Order> = {}): Order {
  seq++;
  const at = new Date(Date.UTC(2026, 11, 1, 8, 0, seq)).toISOString();
  return {
    id: `ORD-T-${String(seq).padStart(3, '0')}`,
    token: `tok-${seq}`,
    idempotencyKey: `key-${seq}`,
    createdAt: at,
    updatedAt: at,
    status: 'PAYMENT_PENDING',
    paymentStatus: 'pending',
    paymentMethod: 'tranzila',
    customer: { name: 'בדיקה', phone: '0501234567', email: `c${seq}@example.com` },
    shipping: { method: 'courier', label: 'שליח', price: 30, eta: '2-3 ימים', address: { street: 'הרצל 1', city: 'תל אביב' }, carrier: 'זיג זג', carrierAccount: '1234' },
    items: [item('1', editorDesign(`שורה ${seq}`)), item('2', botDesign('בוט'), { productSlug: 'round-40', productName: 'עגולה', cardName: 'עגול 40', addons: { pad: 1 } })],
    subtotal: 179.8,
    discount: 0,
    shippingPrice: 30,
    total: 209.8,
    staffNotes: [],
    audit: [{ at, actor: 'customer', action: 'created', to: 'PAYMENT_PENDING' }],
    notificationsSent: [],
    version: 1,
    ...over,
  };
}

async function created(over: Partial<Order> = {}) {
  const o = makeOrder(over);
  expect(await insertOrder(o, {})).toBe('created');
  return o;
}

const sql = () => db();

beforeAll(async () => {
  await db();
});

describe('insert and read', () => {
  it('an insert and getOrder round trip equals the input', async () => {
    const o = makeOrder({ notes: '', urgent: true, adjustment: -5, couponCode: 'WELCOME', customer: { name: 'א', phone: '050-1234567', company: 'חברה', companyId: '5', poNumber: '' } });
    expect(await insertOrder(o, {})).toBe('created');
    expect(await getOrder(o.id)).toEqual(o);
    expect(await getOrderByIdempotencyKey(o.idempotencyKey)).toEqual(o);
  });

  it('writes a created event when the order comes without one', async () => {
    const o = await created({ audit: [] });
    expect((await getOrder(o.id))!.audit).toMatchObject([{ actor: 'customer', action: 'created', to: 'PAYMENT_PENDING' }]);
  });

  it('the list view has no design, no notes or keys, and only status events', async () => {
    const o = await created();
    await addEvent(o.id, { actor: 'admin', action: 'print', note: 'x', itemId: '1' });
    expect(await transitionStatus(o.id, { from: 'PAYMENT_PENDING', to: 'PAID', actor: 'admin' })).toBe(true);
    const [l] = await listOrders({ q: o.id });
    expect(l.items.every((it) => !('design' in it))).toBe(true);
    expect('staffNotes' in l).toBe(false);
    expect('notificationsSent' in l).toBe(false);
    expect(l.audit.map((a) => a.action)).toEqual(['created', 'status']);
    const full = await listOrders({ q: o.id, view: 'full' });
    expect(full[0].items[0].design).toEqual(o.items[0].design);
    expect((await listEvents({ action: 'print' })).find((e) => e.orderId === o.id)).toMatchObject({ itemId: '1', note: 'x' });
  });

  it('search finds stamp text, the bot form, product name, tracking number, a staff note and a phone in another format', async () => {
    const o = await created({
      customer: { name: 'חיפוש', phone: '052-7777777' },
      items: [item('1', editorDesign('משרד עו"ד ברק')), item('2', botDesign('הנהלת חשבונות "גל"'), { productName: 'חותמת כיס מיוחדת' })],
    });
    await setTracking(o.id, { carrier: 'זיג זג', trackingNumber: 'ZZ55443322', actor: 'admin' });
    await addStaffNote(o.id, { by: 'admin', text: 'לקוח מבקש דיו סגול' });
    for (const q of ['עו"ד ברק', '"גל"', 'כיס מיוחדת', 'ZZ55443322', 'דיו סגול', '+972 52 777 7777', '972527777777']) {
      expect((await listOrders({ q })).map((x) => x.id), q).toEqual([o.id]);
    }
    expect(await listOrders({ q: '100%_' })).toEqual([]);
  });

  it('a duplicate idempotency key returns duplicate_key, a taken id returns id_taken', async () => {
    const o = await created();
    expect(await insertOrder({ ...o, id: 'ORD-T-OTHER' }, {})).toBe('duplicate_key');
    expect(await insertOrder({ ...o, idempotencyKey: 'key-other' }, {})).toBe('id_taken');
    expect(await getOrder('ORD-T-OTHER')).toBeNull();
  });
});

describe('personal coupon (R1)', () => {
  const coupon = async (code: string) => {
    await (await sql()).query(`insert into s2g_coupons (code, pct, order_id) values ($1, 7, 'ORD-SRC')`, [code]);
  };
  const usedBy = async (code: string) => (await (await sql()).query(`select used_order_id from s2g_coupons where code = $1`, [code]))[0].used_order_id;

  it('two concurrent orders with the same personal code: exactly one succeeds', async () => {
    await coupon('S2G7-RACE');
    const a = makeOrder();
    const b = makeOrder();
    const r = await Promise.allSettled([insertOrder(a, { personalCoupon: 's2g7-race' }), insertOrder(b, { personalCoupon: 'S2G7-RACE' })]);
    expect(r.filter((x) => x.status === 'fulfilled' && x.value === 'created')).toHaveLength(1);
    const lost = r.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(CouponUsedError);
    const winner = r[0].status === 'fulfilled' ? a : b;
    const loser = winner === a ? b : a;
    expect(await usedBy('S2G7-RACE')).toBe(winner.id);
    expect(await getOrder(loser.id)).toBeNull();
  });

  it('a duplicate idempotency key does not burn the code', async () => {
    await coupon('S2G7-DUP');
    const o = await created();
    expect(await insertOrder({ ...o, id: 'ORD-T-DUP2' }, { personalCoupon: 'S2G7-DUP' })).toBe('duplicate_key');
    expect(await usedBy('S2G7-DUP')).toBeNull();
  });
});

describe('commands', () => {
  it('two concurrent transitionStatus calls: exactly one wins', async () => {
    const o = await created();
    const r = await Promise.all([
      transitionStatus(o.id, { from: 'PAYMENT_PENDING', to: 'PAID', actor: 'a' }),
      transitionStatus(o.id, { from: 'PAYMENT_PENDING', to: 'CANCELLED', actor: 'b' }),
    ]);
    expect(r.filter(Boolean)).toHaveLength(1);
    const after = await getOrder(o.id);
    expect(after!.audit.filter((a) => a.action === 'status')).toHaveLength(1);
    expect(after!.version).toBe(2);
  });

  it('two concurrent confirmPaid calls: exactly one wins, and a wrong amount never wins', async () => {
    const o = await created();
    expect(await confirmPaid(o.id, { seenStatus: 'PAYMENT_PENDING', amount: 1, actor: 'tranzila' })).toBe(false);
    const r = await Promise.all([1, 2].map(() => confirmPaid(o.id, { seenStatus: 'PAYMENT_PENDING', amount: 209.8, ref: 'R1', actor: 'tranzila' })));
    expect(r.filter(Boolean)).toHaveLength(1);
    const after = await getOrder(o.id);
    expect(after).toMatchObject({ status: 'PAID', paymentStatus: 'paid', paymentRef: 'R1' });
    expect(after!.audit.slice(1).map((a) => [a.action, a.from, a.to])).toEqual([
      ['payment', undefined, undefined],
      ['status', 'PAYMENT_PENDING', 'PAID'],
    ]);
  });

  it('failPaymentCas keeps or clears the decline code and never touches a paid order', async () => {
    const o = await created();
    expect(await failPaymentCas(o.id, { seenStatus: 'PAYMENT_PENDING', nextStatus: 'PAYMENT_FAILED', code: '004', actor: 't' })).toBe(true);
    expect(await failPaymentCas(o.id, { seenStatus: 'PAYMENT_FAILED', nextStatus: 'PAYMENT_FAILED', actor: 't' })).toBe(true);
    let after = await getOrder(o.id);
    expect(after).toMatchObject({ status: 'PAYMENT_FAILED', paymentStatus: 'failed', lastPaymentCode: '004' });
    expect(after!.audit.filter((a) => a.action === 'status')).toHaveLength(1);
    expect(await confirmPaid(o.id, { seenStatus: 'PAYMENT_FAILED', amount: 209.8, actor: 't' })).toBe(true);
    expect(await failPaymentCas(o.id, { seenStatus: 'PAID', nextStatus: 'PAID', actor: 't' })).toBe(false);
    after = await getOrder(o.id);
    expect(after!.paymentStatus).toBe('paid');
  });

  it('issueReward issues exactly one code per order', async () => {
    const o = await created();
    const r = await Promise.all([issueReward(o.id, { code: 'RW-A', pct: 7, note: 'a' }), issueReward(o.id, { code: 'RW-B', pct: 7, note: 'b' })]);
    expect(r.filter(Boolean)).toHaveLength(1);
    const codes = await (await sql()).query(`select code from s2g_coupons where order_id = $1`, [o.id]);
    expect(codes).toHaveLength(1);
    expect((await getOrder(o.id))!.rewardCode).toBe(codes[0].code);
  });

  it('a saveStaffEdit with a stale version throws OrderConflictError and writes nothing', async () => {
    const o = await created();
    const edit: StaffEdit = {
      customer: { ...o.customer, name: 'חדש' },
      shipping: { method: 'pickup', label: 'איסוף' },
      sums: { subtotal: 89.9, discount: 0, shippingPrice: 0, total: 89.9 },
      items: [{ id: '2', quantity: 3, ink: 'red', design: o.items[1].design, unitPrice: 10, total: 30 }],
      event: { actor: 'admin', note: 'שינוי' },
    };
    await expect(saveStaffEdit(o.id, 5, edit)).rejects.toBeInstanceOf(OrderConflictError);
    const same = await getOrder(o.id);
    expect(same).toEqual(o);
    const v = await saveStaffEdit(o.id, 1, edit);
    expect(v).toBe(2);
    const after = await getOrder(o.id);
    expect(after!.items.map((it) => [it.id, it.rev, it.quantity, it.ink])).toEqual([['2', 2, 3, 'red']]);
    expect(after!.shipping).toEqual({ method: 'pickup', label: 'איסוף', price: 0 });
    expect(after!.customer.name).toBe('חדש');
    expect(after!.audit.at(-1)).toMatchObject({ action: 'edited', note: 'שינוי' });
  });

  it('recordItemFiles records only for the current rev and deletes the replaced files by exact path', async () => {
    const o = await created();
    const s = await sql();
    const put = (path: string) => s.query(`insert into s2g_files (path, content_type, data) values ($1, 'text/plain', '\\x00'::bytea)`, [path]);
    const file = (path: string) => ({ name: path.split('/').pop()!, kind: 'production-pdf' as const, size: 1, path });
    const pre = { ready: true, score: 90, errors: [], warnings: [] };
    await put(`${o.id}/old_1.pdf`); // an old flat path
    await put(`${o.id}/1.1/a.pdf`);
    expect(await recordItemFiles(o.id, '1', 1, { files: [file(`${o.id}/old_1.pdf`)], preflight: pre, profileId: 'p', mirror: true, productionJobId: 'J' })).toBe(true);
    expect(await recordItemFiles(o.id, '1', 1, { files: [file(`${o.id}/1.1/a.pdf`)], preflight: pre, profileId: 'p', mirror: true, productionJobId: 'J' })).toBe(true);
    const paths = async () => (await s.query(`select path from s2g_files where path like $1 order by path`, [`${o.id}/%`])).map((r) => r.path);
    expect(await paths()).toEqual([`${o.id}/1.1/a.pdf`]);
    // a re-run at the same rev that writes the same path keeps it
    expect(await recordItemFiles(o.id, '1', 1, { files: [file(`${o.id}/1.1/a.pdf`)], preflight: pre, profileId: 'p', mirror: true, productionJobId: 'J' })).toBe(true);
    expect(await paths()).toEqual([`${o.id}/1.1/a.pdf`]);
    expect(await recordItemFiles(o.id, '1', 0, { files: [], preflight: pre, profileId: 'x', mirror: false, productionJobId: 'X' })).toBe(false);
    // a stale run's own bytes are deleted, and a path a line still refers to is kept
    await put(`${o.id}/1.0/stale.pdf`);
    expect(await recordItemFiles(o.id, '1', 0, { files: [file(`${o.id}/1.0/stale.pdf`), file(`${o.id}/1.1/a.pdf`)], preflight: pre, profileId: 'x', mirror: false, productionJobId: 'X' })).toBe(false);
    expect(await paths()).toEqual([`${o.id}/1.1/a.pdf`]);
    const after = await getOrder(o.id);
    expect(after!.items[0]).toMatchObject({ profileId: 'p', mirror: true, productionJobId: 'J', preflight: pre, files: [file(`${o.id}/1.1/a.pdf`)] });
  });

  it('replaceItem checks the order version and the line rev', async () => {
    const o = await created();
    const r = {
      expectVersion: 1,
      itemId: '1',
      expectRev: 1,
      item: { productSlug: 'print-40', productName: 'חדש', cardName: null, size: '40x20', width: 40, height: 20, ink: 'blue' as const, design: editorDesign('חדש'), designVersionId: 'DV-new' },
      prices: [
        { id: '1', quantity: 1, unitPrice: 99, total: 99 },
        { id: '2', quantity: 1, unitPrice: 89.9, total: 89.9 },
      ],
      sums: { subtotal: 188.9, discount: 0, shippingPrice: 30, total: 218.9 },
      event: { actor: 'admin', note: 'עיצוב' },
    };
    await expect(replaceItem(o.id, { ...r, expectRev: 7 })).rejects.toBeInstanceOf(OrderConflictError);
    expect(await getOrder(o.id)).toEqual(o);
    expect(await replaceItem(o.id, r)).toBe(2);
    const after = await getOrder(o.id);
    expect(after!.items[0]).toMatchObject({ id: '1', rev: 2, productName: 'חדש', unitPrice: 99, files: [] });
    expect(after!.items[0].cardName).toBeUndefined();
    expect(after!.total).toBe(218.9);
    await expect(replaceItem(o.id, r)).rejects.toBeInstanceOf(OrderConflictError);
  });

  it('claimShipment succeeds once', async () => {
    const o = await created();
    const r = await Promise.all([claimShipment(o.id), claimShipment(o.id), claimShipment(o.id)]);
    expect(r.filter(Boolean)).toHaveLength(1);
  });

  it('toggleUrgent flips and records', async () => {
    const o = await created();
    expect(await toggleUrgent(o.id, 'admin')).toBe(true);
    expect(await toggleUrgent(o.id, 'admin')).toBe(false);
    const after = await getOrder(o.id);
    expect(after!.urgent).toBeUndefined();
    expect(after!.audit.map((a) => a.action).slice(1)).toEqual(['urgent_on', 'urgent_off']);
  });
});

describe('recycle bin', () => {
  it('soft delete hides the order from get and list; restore brings it back', async () => {
    const o = await created();
    await softDelete(o.id, 'admin');
    expect(await getOrder(o.id)).toBeNull();
    expect((await listOrders({ q: o.id })).length).toBe(0);
    expect((await getOrder(o.id, { includeDeleted: true }))!.deletedBy).toBe('admin');
    expect((await listDeleted()).map((d) => d.order.id)).toContain(o.id);
    expect((await listOrders({ q: o.id, deleted: true })).map((x) => x.id)).toEqual([o.id]);
    await restore(o.id, 'admin');
    expect((await getOrder(o.id))!.deletedAt).toBeUndefined();
  });

  it('purge cascades and removes the stored files; a live order is never purged', async () => {
    const o = await created();
    const s = await sql();
    await s.query(`insert into s2g_files (path, content_type, data) values ($1, 'text/plain', '\\x00'::bytea)`, [`${o.id}/1.1/a.pdf`]);
    await addStaffNote(o.id, { by: 'admin', text: 'x' });
    await purge(o.id);
    expect(await getOrder(o.id)).not.toBeNull();
    await softDelete(o.id, 'admin');
    await purge(o.id);
    expect(await getOrder(o.id, { includeDeleted: true })).toBeNull();
    for (const t of ['s2g_order_items', 's2g_order_events', 's2g_order_notes', 's2g_order_files']) {
      expect(await s.query(`select 1 from ${t} where order_id = $1`, [o.id]), t).toHaveLength(0);
    }
    expect(await s.query(`select 1 from s2g_files where path like $1`, [`${o.id}/%`])).toHaveLength(0);
  });
});

describe('messages', () => {
  const spec = (key: string) => ({ key, event: 'order.created', recipient: 'customer' as const, channel: 'email' as const, address: 'a@b.c' });

  it('under Promise.all one caller owns a key; failed is reclaimed, sent never is', async () => {
    const o = await created();
    const r = await Promise.all([claimMessages(o.id, [spec('order.created:customer')]), claimMessages(o.id, [spec('order.created:customer')])]);
    expect(r.flat()).toEqual(['order.created:customer']);
    await finishMessages(o.id, [{ key: 'order.created:customer', status: 'failed', error: 'smtp' }]);
    expect(await claimMessages(o.id, [spec('order.created:customer')], { retryFailed: false })).toEqual([]);
    expect(await claimMessages(o.id, [spec('order.created:customer')])).toEqual(['order.created:customer']);
    await finishMessages(o.id, [{ key: 'order.created:customer', status: 'sent' }]);
    expect(await claimMessages(o.id, [spec('order.created:customer')])).toEqual([]);
    expect((await getOrder(o.id))!.notificationsSent).toEqual(['order.created:customer']);
  });

  it('a pending claim older than 10 minutes is reclaimed', async () => {
    const o = await created();
    expect(await claimMessages(o.id, [spec('k1'), spec('k1')])).toEqual(['k1']);
    expect(await claimMessages(o.id, [spec('k1')])).toEqual([]);
    await (await sql()).query(`update s2g_messages set at = now() - interval '11 minutes' where order_id = $1`, [o.id]);
    expect(await claimMessages(o.id, [spec('k1')])).toEqual(['k1']);
    const [row] = await (await sql()).query(`select attempts from s2g_messages where order_id = $1`, [o.id]);
    expect(row.attempts).toBe(2);
  });
});

describe('toStoreError', () => {
  it('maps s2g: messages and passes others through', () => {
    expect(toStoreError(new Error('s2g:conflict'))).toBeInstanceOf(OrderConflictError);
    expect(toStoreError(new Error('s2g:coupon_used'))).toBeInstanceOf(CouponUsedError);
    const other = new Error('boom');
    expect(toStoreError(other)).toBe(other);
  });
});
