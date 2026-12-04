import type { Order } from '../orders/types';
import { compareOrders } from './order-compare';
import { childCtes, cols, ORDER_COLS, orderSelect, orderToRows, rowToOrder } from './order-rows';
import type { Sql } from './orders';

/**
 * Conversion of old `data` documents into the order tables (docs/ORDER_MODEL.md section 5, as amended by R6-R10, R14).
 * `db()` runs convertPending after the schema transaction; it never throws out of `db()` (errors are logged and recorded
 * in s2g_order_conversion, and retried on the next cold start). Verification is part of each order's conversion (R7):
 * there is no separate verify pass. `data` itself is never written.
 */

const LOCK = 'select pg_advisory_xact_lock(726201101)';
/** Old documents are loaded in groups of about this many bytes (bot drawings are large). */
const LOAD_BYTES = 4_000_000;

type Source = 'orders' | 'trash';
interface Work {
  id: string;
  source: Source;
  /** fresh: converted_at is null. reconvert: a version-1 row whose data old code rewrote after its conversion (R10). */
  mode: 'fresh' | 'reconvert';
  data: unknown;
  md5: string;
}

/** Order columns the conversion sets from the document (the version is always 1, R8 keeps updated_at; a live row is not deleted). */
const SET_COLS = ORDER_COLS.filter((c) => c !== 'version' && c !== 'deleted_at' && c !== 'deleted_by');
const CHILD_PARAMS = { items: '$5', files: '$6', events: '$7', notes: '$8', messages: '$9' };

const RECORD_CONVERSION = (source: Source) => `
  cv as (insert into s2g_order_conversion (order_id, source, data_md5, ok, problem, diffs, unmapped, acknowledged_at, acknowledged_by)
    select o.id, '${source}', $3, null, null, null, $4::jsonb, null, null from o
    on conflict (order_id) do update set source = excluded.source, data_md5 = excluded.data_md5, ok = null, problem = null,
      diffs = null, unmapped = excluded.unmapped, acknowledged_at = null, acknowledged_by = null)`;

/** A live row: the update is guarded by converted_at is null and the md5 of the data that was mapped. */
const CONVERT_LIVE = `with r as (select * from jsonb_populate_record(null::s2g_orders, $1::jsonb)),
  o as (update s2g_orders t set (${cols(SET_COLS)}) = (select ${cols(SET_COLS, 'r.')} from r),
      version = 1, converted_at = now()
    where t.id = $2 and t.converted_at is null and md5(t.data::text) = $3 returning t.id),
  ${childCtes(CHILD_PARAMS)},
  ${RECORD_CONVERSION('orders')}
  select count(*)::int as n from o`;

/** A recycle-bin row becomes a soft-deleted order with the same data (s2g_trash itself is untouched). */
const CONVERT_TRASH = `with t as (select data, deleted_at, deleted_by from s2g_trash where id = $2 and md5(data::text) = $3),
  r as (select * from jsonb_populate_record(null::s2g_orders, $1::jsonb)),
  o as (insert into s2g_orders (id, data, converted_at, version, deleted_at, deleted_by, ${cols(SET_COLS)})
    select $2, t.data, now(), 1, t.deleted_at, t.deleted_by,${cols(SET_COLS, 'r.')} from r cross join t
    on conflict do nothing returning id),
  ${childCtes(CHILD_PARAMS)},
  ${RECORD_CONVERSION('trash')}
  select count(*)::int as n from o`;

/** R10: undo the earlier conversion of a version-1 row (its order row first, R4), so CONVERT_LIVE runs again. */
const UNCONVERT = `with g as (update s2g_orders set converted_at = null
    where id = $1 and converted_at is not null and version = 1 and md5(data::text) = $2
      and exists (select 1 from s2g_order_conversion c where c.order_id = $1 and c.data_md5 is distinct from $2) returning id),
  d1 as (delete from s2g_order_items where order_id in (select id from g)),
  d2 as (delete from s2g_order_events where order_id in (select id from g)),
  d3 as (delete from s2g_order_notes where order_id in (select id from g)),
  d4 as (delete from s2g_messages where order_id in (select id from g))
  select count(*)::int as n from g`;

const ASSEMBLE = `${orderSelect('full')} where o.id = $1`;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

async function recordProblem(sql: Sql, w: Pick<Work, 'id' | 'source' | 'md5'>, problem: string) {
  await sql.query(
    `insert into s2g_order_conversion (order_id, source, data_md5, problem) values ($1, $2, $3, $4)
     on conflict (order_id) do update set source = excluded.source, data_md5 = excluded.data_md5, problem = excluded.problem,
       ok = null, diffs = null, acknowledged_at = null, acknowledged_by = null`,
    [w.id, w.source, w.md5, problem],
  );
}

/**
 * One order, one transaction (R6): [lock, (unconvert), convert, (trash fallback), assembly SELECT]. Right after the
 * commit the assembled order is compared with the document and `ok`, `diffs` are written (R7). A failure is caught
 * and recorded as this order's problem. true = this call converted the row.
 */
