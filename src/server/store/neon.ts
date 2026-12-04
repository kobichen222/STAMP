import { neon, type NeonQueryFunction } from '@neondatabase/serverless';
import { isLocalDatabase, localSql } from './local-pg';
import { convertPending } from './order-convert';
import type { OrderStore, RewardCoupon } from './types';

/**
 * Neon (serverless Postgres) store. Orders are real columns and child tables (docs/ORDER_MODEL.md), read and
 * written only through `orders.ts`; the old jsonb `data` column stays until the later "drop data" step.
 * Production files are kept in the database itself (they are small SVG/PDF/EPS files) and only served through
 * authenticated routes. Tables carry an `s2g_` prefix so the site can share a database safely, and are created
 * on first use – no manual migration step.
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
    converted_order  text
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
  // ---- the order model (docs/ORDER_MODEL.md section 1 as amended by R3, R7, R11, R13, R14)
  // Old column names are reused and every new column is nullable or has a default, so old instances still insert.
  `alter table s2g_orders
    alter column data drop not null,
    add column if not exists token text,
    add column if not exists version int not null default 1,
    add column if not exists converted_at timestamptz,
    add column if not exists phone_norm text,
    add column if not exists company_id text,
    add column if not exists po_number text,
    add column if not exists payment_method text,
    add column if not exists payment_ref text,
    add column if not exists last_payment_code text,
    add column if not exists subtotal numeric(12,2),
    add column if not exists discount numeric(12,2),
    add column if not exists shipping_price numeric(12,2),
    add column if not exists adjustment numeric(12,2),
    add column if not exists coupon_code text,
    add column if not exists reward_code text,
    add column if not exists notes text,
    add column if not exists urgent boolean not null default false,
    add column if not exists ship_method text,
    add column if not exists ship_label text,
    add column if not exists ship_eta text,
    add column if not exists ship_street text,
    add column if not exists ship_city text,
    add column if not exists ship_zip text,
    add column if not exists ship_address_notes text,
    add column if not exists carrier text,
    add column if not exists carrier_account text,
    add column if not exists tracking_number text,
    add column if not exists tracking_url text,
    add column if not exists label_url text,
    add column if not exists status_history jsonb,
    add column if not exists ship_claimed_at timestamptz,
    add column if not exists deleted_at timestamptz,
    add column if not exists deleted_by text`,
  `create index if not exists s2g_orders_live_idx on s2g_orders (created_at desc) where deleted_at is null`,
  `create index if not exists s2g_orders_deleted_idx on s2g_orders (deleted_at desc) where deleted_at is not null`,
  `create index if not exists s2g_orders_phone_norm_idx on s2g_orders (phone_norm)`,
  `create index if not exists s2g_orders_email_idx on s2g_orders (lower(customer_email))`,
  `create table if not exists s2g_order_items (
    order_id           text not null references s2g_orders(id) on delete cascade,
    id                 text not null,
    position           int not null,
    rev                int not null default 1,
    product_slug       text,
    product_name       text not null,
    card_name          text,
    size               text not null,
    width              double precision not null,
    height             double precision not null,
    ink                text not null,
    body_color         text,
    quantity           int not null,
    unit_price         numeric(12,2) not null,
    total              numeric(12,2) not null,
    price_lines        jsonb,
    addons             jsonb,
    design_version_id  text not null,
    design             jsonb not null,
    profile_id         text not null,
    mirror             boolean not null default false,
    preflight          jsonb not null,
    production_job_id  text,
    worker             text,
    started_at         timestamptz,
    finished_at        timestamptz,
    primary key (order_id, id)
  )`,
  `create table if not exists s2g_order_files (
    order_id  text not null,
    item_id   text not null,
    seq       int not null,
    kind      text not null,
    name      text not null,
    path      text not null,
    size      int not null,
    primary key (order_id, item_id, seq),
    foreign key (order_id, item_id) references s2g_order_items(order_id, id) on delete cascade
  )`,
  `create table if not exists s2g_order_events (
    id           bigserial primary key,
    order_id     text not null references s2g_orders(id) on delete cascade,
    at           timestamptz not null default now(),
    actor        text not null,
    actor_email  text,
    action       text not null,
    from_status  text,
    to_status    text,
    note         text,
    item_id      text
  )`,
  `create index if not exists s2g_order_events_order_idx on s2g_order_events (order_id, id)`,
  `create index if not exists s2g_order_events_action_idx on s2g_order_events (action, at desc)`,
  `create table if not exists s2g_order_notes (
    id        bigserial primary key,
    order_id  text not null references s2g_orders(id) on delete cascade,
    at        timestamptz not null default now(),
    by        text not null,
    by_email  text,
    text      text not null
  )`,
  `create index if not exists s2g_order_notes_order_idx on s2g_order_notes (order_id, id)`,
  `create table if not exists s2g_messages (
    id         bigserial primary key,
    order_id   text not null references s2g_orders(id) on delete cascade,
    key        text not null,
    event      text not null,
    recipient  text not null check (recipient in ('customer', 'staff')),
    channel    text not null check (channel in ('email', 'whatsapp')),
    address    text,
    status     text not null check (status in ('pending', 'sent', 'failed')),
    attempts   int not null default 1,
    error      text,
    at         timestamptz not null default now(),
    sent_at    timestamptz,
    unique (order_id, key)
  )`,
  `create index if not exists s2g_messages_open_idx on s2g_messages (status, at) where status <> 'sent'`,
  // no foreign key: the row outlives a purge, so a purged order never comes back from s2g_trash
  `create table if not exists s2g_order_conversion (
    order_id         text primary key,
    source           text not null check (source in ('orders', 'trash')),
    data_md5         text,
    ok               boolean,
    problem          text,
    diffs            jsonb,
    unmapped         jsonb,
    acknowledged_at  timestamptz,
    acknowledged_by  text
  )`,
  `create or replace function s2g_assert(ok boolean, msg text) returns boolean language plpgsql as $f$
    begin if not coalesce(ok, false) then raise exception '%', msg; end if; return true; end $f$`,
  // Admin search text, computed at query time (R3). Stamp text and the bot form are read as text values, never as
  // the ::text of jsonb (that escapes quotes, so עו"ד would not match); the bot form is JSON inside a string, so its
  // escaped quotes are unescaped.
  `create or replace function s2g_order_search(oid text) returns text language sql stable as $f$
    select concat_ws(' ', o.id, o.customer_name, o.customer_phone, o.phone_norm, o.customer_email, o.company,
      o.company_id, o.po_number, o.ship_street, o.ship_city, o.tracking_number, o.notes, o.coupon_code,
      o.reward_code, o.payment_ref,
      (select string_agg(concat_ws(' ', i.product_name, i.card_name, i.product_slug, i.size,
          (select string_agg(e->>'text', ' ')
             from jsonb_array_elements(case when jsonb_typeof(i.design->'elements') = 'array' then i.design->'elements' else '[]'::jsonb end) e),
          replace(i.design->'bot'->>'form', '\\"', '"')), ' ')
         from s2g_order_items i where i.order_id = o.id),
      (select string_agg(n.text, ' ') from s2g_order_notes n where n.order_id = o.id))
    from s2g_orders o where o.id = oid $f$`,
  // ---- customers (phase 2): the device cookie's sessions, the customer's cart, checkout draft and designs, and the
  // phones and e-mails they gave. s2g_contacts is the contact-form table, hence s2g_customer_contacts.
  `create table if not exists s2g_customers (
    id            text primary key,
    created_at    timestamptz not null default now(),
    cart          jsonb not null default '[]'::jsonb,
    draft         jsonb,
    cart_lead_id  text
  )`,
  `create table if not exists s2g_sessions (
    token_hash   text primary key,
    customer_id  text not null references s2g_customers(id) on delete cascade,
    created_at   timestamptz not null default now()
  )`,
  `create index if not exists s2g_sessions_customer_idx on s2g_sessions (customer_id)`,
  // A value may sit with several customers while unverified; a verified one belongs to one customer.
  `create table if not exists s2g_customer_contacts (
    id                bigserial primary key,
    customer_id       text not null references s2g_customers(id) on delete cascade,
    kind              text not null check (kind in ('phone', 'email')),
    value             text not null,
    verified_at       timestamptz,
    reminders_off_at  timestamptz,
    created_at        timestamptz not null default now(),
    unique (customer_id, kind, value)
  )`,
  `create unique index if not exists s2g_customer_contacts_verified_idx on s2g_customer_contacts (kind, value) where verified_at is not null`,
  `create index if not exists s2g_customer_contacts_value_idx on s2g_customer_contacts (kind, value)`,
  `create table if not exists s2g_designs (
    customer_id  text not null references s2g_customers(id) on delete cascade,
    id           text not null,
    updated_at   timestamptz not null default now(),
    design       jsonb not null,
    primary key (customer_id, id)
  )`,
  `alter table s2g_orders add column if not exists customer_id text`,
  `create index if not exists s2g_orders_customer_idx on s2g_orders (customer_id, created_at desc) where customer_id is not null`,
  `alter table s2g_carts add column if not exists customer_id text`,
  // The old "stop reminders" flag on each cart row becomes reminders_off_at on the e-mail contact: once, while the
  // column is still there (in this schema: each test file runs in its own), then the column is dropped.
  `do $$
    declare r record; cid text;
    begin
      if exists (select 1 from information_schema.columns
                 where table_schema = current_schema() and table_name = 's2g_carts' and column_name = 'unsubscribed') then
        for r in execute 'select distinct lower(trim(email)) as email from s2g_carts where unsubscribed' loop
          cid := 'CUS-' || substr(md5(random()::text || clock_timestamp()::text || r.email), 1, 12);
          insert into s2g_customers (id) values (cid);
          insert into s2g_customer_contacts (customer_id, kind, value, reminders_off_at) values (cid, 'email', r.email, now());
        end loop;
        alter table s2g_carts drop column unsubscribed;
      end if;
    end $$`,
];

/**
 * The last statement of db()'s schema transaction: is there conversion work? A warm start skips it.
 * - an old row not converted yet (and not a recorded problem for this same data);
 * - a recycle-bin row with no order and no conversion row of its id (R14);
 * - a converted row still at version 1 whose data old code rewrote after the conversion (R10).
 */
