import { neon, type NeonQueryFunction } from '@neondatabase/serverless';
import type { Order } from '../orders/types';
import { isLocalDatabase, localSql } from './local-pg';
import type { ListOptions, OrderStore, RewardCoupon } from './types';

/**
 * Neon (serverless Postgres) store. Orders are a JSON document with indexed
 * columns for search; production files are kept in the database itself (they
 * are small SVG/PDF/EPS files) and only served through authenticated routes.
 * Tables carry an `s2g_` prefix so the site can share a database safely, and
 * are created on first use – no manual migration step.
 */
export const SCHEMA = [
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
  `create index if not exists s2g_orders_status_idx on s2g_orders (status, created_at desc)`,
  `create index if not exists s2g_orders_created_idx on s2g_orders (created_at desc)`,
  `create index if not exists s2g_orders_phone_idx on s2g_orders (customer_phone)`,
  `create table if not exists s2g_files (
    path          text primary key,
    content_type  text not null,
    data          bytea not null,
    created_at    timestamptz not null default now()
  )`,
  `create table if not exists s2g_contacts (
    id          bigserial primary key,
    at          timestamptz not null default now(),
    name        text not null,
    phone       text not null,
    email       text,
    message     text,
    page        text,
    mailed      boolean not null default false
  )`,
  `create index if not exists s2g_contacts_at_idx on s2g_contacts (at desc)`,
  `create table if not exists s2g_settings (
    key         text primary key,
    value       jsonb not null,
    updated_at  timestamptz not null default now()
  )`,
  `alter table s2g_contacts add column if not exists handled boolean not null default false`,
  `create table if not exists s2g_subscribers (
    email       text primary key,
    at          timestamptz not null default now(),
    source      text
  )`,
  `create table if not exists s2g_coupons (
    code           text primary key,
    pct            numeric(5,2) not null,
    order_id       text not null,
    phone          text,
    email          text,
    created_at     timestamptz not null default now(),
    used_at        timestamptz,
    used_order_id  text
  )`,
  `create table if not exists s2g_carts (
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
  )`,
  `create index if not exists s2g_carts_due_idx on s2g_carts (updated_at) where sent_at is null and converted_order is null`,
  `create index if not exists s2g_carts_email_idx on s2g_carts (lower(email))`,
  `create table if not exists s2g_payment_log (
    id        bigserial primary key,
    at        timestamptz not null default now(),
    order_id  text,
    kind      text not null,
    ok        boolean,
    code      text,
    sum       numeric(10,2),
    message   text,
    detail    jsonb
  )`,
  `create index if not exists s2g_payment_log_order_idx on s2g_payment_log (order_id, at desc)`,
  `create index if not exists s2g_payment_log_at_idx on s2g_payment_log (at desc)`,
  `create table if not exists s2g_jobs (
    key     text primary key,
    at      timestamptz not null default now()
  )`,
  `create table if not exists s2g_trash (
    id          text primary key,
    data        jsonb not null,
    deleted_at  timestamptz not null default now(),
    deleted_by  text
  )`,
];

/** Schema runs, one per database URL: a process that switches databases (the tests do) sets up each one. */
const ready = new Map<string, Promise<void>>();

/**
 * The Vercel ↔ Neon integration may add a custom prefix to its variables
 * (e.g. STAMOOO_DATABASE_URL), so prefixed names are accepted as well.
 */
export function databaseUrl(): string | undefined {
  const env = process.env;
  const exact = env.DATABASE_URL || env.POSTGRES_URL || env.NEON_DATABASE_URL;
  if (exact) return exact;
  for (const suffix of ['_DATABASE_URL', '_POSTGRES_URL', '_DATABASE_URL_UNPOOLED', '_POSTGRES_URL_NON_POOLING']) {
    const key = Object.keys(env).find((k) => k.endsWith(suffix) && env[k]?.startsWith('postgres'));
    if (key) return env[key];
  }
  return undefined;
}

