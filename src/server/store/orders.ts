import type { NeonQueryFunction } from '@neondatabase/serverless';
import { normalizePhone } from '@/lib/phone';
import type { AuditEntry, Customer, ListOptions, Order, OrderItem, OrderListItem, OrderStatus, ProductionFileRef, Shipping } from '../orders/types';
import { db } from './neon';
import { convertOne } from './order-convert';
import { childCtes, cols, iso, ORDER_COLS, orderSelect, orderToRows, READABLE, rowToOrder } from './order-rows';

/**
 * The order store: every read and write of an order goes through this module (docs/ORDER_MODEL.md section 2,
 * as amended by R1-R15). Reads are one statement each (one snapshot). Writes are short atomic commands:
 * a single CTE statement, or one `sql.transaction([...])` that aborts as a whole.
 *
 * Shared rules for every function below:
 * - Version rule: every UPDATE of an `s2g_orders` row or its items sets `version = version + 1, updated_at = now()`.
 *   Inserting events, notes or messages does not bump it. The shipment claim (ship_claimed_at) is not order content
 *   and does not bump it either.
 * - Lock order (R4): a multi-statement command touches its `s2g_orders` row first, then items / files.
 * - Parameters (R5): arrays / objects bound for jsonb are passed as `JSON.stringify(x)` and cast `::jsonb`;
 *   a parameter used only in `$x is null` gets an explicit cast (`$x::text is null`, `$x::text[]`).
 * - Asserts (R2): `select s2g_assert(<cond>, 's2g:...')` at select level, never in `from`.
 * - Deleted orders are excluded unless `includeDeleted` / `deleted` is passed.
 * - Unconverted or failed rows are never read as orders (R9): reads filter `(data is null or converted_at is not null)`,
 *   and commands do not touch them either (the conversion would overwrite what they wrote).
 * - Reads select explicit columns, never `to_jsonb(o) - 'data'` (R14). The row and its children come back as jsonb
 *   and are mapped by one function in `order-rows.ts`.
 */

/** The SQL client `db()` returns (Neon HTTP, or node-postgres through `local-pg.ts`). */
export type Sql = NeonQueryFunction<false, false>;

// ------------------------------------------------------------------ errors

/** A compare-and-set or version check was lost (`s2g:conflict`). Nothing of the command was written. */
export class OrderConflictError extends Error {
  constructor(message = 's2g:conflict') {
    super(message);
    this.name = 'OrderConflictError';
  }
}

/** A personal one-time coupon was already redeemed (`s2g:coupon_used`). Nothing of the order was written. */
export class CouponUsedError extends Error {
  constructor(message = 's2g:coupon_used') {
    super(message);
    this.name = 'CouponUsedError';
  }
}

/**
 * Maps a driver error (NeonDbError or a node-postgres error) whose message starts with `s2g:` to the matching class
 * above (`s2g:conflict` -> OrderConflictError, `s2g:coupon_used` -> CouponUsedError). Any other error is returned
 * unchanged. Usage: `catch (e) { throw toStoreError(e); }`.
 */
export function toStoreError(e: unknown): unknown {
  if (e instanceof OrderConflictError || e instanceof CouponUsedError) return e;
  const message = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  const code = /(?:^|\s)s2g:(\w+)/.exec(message)?.[1];
  if (code === 'conflict') return new OrderConflictError();
  if (code === 'coupon_used') return new CouponUsedError();
  return e;
}

// ------------------------------------------------------------------ types

/** Money totals of an order. `shippingPrice` fills both `Order.shippingPrice` and `Order.shipping.price` (R14). */
export interface OrderSums {
  subtotal: number;
  discount: number;
  shippingPrice: number;
  total: number;
}

/** An event row (s2g_order_events) to insert. */
export interface EventInput {
  actor: string;
  actorEmail?: string;
  action: string;
  note?: string;
  from?: OrderStatus;
  to?: OrderStatus;
  itemId?: string;
}

/** One kept line of a staff edit. Every kept line gets `rev = rev + 1` (R12: the edit regenerates all lines). */
export interface StaffEditItem {
  id: string;
  quantity: number;
  ink: OrderItem['ink'];
  /** The design with the new ink (`design.inkColor`); a bot line keeps its frozen drawing. */
  design: OrderItem['design'];
  addons?: OrderItem['addons'];
  unitPrice: number;
  total: number;
  priceLines?: OrderItem['priceLines'];
}

/** A staff edit of the order form (applyOrderEdit), written by saveStaffEdit in one transaction. */
export interface StaffEdit {
  customer: Customer;
  /** Method, label, eta, address, carrier and carrier account as chosen; tracking fields are not touched. */
  shipping: Pick<Shipping, 'method' | 'label' | 'eta' | 'address' | 'carrier' | 'carrierAccount'>;
  notes?: string;
  adjustment?: number;
  sums: OrderSums;
  /** The kept lines. Lines of the order missing from this list are deleted (with their files). */
  items: StaffEditItem[];
  /** The 'edited' event (its note is the change summary). Written only when `event` is given. */
  event?: { actor: string; actorEmail?: string; note: string };
}

/** The new content of one replaced line (replaceItem). Its files are deleted; `rev` becomes `rev + 1`. */
export interface ItemPatch {
  productSlug: string;
  productName: string;
  /** null = remove the card name (a line from the editor). */
  cardName: string | null;
  size: string;
  width: number;
  height: number;
  ink: OrderItem['ink'];
  design: OrderItem['design'];
  designVersionId: string;
}

/** Repriced fields of a line after a replace (every line of the order, the replaced one included). */
export interface ItemPrice {
  id: string;
  quantity: number;
  unitPrice: number;
  total: number;
  priceLines?: OrderItem['priceLines'];
}

export interface ReplaceItem {
  expectVersion: number;
  itemId: string;
  expectRev: number;
  item: ItemPatch;
  prices: ItemPrice[];
  sums: OrderSums;
  /** The 'design_edited' event. */
  event: { actor: string; actorEmail?: string; note: string };
}

/** The production result of one line (recordItemFiles). */
export interface ItemFiles {
  files: ProductionFileRef[];
  preflight: OrderItem['preflight'];
  profileId: string;
  mirror: boolean;
  productionJobId: string;
}

export type MessageRecipient = 'customer' | 'staff';
export type MessageChannel = 'email' | 'whatsapp';
/** R13: no `skipped`. A message that should not go out is simply not claimed. */
export type MessageStatus = 'pending' | 'sent' | 'failed';

