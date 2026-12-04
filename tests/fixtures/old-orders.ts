/**
 * Old order documents (the jsonb `data` model before docs/ORDER_MODEL.md) and the old DDL they were stored with.
 * The conversion tests create these tables and rows with raw SQL before the first db(), as production has them.
 */
import pg from 'pg';

/** The order tables exactly as the old SCHEMA created them. */
export const OLD_DDL = [
  `create table if not exists s2g_orders (
    id               text primary key,
    idempotency_key  text not null unique,
    status           text not null,
    payment_status   text not null default 'unpaid',
    customer_name    text not null,
    customer_phone   text not null,
    customer_email   text,
    company          text,
    total            numeric(10,2) not null,
    created_at       timestamptz not null default now(),
    updated_at       timestamptz not null default now(),
    data             jsonb not null
  )`,
  `create table if not exists s2g_trash (
    id          text primary key,
    data        jsonb not null,
    deleted_at  timestamptz not null default now(),
    deleted_by  text
  )`,
  `create table if not exists s2g_files (
    path          text primary key,
    content_type  text not null,
    data          bytea not null,
    created_at    timestamptz not null default now()
  )`,
];

type Doc = Record<string, unknown>;

const preflight = { ready: true, score: 96, errors: [], warnings: ['קו דק'] };