/** Shared SQL client; the schema is ensured once per server instance. */
export async function db(): Promise<NeonQueryFunction<false, false>> {
  const url = databaseUrl();
  if (!url) throw new Error('DATABASE_URL is not configured – the site needs a PostgreSQL database');
  const sql = isLocalDatabase(url) ? localSql(url) : neon(url);
  // One round trip for the whole schema (the database is far from some regions – one call, not 25).
  // The advisory lock makes instances that start together take turns: two schema runs side by side
  // both hold a table's shared lock (create index) and then wait on each other for its exclusive lock (alter table).
  let run = ready.get(url);
  if (!run) {
    run = sql
      .transaction([sql.query('select pg_advisory_xact_lock(726201101)'), ...SCHEMA.map((stmt) => sql.query(stmt))])
      .then(() => undefined)
      .catch((e) => {
        ready.delete(url);
        throw e;
      });
    ready.set(url, run);
  }
  await run;
  return sql;
}

export function neonStore(): OrderStore {
  return {
    async findByIdempotencyKey(key) {
      const sql = await db();
      const rows = await sql`select data from s2g_orders where idempotency_key = ${key} limit 1`;
      return (rows[0]?.data as Order) ?? null;
    },
    async getOrder(id) {
      const sql = await db();
      const rows = await sql`select data from s2g_orders where id = ${id} limit 1`;
      return (rows[0]?.data as Order) ?? null;
    },
    async listOrders(opts: ListOptions = {}) {
      const sql = await db();
      const status = opts.status?.length ? opts.status : null;
      const q = opts.q?.trim() ? `%${opts.q.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%` : null;
      const rows = await sql`
        select data from s2g_orders
        where (${status}::text[] is null or status = any(${status}::text[]))
          and (${q}::text is null or id ilike ${q} or customer_name ilike ${q} or customer_phone ilike ${q}
               or customer_email ilike ${q} or company ilike ${q} or data::text ilike ${q})
        order by created_at desc
        limit ${opts.limit ?? 200}`;
      return rows.map((r) => r.data as Order);
    },
    async saveOrder(o) {
      const sql = await db();
      await sql`
        insert into s2g_orders (id, idempotency_key, status, payment_status, customer_name, customer_phone, customer_email, company, total, created_at, updated_at, data)
        values (${o.id}, ${o.idempotencyKey}, ${o.status}, ${o.paymentStatus}, ${o.customer.name}, ${o.customer.phone}, ${o.customer.email ?? null},
                ${o.customer.company ?? null}, ${o.total}, ${o.createdAt}, ${o.updatedAt}, ${JSON.stringify(o)}::jsonb)
        on conflict (id) do update set
          status = excluded.status, payment_status = excluded.payment_status, customer_name = excluded.customer_name,
          customer_phone = excluded.customer_phone, customer_email = excluded.customer_email, company = excluded.company,
          total = excluded.total, updated_at = excluded.updated_at, data = excluded.data`;
    },
    async deleteOrder(id, by) {
      const sql = await db();
      await sql`insert into s2g_trash (id, data, deleted_by) select id, data, ${by} from s2g_orders where id = ${id}
        on conflict (id) do update set data = excluded.data, deleted_at = now(), deleted_by = excluded.deleted_by`;
      await sql`delete from s2g_orders where id = ${id}`;
    },
    async listDeleted(limit = 100) {
      const sql = await db();
      const rows = await sql`select data, deleted_at, deleted_by from s2g_trash order by deleted_at desc limit ${limit}`;
      return rows.map((r) => ({ order: r.data as Order, deletedAt: new Date(r.deleted_at as string).toISOString(), by: (r.deleted_by as string) ?? '' }));
    },
    async restoreDeleted(id) {
      const sql = await db();
      const [r] = await sql`select data from s2g_trash where id = ${id}`;
      if (!r) return null;
      await this.saveOrder(r.data as Order);
      await sql`delete from s2g_trash where id = ${id}`;
      return r.data as Order;
    },
    async purgeDeleted(id) {
      const sql = await db();
      await sql`delete from s2g_trash where id = ${id}`;
      await sql`delete from s2g_files where path like ${id.replace(/[%_\\]/g, '') + '/%'}`;
    },
    async putFile(path, data, contentType) {
      const sql = await db();
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
      const hex = '\\x' + Buffer.from(bytes).toString('hex');
      await sql`
        insert into s2g_files (path, content_type, data) values (${path}, ${contentType}, ${hex}::bytea)
        on conflict (path) do update set content_type = excluded.content_type, data = excluded.data, created_at = now()`;
    },
    async getFile(path) {
      const sql = await db();
      const rows = await sql`select content_type, encode(data, 'base64') as b64 from s2g_files where path = ${path} limit 1`;
      if (!rows[0]) return null;
      return { data: new Uint8Array(Buffer.from(rows[0].b64 as string, 'base64')), contentType: rows[0].content_type as string };
    },
    async getCoupon(code) {
      const sql = await db();
      const rows = await sql`select * from s2g_coupons where upper(code) = upper(${code}) limit 1`;
      const r = rows[0];
      if (!r) return null;
      const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : undefined);
      return {
        code: r.code,
        pct: Number(r.pct),
        orderId: r.order_id,
        phone: r.phone ?? undefined,
        email: r.email ?? undefined,
        createdAt: iso(r.created_at)!,
        usedAt: iso(r.used_at),
        usedOrderId: r.used_order_id ?? undefined,
      } satisfies RewardCoupon;
    },
    async saveCoupon(c) {
      const sql = await db();
      await sql`
        insert into s2g_coupons (code, pct, order_id, phone, email, created_at, used_at, used_order_id)
        values (${c.code}, ${c.pct}, ${c.orderId}, ${c.phone ?? null}, ${c.email ?? null}, ${c.createdAt}, ${c.usedAt ?? null}, ${c.usedOrderId ?? null})
        on conflict (code) do update set used_at = excluded.used_at, used_order_id = excluded.used_order_id`;
    },
  };
}

