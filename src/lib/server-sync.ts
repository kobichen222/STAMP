'use client';

import { useSyncExternalStore } from 'react';
import { cartStore, type CartItem } from './cart-store';
import { checkoutStore } from './checkout-store';
import { designsStore, ordersStore, type LocalOrder, type SavedDesign } from './designs-store';
import type { LocalStore } from './local-store';
import { ME_LIMITS, type CheckoutDraft, type MeOrder, type MeState, type MeWrite, type MeWriteResult } from './me-types';

/**
 * The browser side of /api/me/ (docs: the phase-2 plan, "הסנכרון"). The device keeps a working copy in localStorage;
 * every write of this tab bumps a counter in the pending list at the moment of the write, and a flush sends the current
 * local state of what is pending. An entry leaves the list only when the server acknowledged the counter it was sent
 * with, so a change is not lost when the tab closes, a request fails, or a write lands while a request is in the air.
 * One request at a time, across tabs, inside the Web Lock 's2g-sync'.
 */

export const PENDING_KEY = 's2g-sync-pending';
export const CUSTOMER_KEY = 's2g-sync-customer';
const LOCK = 's2g-sync';
const API = '/api/me/';
const READY_MS = 4000;
// The draft waits longest, so a half-typed e-mail is not saved.
const DELAY = { cart: 800, draft: 1800, design: 3000, orders: 800 } as const;
/** What "זה לא אני" wipes, besides every s2g-cards-* key; the sync's own two keys go last. */
const WIPE_KEYS = ['s2g-cart', 's2g-designs', 's2g-checkout', 's2g-orders', 's2g-active-design', 's2g-cart-lead'];
const CARDS_PREFIX = 's2g-cards-';
// A flush repeats while the answer leaves something to send (a write from another tab, designs past the body cap).
const MAX_ROUNDS = 8;

