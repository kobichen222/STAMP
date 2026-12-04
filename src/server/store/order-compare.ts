import type { ConversionDiff } from './orders';

/**
 * Compares an old `data` document with the order assembled from the tables (docs/ORDER_MODEL.md section 5, R7).
 * Pure. Normalization:
 * - `version`, `deletedAt`, `deletedBy` and `items[].rev` exist only in the tables and are ignored;
 * - an absent key equals null, and `urgent: false` equals absent;
 * - two strings that are both timestamps compare as instants;
 * - numbers compare with a tolerance of 0.005 (money is numeric(12,2));
 * - `notificationsSent` compares as a set (old documents may repeat a key);
 * - paths listed in `skip` (the unmapped keys) are not compared;
 * - everything else is strict deep equality, the design included.
 * At most `limit` differences are returned.
 */
export function compareOrders(data: unknown, tables: unknown, skip: Iterable<string> = [], limit = 50): ConversionDiff[] {
  const out: ConversionDiff[] = [];
  const skipped = new Set(skip);
  const a = normalize(data);
  const b = normalize(tables, true);
  walk(a, b, '', out, skipped, limit);
  return out;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

function normalize(o: unknown, tableSide = false): unknown {
  if (!isObj(o)) return o;
  const copy: Record<string, unknown> = { ...o };
  if (tableSide) {
    delete copy.version;
    delete copy.deletedAt;
    delete copy.deletedBy;
    if (Array.isArray(copy.items)) copy.items = copy.items.map((it) => (isObj(it) ? (({ rev: _rev, ...rest }) => rest)(it) : it));
  }
  if (copy.urgent === false) delete copy.urgent;
  if (Array.isArray(copy.notificationsSent)) copy.notificationsSent = [...new Set(copy.notificationsSent.map(String))].sort();
  return copy;
}

function same(a: unknown, b: unknown): boolean {
  if (a == null && b == null) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 0.005 + 1e-9;
  if (typeof a === 'string' && typeof b === 'string') {
    if (a === b) return true;
    if (TIMESTAMP.test(a) && TIMESTAMP.test(b)) {
      const x = Date.parse(a);
      const y = Date.parse(b);
      return !Number.isNaN(x) && x === y;
    }
    return false;
  }
  return a === b;
}

function walk(a: unknown, b: unknown, path: string, out: ConversionDiff[], skip: Set<string>, limit: number) {
  if (out.length >= limit || skip.has(path)) return;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      out.push({ path: path || '.', data: a, tables: b });
      return;
    }
    a.forEach((x, i) => walk(x, b[i], `${path}[${i}]`, out, skip, limit));
    return;
  }
  if (isObj(a) && isObj(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[k], b[k], path ? `${path}.${k}` : k, out, skip, limit);
    return;
  }
  if (!same(a, b)) out.push({ path: path || '.', data: a ?? null, tables: b ?? null });
}