/** Keeps every contact-form lead, even when e-mail delivery fails. */
export async function saveContact(c: { name: string; phone: string; email?: string; message?: string; page?: string; mailed: boolean }) {
  const sql = await db();
  await sql`insert into s2g_contacts (name, phone, email, message, page, mailed)
            values (${c.name}, ${c.phone}, ${c.email || null}, ${c.message || null}, ${c.page || null}, ${c.mailed})`;
}

/** Newsletter sign-up; false when the address was already on the list. */
export async function addSubscriber(email: string, source?: string): Promise<boolean> {
  const sql = await db();
  const rows = await sql`insert into s2g_subscribers (email, source) values (${email}, ${source || null}) on conflict (email) do nothing returning email`;
  return rows.length > 0;
}

export async function listSubscribers(limit = 1000): Promise<{ email: string; at: string; source: string | null }[]> {
  const sql = await db();
  const rows = await sql`select email, at, source from s2g_subscribers order by at desc limit ${limit}`;
  return rows.map((r) => ({ email: String(r.email), at: new Date(r.at as string).toISOString(), source: (r.source as string) ?? null }));
}

export async function listContacts(limit = 200) {
  const sql = await db();
  return (await sql`select id, at, name, phone, email, message, page, mailed, handled from s2g_contacts order by at desc limit ${limit}`) as {
    id: number;
    at: string;
    name: string;
    phone: string;
    email: string | null;
    message: string | null;
    page: string | null;
    mailed: boolean;
    handled: boolean;
  }[];
}

export async function setContactHandled(id: number, handled: boolean) {
  const sql = await db();
  await sql`update s2g_contacts set handled = ${handled} where id = ${id}`;
}

/** Personal reward codes issued after payment (newest first). */
export async function listRewardCoupons(limit = 200): Promise<RewardCoupon[]> {
  const sql = await db();
  const rows = await sql`select * from s2g_coupons order by created_at desc limit ${limit}`;
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : undefined);
  return rows.map((r) => ({
    code: r.code,
    pct: Number(r.pct),
    orderId: r.order_id,
    phone: r.phone ?? undefined,
    email: r.email ?? undefined,
    createdAt: iso(r.created_at)!,
    usedAt: iso(r.used_at),
    usedOrderId: r.used_order_id ?? undefined,
  }));
}

/** Menu counters in one small query (instead of loading whole orders). */
export async function adminCounts(): Promise<{ production: number; errors: number; leads: number }> {
  const sql = await db();
  const [r] = await sql`select
      (select count(*)::int from s2g_orders where status in ('READY_FOR_PRODUCTION', 'IN_PRODUCTION')) production,
      (select count(*)::int from s2g_orders where status = 'PRODUCTION_FILE_ERROR') errors,
      (select count(*)::int from s2g_contacts where not handled) leads`;
  return { production: Number(r.production), errors: Number(r.errors), leads: Number(r.leads) };
}