export interface Pending {
  cart?: number;
  draft?: number;
  designs: Record<string, { op: 'put' | 'delete'; n: number }>;
  orders?: number;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

export interface SyncDeps {
  /** A getter: reading window.localStorage itself throws when storage is blocked. */
  storage: () => StorageLike;
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** navigator.locks; missing = the sync runs without a lock (one request at a time inside this tab only). */
  locks?: { request: (name: string, cb: () => Promise<unknown>) => Promise<unknown> };
  reload: () => void;
  stores: { cart: LocalStore<CartItem[]>; draft: LocalStore<CheckoutDraft>; designs: LocalStore<SavedDesign[]>; orders: LocalStore<LocalOrder[]> };
}

/** What one POST already carried to the customer it answered with: not uploaded again for that customer. */
interface Carried {
  cart: boolean;
  draft: boolean;
  orders: boolean;
  designs: Set<string>;
}

const hasDraft = (d: CheckoutDraft) => Object.values(d).some((v) => v !== undefined && v !== '' && v !== false);
const inc = (n?: number) => (n ?? 0) + 1;

export function createServerSync(deps: SyncDeps) {
  const { stores } = deps;

  const storage = (): StorageLike | null => {
    try {
      return deps.storage();
    } catch {
      return null;
    }
  };
  const readRaw = (key: string) => {
    try {
      return storage()?.getItem(key) ?? null;
    } catch {
      return null;
    }
  };
  const writeRaw = (key: string, v: string) => {
    try {
      storage()?.setItem(key, v);
    } catch {
      /* quota / private mode */
    }
  };
  const remove = (key: string) => {
    try {
      storage()?.removeItem(key);
    } catch {
      /* ignore */
    }
  };

  const readPending = (): Pending => {
    try {
      const p = JSON.parse(readRaw(PENDING_KEY) || 'null') as Pending | null;
      return { ...p, designs: { ...p?.designs } };
    } catch {
      return { designs: {} };
    }
  };
  const writePending = (p: Pending) => {
    if (p.cart == null && p.draft == null && p.orders == null && !Object.keys(p.designs).length) remove(PENDING_KEY);
    else writeRaw(PENDING_KEY, JSON.stringify(p));
  };
  const bump = (change: (p: Pending) => void) => {
    const p = readPending();
    change(p);
    writePending(p);
  };

  /** Removes what was sent, only where the counter is still the one sent; `drop` = design ids that leave regardless. */
  const settle = (sent: Pending, drop: string[] = []) => {
    const p = readPending();
    if (sent.cart != null && p.cart === sent.cart) delete p.cart;
    if (sent.draft != null && p.draft === sent.draft) delete p.draft;
    if (sent.orders != null && p.orders === sent.orders) delete p.orders;
    for (const [id, e] of Object.entries(sent.designs)) if (p.designs[id]?.n === e.n) delete p.designs[id];
    for (const id of drop) delete p.designs[id];
    writePending(p);
  };

  let started = false;
  let forgotten = false;
  // "The checkout was opened with a valid e-mail and a cart": sent once with the next request, not kept across loads.
  let checkout = false;
  // Writes still being typed in this tab: their debounce runs, a flush leaves them for when it ends.
  const hot = new Map<string, ReturnType<typeof setTimeout>>();

  // The orders the server lists for this customer, for "my orders" (null until the load answered).
  let meOrders: MeOrder[] | null = null;
  const orderListeners = new Set<() => void>();
  const setMeOrders = (o: MeOrder[]) => {
    meOrders = o;
    orderListeners.forEach((l) => l());
  };

  let chain: Promise<unknown> = Promise.resolve();
  function withLock<R>(fn: () => Promise<R>): Promise<R> {
    if (deps.locks) return deps.locks.request(LOCK, fn) as Promise<R>;
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  }

  const requestFlush = () => {
    if (!started || forgotten) return;
    withLock(flushLocked).catch(() => undefined);
  };

  const schedule = (key: string, ms: number) => {
    if (!started || forgotten) return; // before the load starts: the load sends it
    clearTimeout(hot.get(key));
    hot.set(
      key,
      setTimeout(() => {
        hot.delete(key);
        requestFlush();
      }, ms),
    );
  };

  stores.cart.onWrite((prev, next) => {
    if (prev === next) return;
    bump((p) => {
      p.cart = inc(p.cart);
    });
    schedule('cart', DELAY.cart);
  });
  stores.draft.onWrite((prev, next) => {
    if (prev === next) return;
    bump((p) => {
      p.draft = inc(p.draft);
    });
    schedule('draft', DELAY.draft);
  });
  stores.designs.onWrite((prev, next) => {
    const before = new Map(prev.map((d) => [d.id, d]));
    const now = new Set(next.map((d) => d.id));
    const changed: [string, 'put' | 'delete'][] = [];
    for (const d of next) if (before.get(d.id) !== d) changed.push([d.id, 'put']);
    for (const d of prev) if (!now.has(d.id)) changed.push([d.id, 'delete']);
    if (!changed.length) return;
    bump((p) => {
      for (const [id, op] of changed) p.designs[id] = { op, n: inc(p.designs[id]?.n) };
    });
    for (const [id] of changed) schedule(`d:${id}`, DELAY.design);
  });
  stores.orders.onWrite((_prev, next) => {
    if (!next.length) return;
    bump((p) => {
      p.orders = inc(p.orders);
    });
    schedule('orders', DELAY.orders);
  });

  /**
   * The answer's customer against the one this device last synced with. Another one, or none stored (the cookie expired
   * or was deleted, the session was removed, or this is the first time): every NON-EMPTY local collection becomes
   * pending. An empty one never does, so an empty device does not overwrite the server.
   */
  function identify(id: string | null, carried?: Carried) {
    if (id && id === readRaw(CUSTOMER_KEY)) return;
    if (id) writeRaw(CUSTOMER_KEY, id);
    else remove(CUSTOMER_KEY);
    const cart = stores.cart.get();
    const draft = stores.draft.get();
    const designs = stores.designs.get();
    const orders = stores.orders.get();
    bump((p) => {
      if (cart.length && !carried?.cart) p.cart = inc(p.cart);
      if (hasDraft(draft) && !carried?.draft) p.draft = inc(p.draft);
      if (orders.length && !carried?.orders) p.orders = inc(p.orders);
      for (const d of designs) if (!carried?.designs.has(d.id)) p.designs[d.id] = { op: 'put', n: inc(p.designs[d.id]?.n) };
    });
  }

  /** One POST with what is pending and not still being typed. */
  async function post(): Promise<'none' | 'ok' | 'fail'> {
    if (forgotten) return 'none';
    const p = readPending();
    const body: MeWrite = {};
    const sent: Pending = { designs: {} };
    const local: Pending = { designs: {} }; // settled here, without a request
    const tooBig: string[] = [];

    if (p.cart != null && !hot.has('cart')) {
      body.cart = stores.cart.get().slice(0, ME_LIMITS.cartLines);
      sent.cart = p.cart;
    }
    if (p.draft != null && !hot.has('draft')) {
      body.draft = stores.draft.get();
      sent.draft = p.draft;
    }
    if (p.orders != null && !hot.has('orders')) {
      const list = stores.orders.get();
      if (list.length) {
        body.orders = list.map((o) => ({ id: o.id, token: o.token }));
        sent.orders = p.orders;
      } else local.orders = p.orders;
    }

    // A design present locally is put, an absent one deleted. Designs past the body cap wait for the next request.
    const present = new Map(stores.designs.get().map((d) => [d.id, d]));
    const put: SavedDesign[] = [];
    const del: string[] = [];
    let budget = ME_LIMITS.bodyChars - JSON.stringify(body).length - 1000;
    for (const [id, e] of Object.entries(p.designs)) {
      if (hot.has(`d:${id}`)) continue;
      const d = present.get(id);
      if (!d) {
        del.push(id);
        sent.designs[id] = e;
        continue;
      }
      const size = JSON.stringify(d).length;
      if (size > ME_LIMITS.designChars) {
        tooBig.push(id); // the server would refuse it: it stays on this device only
        continue;
      }
      if (size > budget) continue;
      budget -= size;
      put.push(d);
      sent.designs[id] = e;
    }
    if (put.length || del.length) body.designs = { ...(put.length ? { put } : {}), ...(del.length ? { delete: del } : {}) };
    const sentCheckout = checkout;
    if (sentCheckout) body.checkout = true;

    if (local.orders != null || tooBig.length) settle(local, tooBig);
    if (!Object.keys(body).length) return 'none';

    const res = await deps.fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as MeWriteResult | null;
    if (!res?.ok || !data?.ok) return 'fail';

    if (sentCheckout) checkout = false;
    const rejected = Array.isArray(data.rejected) ? data.rejected : [];
    settle(sent, rejected);
    if (data.attached?.length) {
      const ids = new Set(data.attached);
      stores.orders.apply(stores.orders.get().filter((o) => !ids.has(o.id)));
    }
    identify(data.customerId, { cart: sent.cart != null, draft: sent.draft != null, orders: sent.orders != null, designs: new Set([...put.map((d) => d.id), ...rejected, ...tooBig]) });
    return 'ok';
  }

  /** Sends until nothing is left to send (or a request fails). Call inside the lock. */
  async function flushLocked() {
    for (let i = 0; i < MAX_ROUNDS; i++) if ((await post()) !== 'ok') return;
  }

  /** The server fills only what is missing on the device; a local design is never removed here. */
  function fillMissing(me: Extract<MeState, { known: true }>) {
    const p = readPending();
    if (p.cart == null && !stores.cart.get().length && me.cart?.length) stores.cart.apply(me.cart);
    if (me.draft) {
      const local = stores.draft.get();
      // A field the customer touched on this device is present (maybe ''); only absent ones are filled.
      const add = Object.fromEntries(Object.entries(me.draft).filter(([k, v]) => v != null && local[k as keyof CheckoutDraft] === undefined));
      if (Object.keys(add).length) stores.draft.apply({ ...local, ...add });
    }
    const have = new Set(stores.designs.get().map((d) => d.id));
    const extra = (me.designs ?? []).filter((d) => !have.has(d.id) && !p.designs[d.id]);
    if (extra.length) stores.designs.apply([...stores.designs.get(), ...extra]);
  }

  // GET first, then send: the server only fills what is missing and never touches what is pending, so nothing local is
  // lost, and a draft field typed before the load (storage cleared, cookie kept) is merged with the saved fields before
  // it is sent, instead of replacing them.
  async function load() {
    if (forgotten) return;
    const res = await deps.fetch(API, { cache: 'no-store' }).catch(() => null);
    const me = (await res?.json().catch(() => null)) as MeState | null;
    if (forgotten) return;
    if (!res?.ok || !me) return flushLocked();
    if (me.known) {
      identify(me.customerId);
      fillMissing(me);
      setMeOrders(Array.isArray(me.orders) ? me.orders : []);
    } else {
      identify(null);
      setMeOrders([]);
    }
    await flushLocked();
  }

  let resolveReady: () => void = () => undefined;
  const ready = new Promise<void>((r) => {
    resolveReady = r;
  });
  setTimeout(() => resolveReady(), READY_MS);

  let loading: Promise<void> | null = null;
  /** Starts the sync once: the load (flush, then GET) inside the lock. */
  function start() {
    if (loading) return loading;
    started = true;
    loading = withLock(load)
      .catch(() => undefined)
      .then(() => resolveReady());
    return loading;
  }

  /** "זה לא אני": the server forgets this device, then the device forgets the customer. Throws when the server refused. */
  function forget() {
    return withLock(async () => {
      const res = await deps.fetch(API, { method: 'DELETE' }).catch(() => null);
      if (!res?.ok) throw new Error('forget failed');
      forgotten = true;
      hot.forEach((t) => clearTimeout(t));
      hot.clear();
      const keys = [...WIPE_KEYS];
      const s = storage();
      try {
        if (s) for (let i = 0; i < s.length; i++) {
          const k = s.key(i);
          if (k?.startsWith(CARDS_PREFIX)) keys.push(k);
        }
      } catch {
        /* ignore */
      }
      keys.push(PENDING_KEY, CUSTOMER_KEY);
      for (const k of keys) remove(k);
      deps.reload();
    });
  }

  /** The checkout opened with a valid e-mail and a non-empty cart: the server saves the cart reminder row. */
  function checkoutOpened() {
    if (forgotten) return;
    checkout = true;
    requestFlush();
  }

  return {
    ready,
    start,
    withLock,
    forget,
    checkoutOpened,
    /** Sends what is pending now (inside the lock). */
    flush: () => withLock(flushLocked),
    orders: {
      get: () => meOrders,
      subscribe: (l: () => void) => {
        orderListeners.add(l);
        return () => {
          orderListeners.delete(l);
        };
      },
    },
  };
}

// The one instance of the browser. Created when the module loads, so writes made before <ServerSync/> starts are
// already counted (the load sends them).
const sync =
  typeof window === 'undefined'
    ? null
    : createServerSync({
        storage: () => window.localStorage,
        fetch: (input, init) => window.fetch(input, init),
        locks: typeof navigator !== 'undefined' && navigator.locks ? { request: (name, cb) => navigator.locks.request(name, cb) } : undefined,
        reload: () => window.location.reload(),
        stores: { cart: cartStore, draft: checkoutStore, designs: designsStore, orders: ordersStore },
      });

/** Resolves when the load ended (or failed), after 4 s at most. */
export const syncReady: Promise<void> = sync ? sync.ready : Promise.resolve();

export const startServerSync = () => {
  sync?.start();
};

/** Runs `fn` inside the sync's lock: the order submit, so a first order and a first write never make two customers. */
export const withSyncLock = <R,>(fn: () => Promise<R>): Promise<R> => (sync ? sync.withLock(fn) : fn());

/** "זה לא אני". Throws when the server did not forget the device (nothing is wiped then); on success the page reloads. */
export const forgetDevice = (): Promise<void> => (sync ? sync.forget() : Promise.reject(new Error('no browser')));

export const markCheckoutOpened = () => sync?.checkoutOpened();

const noSubscribe = () => () => undefined;
/** The orders of the last /api/me/ answer; null until the load answered. */
export const useMeOrders = (): MeOrder[] | null => useSyncExternalStore(sync ? sync.orders.subscribe : noSubscribe, () => sync?.orders.get() ?? null, () => null);
