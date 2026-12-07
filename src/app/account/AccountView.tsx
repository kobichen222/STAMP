'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { ReorderButton } from '@/components/ReorderButton';
import { StampThumb } from '@/components/StampThumb';
import { addToCart } from '@/lib/cart-store';
import { deleteDesign, designsStore, duplicateDesign, ordersStore } from '@/lib/designs-store';
import { formatDate, formatPrice } from '@/lib/format';
import { useMeOrders } from '@/lib/server-sync';
import { statusLabel, type OrderStatus } from '@/server/orders/types';

/** The first line's picture, from the order's own files; hidden when there is none yet (an unpaid order: 404). */
function OrderPicture({ id, token, itemId }: { id: string; token: string; itemId?: string }) {
  const [failed, setFailed] = useState(false);
  if (!itemId || failed) return null;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={`/api/orders/${encodeURIComponent(id)}/preview/?t=${encodeURIComponent(token)}&i=${encodeURIComponent(itemId)}&format=png`} alt="" className="max-h-full max-w-full" onError={() => setFailed(true)} />;
}

function OrderStatus({ id, token }: { id: string; token: string }) {
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    fetch(`/api/orders/${id}/?t=${token}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setLabel(d?.statusLabel ?? '—'))
      .catch(() => setLabel('—'));
  }, [id, token]);
  return <span className="text-sm font-semibold text-ink">{label ?? '…'}</span>;
}

function Lookup() {
  const router = useRouter();
  const [id, setId] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState('');
  return (
    <form
      className="card shadow-soft grid gap-3 p-5 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
      onSubmit={async (e) => {
        e.preventDefault();
        setError('');
        const r = await fetch('/api/orders/lookup/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, phone }) });
        const d = await r.json();
        if (r.ok) router.push(d.url);
        else setError(d.error);
      }}
    >
      <label>
        <span className="label">מספר הזמנה</span>
        <input className="input text-right" dir="ltr" placeholder="ORD-…" value={id} onChange={(e) => setId(e.target.value)} required />
      </label>
      <label>
        <span className="label">טלפון</span>
        <input className="input text-right" dir="ltr" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} required />
      </label>
      <button className="btn-primary">מעקב</button>
      {error && <p className="text-sm text-bad sm:col-span-3">{error}</p>}
    </form>
  );
}

export function AccountView() {
  const designs = designsStore.use();
  const localOrders = ordersStore.use();
  const serverOrders = useMeOrders();
  // The server's orders, then those this device still remembers that the server did not attach (newest first).
  const orders = useMemo(() => {
    const server = serverOrders ?? [];
    const ids = new Set(server.map((o) => o.id));
    return [
      ...server.map((o) => ({ id: o.id, token: o.token, createdAt: o.createdAt, total: o.total, names: o.items.map((i) => i.name), status: o.status, shippingMethod: o.shippingMethod, itemId: o.items[0]?.id, svg: undefined })),
      ...localOrders.filter((o) => !ids.has(o.id)).map((o) => ({ id: o.id, token: o.token, createdAt: o.createdAt, total: o.total, names: o.items.map((i) => i.name), status: undefined, shippingMethod: null, itemId: undefined, svg: o.items[0]?.previewSvg ?? '' })),
    ].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  }, [serverOrders, localOrders]);
  const router = useRouter();
  const [tab, setTab] = useState<'designs' | 'orders'>('designs');
  useEffect(() => {
    if (window.location.hash === '#orders') setTab('orders');
  }, []);

  return (
    <div className="container-x pt-24 pb-20">
      <h1 className="page-title">האזור שלי</h1>
      <p className="mt-2 text-sm text-muted">העיצובים וההזמנות נשמרים במכשיר הזה ובשרת של האתר.</p>
      <div className="mt-6 flex gap-2" role="tablist">
        {(
          [
            ['designs', `העיצובים שלי (${designs.length})`],
            ['orders', `ההזמנות שלי (${orders.length})`],
          ] as const
        ).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`chip ${tab === k ? 'chip-on' : ''}`}>
            {l}
          </button>
        ))}
      </div>

      {tab === 'designs' ? (
        <section id="designs" className="mt-6">
          {!designs.length ? (
            <div className="card shadow-soft grid place-items-center p-12 text-center">
              <p className="text-muted">עוד אין עיצובים שמורים.</p>
              <Link href="/designer/" className="btn-primary mt-4">
                עיצוב חותמת
              </Link>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {designs.map((d) => (
                <article key={d.id} className="card shadow-soft flex flex-col p-4">
                  <div className="grid aspect-[3/2] place-items-center rounded-xl bg-[#fdfcf8] p-4">
                    <StampThumb svg={d.previewSvg} ink={d.design.inkColor} className="max-h-full max-w-full" />
                  </div>
                  <h2 className="mt-3 truncate font-semibold">{d.name}</h2>
                  <p className="text-sm text-muted">
                    {d.productName} · {d.size}
                  </p>
                  <p className="text-xs text-muted">עודכן {formatDate(d.updatedAt)}</p>
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    {/* edit and order again are two equal choices on every card: two identical outline buttons, no filled one per card */}
                    <Link href={`/designer/${d.productSlug}/?design=${d.id}`} className="btn-outline btn-sm">
                      עריכה
                    </Link>
                    <button
                      type="button"
                      className="btn-outline btn-sm"
                      onClick={() => {
                        addToCart({
                          productSlug: d.productSlug,
                          productName: d.productName,
                          modelId: d.design.modelId,
                          size: d.size,
                          design: d.design,
                          previewSvg: d.previewSvg,
                          ink: d.design.inkColor,
                          quantity: 1,
                          unitPrice: d.price ?? null,
                          designId: d.id,
                        });
                        router.push('/cart/?added=1');
                      }}
                    >
                      הזמן שוב
                    </button>
                    <button type="button" className="text-link justify-center py-1" onClick={() => duplicateDesign(d.id)}>
                      שכפול
                    </button>
                    <button type="button" className="text-link justify-center py-1" onClick={() => confirm('למחוק את העיצוב?') && deleteDesign(d.id)}>
                      מחיקה
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      ) : (
        <section id="orders" className="mt-6 space-y-4">
          {orders.map((o) => (
            // the card leads to the order and holds no button (docs/DESIGN.md): "order again" sits under it
            <div key={o.id}>
              <Link href={`/order/${o.id}/?t=${o.token}`} className="card shadow-soft card-hover flex items-center gap-4 p-4">
                <div className="grid h-16 w-24 shrink-0 place-items-center rounded-lg bg-[#fdfcf8] p-1.5">
                  {o.svg !== undefined ? <StampThumb svg={o.svg} className="max-h-full max-w-full" /> : <OrderPicture id={o.id} token={o.token} itemId={o.itemId} />}
                </div>
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-semibold" dir="ltr">
                    {o.id}
                  </p>
                  <p className="truncate text-muted">
                    {formatDate(o.createdAt)} · {o.names.join(', ')}
                  </p>
                </div>
                {o.status ? <span className="text-sm font-semibold text-ink">{statusLabel(o.status as OrderStatus, o.shippingMethod ?? undefined) ?? '—'}</span> : <OrderStatus id={o.id} token={o.token} />}
                <span className="font-semibold">{formatPrice(o.total)}</span>
              </Link>
              <div className="mt-1 px-4">
                <ReorderButton id={o.id} token={o.token} className="text-link min-h-11" />
              </div>
            </div>
          ))}
          <h2 className="pt-4 font-semibold">הזמנה ממכשיר אחר?</h2>
          <Lookup />
        </section>
      )}
    </div>
  );
}
