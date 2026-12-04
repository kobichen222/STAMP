import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CartItem } from '@/lib/cart-store';
import type { LocalOrder, SavedDesign } from '@/lib/designs-store';
import { createLocalStore } from '@/lib/local-store';
import type { CheckoutDraft, MeState, MeWrite, MeWriteResult } from '@/lib/me-types';
import { createServerSync, CUSTOMER_KEY, PENDING_KEY } from '@/lib/server-sync';

// The browser sync (src/lib/server-sync.ts) against a fake localStorage and a fake /api/me/, without navigator.locks.

const line = (id: string) => ({ id, productName: 'חותמת', modelId: 'm', size: '38×14', design: {}, previewSvg: '', ink: 'blue', quantity: 1, unitPrice: 50, addedAt: '2026-01-01' }) as unknown as CartItem;
const design = (id: string) => ({ id, name: id, productName: 'חותמת', size: '38×14', design: {}, previewSvg: '', updatedAt: '2026-01-01', versions: [] }) as unknown as SavedDesign;

function fakeStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    map: m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}

type Call = { method: string; body?: MeWrite };

/** A fake device: storage (with what is already saved), the four stores, a fake server and the sync. */
function device(init: Record<string, unknown> = {}, server: { known: boolean; customerId?: string; cart?: CartItem[]; draft?: CheckoutDraft | null; designs?: SavedDesign[]; rejected?: string[]; attached?: string[] } = { known: false }) {
  const storage = fakeStorage(Object.fromEntries(Object.entries(init).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])));
  vi.stubGlobal('window', { localStorage: storage, addEventListener: () => undefined });
  const stores = {
    cart: createLocalStore<CartItem[]>('s2g-cart', []),
    draft: createLocalStore<CheckoutDraft>('s2g-checkout', {}),
    designs: createLocalStore<SavedDesign[]>('s2g-designs', []),
    orders: createLocalStore<LocalOrder[]>('s2g-orders', []),
  };
  const calls: Call[] = [];
  // Set to hold a POST in the air until released.
  let hold: Promise<void> | null = null;
  const fail = { post: false, del: false };
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as MeWrite) : undefined;
    calls.push({ method, body });
    if (method === 'GET') {
      const me: MeState = server.known ? { known: true, customerId: server.customerId ?? 'c1', cart: server.cart ?? [], draft: server.draft ?? null, designs: server.designs ?? [], orders: [] } : { known: false };
      return json(me);
    }
    if (method === 'DELETE') return fail.del ? json({ error: 'x' }, 500) : json({ ok: true });
    if (hold) await hold;
    if (fail.post) return json({ error: 'x' }, 500);
    if (!server.known) server = { ...server, known: true, customerId: server.customerId ?? 'c1' };
    if (body?.cart) server.cart = body.cart;
    if (body?.draft) server.draft = body.draft;
    const result: MeWriteResult = { ok: true, customerId: server.customerId ?? 'c1', rejected: server.rejected ?? [], attached: server.attached ?? [] };
    return json(result);
  });
  const reload = vi.fn();
  const sync = createServerSync({ storage: () => storage, fetch, reload, stores });
  const posts = () => calls.filter((c) => c.method === 'POST');
  const pending = () => JSON.parse(storage.getItem(PENDING_KEY) || 'null');
  return {
    storage,
    stores,
    calls,
    posts,
    pending,
    sync,
    reload,
    fail,
    server: () => server,
    holdPosts() {
      let release!: () => void;
      hold = new Promise<void>((r) => (release = r));
      return () => {
        hold = null;
        release();
      };
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('server sync', () => {
  it('a change the server has not acknowledged is not overwritten on load', async () => {
    // The customer emptied the cart and deleted a design; the request failed, so the server still has both.
    const d = device(
      { 's2g-cart': [], 's2g-designs': [], [CUSTOMER_KEY]: 'c1', [PENDING_KEY]: { cart: 1, designs: { d1: { op: 'delete', n: 1 } } } },
      { known: true, customerId: 'c1', cart: [line('a')], designs: [design('d1')] },
    );
    d.fail.post = true;
    await d.sync.start();
    expect(d.stores.cart.get()).toEqual([]);
    expect(d.stores.designs.get()).toEqual([]);
    expect(d.pending()).toEqual({ cart: 1, designs: { d1: { op: 'delete', n: 1 } } });
  });

  it('a write while a request is in the air is sent again', async () => {
    const d = device({ [CUSTOMER_KEY]: 'c1' }, { known: true, customerId: 'c1' });
    await d.sync.start();
    d.stores.cart.set([line('a')]);
    const release = d.holdPosts();
    await vi.advanceTimersByTimeAsync(800); // the first request leaves with one line and waits
    expect(d.posts()).toHaveLength(1);
    d.stores.cart.set([line('a'), line('b')]);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(d.pending()?.cart).toBe(2); // acknowledged counter 1, the list holds 2: kept
    await vi.advanceTimersByTimeAsync(800);
    expect(d.posts()).toHaveLength(2);
    expect(d.posts()[1].body?.cart?.map((l) => l.id)).toEqual(['a', 'b']);
    expect(d.pending()).toBeNull();
  });

  it('another customer on the server: every non-empty collection goes up, an empty cart does not overwrite the server', async () => {
    const d = device(
      { 's2g-cart': [], 's2g-checkout': { name: 'דנה' }, 's2g-designs': [design('d1')], 's2g-orders': [{ id: 'O1', token: 't1', createdAt: '', total: 1, items: [] }], [CUSTOMER_KEY]: 'c1' },
      { known: true, customerId: 'c2', cart: [line('x')], attached: ['O1'] },
    );
    await d.sync.start();
    expect(d.posts()).toHaveLength(1);
    const body = d.posts()[0].body!;
    expect(body.cart).toBeUndefined();
    expect(body.draft).toEqual({ name: 'דנה' });
    expect(body.designs?.put?.map((x) => x.id)).toEqual(['d1']);
    expect(body.orders).toEqual([{ id: 'O1', token: 't1' }]);
    expect(d.stores.cart.get().map((l) => l.id)).toEqual(['x']); // the empty device got the server's cart
    expect(d.stores.orders.get()).toEqual([]); // attached: it lives on the server now
    expect(d.storage.getItem(CUSTOMER_KEY)).toBe('c2');
    expect(d.pending()).toBeNull();
  });

  it('a visitor with something local uploads it once on load', async () => {
    const d = device({ 's2g-cart': [line('a')] }, { known: false });
    await d.sync.start();
    expect(d.posts()).toHaveLength(1);
    expect(d.posts()[0].body?.cart?.map((l) => l.id)).toEqual(['a']);
    expect(d.storage.getItem(CUSTOMER_KEY)).toBe('c1');
    expect(d.pending()).toBeNull();
  });

  it('a rejected design does not hold the cart back and stays on the device', async () => {
    const d = device({ [CUSTOMER_KEY]: 'c1' }, { known: true, customerId: 'c1', rejected: ['big'] });
    // written before the load starts: both wait for it
    d.stores.cart.set([line('a')]);
    d.stores.designs.set([design('big')]);
    await d.sync.start();
    expect(d.posts()).toHaveLength(1);
    expect(d.posts()[0].body?.cart?.map((l) => l.id)).toEqual(['a']);
    expect(d.posts()[0].body?.designs?.put?.map((x) => x.id)).toEqual(['big']);
    expect(d.pending()).toBeNull();
    expect(d.stores.designs.get().map((x) => x.id)).toEqual(['big']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(d.posts()).toHaveLength(1); // not sent again and again
  });

  it('typing before the server fills the checkout keeps the saved fields', async () => {
    // Storage was cleared, the cookie stayed: the server holds the details.
    const d = device({}, { known: true, customerId: 'c1', draft: { name: 'דנה', phone: '0501234567' } });
    const loading = d.sync.start();
    d.stores.draft.set((x) => ({ ...x, city: 'חיפה' })); // typed while the load is in the air
    await loading;
    expect(d.stores.draft.get()).toEqual({ city: 'חיפה', name: 'דנה', phone: '0501234567' });
    expect(d.posts()).toEqual([]); // the typed field is still in its debounce
    await vi.advanceTimersByTimeAsync(1800);
    expect(d.posts().at(-1)?.body?.draft).toEqual({ city: 'חיפה', name: 'דנה', phone: '0501234567' });
  });

  it('"זה לא אני" wipes the device and sends nothing of it', async () => {
    const d = device({ 's2g-cart': [line('a')], 's2g-designs': [design('d1')], 's2g-checkout': { name: 'דנה' }, 's2g-cards-top': '[]', 's2g-active-design': 'd1', [CUSTOMER_KEY]: 'c1', 'other-key': '1' }, { known: true, customerId: 'c1' });
    await d.sync.start();
    d.stores.cart.set([line('a'), line('b')]); // a write whose debounce is still running
    await d.sync.forget();
    expect(d.reload).toHaveBeenCalledOnce();
    expect([...d.storage.map.keys()]).toEqual(['other-key']);
    const before = d.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(d.calls.slice(before)).toEqual([]);
    expect(d.calls.at(-1)?.method).toBe('DELETE');
  });

  it('"זה לא אני" refused by the server wipes nothing', async () => {
    const d = device({ 's2g-cart': [line('a')], [CUSTOMER_KEY]: 'c1' }, { known: true, customerId: 'c1' });
    await d.sync.start();
    d.fail.del = true;
    await expect(d.sync.forget()).rejects.toThrow();
    expect(d.reload).not.toHaveBeenCalled();
    expect(d.storage.getItem('s2g-cart')).not.toBeNull();
    expect(d.storage.getItem(CUSTOMER_KEY)).toBe('c1');
  });

  it('opening the checkout without typing writes nothing and sends nothing', async () => {
    const d = device({}, { known: false });
    await d.sync.start();
    // the checkout reads its draft to fill the form; reading is not a write
    expect(d.stores.draft.get()).toEqual({});
    await vi.advanceTimersByTimeAsync(10_000);
    expect(d.posts()).toEqual([]);
    expect(d.pending()).toBeNull();
    expect(d.storage.getItem('s2g-checkout')).toBeNull();
  });
});
