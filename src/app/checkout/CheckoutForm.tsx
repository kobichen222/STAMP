'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PaymentFrame } from '@/components/PaymentFrame';
import { StampProof } from '@/components/StampProof';
import { StampThumb } from '@/components/StampThumb';
import { Icon } from '@/components/ui/Icon';
import type { InkColor } from '@/designer/types';
import { cartStore, clearCart, useCart } from '@/lib/cart-store';
import { CHECKOUT_FIELDS, checkoutFieldErrors, type CheckoutField, type CheckoutFieldErrors } from '@/lib/checkout-rules';
import { checkoutStore } from '@/lib/checkout-store';
import { lineName } from '@/lib/line-name';
import { formatPrice } from '@/lib/format';
import type { CheckoutDraft } from '@/lib/me-types';
import { addressNeed, lineInputFor, quoteCart, quoteLine, VAT_RATE, type CartQuote, type PricingRules, type ShippingMethod } from '@/lib/pricing';
import { forgetDevice, markCheckoutOpened, syncReady, withSyncLock } from '@/lib/server-sync';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
/** The fields the checkout keeps between visits (checkout-store); PO number and notes belong to one order only. */
const DRAFT_FIELDS = ['name', 'phone', 'email', 'company', 'companyId', 'street', 'city', 'zip'] as const;
type DraftField = (typeof DRAFT_FIELDS)[number];
const isDraftField = (k: string): k is DraftField => (DRAFT_FIELDS as readonly string[]).includes(k);

// Delivery options are shown in three groups, decided by the method id (an id the admin added goes under "courier").
const PICKUP_IDS = ['pickup', 'locker'];
const FAST_IDS = ['express', 'gushdan', 'rush'];
const SHIPPING_GROUPS = [
  { title: 'איסוף', ids: PICKUP_IDS },
  { title: 'שליח', ids: null },
  { title: 'משלוח מהיר', ids: FAST_IDS },
] as const;
function shippingGroups(shipping: ShippingMethod[]) {
  return SHIPPING_GROUPS.map((g) => ({
    title: g.title,
    methods: g.ids
      ? shipping.filter((s) => g.ids.includes(s.id)).sort((a, b) => g.ids.indexOf(a.id) - g.ids.indexOf(b.id))
      : shipping.filter((s) => !PICKUP_IDS.includes(s.id) && !FAST_IDS.includes(s.id)),
  })).filter((g) => g.methods.length);
}

type FormKey = Exclude<CheckoutField, 'coupon'>;

/** What the summary showed when the order was created, kept for the payment screen (the cart is cleared then). */
interface PaidFor {
  items: { key: string; name: string; size: string; quantity: number; svg: string; ink: InkColor }[];
  delivery: { label: string; address: string };
  /** The quote's amounts; null when they do not add up to the order's total, so only the total is shown. */
  amounts: { subtotal: number; discount: number; coupon?: string; shipping: number } | null;
}
const LINK_BTN = 'text-sm text-blue underline underline-offset-4 hover:text-blue-600 disabled:opacity-50';