/** A stamp-bot line: no elements, the bot form (JSON in a string) and its frozen drawing. */
export const botOrder: Doc = {
  id: 'ORD-OLD-BOT',
  token: 'tok-bot',
  idempotencyKey: 'key-bot',
  createdAt: '2026-11-01T08:00:00.000Z',
  updatedAt: '2026-11-01T09:30:00.123Z',
  status: 'READY_FOR_PRODUCTION',
  paymentStatus: 'paid',
  paymentMethod: 'tranzila',
  paymentRef: 'TRZ-1',
  customer: { name: 'דנה לוי', phone: '050-123-4567', email: 'dana@example.com', company: '', companyId: '512345678', poNumber: 'PO-7' },
  shipping: { method: 'courier', label: 'שליח', price: 30, eta: '2-3 ימים', address: { street: 'הרצל 1', city: 'תל אביב', zip: '6100000', notes: 'קומה 2' }, carrier: 'זיג זג', carrierAccount: '1234' },
  items: [
    {
      id: '1',
      productSlug: 'round-40',
      productName: 'חותמת עגולה 40',
      cardName: 'עגול 40',
      size: '40 מ"מ',
      width: 40,
      height: 40,
      ink: 'blue',
      bodyColor: 'black',
      quantity: 2,
      unitPrice: 119.9,
      total: 239.8,
      priceLines: [{ label: 'בסיס', amount: 119.9 }],
      addons: { pad: 1 },
      designVersionId: 'DV-bot1',
      design: {
        version: 1,
        modelId: 'round-40',
        shape: 'circle',
        width: 40,
        height: 40,
        border: { style: 'none', thickness: 0, inset: 0, gap: 0 },
        elements: [],
        inkColor: 'blue',
        bot: { form: JSON.stringify({ family: 'round', lines: ['משרד עו"ד לוי ושות\''] }), hash: 'h1', svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' },
      },
      profileId: 'standard',
      mirror: false,
      preflight,
      files: [
        { name: 'ORD-OLD-BOT_1.pdf', kind: 'production-pdf', size: 1200, path: 'ORD-OLD-BOT/ORD-OLD-BOT_1.pdf' },
        { name: 'ORD-OLD-BOT_1.svg', kind: 'production-svg', size: 800, path: 'ORD-OLD-BOT/ORD-OLD-BOT_1.svg' },
      ],
      productionJobId: 'JOB-ORD-OLD-BOT-1',
    },
  ],
  subtotal: 239.8,
  discount: 0,
  couponCode: 'WELCOME',
  rewardCode: 'S2G7-ABC123',
  shippingPrice: 30,
  total: 269.8,
  notes: 'בבקשה מהר',
  staffNotes: [
    { at: '2026-11-01T08:10:00.000Z', by: 'admin', text: 'לקוחה חוזרת' },
    { at: '2026-11-01T08:20:00.000Z', by: 'admin', text: 'אושר טלפונית' },
  ],
  audit: [
    { at: '2026-11-01T08:00:00.000Z', actor: 'customer', action: 'created', to: 'PAYMENT_PENDING' },
    { at: '2026-11-01T08:05:00.000Z', actor: 'tranzila', action: 'payment', note: 'שולם ₪269.8' },
    { at: '2026-11-01T08:05:00.000Z', actor: 'tranzila', action: 'status', from: 'PAYMENT_PENDING', to: 'PAID' },
    { at: '2026-11-01T08:06:00.000Z', actor: 'system', action: 'status', from: 'PAID', to: 'READY_FOR_PRODUCTION' },
  ],
  notificationsSent: ['order.created:customer', 'order.created:staff', 'order.created:customer:wa', 'payment.failed:staff', 'payment.reminder', 'order.created:customer'],
  urgent: false,
};

/** An editor line with a quote in its text, tracking and courier history. */
export const editorOrder: Doc = {
  id: 'ORD-OLD-EDT',
  token: 'tok-edt',
  idempotencyKey: 'key-edt',
  createdAt: '2026-11-02T10:00:00.000Z',
  updatedAt: '2026-11-03T12:00:00.000Z',
  status: 'SHIPPED',
  paymentStatus: 'paid',
  paymentMethod: 'manual',
  customer: { name: 'יוסי כהן', phone: '+972 52 765 4321', email: 'yossi@example.com' },
  shipping: {
    method: 'courier',
    label: 'שליח',
    price: 25,
    address: { street: 'ביאליק 5', city: 'חיפה' },
    carrier: 'זיג זג',
    trackingNumber: 'ZZ998877',
    trackingUrl: 'https://track.example/ZZ998877',
    labelUrl: 'https://label.example/1.pdf',
    statusHistory: [{ status: 'נאסף', date: '2026-11-03' }],
  },
  items: [
    {
      id: '1',
      productSlug: 'print-30',
      productName: 'חותמת מלבנית 30',
      size: '30x10',
      width: 30,
      height: 10,
      ink: 'black',
      quantity: 1,
      unitPrice: 89,
      total: 89,
      designVersionId: 'DV-edt1',
      design: {
        version: 1,
        modelId: 'print-30',
        shape: 'rect',
        width: 30,
        height: 10,
        border: { style: 'rect', thickness: 0.3, inset: 0.5, gap: 0 },
        elements: [{ id: 'e1', type: 'text', text: 'עו"ד יוסי כהן', x: 15, y: 5, fontSize: 3, nullable: null }],
        inkColor: 'black',
      },
      profileId: 'standard',
      mirror: false,
      preflight,
      files: [],
      worker: 'מיכל',
      startedAt: '2026-11-03T08:00:00.000Z',
      finishedAt: '2026-11-03T09:00:00.000Z',
    },
  ],
  subtotal: 89,
  discount: 8.9,
  shippingPrice: 25,
  total: 105.1,
  adjustment: 0,
  staffNotes: [],
  audit: [{ at: '2026-11-02T10:00:00.000Z', actor: 'customer', action: 'created', to: 'PAYMENT_PENDING' }],
  notificationsSent: ['order.shipped:customer'],
  urgent: true,
};

/** An early order: no token, payment method, sums or eta; an obsolete key on the order and on the line; an unknown message id. */
export const legacyOrder: Doc = {
  id: 'ORD-OLD-LEG',
  idempotencyKey: 'key-leg',
  createdAt: '2025-01-05T07:00:00.000Z',
  updatedAt: '2025-01-05T07:00:00.000Z',
  status: 'DELIVERED',
  paymentStatus: 'paid',
  customer: { name: 'ותיק', phone: '03-1234567' },
  shipping: { method: 'pickup', label: 'איסוף עצמי', price: 0 },
  items: [
    {
      id: '1',
      productName: 'חותמת ישנה',
      size: '38x14',
      width: 38,
      height: 14,
      ink: 'red',
      quantity: 1,
      unitPrice: 33.335,
      total: 33.335,
      designVersionId: 'DV-leg',
      design: { version: 1, modelId: 'old', shape: 'rect', width: 38, height: 14, border: { style: 'none', thickness: 0, inset: 0, gap: 0 }, elements: [], inkColor: 'red' },
      profileId: 'standard',
      mirror: true,
      preflight: { ready: true, score: 80, errors: [], warnings: [] },
      files: [],
      legacyThing: 42,
    },
  ],
  shippingPrice: 0,
  total: 33.34,
  staffNotes: [],
  audit: [],
  notificationsSent: ['weird-id'],
  oldField: 'x',
};

/** In the recycle bin only. */
export const trashOrder: Doc = {
  ...legacyOrder,
  id: 'ORD-OLD-TRS',
  idempotencyKey: 'key-trs',
  oldField: undefined,
  items: [{ ...(legacyOrder.items as Doc[])[0], legacyThing: undefined }],
  notificationsSent: [],
};

/** In the recycle bin with the id of a live order (left alone). */
export const trashSameId: Doc = { ...trashOrder, id: 'ORD-OLD-EDT', idempotencyKey: 'key-edt-old' };

/** In the recycle bin with the idempotency key of a live order (recorded as a problem). */
export const trashSameKey: Doc = { ...trashOrder, id: 'ORD-OLD-TKY', idempotencyKey: 'key-bot' };

/** A row whose data cannot be an order. */
export const malformed: Doc = { id: 'ORD-OLD-BAD', idempotencyKey: 'key-bad', status: 'PAID', customer: { name: 'x', phone: '1' }, items: 'nope' };

const clean = (d: Doc) => JSON.parse(JSON.stringify(d)) as Doc;

/** Inserts an old document the way the old saveOrder did. */
export async function insertOld(client: pg.Client, d: Doc) {
  const c = (d.customer ?? {}) as Doc;
  await client.query(
    `insert into s2g_orders (id, idempotency_key, status, payment_status, customer_name, customer_phone, customer_email, company, total, created_at, updated_at, data)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)`,
    [d.id, d.idempotencyKey, d.status, d.paymentStatus ?? 'unpaid', c.name, c.phone, c.email ?? null, c.company ?? null, d.total ?? 0, d.createdAt ?? new Date().toISOString(), d.updatedAt ?? new Date().toISOString(), JSON.stringify(clean(d))],
  );
}

export async function insertTrash(client: pg.Client, d: Doc, by = 'admin', at = '2026-11-20T10:00:00.000Z') {
  await client.query(`insert into s2g_trash (id, data, deleted_at, deleted_by) values ($1, $2::jsonb, $3, $4)`, [d.id, JSON.stringify(clean(d)), at, by]);
}

/** A raw client on the current DATABASE_URL (the test file's schema). */
export async function rawClient(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  return client;
}

/** Builds the old tables and rows: the live documents, the recycle-bin rows and the malformed row. */
export async function seedOld(client: pg.Client) {
  for (const stmt of OLD_DDL) await client.query(stmt);
  for (const d of [botOrder, editorOrder, legacyOrder, malformed]) await insertOld(client, d);
  await insertTrash(client, trashOrder);
  await insertTrash(client, trashSameId);
  await insertTrash(client, trashSameKey);
}

/** The document as stored (undefined keys dropped), for comparisons. */
export const stored = clean;
