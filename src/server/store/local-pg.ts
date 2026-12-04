import { Pool } from 'pg';
import type { NeonQueryFunction } from '@neondatabase/serverless';

/**
 * A plain Postgres on this machine (DATABASE_URL pointing at localhost) cannot be reached by the Neon
 * driver, which talks HTTP to Neon's proxy. This gives the same calling shape the store uses –
 * sql`...`, sql.query(text, params) and sql.transaction([...]) – over node-postgres, so every caller
 * of db() runs unchanged against a local database.
 */
type Query = { text: string; values: unknown[] };
type Rows = Record<string, unknown>[];

const pools = ((globalThis as { __s2gLocalPools?: Map<string, Pool> }).__s2gLocalPools ??= new Map());

export function isLocalDatabase(url: string): boolean {
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Closes the pool of one local database and forgets it (the tests do this before dropping their database). */
export async function closeLocalPool(url: string): Promise<void> {
  const pool = pools.get(url);
  pools.delete(url);
  await pool?.end();
}

export function localSql(url: string): NeonQueryFunction<false, false> {
  let pool = pools.get(url);
  if (!pool) pools.set(url, (pool = new Pool({ connectionString: url })));
  const p = pool;
  const lazy = (q: Query) => ({ ...q, then: (ok?: (r: Rows) => unknown, fail?: (e: unknown) => unknown) => p.query(q.text, q.values).then((r: { rows: unknown[] }) => r.rows as Rows).then(ok, fail) });
  const sql = (strings: TemplateStringsArray, ...values: unknown[]) =>
    lazy({ text: strings.reduce((text, part, i) => `${text}$${i}${part}`), values });
  sql.query = (text: string, values: unknown[] = []) => lazy({ text, values });
  sql.transaction = async (queries: Query[]) => {
    const client = await p.connect();
    try {
      await client.query('begin');
      const results: Rows[] = [];
      for (const q of queries) results.push((await client.query(q.text, q.values)).rows);
      await client.query('commit');
      return results;
    } catch (e) {
      await client.query('rollback').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  };
  return sql as unknown as NeonQueryFunction<false, false>;
}