async function convertRow(sql: Sql, w: Work): Promise<boolean> {
  try {
    const rows = orderToRows(w.data as Order);
    const params = [
      JSON.stringify(rows.order),
      w.id,
      w.md5,
      JSON.stringify(rows.unmapped),
      JSON.stringify(rows.items),
      JSON.stringify(rows.files),
      JSON.stringify(rows.events),
      JSON.stringify(rows.notes),
      JSON.stringify(rows.messages),
    ];
    const queries = [sql.query(LOCK)];
    if (w.mode === 'reconvert') queries.push(sql.query(UNCONVERT, [w.id, w.md5]));
    queries.push(sql.query(w.source === 'trash' ? CONVERT_TRASH : CONVERT_LIVE, params));
    if (w.source === 'trash') {
      queries.push(
        sql.query(
          `insert into s2g_order_conversion (order_id, source, data_md5, problem)
           values ($1, 'trash', $2, 'trash row not converted: id or idempotency key in use') on conflict (order_id) do nothing`,
          [w.id, w.md5],
        ),
      );
    }
    queries.push(sql.query(ASSEMBLE, [w.id]));
    const results = (await sql.transaction(queries)) as Record<string, unknown>[][];
    const converted = Number(results[w.mode === 'reconvert' ? 2 : 1][0]?.n ?? 0) === 1;
    const assembled = results.at(-1)?.[0];
    if (!converted || !assembled) return false;
    const diffs = compareOrders(
      w.data,
      rowToOrder(assembled, 'full'),
      rows.unmapped.map((u) => u.path),
    );
    await sql.query(`update s2g_order_conversion set ok = $2, diffs = $3::jsonb where order_id = $1 and data_md5 = $4`, [
      w.id,
      diffs.length === 0,
      JSON.stringify(diffs),
      w.md5,
    ]);
    return true;
  } catch (e) {
    console.error('[orders:convert]', w.id, e);
    await recordProblem(sql, w, errorText(e)).catch((e2) => console.error('[orders:convert] record problem', w.id, e2));
    return false;
  }
}

/** Loads the documents of `list` in groups of about LOAD_BYTES, with the md5 of what was loaded. */
async function load(sql: Sql, source: Source, mode: Work['mode'], list: { id: string; len: number }[]): Promise<Work[]> {
  const table = source === 'trash' ? 's2g_trash' : 's2g_orders';
  const out: Work[] = [];
  let group: string[] = [];
  let bytes = 0;
  const flush = async () => {
    if (!group.length) return;
    const rows = await sql.query(`select id, data, md5(data::text) as md5 from ${table} where id = any($1::text[]) and data is not null`, [group]);
    for (const r of rows) out.push({ id: String(r.id), source, mode, data: r.data, md5: String(r.md5) });
    group = [];
    bytes = 0;
  };
  for (const w of list) {
    if (group.length && bytes + w.len > LOAD_BYTES) await flush();
    group.push(w.id);
    bytes += w.len;
  }
  await flush();
  return out;
}

const asList = (rows: Record<string, unknown>[]) => rows.map((r) => ({ id: String(r.id), len: Number(r.len) }));

/**
 * Converts every pending row, one `sql.transaction` per order (R6), each mapped by `orderToRows` (order-rows.ts):
 * - live rows with data not null and converted_at null (skipped while a recorded problem has the same md5);
 * - s2g_trash rows with no s2g_orders row and no s2g_order_conversion row of the same id (R14);
 * - rows with version = 1 whose md5(data::text) differs from s2g_order_conversion.data_md5 are reconverted from the new
 *   data (children deleted first); rows with version > 1 are only flagged (listConversion, R10).
 * The last statement of each transaction is getOrder's assembly SELECT; right after commit it is compared with `data`
 * (order-compare.ts) and `ok`, `diffs` are written in one more statement (R7). `updated_at` keeps the original
 * updatedAt (R8). A failing order is caught and recorded as `problem` for that order only.
 */
export async function convertPending(sql: Sql): Promise<void> {
  const fresh = await sql.query(`select o.id, length(o.data::text) as len from s2g_orders o
    where o.data is not null and o.converted_at is null
      and not exists (select 1 from s2g_order_conversion c where c.order_id = o.id and c.problem is not null and c.data_md5 = md5(o.data::text))
    order by o.created_at`);
  const trash = await sql.query(`select t.id, length(t.data::text) as len from s2g_trash t
    where not exists (select 1 from s2g_orders x where x.id = t.id)
      and not exists (select 1 from s2g_order_conversion c where c.order_id = t.id)
    order by t.deleted_at`);
  const changed = await sql.query(`select o.id, length(o.data::text) as len from s2g_orders o join s2g_order_conversion c on c.order_id = o.id
    where o.data is not null and o.converted_at is not null and o.version = 1 and c.data_md5 is distinct from md5(o.data::text)`);
  const work = [
    ...(await load(sql, 'orders', 'fresh', asList(fresh))),
    ...(await load(sql, 'trash', 'fresh', asList(trash))),
    ...(await load(sql, 'orders', 'reconvert', asList(changed))),
  ];
  let done = 0;
  for (const w of work) if (await convertRow(sql, w)) done++;
  if (work.length) console.log(`[orders:convert] ${done} of ${work.length} converted`);
}

/**
 * Converts (and verifies) one order row with data not null and converted_at null, the same way as convertPending.
 * Used by getOrder for convert-on-read (R9). true = the row is converted now (by this call or a concurrent one).
 */
export async function convertOne(sql: Sql, id: string): Promise<boolean> {
  const look = () =>
    sql.query(
      `select o.data, md5(o.data::text) as md5, (o.data is null or o.converted_at is not null) as readable,
         exists (select 1 from s2g_order_conversion c where c.order_id = o.id and c.problem is not null and c.data_md5 = md5(o.data::text)) as problem
       from s2g_orders o where o.id = $1`,
      [id],
    );
  const [r] = await look();
  if (!r) return false;
  if (r.readable) return true;
  if (r.problem) return false;
  if (await convertRow(sql, { id, source: 'orders', mode: 'fresh', data: r.data, md5: String(r.md5) })) return true;
  const [again] = await look();
  return !!again?.readable;
}
