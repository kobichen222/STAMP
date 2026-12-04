import { normalizePhone } from '@/lib/phone';
import type { AuditEntry, Order, OrderItem, OrderListItem, ProductionFileRef } from '../orders/types';
import type { MessageChannel, MessageRecipient, UnmappedKey } from './orders';

/**
 * The one mapping between an `Order` and the order tables (docs/ORDER_MODEL.md section 2 and 5):
 * - `orderToRows` turns an Order (a new one, or an old `data` document) into rows; insertOrder and the conversion
 *   both use it, so the mapping exists once.
 * - `orderSelect` is the assembly SELECT every read uses (one statement, one snapshot), and `rowToOrder` maps its row.
 * Row objects use the column names, so SQL binds them with jsonb_populate_record(set) (R5: passed as JSON text).
 */

// ------------------------------------------------------------------ columns

/** s2g_orders columns written from an Order (id and data excluded). */
export const ORDER_COLS = [
  'idempotency_key', 'token', 'status', 'payment_status', 'payment_method', 'payment_ref', 'last_payment_code',
  'customer_name', 'customer_phone', 'customer_email', 'company', 'company_id', 'po_number', 'phone_norm',
  'subtotal', 'discount', 'shipping_price', 'total', 'adjustment', 'coupon_code', 'reward_code', 'notes', 'urgent',
  'ship_method', 'ship_label', 'ship_eta', 'ship_street', 'ship_city', 'ship_zip', 'ship_address_notes',
  'carrier', 'carrier_account', 'tracking_number', 'tracking_url', 'label_url', 'status_history',
  'created_at', 'updated_at', 'version', 'deleted_at', 'deleted_by',
] as const;

/** s2g_order_items columns (order_id excluded). */
export const ITEM_COLS = [
  'id', 'position', 'rev', 'product_slug', 'product_name', 'card_name', 'size', 'width', 'height', 'ink', 'body_color',
  'quantity', 'unit_price', 'total', 'price_lines', 'addons', 'design_version_id', 'design', 'profile_id', 'mirror',
  'preflight', 'production_job_id', 'worker', 'started_at', 'finished_at',
] as const;

/** s2g_order_files columns (order_id excluded). */
export const FILE_COLS = ['item_id', 'seq', 'kind', 'name', 'path', 'size'] as const;
export const EVENT_COLS = ['at', 'actor', 'actor_email', 'action', 'from_status', 'to_status', 'note', 'item_id'] as const;
export const NOTE_COLS = ['at', 'by', 'by_email', 'text'] as const;
export const MESSAGE_COLS = ['key', 'event', 'recipient', 'channel', 'address', 'status'] as const;

type Row = Record<string, unknown>;

export interface OrderRows {
  order: Row & { id: string };
  items: Row[];
  files: Row[];
  events: Row[];
  notes: Row[];
  messages: Row[];
  unmapped: UnmappedKey[];
}

/** `x.a, x.b, ...` */
export const cols = (list: readonly string[], prefix = '') => list.map((c) => `${prefix}${c}`).join(', ');

// ------------------------------------------------------------------ Order -> rows

/** `''` stays `''`; only undefined (and null) become null. */
const v = (x: unknown) => (x === undefined ? null : x);
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

const KNOWN = {
  order: ['id', 'token', 'idempotencyKey', 'createdAt', 'updatedAt', 'status', 'paymentStatus', 'paymentMethod', 'paymentRef', 'lastPaymentCode', 'customer', 'shipping', 'items', 'subtotal', 'discount', 'couponCode', 'rewardCode', 'shippingPrice', 'total', 'notes', 'staffNotes', 'audit', 'notificationsSent', 'urgent', 'adjustment', 'version', 'deletedAt', 'deletedBy'],
  customer: ['name', 'phone', 'email', 'company', 'companyId', 'poNumber'],
  shipping: ['method', 'label', 'price', 'eta', 'address', 'carrier', 'carrierAccount', 'trackingNumber', 'trackingUrl', 'labelUrl', 'statusHistory'],
  address: ['street', 'city', 'zip', 'notes'],
  item: ['id', 'rev', 'productSlug', 'productName', 'cardName', 'size', 'width', 'height', 'ink', 'bodyColor', 'quantity', 'unitPrice', 'total', 'priceLines', 'addons', 'designVersionId', 'design', 'profileId', 'mirror', 'preflight', 'files', 'productionJobId', 'worker', 'startedAt', 'finishedAt'],
  file: ['name', 'kind', 'size', 'path'],
  audit: ['at', 'actor', 'action', 'from', 'to', 'note'],
  note: ['at', 'by', 'text'],
};

