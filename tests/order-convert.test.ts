import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/test-db';
import { botOrder, editorOrder, insertOld, legacyOrder, rawClient, seedOld, stored, trashOrder } from './fixtures/old-orders';
import { db } from '@/server/store/neon';
import { closeLocalPool } from '@/server/store/local-pg';
import { compareOrders } from '@/server/store/order-compare';
import {
  acknowledgeConversion,
  adminCounts,
  getOrder,
  listConversion,
  listDeleted,
  listMessages,
  listOrders,
  purge,
  transitionStatus,
} from '@/server/store/orders';

useTestDatabase();

let client: pg.Client;
let base = '';
const extraUrls: string[] = [];
const md5Before = new Map<string, string>();

/** Runs db() again as a cold start would (a new URL for the same schema, so the memoized run does not apply). */
async function coldStart() {
  const u = new URL(base);
  u.searchParams.set('application_name', `cold${extraUrls.length}`);
  extraUrls.push(u.toString());
  process.env.DATABASE_URL = u.toString();
  try {
    await db();
  } finally {
    process.env.DATABASE_URL = base;
  }
}

const md5s = async () => new Map((await client.query(`select id, md5(data::text) m from s2g_orders where data is not null`)).rows.map((r) => [r.id, r.m]));
const conversion = async (id: string) => (await client.query(`select * from s2g_order_conversion where order_id = $1`, [id])).rows[0];
const count = async (table: string, id: string) => Number((await client.query(`select count(*)::int n from ${table} where order_id = $1`, [id])).rows[0].n);

beforeAll(async () => {
  base = process.env.DATABASE_URL!;
  client = await rawClient();
  await seedOld(client);
  for (const [k, m] of await md5s()) md5Before.set(k, m);
  await db();
});

afterAll(async () => {
  await client?.end();
  for (const u of extraUrls) await closeLocalPool(u);
});

describe('conversion on the first db()', () => {
  it('converts every good row with ok = true and records the problems', async () => {
    for (const id of ['ORD-OLD-BOT', 'ORD-OLD-EDT', 'ORD-OLD-LEG', 'ORD-OLD-TRS']) {
      const c = await conversion(id);
      expect(c, id).toBeTruthy();
      expect(c.problem, id).toBeNull();
      expect(c.diffs, id).toEqual([]);
      expect(c.ok, id).toBe(true);
    }
    const bad = await conversion('ORD-OLD-BAD');
    expect(bad.problem).toMatch(/malformed order: items/);
    expect(bad.ok).toBeNull();
    const key = await conversion('ORD-OLD-TKY');
    expect(key.problem).toMatch(/idempotency key in use/);
  });

  it('never writes data: md5(data) is the same before and after', async () => {
    const after = await md5s();
    for (const [id, m] of md5Before) expect(after.get(id), id).toBe(m);
  });

  it('assembles each order back to its document', async () => {
    for (const d of [botOrder, editorOrder, legacyOrder]) {
      const o = await getOrder(String(d.id));
      expect(o, String(d.id)).not.toBeNull();
      const skip = d === legacyOrder ? ['oldField', 'items[0].legacyThing'] : [];
      expect(compareOrders(stored(d), o, skip)).toEqual([]);
      expect(o!.version).toBe(1);
      expect(o!.items.every((it) => it.rev === 1)).toBe(true);
    }
    const bot = await getOrder('ORD-OLD-BOT');
    // R8: the original updatedAt; notificationsSent without the repeated key, in the document's order
    expect(bot!.updatedAt).toBe('2026-11-01T09:30:00.123Z');
    expect(bot!.notificationsSent).toEqual(['order.created:customer', 'order.created:staff', 'order.created:customer:wa', 'payment.failed:staff', 'payment.reminder']);
    expect(bot!.audit.map((a) => a.action)).toEqual(['created', 'payment', 'status', 'status']);
    expect(bot!.staffNotes.map((n) => n.text)).toEqual(['לקוחה חוזרת', 'אושר טלפונית']);
    expect(bot!.items[0].files.map((f) => f.kind)).toEqual(['production-pdf', 'production-svg']);
    const messages = await listMessages('ORD-OLD-BOT');
    expect(messages.find((m) => m.key === 'payment.failed:staff')).toMatchObject({ event: 'payment.failed', recipient: 'staff', channel: 'email', status: 'sent' });
    expect(messages.find((m) => m.key === 'payment.reminder')).toMatchObject({ event: 'payment.reminder', recipient: 'customer', channel: 'email' });
    expect(messages.find((m) => m.key === 'order.created:customer:wa')).toMatchObject({ event: 'order.created', recipient: 'customer', channel: 'whatsapp' });
    const legacy = await conversion('ORD-OLD-LEG');
    expect(legacy.unmapped.map((u: { path: string }) => u.path).sort()).toEqual(['items[0].legacyThing', 'notificationsSent[0]', 'oldField']);
    const edt = await getOrder('ORD-OLD-EDT');
    expect(edt!.urgent).toBe(true);
    expect(bot!.urgent).toBeUndefined();
  });

  it('turns a recycle-bin row into a soft-deleted order and leaves a trash row with a live id alone', async () => {
    expect(await getOrder('ORD-OLD-TRS')).toBeNull();
    const t = await getOrder('ORD-OLD-TRS', { includeDeleted: true });
    expect(t!.deletedAt).toBe('2026-11-20T10:00:00.000Z');
    expect(t!.deletedBy).toBe('admin');
    expect(compareOrders(stored(trashOrder), t)).toEqual([]);
    expect((await listDeleted()).map((d) => d.order.id)).toContain('ORD-OLD-TRS');
    // the live ORD-OLD-EDT is the editor order, not its recycle-bin namesake
    expect((await getOrder('ORD-OLD-EDT'))!.idempotencyKey).toBe('key-edt');
    expect((await conversion('ORD-OLD-EDT')).source).toBe('orders');
  });

  it('never reads the malformed row as an order, and the others are unaffected', async () => {
    expect(await getOrder('ORD-OLD-BAD')).toBeNull();
    const ids = (await listOrders()).map((o) => o.id).sort();
    expect(ids).toEqual(['ORD-OLD-BOT', 'ORD-OLD-EDT', 'ORD-OLD-LEG']);
  });

  it('finds a quote like עו"ד in editor text and in the bot form', async () => {
    const ids = (await listOrders({ q: 'עו"ד' })).map((o) => o.id).sort();
    expect(ids).toEqual(['ORD-OLD-BOT', 'ORD-OLD-EDT']);
    expect((await listOrders({ q: "לוי ושות'" })).map((o) => o.id)).toEqual(['ORD-OLD-BOT']);
    // a phone typed in another format
    expect((await listOrders({ q: '0527654321' })).map((o) => o.id)).toEqual(['ORD-OLD-EDT']);
  });

  it('counts the unacknowledged issues for the menu', async () => {
    expect((await adminCounts()).conversionIssues).toBe(2);
    const listed = (await listConversion()).map((c) => c.orderId).sort();
    expect(listed).toEqual(['ORD-OLD-BAD', 'ORD-OLD-TKY']);
    await acknowledgeConversion('ORD-OLD-TKY', 'admin');
    expect((await adminCounts()).conversionIssues).toBe(1);
    expect((await listConversion()).find((c) => c.orderId === 'ORD-OLD-TKY')!.acknowledgedBy).toBe('admin');
  });
});

