/**
 * A database of its own for one test file, on the local PostgreSQL server. Vitest runs files side by side,
 * so each file that writes orders, files or settings gets a fresh empty schema (the store creates its tables
 * on first use) and drops it at the end. A schema, not a database: the local role may create schemas in its
 * own database but not create databases. Its connections reach only that schema (search_path).
 *
 * The server is TEST_DATABASE_URL, else DATABASE_URL from .env.local; it must be on localhost.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll } from 'vitest';
import { closeLocalPool, isLocalDatabase } from '@/server/store/local-pg';

// every variable databaseUrl() reads, so the file's schema is the only database the store can see
const DB_KEY = /^(DATABASE_URL|POSTGRES_URL|NEON_DATABASE_URL)$|_(DATABASE_URL|POSTGRES_URL)/;

function serverUrl(): string {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    const file = path.join(process.cwd(), '.env.local');
    if (fs.existsSync(file)) url = parseEnv(fs.readFileSync(file, 'utf8')).DATABASE_URL;
  }
  if (!url) throw new Error('No test database: set TEST_DATABASE_URL, or a localhost DATABASE_URL in .env.local');
  if (!isLocalDatabase(url)) throw new Error('The tests create and drop schemas, so they run only against a PostgreSQL on localhost');
  return url;
}

async function onServer(url: string, query: string) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(query);
  } finally {
    await client.end();
  }
}

/** Call at the top of the file or describe block whose tests use the store, before its other hooks. */
export function useTestDatabase(): void {
  const saved: Record<string, string | undefined> = {};
  let server = '';
  let schema = '';
  let url = '';

  beforeAll(async () => {
    server = serverUrl();
    schema = `s2g_test_${crypto.randomBytes(6).toString('hex')}`;
    await onServer(server, `create schema ${schema}`);
    const u = new URL(server);
    u.searchParams.set('options', `-c search_path=${schema}`);
    url = u.toString();
    for (const k of Object.keys(process.env).filter((k) => DB_KEY.test(k))) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    process.env.DATABASE_URL = url;
  });

  afterAll(async () => {
    delete process.env.DATABASE_URL;
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
    if (!schema) return;
    await closeLocalPool(url);
    await onServer(server, `drop schema if exists ${schema} cascade`);
  });
}