function unknownKeys(obj: unknown, known: string[], path: string, out: UnmappedKey[]) {
  if (!isObj(obj)) return;
  for (const [k, value] of Object.entries(obj)) if (!known.includes(k) && value !== undefined) out.push({ path: path ? `${path}.${k}` : k, value });
}

/** Keys of an old document outside the known Order shape (info only). */
export function unmappedKeys(o: Order): UnmappedKey[] {
  const out: UnmappedKey[] = [];
  unknownKeys(o, KNOWN.order, '', out);
  unknownKeys(o.customer, KNOWN.customer, 'customer', out);
  unknownKeys(o.shipping, KNOWN.shipping, 'shipping', out);
  unknownKeys(o.shipping?.address, KNOWN.address, 'shipping.address', out);
  (o.items ?? []).forEach((it, i) => {
    unknownKeys(it, KNOWN.item, `items[${i}]`, out);
    (Array.isArray(it?.files) ? it.files : []).forEach((f, j) => unknownKeys(f, KNOWN.file, `items[${i}].files[${j}]`, out));
  });
  (Array.isArray(o.audit) ? o.audit : []).forEach((e, i) => unknownKeys(e, KNOWN.audit, `audit[${i}]`, out));
  (Array.isArray(o.staffNotes) ? o.staffNotes : []).forEach((n, i) => unknownKeys(n, KNOWN.note, `staffNotes[${i}]`, out));
  return out;
}

/** An old notificationsSent id -> its message columns (section 4). `known: false` = stored as-is and listed as unmapped. */
export function parseMessageKey(key: string): { event: string; recipient: MessageRecipient; channel: MessageChannel; known: boolean } {
  if (key === 'payment.reminder') return { event: key, recipient: 'customer', channel: 'email', known: true };
  const m = /^(.+?):(customer|staff)(:wa)?$/.exec(key);
  if (m) return { event: m[1], recipient: m[2] as MessageRecipient, channel: m[3] ? 'whatsapp' : 'email', known: true };
  return { event: key, recipient: 'staff', channel: 'email', known: false };
}

function need(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(`malformed order: ${what}`);
}

/**
 * Maps an Order (or an old `data` document) to table rows. Throws on a document that cannot be an order
 * (the conversion records the message as the row's problem).
 */
