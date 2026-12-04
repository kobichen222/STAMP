import 'server-only';
import { databaseUrl, neonStore } from './neon';
import type { OrderStore } from './types';

let store: OrderStore | null = null;

/** The one data store: PostgreSQL (Neon in production, a local server in development). */
export function getStore(): OrderStore {
  if (store) return store;
  if (!databaseUrl()) throw new Error('DATABASE_URL is not configured – the site needs a PostgreSQL database');
  store = neonStore();
  return store;
}

export type { OrderStore } from './types';
