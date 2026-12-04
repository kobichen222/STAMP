'use client';

import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { adaptToModel } from '@/designer/compose';
import { Editor, type DesignerProduct } from '@/designer/editor/Editor';
import type { InkColor } from '@/designer/types';
import { getActiveDraft } from '@/lib/active-draft';
import { designsStore, orderEditDesign } from '@/lib/designs-store';
import { syncReady } from '@/lib/server-sync';

function supported() {
  try {
    return (
      typeof window !== 'undefined' &&
      'PointerEvent' in window &&
      typeof TextDecoder !== 'undefined' &&
      typeof ResizeObserver !== 'undefined' &&
      !!document.createElementNS('http://www.w3.org/2000/svg', 'svg').createSVGPoint
    );
  } catch {
    return false;
  }
}

export function DesignerClient({ product: requested, products, generic = false }: { product: DesignerProduct; products: DesignerProduct[]; generic?: boolean }) {
  const params = useSearchParams();
  const [ok, setOk] = useState<boolean | null>(null);
  const designParam = params.get('design');
  // No explicit instruction (a design, template, upload or "new")? Continue the draft in progress.
  // Plain /designer/ always opens on the default stamp (PRINT 20); the last design is offered on the start screen.
  const explicit = generic || !!designParam || !!params.get('template') || params.get('upload') === '1' || params.get('new') === '1';
  const [draft] = useState(() => {
    if (explicit) return undefined;
    const id = getActiveDraft();
    return id ? designsStore.get().find((d) => d.id === id && d.design.elements.length > 0) : undefined;
  });
  const [designId] = useState(() => designParam || draft?.id || `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
  const orderEditId = params.get('orderEdit');
  // A design asked for by id that this device does not hold yet may come from the server: wait for the sync's load.
  const [synced, setSynced] = useState(() => !designParam || !!orderEditId || designsStore.get().some((d) => d.id === designParam));
  useEffect(() => {
    if (synced) return;
    let alive = true;
    syncReady.then(() => alive && setSynced(true));
    return () => {
      alive = false;
    };
  }, [synced]);
  const saved = useMemo(() => {
    if (!designParam) return draft;
    // An order's design comes from the admin's order editor through this tab's session, never from "my designs".
    if (orderEditId) return orderEditDesign(designParam);
    return synced ? designsStore.get().find((d) => d.id === designParam) : undefined;
  }, [designParam, draft, orderEditId, synced]);
  // Plain /designer/ continues the draft on its own product; a chosen product/size gets the draft carried over.
  const product = (generic && draft && products.find((p) => p.slug === draft.productSlug)) || requested;
  // A saved design for another stamp (product switch) is carried over, not dropped.
  const initial = useMemo(() => {
    if (!saved) return { design: null, moved: false };
    const d = saved.design;
    const m = product.model;
    if (d.width === m.width && d.height === m.height && d.shape === m.shape) return { design: d, moved: false };
    return { design: adaptToModel(d, m), moved: true };
  }, [saved, product.model]);
  useEffect(() => setOk(supported()), []);

  if (ok === null || !synced) return <div className="fixed inset-0 grid place-items-center bg-[#F5F7FA] text-sm text-muted">טוען את העורך…</div>;
  if (!ok) {
    return (
      <div className="grid min-h-dvh place-items-center p-6 text-center">
        <div>
          <h1 className="text-2xl font-bold">הדפדפן אינו נתמך לעורך המתקדם</h1>
          <p className="mt-2 text-muted">מומלץ להשתמש ב־Chrome, Edge, Safari או Firefox מעודכנים.</p>
        </div>
      </div>
    );
  }
  const ink = params.get('ink') as InkColor | null;
  return (
    <Editor
      key={product.slug + designId}
      product={product}
      products={products}
      initialDesign={initial.design}
      notice={initial.moved ? `העיצוב הועבר ל${product.title} – בדקו את הסידור` : undefined}
      resumed={!!draft && !designParam}
      designId={designId}
      templateId={params.get('template')}
      initialInk={ink ?? undefined}
      initialQty={Math.max(1, Number(params.get('qty')) || 1)}
      bodyColor={params.get('body') ?? undefined}
      startWithUpload={params.get('upload') === '1'}
      chooseProduct={generic && !saved && !params.get('template') && params.get('upload') !== '1'}
      autoOrder={params.get('order') === '1' && !!initial.design}
      orderEdit={params.get('orderEdit') && params.get('item') ? { orderId: params.get('orderEdit')!, itemId: params.get('item')!, rev: Number(params.get('rev')) || 0 } : undefined}
    />
  );
}