describe('later cold starts', () => {
  it('a second run creates no duplicate rows', async () => {
    const counts = async () => {
      const out: number[] = [];
      for (const t of ['s2g_order_items', 's2g_order_events', 's2g_order_notes', 's2g_messages', 's2g_order_files']) out.push(await count(t, 'ORD-OLD-BOT'));
      return out;
    };
    const before = await counts();
    expect(before).toEqual([1, 4, 2, 5, 2]);
    await coldStart();
    const after = await counts();
    expect(after).toEqual(before);
    expect(Number((await client.query(`select count(*)::int n from s2g_orders`)).rows[0].n)).toBe(5);
  });

  it('reconverts a version-1 row that old code rewrote (R10)', async () => {
    const changed = { ...stored(legacyOrder), status: 'CANCELLED', notes: 'old instance wrote this', audit: [{ at: '2026-12-01T10:00:00.000Z', actor: 'admin', action: 'status', from: 'DELIVERED', to: 'CANCELLED' }] };
    await client.query(`update s2g_orders set status = $2, data = $3::jsonb, updated_at = now() where id = $1`, ['ORD-OLD-LEG', 'CANCELLED', JSON.stringify(changed)]);
    await coldStart();
    const o = await getOrder('ORD-OLD-LEG');
    expect(o!.status).toBe('CANCELLED');
    expect(o!.notes).toBe('old instance wrote this');
    expect(o!.audit).toHaveLength(1);
    expect(await count('s2g_order_items', 'ORD-OLD-LEG')).toBe(1);
    const c = await conversion('ORD-OLD-LEG');
    expect(c.ok).toBe(true);
    expect(c.data_md5).toBe((await md5s()).get('ORD-OLD-LEG'));
  });

  it('only flags a row that new code changed (version > 1) when old code rewrites it', async () => {
    expect(await transitionStatus('ORD-OLD-BOT', { from: 'READY_FOR_PRODUCTION', to: 'IN_PRODUCTION', actor: 'מיכל' })).toBe(true);
    const old = { ...stored(botOrder), status: 'CANCELLED' };
    await client.query(`update s2g_orders set data = $2::jsonb where id = $1`, ['ORD-OLD-BOT', JSON.stringify(old)]);
    await coldStart();
    expect((await getOrder('ORD-OLD-BOT'))!.status).toBe('IN_PRODUCTION');
    const row = (await listConversion()).find((c) => c.orderId === 'ORD-OLD-BOT');
    expect(row).toMatchObject({ dataChanged: true, ok: true });
  });

  it('converts on read a row old code inserted after the run', async () => {
    const late = { ...stored(editorOrder), id: 'ORD-OLD-LATE', idempotencyKey: 'key-late', urgent: false };
    await insertOld(client, late);
    expect((await listOrders()).map((o) => o.id)).not.toContain('ORD-OLD-LATE');
    const o = await getOrder('ORD-OLD-LATE');
    expect(o).not.toBeNull();
    expect(compareOrders(late, o)).toEqual([]);
    expect((await conversion('ORD-OLD-LATE')).ok).toBe(true);
    expect((await listOrders()).map((x) => x.id)).toContain('ORD-OLD-LATE');
  });

  it('a purged recycle-bin order does not come back', async () => {
    await purge('ORD-OLD-TRS');
    expect(await getOrder('ORD-OLD-TRS', { includeDeleted: true })).toBeNull();
    expect((await client.query(`select 1 from s2g_trash where id = 'ORD-OLD-TRS'`)).rowCount).toBe(0);
    // an old copy written back to the bin is still not converted again: its conversion row stays
    await client.query(`insert into s2g_trash (id, data) values ('ORD-OLD-TRS', $1::jsonb)`, [JSON.stringify(stored(trashOrder))]);
    await coldStart();
    expect(await getOrder('ORD-OLD-TRS', { includeDeleted: true })).toBeNull();
  });
});