/** A message to claim. `key` is exactly the old `notificationsSent` id (e.g. `order.created:customer:wa`). */
export interface MessageSpec {
  key: string;
  event: string;
  recipient: MessageRecipient;
  channel: MessageChannel;
  address?: string;
}

/** The outcome of a claimed message. */
export interface MessageResult {
  key: string;
  status: 'sent' | 'failed';
  error?: string;
}

/** A row of s2g_messages, as the order page lists it. */
export interface MessageRow {
  key: string;
  event: string;
  recipient: MessageRecipient;
  channel: MessageChannel;
  address?: string;
  status: MessageStatus;
  attempts: number;
  error?: string;
  /** Last claim (ISO). */
  at: string;
  sentAt?: string;
}

/** One difference between the assembled order and its old `data` document. */
export interface ConversionDiff {
  path: string;
  data: unknown;
  tables: unknown;
}

/** A key of the old document outside the known Order shape (info only, never fails `ok`). */
export interface UnmappedKey {
  path: string;
  value: unknown;
}

/** A row of s2g_order_conversion (R7 columns), for the conversion page. */
export interface ConversionRow {
  orderId: string;
  source: 'orders' | 'trash';
  dataMd5?: string;
  /** null = not compared (a mapping or conversion problem). */
  ok: boolean | null;
  problem?: string;
  diffs: ConversionDiff[];
  unmapped: UnmappedKey[];
  /** md5(data::text) of the order row no longer equals dataMd5: old code wrote after the conversion (R10). */
  dataChanged: boolean;
  acknowledgedAt?: string;
  acknowledgedBy?: string;
}

export interface DeletedListItem {
  order: OrderListItem;
  deletedAt: string;
  by: string;
}

export type EventListItem = AuditEntry & { orderId: string; itemId?: string };

export interface AdminCounts {
  production: number;
  errors: number;
  leads: number;
  conversionIssues: number;
}

// ------------------------------------------------------------------ helpers

type Row = Record<string, unknown>;

/** Runs a store command on the shared client and maps `s2g:` errors (both drivers) to the error classes. */
async function run<T>(f: (sql: Sql) => Promise<T>): Promise<T> {
  const sql = await db();
  try {
    return await f(sql);
  } catch (e) {
    throw toStoreError(e);
  }
}

/** undefined -> null (a bound parameter). */
const n = (x: unknown) => (x === undefined ? null : x);
/** R5: a JS value bound for jsonb. */
const j = (x: unknown) => JSON.stringify(x ?? null);

/** Commands touch only rows that are orders (R9): a new row, or a converted one. */
const WRITABLE = '(data is null or converted_at is not null)';
const BUMP = 'version = version + 1, updated_at = now()';

