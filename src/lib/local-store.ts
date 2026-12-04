'use client';

import { useSyncExternalStore } from 'react';

/**
 * Tiny localStorage-backed store with cross-tab sync. Used for the cart, the
 * "my designs" library and drafts. Every access is wrapped in try/catch so
 * private windows / blocked storage degrade to in-memory state.
 */
export function createLocalStore<T>(key: string, initial: T) {
  let state: T = initial;
  let loaded = false;
  const listeners = new Set<() => void>();

  const load = () => {
    if (loaded || typeof window === 'undefined') return;
    loaded = true;
    try {
      const raw = window.localStorage.getItem(key);
      if (raw) state = JSON.parse(raw);
    } catch {
      /* ignore */
    }
    window.addEventListener('storage', (e) => {
      if (e.key !== key) return;
      try {
        state = e.newValue ? JSON.parse(e.newValue) : initial;
      } catch {
        state = initial;
      }
      listeners.forEach((l) => l());
    });
  };

  const get = () => {
    load();
    return state;
  };

  // Called by `set` only: a change this tab made (the server sync records it). Never by `apply` or another tab's write.
  let writeHook: ((prev: T, next: T) => void) | null = null;

  const put = (next: T) => {
    state = next;
    try {
      window.localStorage.setItem(key, JSON.stringify(state));
    } catch {
      /* quota / private mode – keep in memory */
    }
    listeners.forEach((l) => l());
  };

  const set = (next: T | ((prev: T) => T)) => {
    load();
    const prev = state;
    put(typeof next === 'function' ? (next as (p: T) => T)(state) : next);
    writeHook?.(prev, state);
  };

  /** Writes state that came from elsewhere (the server): like `set`, without the write hook. */
  const apply = (next: T) => {
    load();
    put(next);
  };

  const onWrite = (fn: (prev: T, next: T) => void) => {
    writeHook = fn;
  };

  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  };

  const use = (): T => useSyncExternalStore(subscribe, get, () => initial);

  return { get, set, apply, onWrite, subscribe, use };
}

export type LocalStore<T> = ReturnType<typeof createLocalStore<T>>;