export function orderToRows(o: Order): OrderRows {
  need(isObj(o), 'not an object');
  need(typeof o.id === 'string' && o.id, 'id');
  need(typeof o.idempotencyKey === 'string', 'idempotencyKey');
  need(typeof o.status === 'string', 'status');
  need(isObj(o.customer), 'customer');
  need(o.shipping === undefined || isObj(o.shipping), 'shipping');
  need(Array.isArray(o.items), 'items');
  for (const k of ['audit', 'staffNotes', 'notificationsSent'] as const) need(o[k] === undefined || Array.isArray(o[k]), k);

  const c = o.customer;
  const s = o.shipping ?? ({} as Order['shipping']);
  const a = isObj(s.address) ? s.address : undefined;
  const order = {
    id: o.id,
    idempotency_key: o.idempotencyKey,
    token: v(o.token),
    status: o.status,
    payment_status: v(o.paymentStatus),
    payment_method: v(o.paymentMethod),
    payment_ref: v(o.paymentRef),
    last_payment_code: v(o.lastPaymentCode),
    customer_name: v(c.name),
    customer_phone: v(c.phone),
    customer_email: v(c.email),
    company: v(c.company),
    company_id: v(c.companyId),
    po_number: v(c.poNumber),
    phone_norm: normalizePhone(typeof c.phone === 'string' ? c.phone : null),
    subtotal: v(o.subtotal),
    discount: v(o.discount),
    // R14: one column; Order.shippingPrice and Order.shipping.price are always equal
    shipping_price: v(o.shippingPrice ?? s.price),
    total: v(o.total),
    adjustment: v(o.adjustment),
    coupon_code: v(o.couponCode),
    reward_code: v(o.rewardCode),
    notes: v(o.notes),
    urgent: o.urgent === true,
    ship_method: v(s.method),
    ship_label: v(s.label),
    ship_eta: v(s.eta),
    ship_street: v(a?.street),
    ship_city: v(a?.city),
    ship_zip: v(a?.zip),
    ship_address_notes: v(a?.notes),
    carrier: v(s.carrier),
    carrier_account: v(s.carrierAccount),
    tracking_number: v(s.trackingNumber),
    tracking_url: v(s.trackingUrl),
    label_url: v(s.labelUrl),
    status_history: v(s.statusHistory),
    created_at: v(o.createdAt),
    updated_at: v(o.updatedAt),
    version: typeof o.version === 'number' ? o.version : 1,
    deleted_at: v(o.deletedAt),
    deleted_by: v(o.deletedBy),
  };

  const items: Row[] = [];
  const files: Row[] = [];
  o.items.forEach((it: OrderItem, i) => {
    need(isObj(it), `items[${i}]`);
    const id = typeof it.id === 'string' && it.id ? it.id : String(i + 1);
    items.push({
      id,
      position: i,
      rev: typeof it.rev === 'number' ? it.rev : 1,
      product_slug: v(it.productSlug),
      product_name: v(it.productName),
      card_name: v(it.cardName),
      size: v(it.size),
      width: v(it.width),
      height: v(it.height),
      ink: v(it.ink),
      body_color: v(it.bodyColor),
      quantity: v(it.quantity),
      unit_price: v(it.unitPrice),
      total: v(it.total),
      price_lines: v(it.priceLines),
      addons: v(it.addons),
      design_version_id: v(it.designVersionId),
      design: v(it.design),
      profile_id: v(it.profileId),
      mirror: it.mirror ?? false,
      preflight: v(it.preflight),
      production_job_id: v(it.productionJobId),
      worker: v(it.worker),
      started_at: v(it.startedAt),
      finished_at: v(it.finishedAt),
    });
    need(it.files === undefined || Array.isArray(it.files), `items[${i}].files`);
    (it.files ?? []).forEach((f: ProductionFileRef, j) => files.push({ item_id: id, seq: j, kind: v(f?.kind), name: v(f?.name), path: v(f?.path), size: v(f?.size) }));
  });

  const events = (o.audit ?? []).map((e: AuditEntry) => ({
    at: v(e?.at),
    actor: v(e?.actor),
    actor_email: null,
    action: v(e?.action),
    from_status: v(e?.from),
    to_status: v(e?.to),
    note: v(e?.note),
    item_id: null,
  }));
  const notes = (o.staffNotes ?? []).map((n) => ({ at: v(n?.at), by: v(n?.by), by_email: null, text: v(n?.text) }));

  const unmapped = unmappedKeys(o);
  const messages: Row[] = [];
  (o.notificationsSent ?? []).forEach((key, i) => {
    need(typeof key === 'string', `notificationsSent[${i}]`);
    const m = parseMessageKey(key);
    if (!m.known) unmapped.push({ path: `notificationsSent[${i}]`, value: key });
    messages.push({ key, event: m.event, recipient: m.recipient, channel: m.channel, address: null, status: 'sent' });
  });

  return { order, items, files, events, notes, messages, unmapped };
}

// ------------------------------------------------------------------ child inserts

/**
 * CTEs (to follow `o as (... returning id)`) that insert the children of the order in `o` from the jsonb parameters
 * given by placeholder (`$5` ...). Every insert hangs off `o`, so nothing is written when `o` wrote no row. Events and
 * notes are inserted in array order (R6), messages skip a repeated key.
 */