const likeOf = (q: string) => `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;

// ------------------------------------------------------------------ reads

const LIVE_ONLY = ' and o.deleted_at is null';

/**
 * One statement: the explicit order columns, items (jsonb_agg order by position, files nested by seq), events
 * (order by id), notes (order by id) and the keys of messages with status 'sent' (order by id) as `notificationsSent`,
 * from s2g_orders where id = $1 [and deleted_at is null]. A row with data not null and converted_at null is converted
 * first (convertOne) and then read (convert-on-read, R9: the only read that does).
 */
export async function getOrder(id: string, opts?: { includeDeleted?: boolean }): Promise<Order | null> {
  return run(async (sql) => {
    const text = `${orderSelect('full')} where o.id = $1 and ${READABLE}${opts?.includeDeleted ? '' : LIVE_ONLY}`;
    let [r] = await sql.query(text, [id]);
    if (!r && (await convertOne(sql, id))) [r] = await sql.query(text, [id]);
    return r ? rowToOrder(r, 'full') : null;
  });
}

/**
 * Same shape as getOrder, by idempotency_key (live and deleted rows alike: a key is used once). A key held by an
 * unconverted row (an old instance created it in the deploy overlap) is converted first, like getOrder, so a
 * duplicate checkout finds its order.
 */
export async function getOrderByIdempotencyKey(key: string): Promise<Order | null> {
  return run(async (sql) => {
    const text = `${orderSelect('full')} where o.idempotency_key = $1 and ${READABLE}`;
    let [r] = await sql.query(text, [key]);
    if (!r) {
      const [old] = await sql.query(`select id from s2g_orders where idempotency_key = $1 and data is not null and converted_at is null`, [key]);
      if (old && (await convertOne(sql, String(old.id)))) [r] = await sql.query(text, [key]);
    }
    return r ? rowToOrder(r, 'full') : null;
  });
}

/**
 * where (data is null or converted_at is not null) and deleted_at is [not] null (opts.deleted)
 *   and ($status::text[] is null or status = any($status)) and ($from::timestamptz is null or created_at >= $from)
 *   and ($to::timestamptz is null or created_at < $to)
 *   and ($q::text is null or s2g_order_search(o.id) ilike $q or ($qPhone::text is not null and phone_norm = $qPhone))
 * order by created_at desc limit $limit offset $offset.
 * `q` is matched as `%q%` (with % and _ escaped) and, when it reads as a phone, as normalizePhone(q).
 * List view: items without design, audit = status events only. `view: 'full'` returns whole orders (print queue,
 * production page). No convert-on-read (R9). The default limit is 200.
 */
export async function listOrders(opts: ListOptions & { view: 'full' }): Promise<Order[]>;
export async function listOrders(opts?: ListOptions & { view?: 'list' }): Promise<OrderListItem[]>;
export async function listOrders(opts: ListOptions & { view?: 'list' | 'full' } = {}): Promise<Order[] | OrderListItem[]> {
  const view = opts.view === 'full' ? 'full' : 'list';
  const q = opts.q?.trim() || null;
  return run(async (sql) => {
    const rows = await sql.query(
      `${orderSelect(view)}
       where ${READABLE} and o.deleted_at is ${opts.deleted ? 'not ' : ''}null
         and ($1::text[] is null or o.status = any($1::text[]))
         and ($2::timestamptz is null or o.created_at >= $2::timestamptz)
         and ($3::timestamptz is null or o.created_at < $3::timestamptz)
         and ($4::text is null or s2g_order_search(o.id) ilike $4::text or ($5::text is not null and o.phone_norm = $5::text))
       order by o.created_at desc limit $6 offset $7`,
      [opts.status?.length ? opts.status : null, n(opts.from), n(opts.to), q && likeOf(q), q && normalizePhone(q), opts.limit ?? 200, opts.offset ?? 0],
    );
    return view === 'full' ? rows.map((r) => rowToOrder(r, 'full')) : rows.map((r) => rowToOrder(r, 'list'));
  });
}

/** The recycle bin: list view of rows with deleted_at is not null, order by deleted_at desc limit $limit. */
export async function listDeleted(limit = 100): Promise<DeletedListItem[]> {
  return run(async (sql) => {
    const rows = await sql.query(`${orderSelect('list')} where ${READABLE} and o.deleted_at is not null order by o.deleted_at desc limit $1`, [limit]);
    return rows.map((r) => {
      const order = rowToOrder(r, 'list');
      return { order, deletedAt: order.deletedAt ?? iso(r.deleted_at), by: order.deletedBy ?? '' };
    });
  });
}

/** Events of one action across orders (the print log): where action = $action order by at desc limit $limit. */
export async function listEvents(o: { action: string; limit?: number }): Promise<EventListItem[]> {
  return run(async (sql) => {
    const rows = await sql.query(
      `select order_id, at, actor, action, from_status, to_status, note, item_id from s2g_order_events
       where action = $1 order by at desc, id desc limit $2`,
      [o.action, o.limit ?? 200],
    );
    return rows.map((r) => {
      const e: EventListItem = { orderId: String(r.order_id), at: iso(r.at), actor: String(r.actor), action: String(r.action) };
      if (r.from_status != null) e.from = r.from_status as OrderStatus;
      if (r.to_status != null) e.to = r.to_status as OrderStatus;
      if (r.note != null) e.note = String(r.note);
      if (r.item_id != null) e.itemId = String(r.item_id);
      return e;
    });
  });
}

/** Every s2g_messages row of an order, order by id (the order page shows the ones not sent). */
export async function listMessages(orderId: string): Promise<MessageRow[]> {
  return run(async (sql) => {
    const rows = await sql.query(
      `select key, event, recipient, channel, address, status, attempts, error, at, sent_at from s2g_messages where order_id = $1 order by id`,
      [orderId],
    );
    return rows.map((r) => {
      const m: MessageRow = {
        key: String(r.key),
        event: String(r.event),
        recipient: r.recipient as MessageRecipient,
        channel: r.channel as MessageChannel,
        status: r.status as MessageStatus,
        attempts: Number(r.attempts),
        at: iso(r.at),
      };
      if (r.address != null) m.address = String(r.address);
      if (r.error != null) m.error = String(r.error);
      if (r.sent_at != null) m.sentAt = iso(r.sent_at);
      return m;
    });
  });
}

/**
 * Menu counters in one statement, live rows only (deleted_at is null, R15): production = READY_FOR_PRODUCTION +
 * IN_PRODUCTION, errors = PRODUCTION_FILE_ERROR, leads = unhandled s2g_contacts, conversionIssues = conversion rows
 * with (ok is not true) and acknowledged_at is null (R11; no md5 here).
 */
export async function adminCounts(): Promise<AdminCounts> {
  return run(async (sql) => {
    const live = `${READABLE}${LIVE_ONLY}`;
    const [r] = await sql.query(`select
      (select count(*)::int from s2g_orders o where ${live} and o.status in ('READY_FOR_PRODUCTION', 'IN_PRODUCTION')) as production,
      (select count(*)::int from s2g_orders o where ${live} and o.status = 'PRODUCTION_FILE_ERROR') as errors,
      (select count(*)::int from s2g_contacts where not handled) as leads,
      (select count(*)::int from s2g_order_conversion where ok is not true and acknowledged_at is null) as conversion_issues`);
    return { production: Number(r.production), errors: Number(r.errors), leads: Number(r.leads), conversionIssues: Number(r.conversion_issues) };
  });
}

/** The id of an order with lower(customer_email) = lower($email) created in the last $days days, or null (abandoned carts). */
export async function recentOrderForEmail(email: string, days: number): Promise<string | null> {
  return run(async (sql) => {
    const [r] = await sql.query(
      `select o.id from s2g_orders o where ${READABLE}${LIVE_ONLY} and lower(o.customer_email) = lower($1)
         and o.created_at > now() - make_interval(days => $2::int) order by o.created_at desc limit 1`,
      [email, days],
    );
    return r ? String(r.id) : null;
  });
}

/**
 * Card orders to remind (list view, newest first, limit $limit): live, PAYMENT_PENDING, payment_method <> 'manual',
 * customer_email present, created between 2 days and $minutes minutes ago, and no 'payment.reminder' message with
 * status 'sent'.
 */
export async function dueReminderOrders(o: { minutes: number; limit: number }): Promise<OrderListItem[]> {
  return run(async (sql) => {
    const rows = await sql.query(
      `${orderSelect('list')}
       where ${READABLE}${LIVE_ONLY} and o.status = 'PAYMENT_PENDING' and coalesce(o.payment_method, '') <> 'manual'
         and coalesce(o.customer_email, '') <> ''
         and o.created_at > now() - interval '2 days' and o.created_at <= now() - make_interval(mins => $1::int)
         and not exists (select 1 from s2g_messages m where m.order_id = o.id and m.key = 'payment.reminder' and m.status = 'sent')
       order by o.created_at desc limit $2`,
      [o.minutes, o.limit],
    );
    return rows.map((r) => rowToOrder(r, 'list'));
  });
}

/**
 * Another order (id <> $exceptId) of the same e-mail in the last 3 days that is paid, or whose 'payment.reminder'
 * message has status 'sent' (R13).
 */
export async function hasLaterPaidOrReminded(email: string, exceptId: string): Promise<boolean> {
  return run(async (sql) => {
    const [r] = await sql.query(
      `select exists (select 1 from s2g_orders o where ${READABLE}${LIVE_ONLY} and lower(o.customer_email) = lower($1) and o.id <> $2
         and o.created_at > now() - interval '3 days'
         and (o.payment_status = 'paid'
           or exists (select 1 from s2g_messages m where m.order_id = o.id and m.key = 'payment.reminder' and m.status = 'sent'))) as found`,
      [email, exceptId],
    );
    return r?.found === true;
  });
}

/**
 * Card orders opened in the last day, older than 15 minutes, still PAYMENT_PENDING, payment_method <> 'manual',
 * deleted_at is null, with no 'notify' / 'return' row in s2g_payment_log; newest first, limit 50.
 */
export async function stuckCardOrders(): Promise<{ id: string; name: string; total: number; createdAt: string }[]> {
  return run(async (sql) => {
    const rows = await sql.query(`select o.id, o.customer_name, o.total, o.created_at from s2g_orders o
      where ${READABLE}${LIVE_ONLY} and o.status = 'PAYMENT_PENDING' and coalesce(o.payment_method, '') <> 'manual'
        and o.created_at < now() - interval '15 minutes' and o.created_at > now() - interval '1 day'
        and not exists (select 1 from s2g_payment_log l where l.order_id = o.id and l.kind in ('notify', 'return'))
      order by o.created_at desc limit 50`);
    return rows.map((r) => ({ id: String(r.id), name: String(r.customer_name), total: Number(r.total), createdAt: iso(r.created_at) }));
  });
}

/** Conversion rows that need a look: ok is not true or the data md5 changed; acknowledged rows included and marked. */
export async function listConversion(): Promise<ConversionRow[]> {
  return run(async (sql) => {
    const rows = await sql.query(`select c.order_id, c.source, c.data_md5, c.ok, c.problem, c.diffs, c.unmapped, c.acknowledged_at, c.acknowledged_by,
        coalesce(o.data is not null and md5(o.data::text) is distinct from c.data_md5, false) as data_changed
      from s2g_order_conversion c left join s2g_orders o on o.id = c.order_id
      where c.ok is not true or (o.data is not null and md5(o.data::text) is distinct from c.data_md5)
      order by c.order_id`);
    return rows.map((r) => {
      const c: ConversionRow = {
        orderId: String(r.order_id),
        source: r.source as ConversionRow['source'],
        ok: r.ok == null ? null : r.ok === true,
        diffs: (r.diffs as ConversionDiff[]) ?? [],
        unmapped: (r.unmapped as UnmappedKey[]) ?? [],
        dataChanged: r.data_changed === true,
      };
      if (r.data_md5 != null) c.dataMd5 = String(r.data_md5);
      if (r.problem != null) c.problem = String(r.problem);
      if (r.acknowledged_at != null) c.acknowledgedAt = iso(r.acknowledged_at);
      if (r.acknowledged_by != null) c.acknowledgedBy = String(r.acknowledged_by);
      return c;
    });
  });
}

// ------------------------------------------------------------------ writes

const INSERT_ORDER = `with r as (select * from jsonb_populate_record(null::s2g_orders, $1::jsonb)),
  o as (insert into s2g_orders (id, ${cols(ORDER_COLS)}) select r.id, ${cols(ORDER_COLS, 'r.')} from r on conflict do nothing returning id),
  ${childCtes({ items: '$2', files: '$3', events: '$4', notes: '$5', messages: '$6' })},
  c as (update s2g_coupons set used_at = now(), used_order_id = (select id from o)
    where upper(code) = upper($7::text) and used_at is null and exists (select 1 from o) returning 1)
  select (select count(*)::int from o) as n,
    s2g_assert(not exists (select 1 from o) or $7::text is null or (select count(*) from c) = 1, 's2g:coupon_used') as ok`;

/**
 * One statement (R1, R2): the order row, its items, files, events (o.audit; a 'created' event when it is empty), staff
 * notes and sent message keys (orderToRows, the mapping the conversion uses), and the redemption of the personal code
 * only when the order row was inserted. All or nothing; one order per idempotency key; a personal code is redeemed
 * exactly once (CouponUsedError). 'duplicate_key': the key exists (caller loads it); 'id_taken': the id collided
 * (caller retries with a new id).
 */
export async function insertOrder(o: Order, opts: { personalCoupon?: string }): Promise<'created' | 'duplicate_key' | 'id_taken'> {
  const audit = o.audit?.length ? o.audit : [{ at: o.createdAt, actor: 'customer', action: 'created', to: o.status }];
  const rows = orderToRows({ ...o, audit, version: o.version ?? 1 });
  return run(async (sql) => {
    const [r] = await sql.query(INSERT_ORDER, [
      j(rows.order),
      j(rows.items),
      j(rows.files),
      j(rows.events),
      j(rows.notes),
      j(rows.messages),
      opts.personalCoupon?.trim() || null,
    ]);
    if (Number(r?.n) === 1) return 'created';
    const [k] = await sql.query(`select exists (select 1 from s2g_orders where idempotency_key = $1) as used`, [o.idempotencyKey]);
    return k?.used === true ? 'duplicate_key' : 'id_taken';
  });
}

/**
 * with u as (update s2g_orders set status = $to, version = version + 1, updated_at = now() where id = $id
 *   and status = $from and deleted_at is null returning id) insert into s2g_order_events (... 'status', $from, $to, $note)
 * select ... from u returning 1. Compare-and-set on status: the event exists iff the status changed.
 */
export async function transitionStatus(id: string, t: { from: OrderStatus; to: OrderStatus; actor: string; actorEmail?: string; note?: string }): Promise<boolean> {
  return run(async (sql) => {
    const rows = await sql.query(
      `with u as (update s2g_orders set status = $2, ${BUMP}
         where id = $1 and status = $3 and deleted_at is null and ${WRITABLE} returning id)
       insert into s2g_order_events (order_id, actor, actor_email, action, from_status, to_status, note)
       select id, $4, $5::text, 'status', $3, $2, $6::text from u returning 1`,
      [id, t.to, t.from, t.actor, n(t.actorEmail), n(t.note)],
    );
    return rows.length === 1;
  });
}

/** insert into s2g_order_events ... select ... where exists (the order). One row; no version bump. */
export async function addEvent(id: string, e: EventInput): Promise<void> {
  await run((sql) =>
    sql.query(
      `insert into s2g_order_events (order_id, actor, actor_email, action, from_status, to_status, note, item_id)
       select id, $2, $3::text, $4, $5::text, $6::text, $7::text, $8::text from s2g_orders where id = $1`,
      [id, e.actor, n(e.actorEmail), e.action, n(e.from), n(e.to), n(e.note), n(e.itemId)],
    ),
  );
}

/**
 * with u as (update s2g_orders set payment_status = 'paid', payment_ref = $ref, status = case when $seenStatus in
 *   ('PAYMENT_PENDING','PAYMENT_FAILED') then 'PAID' else status end, version + 1 where id = $id and payment_status <> 'paid'
 *   and status = $seenStatus and abs(total - $amount) <= 0.009 returning status) insert events 'payment' (and 'status'
 *   when it moved) from u. Exactly one caller wins the payment; the amount is checked inside the claim.
 * The 'payment' event's note is `שולם ₪<amount>[ · <ref>]`, as before.
 */
export async function confirmPaid(id: string, p: { seenStatus: OrderStatus; amount: number; ref?: string; actor: string }): Promise<boolean> {
  return run(async (sql) => {
    const rows = await sql.query(
      `with u as (update s2g_orders set payment_status = 'paid', payment_ref = $3::text,
           status = case when $2::text in ('PAYMENT_PENDING', 'PAYMENT_FAILED') then 'PAID' else status end, ${BUMP}
         where id = $1 and payment_status <> 'paid' and status = $2::text and abs(total - $4::numeric) <= 0.009 and ${WRITABLE} returning id),
       ev as (select 1 as k, 'payment' as action, null::text as from_status, null::text as to_status, $6::text as note
         union all select 2, 'status', $2::text, 'PAID', null where $2::text in ('PAYMENT_PENDING', 'PAYMENT_FAILED'))
       insert into s2g_order_events (order_id, actor, action, from_status, to_status, note)
       select u.id, $5, ev.action, ev.from_status, ev.to_status, ev.note from u cross join ev order by ev.k returning 1`,
      [id, p.seenStatus, n(p.ref), p.amount, p.actor, `שולם ₪${p.amount}${p.ref ? ` · ${p.ref}` : ''}`],
    );
    return rows.length > 0;
  });
}

/**
 * with u as (update s2g_orders set last_payment_code = null, version + 1 where id = $id and payment_status <> 'paid'
 *   and abs(total - $amount) > 0.009 returning id) insert event 'payment_rejected' from u. One statement.
 */
export async function recordAmountMismatch(id: string, p: { amount: number; actor: string; note: string }): Promise<void> {
  await run((sql) =>
    sql.query(
      `with u as (update s2g_orders set last_payment_code = null, ${BUMP}
         where id = $1 and payment_status <> 'paid' and abs(total - $2::numeric) > 0.009 and ${WRITABLE} returning id)
       insert into s2g_order_events (order_id, actor, action, note) select id, $3, 'payment_rejected', $4 from u`,
      [id, p.amount, p.actor, p.note],
    ),
  );
}

/**
 * update s2g_orders set payment_status = 'failed', last_payment_code = case when $code is not null then $code
 *   when status <> 'PAYMENT_FAILED' then null else last_payment_code end, status = $nextStatus, version + 1
 *   where id = $id and payment_status <> 'paid' and status = $seenStatus, plus in the same statement:
 *   - a 'status' event (seen -> next) when the status moves;
 *   - a 'transition_rejected' event (seen -> PAYMENT_FAILED) when the caller's plan refused (next = seen, seen is not
 *     PAYMENT_FAILED);
 *   - no event when the order already was PAYMENT_FAILED (as before).
 * Compare-and-set; never touches a paid order.
 */
export async function failPaymentCas(id: string, p: { seenStatus: OrderStatus; nextStatus: OrderStatus; code?: string; actor: string; note?: string }): Promise<boolean> {
  return run(async (sql) => {
    const [r] = await sql.query(
      `with u as (update s2g_orders set payment_status = 'failed',
           last_payment_code = case when $4::text is not null then $4::text when status <> 'PAYMENT_FAILED' then null else last_payment_code end,
           status = $3::text, ${BUMP}
         where id = $1 and payment_status <> 'paid' and status = $2::text and ${WRITABLE} returning id),
       e as (insert into s2g_order_events (order_id, actor, action, from_status, to_status, note)
         select id, $5, case when $2::text <> $3::text then 'status' else 'transition_rejected' end, $2::text,
           case when $2::text <> $3::text then $3::text else 'PAYMENT_FAILED' end, $6::text
         from u where $2::text <> $3::text or $2::text <> 'PAYMENT_FAILED')
       select count(*)::int as n from u`,
      [id, p.seenStatus, p.nextStatus, n(p.code), p.actor, n(p.note)],
    );
    return Number(r?.n) === 1;
  });
}

/**
 * CAS PAYMENT_FAILED -> PAYMENT_PENDING with payment_status = 'pending', where payment_status <> 'paid', plus a
 * 'status' event (note 'ניסיון תשלום חוזר', as before). One statement.
 */
export async function restartPayment(id: string, actor: string): Promise<boolean> {
  return run(async (sql) => {
    const rows = await sql.query(
      `with u as (update s2g_orders set status = 'PAYMENT_PENDING', payment_status = 'pending', ${BUMP}
         where id = $1 and status = 'PAYMENT_FAILED' and payment_status <> 'paid' and deleted_at is null and ${WRITABLE} returning id)
       insert into s2g_order_events (order_id, actor, action, from_status, to_status, note)
       select id, $2, 'status', 'PAYMENT_FAILED', 'PAYMENT_PENDING', 'ניסיון תשלום חוזר' from u returning 1`,
      [id, actor],
    );
    return rows.length === 1;
  });
}

/**
 * update payment_status = 'paid', payment_ref = $ref, version + 1, plus event 'payment' (note `סומן כשולם <ref>`, as
 * before). One statement, unconditional (as today).
 */
export async function markPaid(id: string, p: { ref?: string; actor: string }): Promise<void> {
  await run((sql) =>
    sql.query(
      `with u as (update s2g_orders set payment_status = 'paid', payment_ref = $2::text, ${BUMP} where id = $1 and ${WRITABLE} returning id)
       insert into s2g_order_events (order_id, actor, action, note) select id, $3, 'payment', $4 from u`,
      [id, n(p.ref), p.actor, `סומן כשולם ${p.ref ?? ''}`],
    ),
  );
}

/**
 * with o as (update s2g_orders set reward_code = $code, version + 1 where id = $id and reward_code is null
 *   returning id, customer_phone, customer_email), c as (insert into s2g_coupons ... select ... from o returning 1)
 * insert event 'reward_issued' (actor 'system', note r.note) select ... from c. Exactly one reward per order.
 */
export async function issueReward(id: string, r: { code: string; pct: number; note: string }): Promise<boolean> {
  return run(async (sql) => {
    const rows = await sql.query(
      `with o as (update s2g_orders set reward_code = $2, ${BUMP} where id = $1 and reward_code is null and ${WRITABLE}
           returning id, customer_phone, customer_email),
       c as (insert into s2g_coupons (code, pct, order_id, phone, email) select $2, $3, id, customer_phone, customer_email from o returning order_id)
       insert into s2g_order_events (order_id, actor, action, note) select order_id, 'system', 'reward_issued', $4 from c returning 1`,
      [id, r.code, r.pct, r.note],
    );
    return rows.length === 1;
  });
}

/**
 * Transaction, order row first (R4) and every statement guarded by `exists(item where rev = $rev)`:
 * [ update s2g_orders set version + 1 where id = $o and exists(item rev) ;
 *   update s2g_order_items set preflight, profile_id, mirror, production_job_id where order_id, id, rev = $rev ;
 *   delete from s2g_files where path in (the paths of the s2g_order_files rows being replaced) ;   -- R12, exact paths
 *   delete from s2g_order_files where order_id, item_id ; insert files from jsonb_to_recordset($files::jsonb) ]
 * A replaced path that the new files reuse (a re-run at the same rev) is kept. Guarded by rev: a stale engine run
 * records nothing (returns false), and the s2g_files rows it wrote are deleted unless a line refers to them.
 */
export async function recordItemFiles(orderId: string, itemId: string, rev: number, r: ItemFiles): Promise<boolean> {
  const current = `exists (select 1 from s2g_order_items where order_id = $1 and id = $2 and rev = $3)`;
  const paths = r.files.map((f) => f.path);
  const files = r.files.map((f, seq) => ({ item_id: itemId, seq, kind: f.kind, name: f.name, path: f.path, size: f.size }));
  return run(async (sql) => {
    const results = await sql.transaction([
      sql.query(`update s2g_orders set ${BUMP} where id = $1 and ${WRITABLE} and ${current}`, [orderId, itemId, rev]),
      sql.query(
        `update s2g_order_items set preflight = $4::jsonb, profile_id = $5, mirror = $6, production_job_id = $7
         where order_id = $1 and id = $2 and rev = $3 returning 1`,
        [orderId, itemId, rev, j(r.preflight), r.profileId, r.mirror, r.productionJobId],
      ),
      sql.query(
        `delete from s2g_files where path in (select path from s2g_order_files where order_id = $1 and item_id = $2)
           and not (path = any($4::text[])) and ${current}`,
        [orderId, itemId, rev, paths],
      ),
      sql.query(`delete from s2g_order_files where order_id = $1 and item_id = $2 and ${current}`, [orderId, itemId, rev]),
      sql.query(
        `insert into s2g_order_files (order_id, item_id, seq, kind, name, path, size)
         select $1, x.item_id, x.seq, x.kind, x.name, x.path, x.size from jsonb_populate_recordset(null::s2g_order_files, $4::jsonb) x
         where ${current}`,
        [orderId, itemId, rev, j(files)],
      ),
      // a stale run: its own bytes, already in s2g_files, belong to no line, so they go too
      sql.query(
        `delete from s2g_files where path = any($4::text[]) and not ${current}
           and not exists (select 1 from s2g_order_files f where f.path = s2g_files.path)`,
        [orderId, itemId, rev, paths],
      ),
    ]);
    return (results[1] as Row[]).length === 1;
  });
}

/** update s2g_order_items set worker / started_at / finished_at (given ones only) where order_id = $id, plus order version + 1. */
export async function setItemsWork(id: string, w: { worker?: string; startedAt?: string; finishedAt?: string }): Promise<void> {
  await run((sql) =>
    sql.query(
      `with u as (update s2g_orders set ${BUMP} where id = $1 and ${WRITABLE} returning id)
       update s2g_order_items set worker = coalesce($2::text, worker), started_at = coalesce($3::timestamptz, started_at),
         finished_at = coalesce($4::timestamptz, finished_at)
       where order_id in (select id from u)`,
      [id, n(w.worker), n(w.startedAt), n(w.finishedAt)],
    ),
  );
}

/** with n as (insert into s2g_order_notes ... where exists(order) returning order_id) insert event 'note' from n. One statement (R3: no search refresh). */
export async function addStaffNote(id: string, note: { by: string; byEmail?: string; text: string }): Promise<void> {
  await run((sql) =>
    sql.query(
      `with n as (insert into s2g_order_notes (order_id, by, by_email, text) select id, $2, $3::text, $4 from s2g_orders where id = $1 returning order_id)
       insert into s2g_order_events (order_id, actor, actor_email, action) select order_id, $2, $3::text, 'note' from n`,
      [id, note.by, n(note.byEmail), note.text],
    ),
  );
}

/**
 * with u as (update s2g_orders set urgent = not urgent, version + 1 returning urgent) insert event 'urgent_on' /
 * 'urgent_off' from u. Returns the new urgent value (false also when the order does not exist).
 */
export async function toggleUrgent(id: string, actor: string): Promise<boolean> {
  return run(async (sql) => {
    const [r] = await sql.query(
      `with u as (update s2g_orders set urgent = not urgent, ${BUMP} where id = $1 and ${WRITABLE} returning id, urgent),
       e as (insert into s2g_order_events (order_id, actor, action) select id, $2, case when urgent then 'urgent_on' else 'urgent_off' end from u)
       select urgent from u`,
      [id, actor],
    );
    return r?.urgent === true;
  });
}

/** with u as (update carrier, tracking_number, tracking_url, version + 1) insert event 'tracking' (note = tracking number) from u. */
export async function setTracking(id: string, t: { carrier?: string; trackingNumber?: string; trackingUrl?: string; actor: string }): Promise<void> {
  await run((sql) =>
    sql.query(
      `with u as (update s2g_orders set carrier = $2::text, tracking_number = $3::text, tracking_url = $4::text, ${BUMP}
         where id = $1 and ${WRITABLE} returning id)
       insert into s2g_order_events (order_id, actor, action, note) select id, $5, 'tracking', $3::text from u`,
      [id, n(t.carrier), n(t.trackingNumber), n(t.trackingUrl), t.actor],
    ),
  );
}

/**
 * update s2g_orders set ship_claimed_at = now() where id = $id and tracking_number is null and (ship_claimed_at is null
 * or ship_claimed_at < now() - interval '2 minutes') returning 1. One ZigZag call per order at a time.
 */
export async function claimShipment(id: string): Promise<boolean> {
  return run(async (sql) => {
    const rows = await sql.query(
      `update s2g_orders set ship_claimed_at = now()
       where id = $1 and ${WRITABLE} and tracking_number is null and (ship_claimed_at is null or ship_claimed_at < now() - interval '2 minutes')
       returning 1`,
      [id],
    );
    return rows.length === 1;
  });
}

/** with u as (update carrier, tracking_number, label_url, ship_claimed_at = null, version + 1) insert event 'shipment_created' from u. */
export async function recordShipment(id: string, s: { carrier: string; trackingNumber: string; labelUrl?: string; actor: string; note: string }): Promise<void> {
  await run((sql) =>
    sql.query(
      `with u as (update s2g_orders set carrier = $2, tracking_number = $3, label_url = $4::text, ship_claimed_at = null, ${BUMP}
         where id = $1 and ${WRITABLE} returning id)
       insert into s2g_order_events (order_id, actor, action, note) select id, $5, 'shipment_created', $6 from u`,
      [id, s.carrier, s.trackingNumber, n(s.labelUrl), s.actor, s.note],
    ),
  );
}

/** with u as (update ship_claimed_at = null) insert event 'shipment_failed' from u. One statement. */
export async function releaseShipment(id: string, e: { actor: string; note: string }): Promise<void> {
  await run((sql) =>
    sql.query(
      `with u as (update s2g_orders set ship_claimed_at = null where id = $1 and ${WRITABLE} returning id)
       insert into s2g_order_events (order_id, actor, action, note) select id, $2, 'shipment_failed', $3 from u`,
      [id, e.actor, e.note],
    ),
  );
}

/**
 * CAS tracking_number = $seenTracking -> tracking_number, label_url and status_history set to null, version + 1,
 * plus event 'shipment_cancelled' (note = the old tracking number). One statement.
 */
export async function clearShipment(id: string, c: { seenTracking: string; actor: string }): Promise<boolean> {
  return run(async (sql) => {
    const rows = await sql.query(
      `with u as (update s2g_orders set tracking_number = null, label_url = null, status_history = null, ${BUMP}
         where id = $1 and tracking_number = $2 and ${WRITABLE} returning id)
       insert into s2g_order_events (order_id, actor, action, note) select id, $3, 'shipment_cancelled', $2 from u returning 1`,
      [id, c.seenTracking, c.actor],
    );
    return rows.length === 1;
  });
}

/** update status_history = $history::jsonb, version + 1 where tracking_number = $seenTracking (CAS). One statement. */
export async function setShippingHistory(id: string, h: { seenTracking: string; history: NonNullable<Shipping['statusHistory']> }): Promise<boolean> {
  return run(async (sql) => {
    const rows = await sql.query(
      `update s2g_orders set status_history = $3::jsonb, ${BUMP} where id = $1 and tracking_number = $2 and ${WRITABLE} returning 1`,
      [id, h.seenTracking, j(h.history)],
    );
    return rows.length === 1;
  });
}

/** Deletes the stored bytes of the files recorded for the given lines of an order, by their exact paths (R12). */
const DELETE_ITEM_FILES = (itemFilter: string) =>
  `delete from s2g_files where path in (select path from s2g_order_files where order_id = $1 and ${itemFilter})`;

/**
 * Transaction [ with u as (update s2g_orders set <customer, phone_norm, shipping, notes, adjustment, sums>, version + 1
 *   where id = $id and version = $expectVersion returning 1) select s2g_assert(count(*) = 1, 's2g:conflict') from u ;
 *   update items from jsonb_to_recordset($items::jsonb) with rev = rev + 1 on every kept line (R12) ;
 *   delete the stored files of the lines not kept (exact paths) and the lines ; insert event 'edited' (when e.event) ]
 * Optimistic version, all or nothing (OrderConflictError). Returns the new version.
 */
export async function saveStaffEdit(id: string, expectVersion: number, e: StaffEdit): Promise<number> {
  const c = e.customer;
  const s = e.shipping;
  const a = s.address;
  const kept = e.items.map((it) => it.id);
  const items = e.items.map((it) => ({
    id: it.id,
    quantity: it.quantity,
    ink: it.ink,
    design: it.design,
    addons: n(it.addons),
    unit_price: it.unitPrice,
    total: it.total,
    price_lines: n(it.priceLines),
  }));
  return run(async (sql) => {
    const queries = [
      sql.query(
        `with u as (update s2g_orders set customer_name = $3, customer_phone = $4, customer_email = $5::text, company = $6::text,
             company_id = $7::text, po_number = $8::text, phone_norm = $9::text,
             ship_method = $10, ship_label = $11, ship_eta = $12::text, ship_street = $13::text, ship_city = $14::text,
             ship_zip = $15::text, ship_address_notes = $16::text, carrier = $17::text, carrier_account = $18::text,
             notes = $19::text, adjustment = $20::numeric, subtotal = $21, discount = $22, shipping_price = $23, total = $24, ${BUMP}
           where id = $1 and version = $2 and ${WRITABLE} returning version)
         select s2g_assert(count(*) = 1, 's2g:conflict') as ok, max(version) as version from u`,
        [
          id, expectVersion, c.name, c.phone, n(c.email), n(c.company), n(c.companyId), n(c.poNumber), normalizePhone(c.phone),
          s.method, s.label, n(s.eta), n(a?.street), n(a?.city), n(a?.zip), n(a?.notes), n(s.carrier), n(s.carrierAccount),
          n(e.notes), n(e.adjustment), e.sums.subtotal, e.sums.discount, e.sums.shippingPrice, e.sums.total,
        ],
      ),
      sql.query(
        `update s2g_order_items i set quantity = x.quantity, ink = x.ink, design = x.design, addons = x.addons,
           unit_price = x.unit_price, total = x.total, price_lines = x.price_lines, rev = i.rev + 1
         from jsonb_populate_recordset(null::s2g_order_items, $2::jsonb) x where i.order_id = $1 and i.id = x.id`,
        [id, j(items)],
      ),
      sql.query(DELETE_ITEM_FILES('not (item_id = any($2::text[]))'), [id, kept]),
      sql.query(`delete from s2g_order_items where order_id = $1 and not (id = any($2::text[]))`, [id, kept]),
    ];
    if (e.event) {
      queries.push(
        sql.query(`insert into s2g_order_events (order_id, actor, actor_email, action, note) values ($1, $2, $3::text, 'edited', $4)`, [
          id,
          e.event.actor,
          n(e.event.actorEmail),
          e.event.note,
        ]),
      );
    }
    const results = await sql.transaction(queries);
    return Number((results[0] as Row[])[0].version);
  });
}

/**
 * Transaction [ assert(update s2g_orders set sums, version + 1 where id and version = $expectVersion) ;
 *   assert(update the item set <patch>, rev = rev + 1 where rev = $expectRev) ; delete that item's s2g_files (exact
 *   paths) and s2g_order_files rows ; update every line's prices from jsonb_to_recordset ; insert event 'design_edited' ]
 * Version on the order and rev on the line (the designer may have been open a long time). OrderConflictError when
 * either was lost. Returns the new order version.
 */
export async function replaceItem(id: string, r: ReplaceItem): Promise<number> {
  const p = r.item;
  const prices = r.prices.map((x) => ({ id: x.id, quantity: x.quantity, unit_price: x.unitPrice, total: x.total, price_lines: n(x.priceLines) }));
  return run(async (sql) => {
    const results = await sql.transaction([
      sql.query(
        `with u as (update s2g_orders set subtotal = $3, discount = $4, shipping_price = $5, total = $6, ${BUMP}
           where id = $1 and version = $2 and ${WRITABLE} returning version)
         select s2g_assert(count(*) = 1, 's2g:conflict') as ok, max(version) as version from u`,
        [id, r.expectVersion, r.sums.subtotal, r.sums.discount, r.sums.shippingPrice, r.sums.total],
      ),
      sql.query(
        `with u as (update s2g_order_items set product_slug = $4, product_name = $5, card_name = $6::text, size = $7, width = $8,
             height = $9, ink = $10, design = $11::jsonb, design_version_id = $12, rev = rev + 1
           where order_id = $1 and id = $2 and rev = $3 returning 1)
         select s2g_assert(count(*) = 1, 's2g:conflict') as ok from u`,
        [id, r.itemId, r.expectRev, p.productSlug, p.productName, p.cardName, p.size, p.width, p.height, p.ink, j(p.design), p.designVersionId],
      ),
      sql.query(DELETE_ITEM_FILES('item_id = $2'), [id, r.itemId]),
      sql.query(`delete from s2g_order_files where order_id = $1 and item_id = $2`, [id, r.itemId]),
      sql.query(
        `update s2g_order_items i set quantity = x.quantity, unit_price = x.unit_price, total = x.total, price_lines = x.price_lines
         from jsonb_populate_recordset(null::s2g_order_items, $2::jsonb) x where i.order_id = $1 and i.id = x.id`,
        [id, j(prices)],
      ),
      sql.query(
        `insert into s2g_order_events (order_id, actor, actor_email, action, note, item_id) values ($1, $2, $3::text, 'design_edited', $4, $5)`,
        [id, r.event.actor, n(r.event.actorEmail), r.event.note, r.itemId],
      ),
    ]);
    return Number((results[0] as Row[])[0].version);
  });
}

/** with u as (update set deleted_at = now(), deleted_by = $by, version + 1 where id and deleted_at is null) insert event 'deleted' from u. */
export async function softDelete(id: string, by: string): Promise<void> {
  await run((sql) =>
    sql.query(
      `with u as (update s2g_orders set deleted_at = now(), deleted_by = $2, ${BUMP} where id = $1 and deleted_at is null and ${WRITABLE} returning id)
       insert into s2g_order_events (order_id, actor, action) select id, $2, 'deleted' from u`,
      [id, by],
    ),
  );
}

/** with u as (update set deleted_at = null, deleted_by = null, version + 1 where id and deleted_at is not null) insert event 'restored' from u. */
export async function restore(id: string, actor: string): Promise<void> {
  await run((sql) =>
    sql.query(
      `with u as (update s2g_orders set deleted_at = null, deleted_by = null, ${BUMP} where id = $1 and deleted_at is not null and ${WRITABLE} returning id)
       insert into s2g_order_events (order_id, actor, action) select id, $2, 'restored' from u`,
      [id, actor],
    ),
  );
}

/**
 * Transaction [ delete from s2g_orders where id and deleted_at is not null (cascades to children) ;
 *   delete from s2g_files where path starts with $id || '/' and not exists(order) ; delete from s2g_trash where id = $id ]
 * The s2g_order_conversion row stays, so the order cannot come back from s2g_trash (R14).
 */
export async function purge(id: string): Promise<void> {
  await run((sql) =>
    sql.transaction([
      sql.query(`delete from s2g_orders where id = $1 and deleted_at is not null`, [id]),
      sql.query(`delete from s2g_files where left(path, length($1) + 1) = $1 || '/' and not exists (select 1 from s2g_orders where id = $1)`, [id]),
      sql.query(`delete from s2g_trash where id = $1 and not exists (select 1 from s2g_orders where id = $1)`, [id]),
    ]),
  );
}

/**
 * insert into s2g_messages ... select from jsonb_to_recordset($specs::jsonb) on conflict (order_id, key) do update
 *   set status = 'pending', attempts = attempts + 1, at = now(), address = excluded.address
 *   where (s2g_messages.status = 'failed' and $retryFailed) or (s2g_messages.status = 'pending'
 *   and s2g_messages.at < now() - interval '10 minutes') returning key
 * Each key is owned by one sender; a sent key is never returned. retryFailed defaults to true.
 */
export async function claimMessages(orderId: string, specs: MessageSpec[], o?: { retryFailed?: boolean }): Promise<string[]> {
  const byKey = new Map(specs.map((s) => [s.key, s]));
  if (!byKey.size) return [];
  const rows = [...byKey.values()].map((s) => ({ key: s.key, event: s.event, recipient: s.recipient, channel: s.channel, address: n(s.address) }));
  return run(async (sql) => {
    const out = await sql.query(
      `insert into s2g_messages (order_id, key, event, recipient, channel, address, status, attempts, at)
       select $1, x.key, x.event, x.recipient, x.channel, x.address, 'pending', 1, now()
       from jsonb_populate_recordset(null::s2g_messages, $2::jsonb) x where exists (select 1 from s2g_orders where id = $1)
       on conflict (order_id, key) do update set status = 'pending', attempts = s2g_messages.attempts + 1, at = now(),
         address = excluded.address, error = null
       where (s2g_messages.status = 'failed' and $3::boolean)
          or (s2g_messages.status = 'pending' and s2g_messages.at < now() - interval '10 minutes')
       returning key`,
      [orderId, j(rows), o?.retryFailed ?? true],
    );
    return out.map((r) => String(r.key));
  });
}

/**
 * update s2g_messages m set status, error, sent_at = case when sent then now() end from jsonb_to_recordset($r::jsonb)
 * where m.order_id = $id and m.key = r.key and m.status = 'pending'. One statement.
 */
export async function finishMessages(orderId: string, r: MessageResult[]): Promise<void> {
  if (!r.length) return;
  const rows = r.map((x) => ({ key: x.key, status: x.status, error: n(x.error) }));
  await run((sql) =>
    sql.query(
      `update s2g_messages m set status = x.status, error = x.error, sent_at = case when x.status = 'sent' then now() end
       from jsonb_populate_recordset(null::s2g_messages, $2::jsonb) x
       where m.order_id = $1 and m.key = x.key and m.status = 'pending'`,
      [orderId, j(rows)],
    ),
  );
}

/** Staff checked a conversion problem (R11): update s2g_order_conversion set acknowledged_at = now(), acknowledged_by = $by. */
export async function acknowledgeConversion(orderId: string, by: string): Promise<void> {
  await run((sql) => sql.query(`update s2g_order_conversion set acknowledged_at = now(), acknowledged_by = $2 where order_id = $1`, [orderId, by]));
}