// `rules` are the live pricing rules (without coupons): the line totals are priced with them, not with the bundle's defaults.
export function CheckoutForm({ shipping, rules, paymentLabel, manual }: { shipping: ShippingMethod[]; rules: PricingRules; paymentLabel: string; manual: boolean }) {
  const items = useCart();
  const router = useRouter();
  const [form, setForm] = useState<Record<FormKey, string>>({ name: '', phone: '', email: '', company: '', companyId: '', poNumber: '', street: '', city: '', zip: '', notes: '' });
  const [method, setMethod] = useState(shipping[0].id);
  const [b2b, setB2b] = useState(false);
  const [coupon, setCoupon] = useState('');
  const [applied, setApplied] = useState<string | undefined>();
  const [couponOpen, setCouponOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [serverQuote, setServerQuote] = useState<CartQuote | null>(null);
  const [agree, setAgree] = useState(false);
  const [agreeError, setAgreeError] = useState(false);
  const [errors, setErrors] = useState<CheckoutFieldErrors>({});
  const [tried, setTried] = useState(false);
  const [focusReq, setFocusReq] = useState(0);
  const [state, setState] = useState<'idle' | 'sending' | 'error'>('idle');
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState('');
  // a refusal that belongs to one line of the order (a stamp of the bot): said under that line, by its index
  const [lineErr, setLineErr] = useState<{ n: number; msg: string } | null>(null);
  const [pay, setPay] = useState<{ url: string; id: string; token: string; total: number; paidFor: PaidFor } | null>(null);
  // The form opened filled with saved details (this device's or the server's): "זה לא אני" is offered.
  const [filled, setFilled] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [forgetError, setForgetError] = useState('');
  const idem = useRef<string>('');
  const formRef = useRef<HTMLFormElement>(null);
  const formNow = useRef(form);
  useEffect(() => {
    formNow.current = form;
  }, [form]);
  const lock = state === 'sending';

  // The draft fills only the fields still empty, so what was typed before the server answered stays.
  // Reading the draft never writes it: opening the checkout alone sends nothing.
  useEffect(() => {
    idem.current = `chk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const fill = (d: CheckoutDraft) => {
      const add: Partial<Record<FormKey, string>> = {};
      for (const k of DRAFT_FIELDS) if (!formNow.current[k] && d[k]) add[k] = d[k];
      if (Object.keys(add).length) {
        setForm((f) => ({ ...f, ...add }));
        setFilled(true);
      }
      if (d.b2b) setB2b(true);
    };
    fill(checkoutStore.get());
    let alive = true;
    syncReady.then(() => {
      if (!alive) return;
      const d = checkoutStore.get();
      fill(d);
      // Abandoned-checkout reminder: the server saves this cart for a valid e-mail.
      if (EMAIL_RE.test((d.email ?? '').trim()) && cartStore.get().length) markCheckoutOpened();
    });
    return () => {
      alive = false;
    };
  }, []);

  const lineTotals = useMemo(() => items.map((i) => (i.unitPrice == null ? 0 : quoteLine(lineInputFor({ basePrice: i.unitPrice, quantity: i.quantity, design: i.design, ink: i.ink, body: i.bodyColor, addons: i.addons }), rules).total)), [items, rules]);
  const localQuote = quoteCart(lineTotals, { shippingId: method });
  const q = serverQuote ?? localQuote;
  // The amount on the button is the server's quote only; none yet -> no amount.
  const quoted = typeof serverQuote?.total === 'number' ? serverQuote.total : null;

  useEffect(() => {
    let alive = true;
    fetch('/api/quote/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lineTotals, shippingId: method, couponCode: applied }) })
      .then((r) => r.json())
      .then((d) => alive && setServerQuote(d))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [lineTotals, method, applied]);

  // A line's refusal points at a line by its place: once the cart changes, the place may be another line's.
  useEffect(() => setLineErr(null), [items]);

  // A slow send (production files for a bot stamp) says why it is still waiting.
  useEffect(() => {
    if (state !== 'sending') return;
    const t = window.setTimeout(() => setSlow(true), 8000);
    return () => {
      window.clearTimeout(t);
      setSlow(false);
    };
  }, [state]);

  // After a refused submit: focus the first marked field (or the confirmation checkbox) and bring it into view.
  useEffect(() => {
    if (!focusReq) return;
    const el = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.focus({ preventScroll: true });
  }, [focusReq]);

  const need = addressNeed(shipping.find((s) => s.id === method));
  const needsAddress = need !== 'none';

  // The values exactly as submit sends them, for the shared checkout rules.
  const valuesOf = (f: Record<FormKey, string>, m: string, c: string | undefined) => ({
    name: f.name,
    phone: f.phone,
    email: f.email,
    company: f.company || undefined,
    companyId: f.companyId || undefined,
    poNumber: f.poNumber || undefined,
    street: f.street,
    city: f.city,
    zip: f.zip,
    notes: f.notes || undefined,
    coupon: c,
    shipping: shipping.find((s) => s.id === m),
  });

  /** Re-checks the marked fields only: a mark updates its message, and goes away once the field is valid. */
  function recheck(v: ReturnType<typeof valuesOf>) {
    setErrors((prev) => {
      const keys = Object.keys(prev) as CheckoutField[];
      if (!keys.length) return prev;
      const all = checkoutFieldErrors(v);
      const next: CheckoutFieldErrors = {};
      for (const k of keys) if (all[k]) next[k] = all[k];
      return next;
    });
  }

  /** On leaving a field: mark it when it fails, clear it when it passes. */
  const check = (k: CheckoutField) => () => {
    const msg = checkoutFieldErrors(valuesOf(form, method, applied))[k];
    setErrors((prev) => {
      if (prev[k] === msg) return prev;
      const next = { ...prev };
      if (msg) next[k] = msg;
      else delete next[k];
      return next;
    });
  };

  const set = (k: FormKey) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const v = e.target.value;
    const next = { ...form, [k]: v };
    setForm(next);
    // The draft is written per field, only from what the customer typed.
    if (isDraftField(k)) checkoutStore.set((d) => ({ ...d, [k]: v }));
    recheck(valuesOf(next, method, applied));
  };

  /** "זה לא אני": the server forgets this device and the device forgets the customer (the page reloads). */
  async function notMe() {
    setForgetError('');
    setForgetting(true);
    try {
      await forgetDevice();
    } catch {
      setForgetting(false);
      setForgetError('לא הצלחנו לנקות את הפרטים. בדקו את החיבור ונסו שוב.');
    }
  }

  const pickMethod = (id: string) => {
    setMethod(id);
    recheck(valuesOf(form, id, applied));
  };

  const applyCoupon = (code: string | undefined) => {
    setApplied(code);
    recheck(valuesOf(form, method, code));
  };

  /** Opens hidden parts of the form that hold a marked field, then asks for focus on the first one. */
  function markAll(fields: CheckoutFieldErrors) {
    setErrors(fields);
    setTried(true);
    if (fields.company || fields.companyId || fields.poNumber) setB2b(true);
    if (fields.notes) setNotesOpen(true);
    if (fields.coupon) setCouponOpen(true);
    setFocusReq((n) => n + 1);
  }

  const fid = (k: CheckoutField) => `chk-${k}`;
  const msgId = (k: CheckoutField) => `chk-${k}-msg`;
  /** Props shared by every text field: value, checks, aria and the lock while sending. */
  const field = (k: FormKey, opts: { required?: boolean; describedBy?: string } = {}) => ({
    id: fid(k),
    value: form[k],
    onChange: set(k),
    onBlur: check(k),
    disabled: lock,
    'aria-required': opts.required || undefined,
    'aria-invalid': errors[k] ? true : undefined,
    'aria-describedby': (errors[k] ? msgId(k) : opts.describedBy) || undefined,
  });
  const cls = (k: CheckoutField, base = 'input') => (errors[k] ? `${base} border-bad!` : base);
  const msg = (k: CheckoutField) =>
    errors[k] ? (
      <span id={msgId(k)} className="mt-1 block text-xs text-bad">
        {errors[k]}
      </span>
    ) : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (state === 'sending') return;
    setError('');
    setLineErr(null);
    const all = checkoutFieldErrors(valuesOf(form, method, applied));
    const failing = Object.keys(all).length > 0;
    setAgreeError(!agree);
    if (failing || !agree) {
      setState('idle');
      markAll(all);
      return;
    }
    setErrors({});
    setState('sending');
    // Inside the sync's lock: a first order and a first write of this device never create two customers.
    const res = await withSyncLock(() =>
      fetch('/api/orders/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: idem.current,
          customer: { name: form.name, phone: form.phone, email: form.email, company: form.company || undefined, companyId: form.companyId || undefined, poNumber: form.poNumber || undefined },
          shipping: { method, address: needsAddress ? { street: form.street, city: form.city, zip: need === 'full' ? form.zip : undefined } : undefined },
          couponCode: applied,
          notes: form.notes || undefined,
          items: items.map((i) => ({ productSlug: i.productSlug, design: i.design, ink: i.ink, bodyColor: i.bodyColor, quantity: i.quantity, addons: i.addons })),
        }),
      }).catch(() => null),
    ).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (!res?.ok || !data?.id) {
      // Field problems go next to their fields; anything else stays one line under the button.
      const fields: CheckoutFieldErrors = {};
      if (data?.fields && typeof data.fields === 'object') {
        for (const k of CHECKOUT_FIELDS) if (typeof data.fields[k] === 'string') fields[k] = data.fields[k];
      }
      if (Object.keys(fields).length) {
        setState('idle');
        markAll(fields);
        return;
      }
      // A line's own problem is said under that line, which is brought into view.
      if (typeof data?.line === 'number' && data.line >= 0 && data.line < items.length && typeof data.error === 'string') {
        setLineErr({ n: data.line, msg: data.error });
        setState('idle');
        requestAnimationFrame(() => document.getElementById(`chk-line-${data.line}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
        return;
      }
      setError(data?.error || 'לא הצלחנו לשלוח את ההזמנה. בדקו את החיבור ונסו שוב.');
      setState('error');
      return;
    }
    // a copy of the summary for the payment screen, taken before the cart is cleared
    const chosen = shipping.find((s) => s.id === method);
    const paidFor: PaidFor = {
      items: items.map((i) => ({ key: i.id, name: lineName(i), size: i.size, quantity: i.quantity, svg: i.previewSvg, ink: i.ink })),
      delivery: { label: chosen?.label ?? '', address: needsAddress ? [form.street.trim(), form.city.trim()].filter(Boolean).join(', ') : '' },
      amounts: Math.abs(q.total - data.total) < 0.005 ? { subtotal: q.subtotal, discount: q.discount, coupon: q.coupon?.code, shipping: q.shipping } : null,
    };
    clearCart();
    if (data.paymentUrl) {
      // Card payment inside the checkout.
      setPay({ url: data.paymentUrl, id: data.id, token: data.token, total: data.total, paidFor });
      setState('idle');
      window.scrollTo({ top: 0 });
      return;
    }
    router.push(`/order/${data.id}/?t=${data.token}&new=1`);
  }

  if (pay) {
    const { items: paidItems, delivery, amounts } = pay.paidFor;
    return (
      <div className="container-x grid gap-8 pt-24 pb-20 lg:grid-cols-[1fr_340px]">
        <div>
          <p className="rounded-xl bg-ok/10 px-4 py-3 text-sm font-medium text-ok">✓ ההזמנה נשמרה · שלב אחרון</p>
          <h1 className="page-title mt-4">תשלום</h1>
          <PaymentFrame url={pay.url} className="mt-5" />
        </div>
        <aside className="card shadow-soft h-fit p-6 lg:sticky lg:top-24">
          <p className="text-sm text-muted">מספר הזמנה</p>
          <p className="text-xl font-extrabold tracking-wide" dir="ltr">
            {pay.id}
          </p>
          <ul className="mt-4 space-y-3 border-t border-line pt-4">
            {paidItems.map((i) => (
              <li key={i.key} className="flex items-center gap-3">
                <div className="grid h-12 w-16 shrink-0 place-items-center rounded-lg bg-[#fdfcf8] p-1">
                  <StampThumb svg={i.svg} ink={i.ink} alt="" className="max-h-full max-w-full" />
                </div>
                <div className="min-w-0 flex-1 text-sm">
                  <p className="truncate font-medium">{i.name}</p>
                  <p className="text-muted">
                    {i.size} · ×{i.quantity}
                  </p>
                </div>
              </li>
            ))}
          </ul>
          {delivery.label && (
            <div className="mt-4 border-t border-line pt-4 text-sm">
              <p className="font-medium">{delivery.label}</p>
              {delivery.address && <p className="text-muted">{delivery.address}</p>}
            </div>
          )}
          {amounts && (
            <dl className="mt-4 space-y-2 border-t border-line pt-4 text-sm">
              <div className="flex justify-between">
                <dt className="text-muted">מוצרים</dt>
                <dd>{formatPrice(amounts.subtotal)}</dd>
              </div>
              {amounts.discount > 0 && (
                <div className="flex justify-between text-ok">
                  <dt>הנחה{amounts.coupon ? ` (${amounts.coupon})` : ''}</dt>
                  <dd>−{formatPrice(amounts.discount)}</dd>
                </div>
              )}
              <div className="flex justify-between">
                <dt className="text-muted">משלוח</dt>
                <dd>{amounts.shipping ? formatPrice(amounts.shipping) : 'חינם'}</dd>
              </div>
            </dl>
          )}
          <div className="mt-4 flex items-baseline justify-between border-t border-line pt-4">
            <span className="font-semibold">לתשלום</span>
            <span className="text-2xl font-extrabold">{formatPrice(pay.total)}</span>
          </div>
          <p className="text-xs text-muted">כולל מע״מ ({formatPrice(Math.round((pay.total - pay.total / (1 + VAT_RATE)) * 100) / 100)})</p>
          <p className="mt-4 text-xs leading-5 text-muted">
            ההזמנה והעיצוב שמורים. אפשר להשלים את התשלום גם מאוחר יותר מ
            <Link href={`/order/${pay.id}/?t=${pay.token}`} className="text-blue underline">
              דף ההזמנה
            </Link>
            .
          </p>
        </aside>
      </div>
    );
  }

  if (!items.length && state !== 'sending') {
    return (
      <div className="container-x pt-28 pb-20 text-center">
        <h1 className="page-title">הסל ריק</h1>
        <Link href="/designer/" className="btn-primary mt-6">
          עיצוב חותמת
        </Link>
      </div>
    );
  }

  const fieldCount = Object.keys(errors).length;
  const couponOk = !!applied && !!q.coupon && !q.couponError;

  return (
    <form ref={formRef} onSubmit={submit} noValidate className="container-x grid gap-8 pt-24 pb-20 lg:grid-cols-[1fr_380px]">
      <div className="space-y-6">
        <h1 className="page-title">קופה</h1>
        <section className="card shadow-soft p-6">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-bold">פרטים</h2>
            {filled && (
              <button type="button" className="text-link min-h-11 disabled:opacity-50" disabled={lock || forgetting} onClick={notMe}>
                זה לא אני
              </button>
            )}
          </div>
          {forgetError && (
            <p role="alert" className="mt-2 text-sm text-bad">
              {forgetError}
            </p>
          )}
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor={fid('name')} className="label">
                שם מלא *
              </label>
              <input className={cls('name')} {...field('name', { required: true })} autoComplete="name" />
              {msg('name')}
            </div>
            <div>
              <label htmlFor={fid('phone')} className="label">
                טלפון *
              </label>
              <input className={cls('phone', 'input text-right')} {...field('phone', { required: true, describedBy: 'chk-phone-help' })} type="tel" inputMode="tel" dir="ltr" autoComplete="tel" />
              {msg('phone') ?? (
                <span id="chk-phone-help" className="mt-1 block text-xs text-muted">
                  לשליח, ולעדכון כשהחותמת מוכנה.
                </span>
              )}
            </div>
            <div className="sm:col-span-2">
              <label htmlFor={fid('email')} className="label">
                אימייל (לאישור ומעקב)
              </label>
              <input className={cls('email', 'input text-right')} {...field('email')} aria-describedby={[errors.email ? msgId('email') : '', 'chk-email-help'].filter(Boolean).join(' ')} type="email" dir="ltr" autoComplete="email" />
              {msg('email')}
              <span id="chk-email-help" className="mt-1 block text-xs text-muted">
                אם ההזמנה לא תושלם, נשלח תזכורת אחת עם קישור להמשך.
              </span>
            </div>
          </div>
          <label className="mt-4 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="h-4 w-4 accent-blue"
              checked={b2b}
              disabled={lock}
              onChange={(e) => {
                const on = e.target.checked;
                setB2b(on);
                checkoutStore.set((d) => ({ ...d, b2b: on }));
              }}
            />
            הזמנה לחברה / עסק
          </label>
          {b2b && (
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              <div>
                <label htmlFor={fid('company')} className="label">
                  שם החברה
                </label>
                <input className={cls('company')} {...field('company')} autoComplete="organization" />
                {msg('company')}
              </div>
              <div>
                <label htmlFor={fid('companyId')} className="label">
                  ח.פ. / ע.מ.
                </label>
                <input className={cls('companyId')} {...field('companyId')} inputMode="numeric" />
                {msg('companyId')}
              </div>
              <div>
                <label htmlFor={fid('poNumber')} className="label">
                  מספר הזמנת רכש (PO)
                </label>
                <input className={cls('poNumber')} {...field('poNumber')} />
                {msg('poNumber')}
              </div>
            </div>
          )}
        </section>

        <section className="card shadow-soft p-6">
          <h2 id="chk-shipping-title" className="font-bold">
            קבלת ההזמנה
          </h2>
          <div role="radiogroup" aria-labelledby="chk-shipping-title" className="mt-4 grid gap-5">
            {shippingGroups(shipping).map((g) => (
              <div key={g.title}>
                <h3 className="mb-2 text-xs font-semibold text-muted">{g.title}</h3>
                <div className="grid gap-3">
                  {g.methods.map((s) => (
                    <label key={s.id} className={`flex cursor-pointer items-center gap-3 rounded-xl border p-4 transition ${method === s.id ? 'border-blue bg-blue-50' : 'border-line hover:border-ink/30'}`}>
                      <input type="radio" name="shipping" className="h-4 w-4 accent-blue" checked={method === s.id} disabled={lock} onChange={() => pickMethod(s.id)} />
                      <span className="flex-1">
                        <span className="block font-medium">{s.label}</span>
                        <span className="text-sm text-muted">{s.eta}{s.freeFrom ? ` · חינם מעל ₪${s.freeFrom}` : ''}</span>
                      </span>
                      <span className="font-semibold">{s.price ? formatPrice(s.price) : 'חינם'}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
          {need === 'city' && (
            <div className="mt-4 grid gap-4 sm:grid-cols-[1fr_2fr]">
              <div>
                <label htmlFor={fid('city')} className="label">
                  עיר *
                </label>
                <input className={cls('city')} {...field('city', { required: true })} autoComplete="address-level2" />
                {msg('city')}
              </div>
              <div>
                <label htmlFor={fid('street')} className="label">
                  נקודת מסירה / לוקר מועדפים (לא חובה)
                </label>
                <input className={cls('street')} {...field('street')} placeholder="למשל: לוקר בסופר ברחוב הרצל" />
                {msg('street')}
              </div>
              <p className="text-xs text-muted sm:col-span-2">נשלח את החבילה לנקודת המסירה הקרובה, ותקבלו הודעה כשהיא מחכה לאיסוף.</p>
            </div>
          )}
          {need === 'full' && (
            <div className="mt-4 grid gap-4 sm:grid-cols-[2fr_1fr_1fr]">
              <div>
                <label htmlFor={fid('street')} className="label">
                  רחוב ומספר *
                </label>
                <input className={cls('street')} {...field('street', { required: true })} autoComplete="street-address" />
                {msg('street')}
              </div>
              <div>
                <label htmlFor={fid('city')} className="label">
                  עיר *
                </label>
                <input className={cls('city')} {...field('city', { required: true })} autoComplete="address-level2" />
                {msg('city')}
              </div>
              <div>
                <label htmlFor={fid('zip')} className="label">
                  מיקוד
                </label>
                <input className={cls('zip')} {...field('zip')} inputMode="numeric" autoComplete="postal-code" />
                {msg('zip')}
              </div>
            </div>
          )}
          {notesOpen ? (
            <div className="mt-4">
              <label htmlFor={fid('notes')} className="label">
                הערות להזמנה
              </label>
              <textarea className={cls('notes')} rows={2} {...field('notes')} />
              {msg('notes')}
            </div>
          ) : (
            <button
              type="button"
              className={`mt-4 ${LINK_BTN}`}
              disabled={lock}
              onClick={() => {
                setNotesOpen(true);
                requestAnimationFrame(() => document.getElementById(fid('notes'))?.focus());
              }}
            >
              הוספת הערה להזמנה
            </button>
          )}
        </section>

        <section className="card shadow-soft p-6">
          <h2 className="font-bold">תשלום</h2>
          <p className="mt-3 flex items-start gap-2 rounded-xl bg-surface p-4 text-sm">
            <Icon name="shield" size={18} className="mt-0.5 shrink-0 text-blue" />
            <span>
              <strong className="block">{paymentLabel}</strong>
              {manual
                ? 'ההזמנה נכנסת לייצור מיד. נציג יחזור אליכם לתשלום מאובטח בטלפון, או שתשלמו באיסוף.'
                : 'בשלב הבא ממלאים את פרטי הכרטיס כאן בעמוד, בטופס המאובטח של טרנזילה. פרטי הכרטיס לא נשמרים באתר.'}
            </span>
          </p>
        </section>
      </div>

      <aside className="card shadow-soft h-fit p-6 lg:sticky lg:top-24">
        <h2 className="text-lg font-bold">ההזמנה שלך</h2>
        <ul className="mt-4 space-y-3">
          {items.map((i, n) => (
            <li key={i.id} id={`chk-line-${n}`} className="border-b border-line pb-3 last:border-b-0 last:pb-0">
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1 text-sm">
                  <p className="truncate font-medium">{lineName(i)}</p>
                  <p className="text-muted">
                    {i.size} · ×{i.quantity}
                  </p>
                </div>
                <span className="text-sm font-semibold">{formatPrice(lineTotals[n])}</span>
              </div>
              <div className="mt-2">
                <StampProof svg={i.previewSvg} ink={i.ink} design={i.design} name={lineName(i)} />
              </div>
              {lineErr?.n === n && (
                <p role="alert" className="mt-2 text-sm text-bad">
                  {lineErr.msg}
                </p>
              )}
            </li>
          ))}
        </ul>
        <div className="mt-5">
          {couponOk ? (
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-ok">
                <span dir="ltr">{q.coupon?.code}</span> · −{formatPrice(q.discount)}
              </span>
              <button
                type="button"
                className="text-sm text-muted underline underline-offset-4 hover:text-ink disabled:opacity-50"
                disabled={lock}
                onClick={() => {
                  setCoupon('');
                  setCouponOpen(false);
                  applyCoupon(undefined);
                }}
              >
                הסרה
              </button>
            </div>
          ) : couponOpen || applied || errors.coupon ? (
            <>
              <div className="flex items-center gap-3">
                <input
                  id={fid('coupon')}
                  className={cls('coupon', 'input !py-2 text-sm')}
                  placeholder="קוד קופון"
                  value={coupon}
                  disabled={lock}
                  onChange={(e) => setCoupon(e.target.value)}
                  aria-label="קוד קופון"
                  aria-invalid={errors.coupon ? true : undefined}
                  aria-describedby={errors.coupon ? msgId('coupon') : undefined}
                />
                <button type="button" className="text-link shrink-0 disabled:pointer-events-none disabled:opacity-50" disabled={lock} onClick={() => applyCoupon(coupon.trim() || undefined)}>
                  החל
                </button>
              </div>
              {msg('coupon')}
              {applied && q.couponError && <p className="mt-1 text-xs text-bad">{q.couponError}</p>}
            </>
          ) : (
            <button
              type="button"
              className={LINK_BTN}
              disabled={lock}
              onClick={() => {
                setCouponOpen(true);
                requestAnimationFrame(() => document.getElementById(fid('coupon'))?.focus());
              }}
            >
              יש לכם קוד קופון?
            </button>
          )}
        </div>
        <dl className="mt-5 space-y-2 border-t border-line pt-4 text-sm">
          <div className="flex justify-between">
            <dt className="text-muted">מוצרים</dt>
            <dd>{formatPrice(q.subtotal)}</dd>
          </div>
          {q.discount > 0 && (
            <div className="flex justify-between text-ok">
              <dt>הנחה ({q.coupon?.code})</dt>
              <dd>−{formatPrice(q.discount)}</dd>
            </div>
          )}
          <div className="flex justify-between">
            <dt className="text-muted">משלוח</dt>
            <dd>{q.shipping ? formatPrice(q.shipping) : 'חינם'}</dd>
          </div>
        </dl>
        <div className="mt-4 flex items-baseline justify-between border-t border-line pt-4">
          <span className="font-semibold">לתשלום</span>
          <span className="text-2xl font-extrabold">{formatPrice(q.total)}</span>
        </div>
        <p className="text-xs text-muted">כולל מע״מ ({formatPrice(q.vatIncluded)})</p>
        {tried && fieldCount > 0 && (
          <p aria-live="polite" className="mt-4 text-sm font-medium text-bad">
            {fieldCount === 1 ? 'יש שדה אחד לתיקון' : `יש ${fieldCount} שדות לתיקון`}
          </p>
        )}
        <label className="mt-5 flex items-start gap-2 text-xs leading-5">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-blue"
            checked={agree}
            disabled={lock}
            aria-required
            aria-invalid={agreeError && !agree ? true : undefined}
            aria-describedby={agreeError && !agree ? 'chk-agree-msg' : undefined}
            onChange={(e) => {
              setAgree(e.target.checked);
              if (e.target.checked) setAgreeError(false);
            }}
          />
          אני מאשר/ת שבדקתי את הטקסט והעיצוב, ושהחותמת תיוצר בדיוק כפי שמוצג.
        </label>
        {agreeError && !agree && (
          <p id="chk-agree-msg" className="mt-1 text-xs text-bad">
            סמנו שבדקתם את הטקסט כדי להמשיך
          </p>
        )}
        <button type="submit" className="btn-primary btn-lg mt-4 w-full" disabled={lock}>
          {lock ? (
            <>
              <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
              בודקים את החותמות…
            </>
          ) : (
            `${manual ? 'אישור הזמנה' : 'המשך לתשלום'}${quoted != null ? ` · ${formatPrice(quoted)}` : ''}`
          )}
        </button>
        <p className="mt-2 text-center text-xs text-muted">{manual ? 'נציג יחזור אליכם לתשלום, או שתשלמו באיסוף.' : 'עדיין לא חויבתם. את פרטי הכרטיס ממלאים בשלב הבא.'}</p>
        {lock && slow && (
          <p aria-live="polite" className="mt-1 text-center text-xs text-muted">
            עוד רגע, מכינים את קבצי הייצור
          </p>
        )}
        <p className="mt-2 text-center text-xs text-muted">
          הפרטים משמשים לביצוע ההזמנה ולמשלוח, לפי{' '}
          <Link href="/privacy/" target="_blank" className="underline hover:text-ink">
            מדיניות הפרטיות
          </Link>
          .
        </p>
        {state === 'error' && (
          <p role="alert" className="mt-3 text-sm text-bad">
            {error}
          </p>
        )}
      </aside>
    </form>
  );
}