export function childCtes(p: { items: string; files: string; events: string; notes: string; messages: string }): string {
  return `i as (insert into s2g_order_items (order_id, ${cols(ITEM_COLS)})
      select o.id, ${cols(ITEM_COLS, 'x.')} from o cross join jsonb_populate_recordset(null::s2g_order_items, ${p.items}::jsonb) x),
    f as (insert into s2g_order_files (order_id, ${cols(FILE_COLS)})
      select o.id, ${cols(FILE_COLS, 'x.')} from o cross join jsonb_populate_recordset(null::s2g_order_files, ${p.files}::jsonb) x),
    e as (insert into s2g_order_events (order_id, ${cols(EVENT_COLS)})
      select o.id, coalesce(x.at, now()), x.actor, x.actor_email, x.action, x.from_status, x.to_status, x.note, x.item_id
      from o cross join jsonb_populate_recordset(null::s2g_order_events, ${p.events}::jsonb) with ordinality x order by x.ordinality),
    n as (insert into s2g_order_notes (order_id, ${cols(NOTE_COLS)})
      select o.id, coalesce(x.at, now()), x.by, x.by_email, x.text
      from o cross join jsonb_populate_recordset(null::s2g_order_notes, ${p.notes}::jsonb) with ordinality x order by x.ordinality),
    m as (insert into s2g_messages (order_id, ${cols(MESSAGE_COLS)})
      select o.id, ${cols(MESSAGE_COLS, 'x.')}
      from o cross join jsonb_populate_recordset(null::s2g_messages, ${p.messages}::jsonb) with ordinality x order by x.ordinality
      on conflict (order_id, key) do nothing)`;
}

// ------------------------------------------------------------------ assembly SELECT

const ITEM_FIELDS: [string, string][] = [
  ['id', 'i.id'], ['rev', 'i.rev'], ['productSlug', 'i.product_slug'], ['productName', 'i.product_name'], ['cardName', 'i.card_name'],
  ['size', 'i.size'], ['width', 'i.width'], ['height', 'i.height'], ['ink', 'i.ink'], ['bodyColor', 'i.body_color'],
  ['quantity', 'i.quantity'], ['unitPrice', 'i.unit_price'], ['total', 'i.total'], ['priceLines', 'i.price_lines'],
  ['addons', 'i.addons'], ['designVersionId', 'i.design_version_id'], ['profileId', 'i.profile_id'], ['mirror', 'i.mirror'],
  ['preflight', 'i.preflight'], ['productionJobId', 'i.production_job_id'], ['worker', 'i.worker'],
  ['startedAt', 'i.started_at'], ['finishedAt', 'i.finished_at'],
];

const build = (fields: [string, string][]) => `jsonb_build_object(${fields.map(([k, e]) => `'${k}', ${e}`).join(', ')})`;

/**
 * The select list and FROM of every order read (alias `o`): the explicit order columns (never `data`, R14), the items
 * with their files, the events, and in the full view the staff notes and the sent message keys. The list view has no
 * design, no notes and no keys, and only status events (to_status is not null).
 */
export function orderSelect(view: 'full' | 'list'): string {
  const full = view === 'full';
  const files = `(select coalesce(jsonb_agg(jsonb_build_object('name', f.name, 'kind', f.kind, 'size', f.size, 'path', f.path) order by f.seq), '[]'::jsonb)
      from s2g_order_files f where f.order_id = i.order_id and f.item_id = i.id)`;
  const item = `${build([...ITEM_FIELDS, ['files', files]])}${full ? ` || jsonb_build_object('design', i.design)` : ''}`;
  return `select o.id, ${cols(ORDER_COLS, 'o.')},
    (select coalesce(jsonb_agg(${item} order by i.position, i.id), '[]'::jsonb) from s2g_order_items i where i.order_id = o.id) as items,
    (select coalesce(jsonb_agg(jsonb_build_object('at', e.at, 'actor', e.actor, 'action', e.action, 'from', e.from_status, 'to', e.to_status, 'note', e.note) order by e.id), '[]'::jsonb)
       from s2g_order_events e where e.order_id = o.id${full ? '' : ' and e.to_status is not null'}) as audit${
    full
      ? `,
    (select coalesce(jsonb_agg(jsonb_build_object('at', n.at, 'by', n.by, 'text', n.text) order by n.id), '[]'::jsonb) from s2g_order_notes n where n.order_id = o.id) as staff_notes,
    (select coalesce(jsonb_agg(m.key order by m.id), '[]'::jsonb) from s2g_messages m where m.order_id = o.id and m.status = 'sent') as sent`
      : ''
  }
  from s2g_orders o`;
}

/** Reads see only rows that are orders: new rows (no data) and converted ones (R9). */
export const READABLE = '(o.data is null or o.converted_at is not null)';

// ------------------------------------------------------------------ row -> Order

export const iso = (x: unknown): string => (x instanceof Date ? x : new Date(String(x))).toISOString();
const num = (x: unknown) => (x == null ? undefined : Number(x));

