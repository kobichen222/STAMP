'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { addToCart } from '@/lib/cart-store';
import { syncReady } from '@/lib/server-sync';
import type { ReorderResult } from '@/server/orders/reorder';

/**
 * "Order again" for a past order: its lines, rebuilt and priced by the server, go into the cart as new lines.
 * When some lines were left out the page says so in place, with a link to the cart, instead of navigating.
 */
export function ReorderButton({ id, token, className = 'text-link' }: { id: string; token: string; className?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [left, setLeft] = useState<{ notes: string[]; added: number } | null>(null);

  const reorder = async () => {
    setBusy(true);
    setError('');
    setLeft(null);
    try {
      const r = await fetch(`/api/orders/${encodeURIComponent(id)}/reorder/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
      if (!r.ok) throw new Error(String(r.status));
      const d = (await r.json()) as ReorderResult;
      // the server's cart fills an empty device first; adding before that would be overwritten
      await syncReady;
      for (const line of d.lines) addToCart(line);
      const notes = [...d.notSold.map((n) => `${n} כבר לא נמכר ולא נוסף לסל`), ...d.failed.map((f) => `${f.name} לא נוסף לסל: ${f.msg}`)];
      if (!notes.length) return router.push(`/cart/?added=${d.lines.length}`);
      setLeft({ notes, added: d.lines.length });
    } catch {
      setError('לא הצלחנו להעביר לסל, נסו שוב');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-w-0">
      <button type="button" className={className} onClick={reorder} disabled={busy}>
        הזמן שוב
      </button>
      {error && (
        <p role="alert" className="mt-1 text-sm text-bad">
          {error}
        </p>
      )}
      {left && (
        <div role="status" className="mt-2 text-sm">
          {left.notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
          {left.added > 0 && (
            <Link href={`/cart/?added=${left.added}`} className="text-link mt-1">
              המשך לסל
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
