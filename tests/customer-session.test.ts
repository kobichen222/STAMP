/**
 * The device cookie (docs/SYSTEM_PLAN.md phase 2, src/server/customer.ts): a visit creates nothing, the first write
 * creates the customer, its session and the cookie, DELETE forgets the device and keeps the data, and a cookie the
 * server does not know reads as no cookie. Next's cookies() is stood in for by a jar the tests can look into.
 */
import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDatabase } from './helpers/test-db';

const jar = vi.hoisted(() => {
  const values = new Map<string, { value: string; options?: Record<string, unknown> }>();
  return {
    values,
    api: {
      get: (name: string) => (values.has(name) ? { name, value: values.get(name)!.value } : undefined),
      set: (name: string, value: string, options?: Record<string, unknown>) => void values.set(name, { value, options }),
      delete: (o: string | { name: string }) => void values.delete(typeof o === 'string' ? o : o.name),
    },
  };
});
vi.mock('next/headers', () => ({ cookies: async () => jar.api }));

import { DELETE, GET, POST } from '@/app/api/me/route';
import { DEVICE_COOKIE } from '@/server/customer';
import { db } from '@/server/store/neon';

useTestDatabase();

beforeEach(() => jar.values.clear());

const LINE = { id: 'c-1', productSlug: 'p', productName: 'חותמת', modelId: 'm', size: '38x14', design: { elements: [] }, previewSvg: '<svg/>', ink: 'black', quantity: 1, unitPrice: 89, addedAt: '2026-12-01T10:00:00.000Z' };

const post = async (body: unknown) => {
  const r = await POST(new Request('http://localhost/api/me/', { method: 'POST', headers: { 'x-forwarded-for': crypto.randomUUID() }, body: JSON.stringify(body) }));
  return { status: r.status, cache: r.headers.get('Cache-Control'), body: await r.json() };
};
const read = async () => (await GET()).json();
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const count = async (table: string) => Number((await (await db()).query(`select count(*)::int as n from ${table}`))[0].n);
const sessionOf = async (token: string) => (await (await db()).query(`select customer_id from s2g_sessions where token_hash = $1`, [sha256(token)]))[0]?.customer_id;

describe('the device cookie', () => {
  it('a visit without a cookie answers unknown without touching the database, and creates nothing', async () => {
    const url = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL; // db() would throw, and the route would answer 500
    try {
      const r = await GET();
      expect(r.status).toBe(200);
      expect(r.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await r.json()).toEqual({ known: false });
    } finally {
      process.env.DATABASE_URL = url;
    }
    expect(jar.values.size).toBe(0);
    expect(await count('s2g_customers')).toBe(0);
    expect(await count('s2g_sessions')).toBe(0);
  });

  it('the first write creates the customer, its session and the cookie; the next write is the same customer', async () => {
    const first = await post({ cart: [LINE] });
    expect(first.status).toBe(200);
    expect(first.cache).toBe('private, no-store');
    expect(first.body).toEqual({ ok: true, customerId: expect.stringMatching(/^CUS-[0-9a-f]{12}$/), rejected: [], attached: [] });
    const cookie = jar.values.get(DEVICE_COOKIE)!;
    expect(cookie.value).toMatch(/^[\w-]{43}$/); // 32 random bytes, base64url
    expect(cookie.options).toEqual({ httpOnly: true, secure: false, sameSite: 'lax', path: '/', maxAge: 60 * 60 * 24 * 365 });
    // the server keeps only the hash of the cookie
    expect(await sessionOf(cookie.value)).toBe(first.body.customerId);
    expect((await (await db()).query(`select 1 from s2g_sessions where token_hash = $1`, [cookie.value])).length).toBe(0);

    const customers = await count('s2g_customers');
    const second = await post({ draft: { name: 'דנה' } });
    expect(second.body.customerId).toBe(first.body.customerId);
    expect(jar.values.get(DEVICE_COOKIE)!.value).toBe(cookie.value);
    expect(await count('s2g_customers')).toBe(customers);
    expect(await read()).toMatchObject({ known: true, customerId: first.body.customerId, cart: [LINE], draft: { name: 'דנה' } });
  });

  it('DELETE forgets this device; the customer and its data stay on the server', async () => {
    const { body } = await post({ cart: [LINE], draft: { name: 'דנה' } });
    const token = jar.values.get(DEVICE_COOKIE)!.value;
    const r = await DELETE();
    expect(r.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await r.json()).toEqual({ ok: true });
    expect(jar.values.has(DEVICE_COOKIE)).toBe(false);
    expect(await sessionOf(token)).toBeUndefined();
    const [kept] = await (await db()).query(`select cart, draft from s2g_customers where id = $1`, [body.customerId]);
    expect(kept).toEqual({ cart: [LINE], draft: { name: 'דנה' } });
    expect(await read()).toEqual({ known: false });

    // the next write on this device is a new customer
    const next = await post({ cart: [] });
    expect(next.body.customerId).not.toBe(body.customerId);
  });

  it('a cookie the server does not know reads as no cookie, and a write replaces it', async () => {
    const stray = crypto.randomBytes(32).toString('base64url');
    jar.api.set(DEVICE_COOKIE, stray);
    const customers = await count('s2g_customers');
    expect(await read()).toEqual({ known: false });
    expect(await count('s2g_customers')).toBe(customers);

    const { body } = await post({ cart: [LINE] });
    const fresh = jar.values.get(DEVICE_COOKIE)!.value;
    expect(fresh).not.toBe(stray);
    expect(await sessionOf(fresh)).toBe(body.customerId);
    expect(await sessionOf(stray)).toBeUndefined();
  });
});