/** Sets `obj[key]` only when the value is not null / undefined (an absent field stays absent). */
function put<T extends object>(obj: T, key: string, value: unknown) {
  if (value !== null && value !== undefined) (obj as Record<string, unknown>)[key] = value;
}

function toItem(x: Record<string, unknown>): OrderItem {
  const it = {} as OrderItem;
  for (const [k] of ITEM_FIELDS) {
    const val = x[k];
    if (k === 'startedAt' || k === 'finishedAt') put(it, k, val == null ? null : iso(val));
    else if (k === 'unitPrice' || k === 'total' || k === 'width' || k === 'height' || k === 'quantity') put(it, k, num(val));
    else put(it, k, val);
  }
  if ('design' in x) put(it, 'design', x.design);
  it.files = (x.files as ProductionFileRef[]) ?? [];
  return it;
}

/** Maps a row of `orderSelect(view)` to the Order (full) or OrderListItem (list). */
export function rowToOrder(r: Row, view: 'full'): Order;
export function rowToOrder(r: Row, view: 'list'): OrderListItem;
export function rowToOrder(r: Row, view: 'full' | 'list'): Order | OrderListItem {
  const customer = {} as Order['customer'];
  put(customer, 'name', r.customer_name);
  put(customer, 'phone', r.customer_phone);
  put(customer, 'email', r.customer_email);
  put(customer, 'company', r.company);
  put(customer, 'companyId', r.company_id);
  put(customer, 'poNumber', r.po_number);

  const shipping = {} as Order['shipping'];
  put(shipping, 'method', r.ship_method);
  put(shipping, 'label', r.ship_label);
  put(shipping, 'price', num(r.shipping_price));
  put(shipping, 'eta', r.ship_eta);
  if (r.ship_street != null || r.ship_city != null) {
    const address = {} as NonNullable<Order['shipping']['address']>;
    put(address, 'street', r.ship_street);
    put(address, 'city', r.ship_city);
    put(address, 'zip', r.ship_zip);
    put(address, 'notes', r.ship_address_notes);
    shipping.address = address;
  }
  put(shipping, 'carrier', r.carrier);
  put(shipping, 'carrierAccount', r.carrier_account);
  put(shipping, 'trackingNumber', r.tracking_number);
  put(shipping, 'trackingUrl', r.tracking_url);
  put(shipping, 'labelUrl', r.label_url);
  put(shipping, 'statusHistory', r.status_history);

  const o = {} as Order;
  put(o, 'id', r.id);
  put(o, 'token', r.token);
  put(o, 'idempotencyKey', r.idempotency_key);
  o.createdAt = iso(r.created_at);
  o.updatedAt = iso(r.updated_at);
  put(o, 'status', r.status);
  put(o, 'paymentStatus', r.payment_status);
  put(o, 'paymentMethod', r.payment_method);
  put(o, 'paymentRef', r.payment_ref);
  put(o, 'lastPaymentCode', r.last_payment_code);
  o.customer = customer;
  o.shipping = shipping;
  o.items = ((r.items as Record<string, unknown>[]) ?? []).map(toItem);
  put(o, 'subtotal', num(r.subtotal));
  put(o, 'discount', num(r.discount));
  put(o, 'couponCode', r.coupon_code);
  put(o, 'rewardCode', r.reward_code);
  put(o, 'shippingPrice', num(r.shipping_price));
  put(o, 'total', num(r.total));
  put(o, 'notes', r.notes);
  o.audit = ((r.audit as Record<string, unknown>[]) ?? []).map((e) => {
    const a = { at: iso(e.at) } as AuditEntry;
    put(a, 'actor', e.actor);
    put(a, 'action', e.action);
    put(a, 'from', e.from);
    put(a, 'to', e.to);
    put(a, 'note', e.note);
    return a;
  });
  if (view === 'full') {
    o.staffNotes = ((r.staff_notes as Record<string, unknown>[]) ?? []).map((n) => ({ at: iso(n.at), by: String(n.by), text: String(n.text) }));
    o.notificationsSent = (r.sent as string[]) ?? [];
  }
  if (r.urgent === true) o.urgent = true;
  put(o, 'adjustment', num(r.adjustment));
  o.version = Number(r.version);
  if (r.deleted_at != null) o.deletedAt = iso(r.deleted_at);
  put(o, 'deletedBy', r.deleted_by);
  return o;
}
