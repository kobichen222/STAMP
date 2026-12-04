# Order model rebuild — implementation design (phase 1)

Design for phase 1 of `docs/SYSTEM_PLAN.md` (section "מודל ההזמנה"): the order stops being one jsonb `data` document in `s2g_orders` and becomes real columns and child tables, written only through short atomic commands.

## Decisions (main session, 2026-12-04)

1. **Conversion runs inside `db()` init under the advisory lock, plus convert-on-read.** There is no production shell, so a one-time script cannot be run against production. The conversion is still its own module (`convertPending(sql)`), so a script could call it unchanged. `docs/SYSTEM_PLAN.md` is amended accordingly.
2. ~~The fourth message status `skipped` is kept~~ — overridden by review amendment R13.
3. Everything else is as designed below, EXCEPT where the review amendments say otherwise.

## Review amendments (binding — they override every section below)

A clean-context review ran the SQL shapes on local PostgreSQL 18 and found these. Builders follow them where they conflict with the text below.

- **R1 Coupon in `insertOrder`.** The coupon CTE `c` must depend on the order insert: `... where upper(code)=upper($code) and used_at is null and exists (select 1 from o) returning 1`. Otherwise a duplicate idempotency key or an id collision burns the coupon for an order that does not exist.
- **R2 Asserts at select level, never in `from`.** Write `select s2g_assert(not exists(select 1 from o) or $code::text is null or (select count(*) from c) = 1, 's2g:coupon_used')`. A set-returning position (`from o, s2g_assert(...)`) is plan-dependent and may never run. Same pattern everywhere: `select s2g_assert(count(*)=1,'s2g:conflict') from u` is verified to work.
- **R3 No stored `search` column, no pg_trgm.** Drop the `search` column, the trigram extension/index and every "search refresh" statement. Admin search is computed at query time: `s2g_order_search(o.id) ilike $q or o.phone_norm = $qPhone`. In `s2g_order_search` the stamp text comes from `(select string_agg(e->>'text',' ') from jsonb_array_elements(i.design->'elements') e)` and the bot form from `i.design->'bot'->>'form'` read the same way (never `::text` of a jsonb array/string — it escapes quotes, so עו"ד would not match). The function stays `stable`. This removes search drift entirely (review finding 1.4).
- **R4 Lock order.** Every multi-statement command touches its `s2g_orders` row FIRST (the version/claim update), then items/files. `recordItemFiles` therefore starts with `update s2g_orders set version=version+1 ... where id=$o and exists(item with rev=$rev)`, then the item update.
- **R5 Parameters.** Every JS array/object bound for jsonb is passed as `JSON.stringify(x)` and cast `::jsonb` in SQL (both drivers otherwise send a PostgreSQL array literal). Every parameter used only in `$x is null` gets an explicit cast (`$x::text is null`, `$x::text[]`).
- **R6 Conversion: one transaction per order, no chunks.** About 100 orders exist. Each order converts in its own `sql.transaction`; a failure is caught and recorded as `problem` for that order only. Message inserts use `on conflict (order_id, key) do nothing` (old `notificationsSent` may hold duplicates). Event/note inserts from arrays use `with ordinality` + `order by ordinality` so `bigserial` follows array order.
- **R7 Verification inside the conversion transaction.** The last statement of each order's conversion transaction is the same assembly SELECT that `getOrder` uses; TS compares it with `data` right after commit and writes `ok`, `diffs` in one more statement. Drop `converted_version`, `last_event_id`, `checked_at` and the third PROBE leg. `s2g_order_conversion` columns: `order_id, source, data_md5, ok, problem, diffs, unmapped, acknowledged_at, acknowledged_by`.
- **R8 Conversion keeps `updated_at`.** The conversion writes the original `updatedAt` from `data` into `updated_at` (the version rule's `updated_at = now()` does not apply to it).
- **R9 Unconverted or failed rows are never read as orders.** All reads filter `(data is null or converted_at is not null)`. Only `getOrder` does convert-on-read (a Tranzila notify for an order an old instance created in the deploy overlap); `listOrders` does not.
- **R10 Old code writing after conversion.** In the cold-start run, a row with `version = 1` whose `md5(data::text)` differs from `s2g_order_conversion.data_md5` is reconverted from the new `data` (delete its children, convert again). Rows with `version > 1` are only flagged.
- **R11 Staff acknowledgement.** The conversion page has a button per problem row ("סמן כנבדק") that sets `acknowledged_at/by`; `adminCounts().conversionIssues` counts rows with `(ok is not true) and acknowledged_at is null` — no md5 computing in `adminCounts` (md5 only on the conversion page). The "drop data" step requires zero unacknowledged rows.
- **R12 Engine inputs bump `rev`.** `saveStaffEdit` bumps `rev` on every item it regenerates (today an edit regenerates all items, `service.ts:599`), not only on ink change, because customer name and quantity feed the engine and file names. `recordItemFiles` deletes the previous files of that item by the exact paths in the `s2g_order_files` rows it replaces (old flat `${o.id}/${name}` paths included), not by a `like` pattern.
- **R13 No `skipped` status.** Message statuses are `pending`, `sent`, `failed`. A reminder that should not go out (unsubscribed / duplicate) is simply not claimed; the next sweep re-checks. `hasLaterPaidOrReminded` counts `status = 'sent'` reminders.
- **R14 Cuts.** Drop `item_seq` (ids are '1'..'n' at creation; a future "add line" takes max+1). Drop the conversion tombstone: a trash row is pending when `not exists (select 1 from s2g_orders where id = t.id) and not exists (select 1 from s2g_order_conversion where order_id = t.id)`. Merge `ship_price` into `shipping_price` (always equal, `service.ts:297,307,510-511`); the read model fills both `shippingPrice` and `shipping.price` from it. Reads select explicit columns, never `to_jsonb(o) - 'data'` (that loads `data` for every row).
- **R15 Missing pieces.** `src/app/admin/layout.tsx` (imports `adminCounts` from `store/neon`) belongs to WP-C2; `adminCounts` counts only live rows (`deleted_at is null`). `customerDecision` writes the `change_request` event (today `api/orders/[id]/route.ts:34`).
- **Accepted risks (not fixed):** an old instance deleting an order in the deploy-overlap seconds; a crash between ZigZag `createShipment` and `recordShipment` can create a second shipment after the 2-minute claim expires (today it can happen on every double click).

## 0. Why the conversion runs on connection

- There is no production shell.
- Old-code writes during the deploy overlap have to be picked up.
- Rows that old code inserts during the overlap have to be converted when they are read.

A build-time `prebuild` script was rejected: Vercel preview builds may share the production `DATABASE_URL`, and old code keeps writing between the build and the promote.

## 1. DDL, in the order it goes into `SCHEMA` (`src/server/store/neon.ts:13`)

The existing statements stay unchanged, including the `s2g_orders` create with `data` and the `s2g_trash` create. These are appended after them:

```sql
-- 1  orders: free `data`, add real columns (one ALTER statement)
alter table s2g_orders
  alter column data drop not null,
  add column if not exists token text,
  add column if not exists version int not null default 1,
  add column if not exists item_seq int not null default 0,          -- last item id issued, never reused
  add column if not exists converted_at timestamptz,                 -- null + data not null = not converted yet
  add column if not exists phone_norm text,
  add column if not exists company_id text,
  add column if not exists po_number text,
  add column if not exists payment_method text,
  add column if not exists payment_ref text,
  add column if not exists last_payment_code text,
  add column if not exists subtotal numeric(12,2),
  add column if not exists discount numeric(12,2),
  add column if not exists shipping_price numeric(12,2),             -- Order.shippingPrice
  add column if not exists adjustment numeric(12,2),
  add column if not exists coupon_code text,
  add column if not exists reward_code text,
  add column if not exists notes text,
  add column if not exists urgent boolean not null default false,
  add column if not exists ship_method text,
  add column if not exists ship_label text,
  add column if not exists ship_price numeric(12,2),                 -- Order.shipping.price
  add column if not exists ship_eta text,
  add column if not exists ship_street text,                         -- address present <=> street or city not null
  add column if not exists ship_city text,
  add column if not exists ship_zip text,
  add column if not exists ship_address_notes text,
  add column if not exists carrier text,
  add column if not exists carrier_account text,
  add column if not exists tracking_number text,
  add column if not exists tracking_url text,
  add column if not exists label_url text,
  add column if not exists status_history jsonb,                     -- ZigZag history stays a list
  add column if not exists ship_claimed_at timestamptz,              -- shipment claim
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by text,
  add column if not exists search text not null default ''
-- 2
create index if not exists s2g_orders_live_idx on s2g_orders (created_at desc) where deleted_at is null
create index if not exists s2g_orders_deleted_idx on s2g_orders (deleted_at desc) where deleted_at is not null
create index if not exists s2g_orders_phone_norm_idx on s2g_orders (phone_norm)
create index if not exists s2g_orders_email_idx on s2g_orders (lower(customer_email))
-- 3
create table if not exists s2g_order_items (
  order_id text not null references s2g_orders(id) on delete cascade,
  id text not null,                         -- stable per order, never renumbered
  position int not null,
  rev int not null default 1,               -- bumped on every design/ink/product change; guards file results
  product_slug text, product_name text not null, card_name text,
  size text not null, width double precision not null, height double precision not null,
  ink text not null, body_color text,
  quantity int not null, unit_price numeric(12,2) not null, total numeric(12,2) not null,
  price_lines jsonb, addons jsonb,
  design_version_id text not null, design jsonb not null,
  profile_id text not null, mirror boolean not null default false, preflight jsonb not null,
  production_job_id text, worker text, started_at timestamptz, finished_at timestamptz,
  primary key (order_id, id))
-- 4
create table if not exists s2g_order_files (
  order_id text not null, item_id text not null, seq int not null,
  kind text not null, name text not null, path text not null, size int not null,
  primary key (order_id, item_id, seq),
  foreign key (order_id, item_id) references s2g_order_items(order_id, id) on delete cascade)
-- 5
create table if not exists s2g_order_events (
  id bigserial primary key,
  order_id text not null references s2g_orders(id) on delete cascade,
  at timestamptz not null default now(), actor text not null, actor_email text,
  action text not null, from_status text, to_status text, note text, item_id text)
create index if not exists s2g_order_events_order_idx on s2g_order_events (order_id, id)
create index if not exists s2g_order_events_action_idx on s2g_order_events (action, at desc)
-- 6
create table if not exists s2g_order_notes (
  id bigserial primary key,
  order_id text not null references s2g_orders(id) on delete cascade,
  at timestamptz not null default now(), by text not null, by_email text, text text not null)
create index if not exists s2g_order_notes_order_idx on s2g_order_notes (order_id, id)
-- 7
create table if not exists s2g_messages (
  id bigserial primary key,
  order_id text not null references s2g_orders(id) on delete cascade,
  key text not null,                         -- exactly today's notificationsSent id
  event text not null,
  recipient text not null check (recipient in ('customer','staff')),
  channel text not null check (channel in ('email','whatsapp')),
  address text,
  status text not null check (status in ('pending','sent','failed','skipped')),
  attempts int not null default 1, error text,
  at timestamptz not null default now(),     -- last claim
  sent_at timestamptz,
  unique (order_id, key))
create index if not exists s2g_messages_open_idx on s2g_messages (status, at) where status <> 'sent'
-- 8  conversion record; no FK, so it survives a purge and acts as a tombstone
create table if not exists s2g_order_conversion (
  order_id text primary key,
  source text not null check (source in ('orders','trash')),
  data_md5 text, converted_at timestamptz, converted_version int, last_event_id bigint,
  checked_at timestamptz, ok boolean, problem text, diffs jsonb, unmapped jsonb)
-- 9  helpers
create or replace function s2g_assert(ok boolean, msg text) returns boolean language plpgsql as $f$
  begin if not coalesce(ok, false) then raise exception '%', msg; end if; return true; end $f$
create or replace function s2g_order_search(oid text) returns text language sql stable as $f$
  select concat_ws(' ', o.id, o.customer_name, o.customer_phone, o.phone_norm, o.customer_email, o.company,
    o.company_id, o.po_number, o.ship_street, o.ship_city, o.tracking_number, o.notes, o.coupon_code,
    o.reward_code, o.payment_ref,
    (select string_agg(concat_ws(' ', i.product_name, i.card_name, i.product_slug, i.size,
        jsonb_path_query_array(i.design, '$.elements[*].text')::text, i.design #>> '{bot,form}'), ' ')
       from s2g_order_items i where i.order_id = o.id),
    (select string_agg(n.text, ' ') from s2g_order_notes n where n.order_id = o.id))
  from s2g_orders o where o.id = oid $f$
```

**Optional statements.** These run in a second transaction after `SCHEMA`. A failure is logged and does not stop the site.

```sql
create extension if not exists pg_trgm with schema public
create index if not exists s2g_orders_search_trgm on s2g_orders using gin (search public.gin_trgm_ops)
```

- `pg_trgm` is a trusted extension (PG13 and later), so it works on Neon and on local PG 18.
- Installing it `with schema public` keeps it out of the test schemas. If a test file's schema owned the extension, dropping that schema would drop it for every other file.
- Without the index, `search ilike` still works with a sequential scan.

**Probe statement.** The last statement in `db()`'s transaction (`[lock, ...SCHEMA, PROBE]`), not part of `SCHEMA`. It returns `pending` so that a warm start skips the conversion work:

```sql
select exists(select 1 from s2g_orders where data is not null and converted_at is null)
    or exists(select 1 from s2g_trash t where not exists(select 1 from s2g_order_conversion c where c.order_id = t.id))
    or exists(select 1 from s2g_order_conversion where checked_at is null and problem is null) as pending
```

**Why old columns are reused.** `customer_name`, `customer_phone`, `customer_email`, `company`, `total`, `status`, `payment_status` and `idempotency_key` keep their names. Old instances during the deploy overlap therefore still insert successfully: every new column is nullable or has a default.

**Later "drop data" step (not in this phase):**
- `alter table s2g_orders drop column data`
- set NOT NULL on `token`, `payment_method` and the sums
- `drop table s2g_trash`

## 2. Store API: `src/server/store/orders.ts` (the contract, written first)

### General rules

**Errors.**
- `OrderConflictError` (message `s2g:conflict`): a compare-and-set or version check was lost.
- `CouponUsedError` (`s2g:coupon_used`).
- Raised through `s2g_assert` inside a `sql.transaction`, which aborts the whole batch on both drivers. The store maps any message starting with `s2g:` to these classes.

**Version rule.** Every UPDATE of an `s2g_orders` row or its items sets `version = version + 1, updated_at = now()`. Inserting events, notes or messages does not bump it.

**Search.** Every batch that touches searchable data ends with `update s2g_orders set search = s2g_order_search($id) where id = $id`.

**Deleted orders.** Every read excludes `deleted_at is not null` unless `includeDeleted` or `deleted` is passed.

### Types (`src/server/orders/types.ts`, changed by WP0)

- `Order` gains `version: number`, `deletedAt?: string`, `deletedBy?: string`.
- `OrderItem` gains `rev: number`. Its `id` comment becomes "stable, never renumbered".
- `OrderListItem = Omit<Order,'items'|'staffNotes'|'notificationsSent'> & { items: Omit<OrderItem,'design'>[] }`, where `audit` holds only status events (`to_status is not null`).
- `ListOptions = { status?: OrderStatus[]; q?: string; from?: string; to?: string; limit?: number; offset?: number; deleted?: boolean }`.

### Reads

Each read is one statement, so it sees one consistent snapshot. The row and its children come back as jsonb and are mapped by one function in `order-rows.ts`.

```ts
getOrder(id: string, opts?: { includeDeleted?: boolean }): Promise<Order | null>
//   select to_jsonb(o)-'data'-'search', (items + nested files, jsonb_agg order by position), (events order by id),
//          (notes), (keys of messages where status='sent') from s2g_orders o where id=$1 [and deleted_at is null]
//   A row with data not null and converted_at null is converted first (convertOne) and then read (convert-on-read).
getOrderByIdempotencyKey(key: string): Promise<Order | null>                          // same shape, by idempotency_key
listOrders(opts?: ListOptions): Promise<OrderListItem[]>                              // to_jsonb(i)-'design', status events only
listOrders(opts: ListOptions & { view: 'full' }): Promise<Order[]>                    // print queue, production page
//   where deleted_at is null and ($status is null or status = any($status)) and ($from is null or created_at >= $from)
//     and ($q is null or search ilike $q or ($qPhone is not null and phone_norm = $qPhone))
//   order by created_at desc limit $limit offset $offset
listDeleted(limit?: number): Promise<{ order: OrderListItem; deletedAt: string; by: string }[]>
listEvents(o: { action: string; limit?: number }): Promise<(AuditEntry & { orderId: string; itemId?: string })[]>  // print log
listMessages(orderId: string): Promise<MessageRow[]>                                  // order page: failures
adminCounts(): Promise<{ production: number; errors: number; leads: number; conversionIssues: number }>
recentOrderForEmail(email: string, days: number): Promise<string | null>              // abandoned.ts:144
dueReminderOrders(o: { minutes: number; limit: number }): Promise<OrderListItem[]>    // abandoned.ts:160
hasLaterPaidOrReminded(email: string, exceptId: string): Promise<boolean>             // abandoned.ts:169-170, via s2g_messages
stuckCardOrders(): Promise<{ id: string; name: string; total: number; createdAt: string }[]>  // payment-log.ts:147
listConversion(): Promise<ConversionRow[]>
```

### Write commands

| Command | SQL shape | Atomicity |
|---|---|---|
| `insertOrder(o: Order, opts: { personalCoupon?: string }): Promise<'created' \| 'duplicate_key' \| 'id_taken'>` | Transaction `[ with o as (insert … on conflict do nothing returning id), i as (insert items from jsonb_to_recordset($items) cross join o), f as (insert files … cross join o), e as (insert event 'created' …), c as (update s2g_coupons set used_at=now(), used_order_id=$id where upper(code)=upper($code) and used_at is null and $code is not null returning 1) select count(*) from o, s2g_assert($code is null or (select count(*) from c)=1, 's2g:coupon_used') ; search ]` | All or nothing. Exactly one order per idempotency key. A personal code is redeemed exactly once (fixes `service.ts:317-320`). A count of 0 means a conflict: the caller checks the key; otherwise the id collided and it retries with a new id. |
| `transitionStatus(id, t: { from; to; actor; actorEmail?; note? }): Promise<boolean>` | `with u as (update s2g_orders set status=$to, version=version+1 … where id=$id and status=$from and deleted_at is null returning id) insert into s2g_order_events (…'status',$from,$to,$note) select … from u returning 1` | Compare-and-set on status. The event exists if and only if the status changed. |
| `addEvent(id, e: { actor; actorEmail?; action; note?; from?; to?; itemId? }): Promise<void>` | `insert … select … where exists(order)` | single row |
| `confirmPaid(id, p: { seenStatus; amount; ref?; actor }): Promise<boolean>` | `with u as (update … set payment_status='paid', payment_ref=$ref, status = case when $seenStatus in ('PAYMENT_PENDING','PAYMENT_FAILED') then 'PAID' else status end … where id=$id and payment_status<>'paid' and status=$seenStatus and abs(total-$amount)<=0.009 returning status) insert events ('payment', and 'status' when it moved) from u` | Exactly one caller wins the payment. The amount is checked against the current total inside the claim. |
| `recordAmountMismatch(id, p: { amount; actor; note })` | `with u as (update … set last_payment_code=null where id and payment_status<>'paid' and abs(total-$amount)>0.009 returning id) insert event 'payment_rejected'` | single statement |
| `failPaymentCas(id, p: { seenStatus; nextStatus; code?; actor; note? }): Promise<boolean>` | `update … set payment_status='failed', last_payment_code = case when $code is not null then $code when status<>'PAYMENT_FAILED' then null else last_payment_code end, status=$next where id and payment_status<>'paid' and status=$seen` plus a status or `transition_rejected` event in the same CTE | Compare-and-set; never touches a paid order. |
| `restartPayment(id, actor): Promise<boolean>` | CAS `PAYMENT_FAILED`→`PAYMENT_PENDING`, `payment_status='pending'`, `payment_status<>'paid'`, plus event | single statement |
| `markPaid(id, p: { ref?; actor })` | update `payment_status='paid'`, ref, plus event `payment` | single statement (unconditional, as today) |
| `issueReward(id, r: { code; pct; note }): Promise<boolean>` | `with o as (update … set reward_code=$code where id and reward_code is null returning id, customer_phone, customer_email), c as (insert into s2g_coupons … select … from o returning 1) insert event 'reward_issued' select … from c` | Exactly one reward per order. |
| `recordItemFiles(orderId, itemId, rev, r: { files; preflight; profileId; mirror; productionJobId }): Promise<boolean>` | Transaction `[ update s2g_order_items set preflight, profile_id, mirror, production_job_id where order_id, id, rev=$rev returning 1 ; bump order version where exists(item rev) ; delete from s2g_order_files where … and exists(item rev) ; insert files from jsonb_to_recordset where exists(item rev) ; delete from s2g_files where path like '$o/$item.%/%' and path not like '$o/$item.$rev/%' and exists(item rev) ]` | Guarded by `rev`: a stale engine run records nothing. `rev` only grows, and statement 1 locks the row. |
| `setItemsWork(id, w: { worker?; startedAt?; finishedAt? })` | update items where `order_id` | single statement |
| `addStaffNote(id, n: { by; byEmail?; text })` | Transaction `[ with n as (insert note returning order_id) insert event 'note' from n ; search ]` | atomic |
| `toggleUrgent(id, actor): Promise<boolean>` | `with u as (update … set urgent = not urgent returning urgent) insert event (case urgent then 'urgent_on' else 'urgent_off') from u` | single statement |
| `setTracking(id, t: { carrier?; trackingNumber?; trackingUrl?; actor })` | Transaction `[ CTE update plus event 'tracking' ; search ]` | atomic |
| `claimShipment(id): Promise<boolean>` | `update … set ship_claimed_at=now() where id and tracking_number is null and (ship_claimed_at is null or ship_claimed_at < now()-interval '2 minutes') returning 1` | One ZigZag call per order at a time. |
| `recordShipment(id, s: { carrier; trackingNumber; labelUrl?; actor; note })` | Transaction `[ CTE update tracking, ship_claimed_at=null, plus event 'shipment_created' ; search ]` | atomic |
| `releaseShipment(id, e: { actor; note })` | update `ship_claimed_at=null` plus event `shipment_failed` | single statement |
| `clearShipment(id, { seenTracking; actor }): Promise<boolean>` | CAS `tracking_number=$seen` → set tracking, label and history to null, plus event `shipment_cancelled` | single statement |
| `setShippingHistory(id, { seenTracking; history }): Promise<boolean>` | CAS `tracking_number=$seen` | single statement |
| `saveStaffEdit(id, expectVersion, e: StaffEdit): Promise<number>` | Transaction `[ with u as (update s2g_orders set <customer, shipping, notes, adjustment, sums>, phone_norm where id and version=$v returning 1) select s2g_assert(count(*)=1,'s2g:conflict') from u ; update items from jsonb_to_recordset (rev=rev+1 when ink changed) ; delete removed items ; insert event 'edited' ; search ]` | Optimistic version. All or nothing. |
| `replaceItem(id, r: { expectVersion; itemId; expectRev; item: ItemPatch; prices: {id,unitPrice,total,priceLines,quantity}[]; sums; event }): Promise<number>` | Transaction `[ assert(update orders where version=$v) ; assert(update item set …, rev=rev+1 where rev=$expectRev) ; delete that item's files ; update other items' prices ; insert event 'design_edited' ; search ]` | Version on the order and rev on the line (the designer may have been open a long time). |
| `softDelete(id, by)` / `restore(id, actor)` | `update set deleted_at=now(), deleted_by=$by where deleted_at is null` (or the reverse) plus event | single statement |
| `purge(id)` | Transaction `[ delete from s2g_orders where id and deleted_at is not null ; delete from s2g_files where path like $id/% and not exists(order) ; delete from s2g_trash where id=$id ]` | Cascades to children. The `s2g_order_conversion` row stays as a tombstone, so the order cannot come back from `s2g_trash`. |
| `claimMessages(orderId, specs: { key; event; recipient; channel; address? }[], o?: { retryFailed?: boolean }): Promise<string[]>` | `insert … select from jsonb_to_recordset on conflict (order_id,key) do update set status='pending', attempts=attempts+1, at=now(), address=excluded.address where s2g_messages.status='failed' [only if retryFailed] or (s2g_messages.status='pending' and s2g_messages.at < now()-interval '10 minutes') returning key` | Each key is owned by one sender. A sent key is never returned. |
| `finishMessages(orderId, r: { key; status: 'sent'\|'failed'\|'skipped'; error? }[])` | `update s2g_messages m set status, error, sent_at=case when sent then now() end from jsonb_to_recordset($r) where m.order_id=$id and m.key=r.key and m.status='pending'` | single statement |

The conversion functions live in `order-convert.ts` (section 5): `convertPending(sql)`, `convertOne(sql, id)`, `verifyPending(sql)`. `db()` runs them after the schema run; they never throw out of `db()`.

`getStore()` (`src/server/store/index.ts`) keeps `putFile`, `getFile` and `getCoupon` only. `saveCoupon` and the whole-order methods are removed (`neon.ts:151-208`, `240-246`).

### Service signatures (`src/server/orders/service.ts`)

The contract WP-C builds against. The rule: commands take the snapshot the caller saw, or an id, and return a fresh `Order`. Nothing mutates its argument.

```ts
createOrder(input: CheckoutInput): Promise<Order>
confirmPayment(o: Order, p: { ref?: string; amount: number; actor: string }): Promise<{ result: 'paid'|'already'|'amount_mismatch'; order: Order }>
failPayment(o: Order, actor: string, note?: string, code?: string): Promise<Order>
restartPayment(o: Order): Promise<Order>
markPaid(id: string, p: { ref?: string; actor: string }): Promise<Order>
applyStatus(o: Order, to: OrderStatus, actor: string, note?: string, opts?: { force?; deferNotify?; notifyCustomer? }): Promise<{ ok: boolean; order: Order; deferredEvent?: NotifyEvent }>
sendStatusEmail(id: string, event: NotifyEvent, customer?: boolean, staff?: boolean): Promise<void>
runPreflight(o: Order, actor?: string, opts?: { staffRetry?: boolean }): Promise<Order>
generateProductionFiles(o: Order, itemIds?: string[]): Promise<{ ok: boolean; stale: boolean }>
issueReward(o: Order): Promise<Order>;  announce(o: Order): Promise<string[]>;  autoShip(o: Order, actor: string): Promise<Order>
shipZigZag(id, actor): Promise<string>;  cancelZigZag(id, actor): Promise<string>;  refreshZigZag(id, actor): Promise<string>
setTracking(id, t, actor, opts: { ship?: boolean; notify?: boolean });  addStaffNote(id, text, actor);  toggleUrgent(id, actor)
startJob(id, worker);  finishJob(id, worker);  markInProduction(id, actor);  logPrint(id, info: { itemId; printer; mirror; size; device }, actor)
customerDecision(o: Order, action: 'approve'|'change', note?: string): Promise<Order | null>   // null = CAS lost, 409
resendOrderEmails(o: Order): Promise<number>
applyOrderEdit(id: string, version: number, input: EditOrderInput, actor: string): Promise<{ changes: string[]; order: Order }>
replaceItemDesign(id: string, itemId: string, rev: number, productSlug: string, design: Design, actor: string): Promise<Order>
replaceItemBot(id: string, itemId: string, rev: number, ask: LineAsk, actor: string): Promise<Order>
deleteOrder(id, by);  restoreOrder(id, actor);  purgeOrder(id)
// pure helpers: planTransition(from, to, force) -> { allowed, note }; recalcOrder(o) -> a repriced copy; verifyToken (unchanged)
```

### Item ids

- **Stable ids.** An item id is the string `'1'..'n'` given at creation. It is never renumbered: the renumbering at `service.ts:588` is deleted. Items can only be removed or replaced in place today, so an id is never reused. A future "add line" feature takes `item_seq + 1`.
- **Converted orders keep their ids.** The ids at conversion equal positions + 1, so file names and old e-mailed `?i=1` preview links keep working.
- **Generated file names and job id** (`service.ts:123`, `:140`): `${bundle.baseName}_${item.id}`, stored at path `${order.id}/${item.id}.${item.rev}/${name}`. The rev segment keeps a stale engine run from overwriting newer bytes. `productionJobId` becomes `JOB-${o.id}-${item.id}`.
- **Routes and links** that change from an array index to the item id:

| Current | New |
|---|---|
| `src/app/admin/orders/[id]/edit/stamp/[index]/` | rename the folder to `[item]`; the page finds the line by `item.id` |
| `OrderEditor.tsx:68` designer `&item=${index}`, `DesignerClient.tsx:79`, `Editor.tsx:162,244,591` | `&item=<id>&rev=<rev>`; `orderEdit: { orderId, itemId, rev }` |
| `OrderEditor.tsx:115` | link uses `it.id` |
| print `?item=${i}` (`[id]/page.tsx:159`, `production/page.tsx:83`, `PrintStation.tsx:67,79,115,156`, `print/page.tsx:21`) | item id |
| `ExportMenu.tsx:35` / `api/admin/export/route.ts:8-12` `item=<index>` | `item=<id>`; `exportDesign` meta `index` = the line's position (so `production-engine.ts` is untouched) |
| `actions.ts:165-170` `logPrint` index | `itemId`; the note says `פריט ${position+1}` |
| `PrintJob.items[].index` (`actions.ts:184`), `AutoPrint.tsx:67` | `itemId` plus `position` |
| `api/orders/[id]/preview` `?i=n` (`route.ts:14`), `notifications.ts:74` | `i` = item id (`it.id`) |
| `api/admin/files/route.ts:7` regex | `^ORD-[\w-]+\/(?:[\w.-]+\/)?[^/]+$`; download name = last path segment |
| `components.tsx:23` `Preview` index | takes an item |

## 3. Every current writer and what replaces it

All long work runs outside the claim and is recorded by a second short command: the production engine, `putFile`, mail, WhatsApp and ZigZag.

| Writer (file:line) | Replaced by | Outside the claim |
|---|---|---|
| `service.ts:60-70` `issueReward` | `issueReward` claim (`reward_code is null`, coupon insert and event in one statement) | `notify('order.reward')` |
| `service.ts:86-97` `transition` | `planTransition` (pure), then `transitionStatus`, or `addEvent('transition_rejected')`; one reload and retry on a lost CAS, then `OrderConflictError` | none |
| `service.ts:109-149` `generateProductionFiles` | per item: `recordItemFiles(rev)` | `runProductionEngine` and `putFile` (path with rev) |
| `service.ts:152-162` `runPreflight` | `transitionStatus(seen→PREFLIGHT)` (automatic flows need the claim; `staffRetry` may re-run from PREFLIGHT), then `transitionStatus(PREFLIGHT→READY/AWAITING/ERROR)` | engine; `notify('order.production_error')` |
| `service.ts:222-332` `createOrder` (incl. coupon `317-320`, saves `324/326/329`) | `insertOrder` (coupon claim inside); on `id_taken` retry ×3; on `duplicate_key` return the existing order; `CouponUsedError` → `CheckoutError` | manual: `runPreflight`, `announce` |
| `service.ts:335-355` `announce` | `notify` → `claimMessages` / `finishMessages` | `getFile`, `logoFiles`, mail, WhatsApp |
| `service.ts:361-382` `confirmPayment` | `confirmPaid` CAS (retry ≤3 on status change) / `recordAmountMismatch` | `runPreflight`, `issueReward`, `announce`, `autoShip` (only the winner) |
| `service.ts:388-403` `autoShip` | `claimShipment` → `recordShipment` / `releaseShipment` | `createShipment` |
| `service.ts:411-418` `failPayment` | `failPaymentCas` | none |
| `service.ts:426-429` `saveOrder` | **deleted** (and `neon.ts:174-184`) | none |
| `service.ts:445-452` `applyStatus` | `transitionStatus` (force: from = seen) | `notify` (unless deferred); `runPreflight` when to = PREFLIGHT |
| `service.ts:455-463` `sendStatusEmail` | `notify` (messages) and `addEvent('customer_email')` | mail, WhatsApp |
| `service.ts:471-478` `resendOrderEmails` | `notify` with failed keys reclaimable | mail, WhatsApp |
| `service.ts:488-513` `recalcOrder` | pure; returns a repriced copy | none |
| `service.ts:546-602` `applyOrderEdit` | `saveStaffEdit(expectVersion)` | `generateProductionFiles(changed items)` |
| `service.ts:605-629` `replaceItemDesign` | `replaceItem(version, rev)` | file regeneration |
| `service.ts:646-660` `afterLineReplaced` | `runPreflight` / `generateProductionFiles` / `transitionStatus(force)` | engine, `notify` |
| `service.ts:670-710` `replaceItemBot` | `replaceItem` | `loadArt`, `assertBotLine` (before), `afterLineReplaced` (after) |
| `actions.ts:10-19` `withOrder` | removed; each action calls one service command and then revalidates | none |
| `actions.ts:22-34` `setStatus` | `applyStatus(force, deferNotify)` | `after(sendStatusEmail)`; preflight |
| `actions.ts:37-44` `sendCustomerUpdate` | `sendStatusEmail` | mail |
| `actions.ts:46-53` `addNote` | `addStaffNote` | none |
| `actions.ts:55-63` `setTracking` | `setTracking` then `applyStatus(SHIPPED)` | notify |
| `actions.ts:65-74` `markPaid` | `markPaid`, `applyStatus(PAID)`, `issueReward`, `autoShip` | reward mail, ZigZag |
| `actions.ts:76-80` `retryProduction` | `runPreflight(staffRetry)` | engine |
| `actions.ts:82-87` `toggleUrgent` | `toggleUrgent` | none |
| `actions.ts:90-107` `startJob` / `finishJob` | `setItemsWork` and `applyStatus` | notify |
| `actions.ts:127-136` `sendToZigZag` | `shipZigZag`: claim → record / release | `createShipment` |
| `actions.ts:138-147` `cancelZigZag` | `clearShipment(seenTracking)` | `cancelShipment` |
| `actions.ts:149-155` `refreshZigZagStatus` | `setShippingHistory(seenTracking)` | `shipmentStatus` |
| `actions.ts:157-162` `resendEmails` | `resendOrderEmails` and `addEvent('emails_resent')` | mail |
| `actions.ts:165-170` `logPrint` | `addEvent('print', itemId)` | none |
| `actions.ts:172-177` `markInProduction` | `applyStatus` ×2 (CAS each) | notify |
| `actions.ts:188-204` `printQueue` (reader) | `listOrders({ view: 'full', status })` | `exportDesign` |
| `order-edit-actions.ts:18-32` `updateOrder` | `applyOrderEdit(id, input.version, …)`; a conflict returns "ההזמנה השתנתה מאז שנפתח הטופס. טענו מחדש" | files |
| `order-edit-actions.ts:35-47`, `:53-65` | `replaceItemDesign` / `replaceItemBot` (itemId, rev) | engine |
| `order-edit-actions.ts:68-93` delete / restore / purge | `softDelete` / `restore` / `purge` | none |
| `api/orders/[id]/route.ts:25-38` | `customerDecision` (CAS from AWAITING_APPROVAL; 409 if lost) | notify |
| `tranzila/notify/route.ts:9-42` (flag `35-39`) | `confirmPayment` / `failPayment`; `claimMessages(['payment.failed:staff'])` → `finishMessages` | `alertPaymentFailed` (now returns `boolean`); payment log |
| `tranzila/return/route.ts:21-44` (`34-38`) | same as notify, using the fresh order's `paymentStatus` | same |
| `tranzila/start/route.ts:18-22` | `restartPayment` CAS | `provider.start` (no DB write) |
| `abandoned.ts:160-196` (write `173-174`) | `dueReminderOrders`, then `claimMessages([payment.reminder], { retryFailed: false })`; stop or duplicate → `finishMessages('skipped')` | reminder mail |
| `abandoned.ts:144`, `:169-170` (`data->'notificationsSent'`) | `recentOrderForEmail`, `hasLaterPaidOrReminded` | none |
| `payment-log.ts:147-151` (`data->>'paymentMethod'`) | `stuckCardOrders` (`payment_method` column, `deleted_at is null`) | none |
| `notifications.ts:335-388` `notify` dedupe | section 4 | none |
| `neon.ts:161-173` `listOrders` with `data::text ilike` | `search ilike` (+ `phone_norm`) | none |
| `neon.ts:185-208` trash | `softDelete` / `restore` / `purge` / `listDeleted` | none |
| `neon.ts:240-246` `saveCoupon` | removed: redemption is inside `insertOrder`, issuing is inside `issueReward` | none |

## 4. Messages (`s2g_messages`)

**The `key` is the exact old id string.** The assembled `notificationsSent` (sent keys, in `id` order) therefore still works unchanged at `orderConfirmationSent` (`notifications.ts:45`), `admin/orders/[id]/page.tsx:50,340` and `whatsapp.test.ts`.

| Old id | event | recipient | channel |
|---|---|---|---|
| `${event}:customer` | event | customer | email |
| `${event}:staff` | event | staff | email |
| `${event}:customer:wa` | event | customer | whatsapp |
| `${event}:staff:wa` | event | staff | whatsapp |
| `payment.failed:staff` | `payment.failed` | staff | email (the WhatsApp copy rides along, as in `payment-log.ts:138`) |
| `payment.reminder` | `payment.reminder` | customer | email |

The parse rule is `^(.+?):(customer|staff)(:wa)?$`, with the two special cases above. An unknown id is stored with event = the id, recipient staff, channel email, and is listed under "unmapped".

**New `notify()`:**
1. Build the specs, only for channels that are on and have an address: the customer e-mail exists, `whatsappCustomerOn() && toChatId(phone)`, `whatsappConfigured()` for staff, and the same `opts.customer` / `opts.staff` flags as today.
2. `claimMessages` (failed keys are reclaimable by default; pending keys older than 10 minutes are reclaimable).
3. Send only the claimed keys.
4. Call `finishMessages` with sent / failed and the error text.
5. Return the sent keys.

Callers no longer push into `notificationsSent`.

**What changes and what stays:**
- **Resend** (`resendOrderEmails`) re-calls `announce` / reward, so only failed or never-sent keys go out again: today's behavior, now race-safe.
- **`payment.failed:staff`** is claimed with failed keys reclaimable. Today the flag is set before sending (`notify/route.ts:36`), so a failed alert is never retried; now it is retried on the next failure.
- **`payment.reminder`** uses `retryFailed: false`, as today: one reminder ever. A stop or duplicate is marked `skipped`.
- **`skipped`** (decision 2) keeps the staff view honest: today a skipped reminder is recorded as if it had been sent (`abandoned.ts:173`).

The order page can list non-sent rows through `listMessages` (optional in this phase).

## 5. Conversion and verification (`src/server/store/order-convert.ts`)

### Where it runs

`db()` (`neon.ts:127`) memoizes per URL the sequence:
1. the schema transaction `[advisory lock 726201101, ...SCHEMA, PROBE]` (fatal on failure, as today);
2. the optional trigram transaction (non-fatal);
3. if PROBE is pending: `convertPending`, then `verifyPending` (non-fatal: errors are logged and recorded, and retried on the next cold start).

**Convert-on-read.** `getOrder` and `listOrders` call `convertOne` for any row they meet with `data is not null and converted_at is null`. This covers rows that old code inserts during the deploy overlap while a warm new instance has already finished its own run.

### `convertPending`

1. Read the work, in chunks of about 1 MB of data (bot SVGs are large):
   - `select id, data, md5(data::text) from s2g_orders where data is not null and converted_at is null`
   - `select … from s2g_trash t where not exists (conversion row for t.id)`
2. Map each in TS with `orderToRows(order)` from `order-rows.ts`, **the same function `insertOrder` uses**, so the mapping exists once. It covers `phone_norm` (`normalizePhone`), `item_seq` = max numeric item id, and events, notes and messages from `audit`, `staffNotes` and `notificationsSent`, in array order. Rules:
   - `''` stays `''`; only `undefined` becomes null.
   - Keys outside the known `Order` / `OrderItem` / `Shipping` / `Customer` shape are collected into `unmapped`.
   - A mapping that throws is recorded: `insert into s2g_order_conversion … problem=…, data_md5` on conflict update. That id is skipped while its md5 is unchanged.
3. One `sql.transaction` per chunk: `[select pg_advisory_xact_lock(726201101), <one statement per order>, <search update per order>]`. Per-order statements:
   - **Live order:** `with o as (update s2g_orders set <all columns>, version=1, converted_at=now() where id=$id and converted_at is null and md5(data::text)=$md5 returning id), i as (insert items … from o), f as (insert files … from o), e as (insert events … from o returning id), n as (insert notes … from o), m as (insert messages status 'sent' … from o) insert into s2g_order_conversion (order_id, source, data_md5, converted_at, converted_version, last_event_id, unmapped) select $id, 'orders', $md5, now(), 1, (select max(id) from e), $unmapped from o on conflict (order_id) do update …`
   - **Trash row:** the same, but `o` is `insert into s2g_orders (…, data=$trashData, deleted_at, deleted_by, converted_at=now()) on conflict do nothing returning id`. A fallback statement then records `problem='trash row not converted: id or idempotency key in use'` with `on conflict do nothing`.
4. Why this is safe:
   - Each order is all or nothing: every child CTE hangs off `o`, and the foreign keys from files to items are checked at end of statement.
   - Running it twice is a no-op (`converted_at is null` and the md5 guard).
   - Existing `data` is never written. Trash rows copy their `data` into the new live row, and `s2g_trash` itself is untouched.

### `verifyPending`

For each conversion row with `checked_at is null and problem is null`:
1. Build the order with the **real read path**: `getOrder(id, { includeDeleted: true })`.
2. Compare it to `data` with `compareOrders` in `order-compare.ts` (pure).
3. Write `checked_at`, `ok`, `diffs` (`[{ path, data, tables }]`, capped at 50).

`compareOrders` normalizes before comparing:
- `version`, `deletedAt`, `deletedBy` and `items[].rev` are stripped from the read side.
- An absent key equals null; `urgent:false` equals absent.
- Timestamps compare as instants.
- Money compares with tolerance 0.005 (because of `numeric(12,2)`).
- `notificationsSent` compares as a set.
- Events compare only up to `last_event_id`.
- Row fields are skipped, with `ok=null` and `problem='changed by new code before check'`, when `version` is no longer `converted_version`.
- Everything else is strict deep-equal, design included.

Unmapped keys are info only and do not fail `ok`.

### Old code writing after conversion

An old instance's `saveOrder` (`neon.ts:176-183`) still rewrites `data` and the shared columns. This is detected when `md5(data::text) <> conversion.data_md5`. It is counted and listed and never reconverted, because reconverting would overwrite new-code changes.

### Where staff see it

- `adminCounts().conversionIssues` counts conversion rows where `ok is not true` or the md5 changed.
- A new alert row on the dashboard: `src/app/admin/page.tsx` alerts array (lines 66-74), label "הזמנות שההמרה שלהן לא תואמת", linking to `/admin/orders/conversion/`.
- A new page, `src/app/admin/orders/conversion/page.tsx`, lists the problem, the diffs and the unmapped keys per order.
- The "drop data" step may run only when this page shows zero.

## 6. Work packages

Each package owns its files exclusively.

**WP0, the contract. Written first by one builder, then frozen:**
- `src/server/store/orders.ts`: all types, error classes and the signatures from section 2, with stub bodies.
- `src/server/orders/types.ts`: `version`, `rev`, `deletedAt`, `OrderListItem`, the `ListOptions` move.
- `src/server/orders/service.ts`: exported signatures changed to section 2, with bodies left as they are or stubbed.

After WP0, **WP-A owns `orders.ts`** and **WP-B owns `service.ts`**.

**WP-A, store, schema and conversion:**
- `src/server/store/neon.ts`: SCHEMA, PROBE, `db()` sequence, remove the order methods, `adminCounts` moves out.
- `src/server/store/orders.ts`: bodies.
- New: `src/server/store/order-rows.ts`, `src/server/store/order-convert.ts`, `src/server/store/order-compare.ts`.
- `src/server/store/types.ts`, `src/server/store/index.ts`.
- `tests/helpers/test-db.ts`: pg_trgm in `public`, created in a try/catch before the schema.
- New tests: `tests/fixtures/old-orders.ts`, `tests/order-store.test.ts`, `tests/order-convert.test.ts`, `tests/order-compare.test.ts`.

**WP-B, domain commands and messages:**
- `src/server/orders/service.ts`, `src/server/notifications.ts`, `src/server/payment-log.ts`, `src/server/abandoned.ts`.
- Tests to adapt: `tests/after-order.test.ts`, `tests/stamp-bot-order-edit.test.ts`, `tests/stamp-bot-frozen.test.ts`, `tests/stamp-bot-line-name.test.ts`, `tests/whatsapp.test.ts`, `tests/stage6-cart-email.test.ts`.
- New tests: `tests/order-commands.test.ts`, `tests/order-messages.test.ts`.

**WP-C1, payment and customer routes:**
- `src/app/api/payments/tranzila/{start,notify,return}/route.ts`, `src/app/api/payments/tranzila/fields.ts`
- `src/app/api/orders/route.ts`, `src/app/api/orders/[id]/route.ts`, `src/app/api/orders/[id]/preview/route.ts`, `src/app/api/orders/lookup/route.ts`
- `src/app/order/[id]/page.tsx`
- New test: `tests/order-routes.test.ts`

**WP-C2, admin, item ids and readers:**
- `src/app/admin/actions.ts`, `src/app/admin/order-edit-actions.ts`
- `src/app/admin/page.tsx`, `components.tsx`, `ExportMenu.tsx`
- `orders/page.tsx`, `orders/trash/page.tsx`, `orders/conversion/page.tsx` (new)
- `orders/[id]/page.tsx`, `[id]/courier/page.tsx`
- `[id]/edit/page.tsx`, `OrderEditor.tsx`, `edit/stamp/[index]` → `[item]/page.tsx` and `LineStampEditor.tsx`
- `[id]/print/page.tsx`, `PrintStation.tsx`
- `production/page.tsx`, `print-station/AutoPrint.tsx`, `calendar/page.tsx`, `customers/page.tsx`, `reports/page.tsx`
- `src/app/api/admin/{export,files,orders.csv,customers.csv}/route.ts`
- `src/designer/editor/Editor.tsx`, `src/app/designer/DesignerClient.tsx`
- `src/lib/reports.ts` (takes `OrderListItem[]`), `src/server/daily-report.ts`
- Tests: `tests/daily-report.test.ts` (its mock of `@/server/store` becomes a mock of `@/server/store/orders`), `tests/reports.test.ts`
- `docs/DEPLOYMENT.md:14`

**The contract between packages:**
- WP-B uses only `orders.ts` exports.
- WP-C1 and WP-C2 use only the service exports and `orders.ts` reads. They never write SQL against `s2g_orders`.
- The `files` route regex (C2) must match the path scheme from WP-B: `${id}/${itemId}.${rev}/${name}`.

**Integration at the end:** `tsc`, then the full vitest run.

## 7. Tests (vitest, `useTestDatabase`)

**New, WP-A:**
- `order-store`:
  - an insert and `getOrder` round trip equals the input `Order`;
  - the list view has no `design` and only status events;
  - search finds stamp text (editor text and bot form), product name, tracking number, a staff note, and a phone typed in another format;
  - soft delete hides the order from `get` and `list`; restore brings it back;
  - purge cascades, removes `s2g_files`, and the order does not come back from `s2g_trash` on a second `db()`;
  - a duplicate idempotency key returns `duplicate_key`;
  - two concurrent inserts with the same personal code: exactly one succeeds;
  - two concurrent `transitionStatus` calls: exactly one returns true;
  - a `saveStaffEdit` with a stale version throws `OrderConflictError` and writes nothing (no item rows, no event);
  - `recordItemFiles` with a stale rev returns false;
  - `claimShipment` succeeds once;
  - `claimMessages`: under `Promise.all` one caller wins; failed is reclaimed; sent never is; a pending row older than 10 minutes (set back by SQL) is reclaimed.
- `order-convert`:
  - Fixtures, created through the **old** DDL with raw `pg` before the first `db()`:
    - a full bot-line order, an editor-line order, staff notes, audit, `notificationsSent` including `payment.failed:staff` and `payment.reminder`, `urgent:false`;
    - a legacy order with missing fields and an obsolete key;
    - a trash row, a trash row duplicating a live id, a malformed row.
  - Assertions:
    - all rows converted with `ok` true, except the recorded problems;
    - `md5(data)` is the same before and after;
    - a second `db()` (new schema, so a new URL) creates no duplicate rows;
    - an old-style write after conversion is flagged;
    - an unconverted row inserted afterwards is converted on read;
    - `adminCounts().conversionIssues` matches.
- `order-compare`: pure unit tests of every normalization rule.

**New, WP-B:**
- `order-commands`:
  - two concurrent `confirmPayment` calls: one `paid` and one `already`; one reward coupon; `announce` mail mock called once per recipient;
  - `failPayment` code semantics, ported from `after-order.test.ts:164-182`;
  - removing a line keeps the other ids, with no renumbering;
  - `replaceItemBot` keeps `item.id`, bumps `rev`, and file paths carry the rev;
  - a staff edit conflict;
  - `customerDecision` racing a staff status change.
- `order-messages`:
  - dedupe across `notify` and `resend`;
  - `payment.failed:staff` sent once when notify and return run concurrently;
  - `payment.reminder` sent once, with `skipped` on unsubscribe;
  - WhatsApp not configured means nothing is claimed.

**To adapt:**
- `after-order.test.ts:164-188` and `stamp-bot-frozen.test.ts:186-205`: use returned orders instead of mutated ones.
- `stamp-bot-order-edit.test.ts`: `replaceItemBot(o.id, it.id, it.rev, …)`; `saveOrderItemBot(id, itemId, rev, ask)`; delete the "saveOrder keeps what was replaced" test at `:272-278`.
- `stamp-bot-line-name.test.ts:140`, `stage6-cart-email.test.ts:60`: fixtures gain `version` / `rev`.
- `daily-report.test.ts:30`: the mock target changes.

**New, WP-C1:** a route test for tranzila notify and return with mocked mail, checking statuses and messages.

## 8. Risks

1. **The deploy is one-way.** Old code reads `data`, which is null for new orders and stale for changed ones, so a rollback hides or reverts orders. Before going live, rehearse on a **Neon branch of production** with a Vercel preview whose `DATABASE_URL` points at the branch (done in the console, no shell). Check that `/admin/orders/conversion/` shows zero issues, then deploy production.
2. **Overlap with old code.** In-flight old functions, and any preview deployment on the production `DATABASE_URL`, keep writing `data` and the shared columns. This is detected by md5 and not repaired. Make sure Preview environments do not use the production database.
3. **A crash after a claim** (for example after the payment is claimed, before preflight or mail) leaves an order PAID with no files or e-mail, exactly as today. Recovery is the staff "retry production" and "resend" buttons. Consider a dashboard alert: "PAID for more than 10 minutes".
4. **Driver-dependent details to test on both drivers:**
   - foreign keys checked at end of statement across sibling CTEs (files → items);
   - `s2g_assert` error messages surfacing through `NeonDbError` vs the `pg` error;
   - jsonb timestamps arriving with an offset (map with `new Date().toISOString()`).
5. **Request size.** Bot SVGs make conversion chunks and `insertOrder` payloads large. Chunk by bytes.
6. **Lock on every cold start.** `alter table … add column if not exists` takes an ACCESS EXCLUSIVE lock on `s2g_orders` each time, as the existing `s2g_contacts` alter does. It is brief but blocks reads. A later improvement is a schema-version marker.
7. **Search drift.** If a writer forgets the search refresh, the search column goes stale. Keep the refresh in one store helper and test it. The trigram index is optional, so its absence never breaks the site.
8. **More conflict messages for staff.** The version bumps on every row change, so an edit form open across a status change gets "reload". Production-station buttons do not use the version check and are unaffected.
9. **Old admin links break.** URLs with an index (`/edit/stamp/0/`, `print/?item=0`) now return 404. Customer e-mail preview links (`?i=1`) keep working.
10. **Money and legacy fields.** `numeric(12,2)` rounding of legacy float prices is covered by the 0.005 tolerance. Legacy unmapped keys are lost when `data` is dropped, so staff must accept them on the conversion page first.
11. **Behavior changes:**
    - a used personal coupon now refuses the checkout;
    - CAS losses return 409 or a conflict instead of a silent overwrite;
    - a failed `payment.failed:staff` alert is now retried;
    - `skipped` is a new message status.

    The tests should state these and Yehuda should know about them.
12. **PostgreSQL version.** Nothing uses PG18-only features (no `RETURNING OLD`), so the design is safe on any Neon PostgreSQL version.