export const PROBE = `select
    exists (select 1 from s2g_orders o where o.data is not null and o.converted_at is null
      and not exists (select 1 from s2g_order_conversion c where c.order_id = o.id and c.problem is not null and c.data_md5 = md5(o.data::text)))
    or exists (select 1 from s2g_trash t where not exists (select 1 from s2g_orders x where x.id = t.id)
      and not exists (select 1 from s2g_order_conversion c where c.order_id = t.id))
    or exists (select 1 from s2g_orders o join s2g_order_conversion c on c.order_id = o.id
      where o.data is not null and o.converted_at is not null and o.version = 1 and c.data_md5 is distinct from md5(o.data::text)) as pending`;

/** The advisory lock that schema runs and conversions take, so instances that start together take turns. */
export const SCHEMA_LOCK = 'select pg_advisory_xact_lock(726201101)';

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

/**
 * Shared SQL client. Once per server instance and database URL:
 * 1. one round trip for the whole schema plus PROBE (the database is far from some regions – one call, not 40).
 *    The advisory lock makes instances that start together take turns: two schema runs side by side both hold a
 *    table's shared lock (create index) and then wait on each other for its exclusive lock (alter table). Fatal.
 * 2. when PROBE says so, the conversion of old order documents (order-convert.ts). Never fatal: failures are
 *    logged and recorded per order, and retried on the next cold start.
 */
export async function db(): Promise<NeonQueryFunction<false, false>> {
  const url = databaseUrl();
  if (!url) throw new Error('DATABASE_URL is not configured – the site needs a PostgreSQL database');
  const sql = isLocalDatabase(url) ? localSql(url) : neon(url);
  let run = ready.get(url);
  if (!run) {
    run = sql
      .transaction([sql.query(SCHEMA_LOCK), ...SCHEMA.map((stmt) => sql.query(stmt)), sql.query(PROBE)])
      .catch((e) => {
        ready.delete(url);
        throw e;
      })
      .then(async (results) => {
        const probe = results.at(-1) as { pending?: boolean }[] | undefined;
        if (!probe?.[0]?.pending) return;
        await convertPending(sql).catch((e) => console.error('[orders:convert]', e));
      });
    ready.set(url, run);
  }
  await run;
  return sql;
}

/** Files and personal coupons. Orders are read and written through `orders.ts`. */
export function neonStore(): OrderStore {
  return {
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
