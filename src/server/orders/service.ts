import 'server-only';
import crypto from 'node:crypto';
import { z } from 'zod';
import { designerModelForProduct, formatSize } from '@/designer/models';
import type { Design, StampModel } from '@/designer/types';
import { INK_COLORS } from '@/designer/types';
import { getProduct } from '@/lib/content';
import type { Product } from '@/lib/types';
import { addressNeed, ADDONS, DEFAULT_RULES, lineInputFor, quoteCart, quoteLine, type PricingRules } from '@/lib/pricing';
import { notify } from '../notifications';
import { ensureSettings } from '../settings';
import { getPaymentProvider, manualAutoProduction } from '../payments';
import { logoFiles, runProductionEngine } from '../production-engine';
import { botDrawing, botLine } from '@/stamp-bot/order';
import { cardNameOf, lineCardName } from '@/stamp-bot/card-name';
import type { LineAsk } from '@/stamp-bot/card-types';
import { loadArt } from '@/stamp-bot/art-store';
import { botPreflight, renderBot } from '@/stamp-bot/production';
import { carrierCardFor, createShipment, datalogicsConfigured } from '../shipping/datalogics';
import { getStore } from '../store';
import { canTransition, type Order, type OrderItem, type OrderStatus, type ProductionFileRef } from './types';

// ------------------------------------------------------------------ validation

// The checkout schema lives in a shared file so the checkout form checks the same rules.
import { CHECKOUT_MESSAGES, type CheckoutField, type CheckoutInput } from '@/lib/checkout-rules';
export { checkoutSchema, type CheckoutInput } from '@/lib/checkout-rules';

export function pricingRules(): PricingRules {
  // Coupons: the admin's (applied by ensureSettings) plus any from the environment.
  let env: PricingRules['coupons'] = [];
  try {
    env = process.env.PRICING_COUPONS ? JSON.parse(process.env.PRICING_COUPONS) : [];
  } catch {
    /* ignore malformed env */
  }
  return { ...DEFAULT_RULES, coupons: [...DEFAULT_RULES.coupons, ...env] };
}

/**
 * Rules for a cart, including a personal one-time code (the 7% reward) when
 * the customer typed one. Used / unknown codes fall through to the normal
 * "invalid code" message.
 */
export async function pricingRulesFor(couponCode?: string): Promise<PricingRules> {
  await ensureSettings();
  const rules = pricingRules();
  const code = couponCode?.trim();
  if (!code || rules.coupons.some((c) => c.code.toLowerCase() === code.toLowerCase())) return rules;
  try {
    const personal = await getStore().getCoupon(code);
    if (personal && !personal.usedAt) return { ...rules, coupons: [...rules.coupons, { code: personal.code, type: 'percent', value: personal.pct }] };
  } catch (e) {
    console.error('[coupon]', e);
  }
  return rules;
}

/** After payment: a personal one-time code for the next order (7%), e-mailed and shown on the tracking page. */
export async function issueReward(o: Order): Promise<void> {
  if (o.rewardCode) return;
  await ensureSettings();
  const rules = pricingRules();
  if (!rules.rewardPct) return;
  const code = `S2G${rules.rewardPct}-${crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6)}`;
  await getStore().saveCoupon({ code, pct: rules.rewardPct, orderId: o.id, phone: o.customer.phone, email: o.customer.email, createdAt: now() });
  o.rewardCode = code;
  audit(o, 'system', 'reward_issued', { note: `${code} (${rules.rewardPct}%)` });
  o.notificationsSent.push(...(await notify(o, 'order.reward')));
}

// ------------------------------------------------------------------ helpers

const newOrderId = () => {
  const d = new Date();
  const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `ORD-${ymd}-${crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 4)}`;
};

const now = () => new Date().toISOString();

function audit(o: Order, actor: string, action: string, extra: Partial<Order['audit'][number]> = {}) {
  o.audit.push({ at: now(), actor, action, ...extra });
}

export function transition(o: Order, to: OrderStatus, actor: string, note?: string, force = false): boolean {
  if (o.status === to) return true;
  // Staff may pick any step by hand (force); automatic flows stay on the allowed paths.
  if (!force && !canTransition(o.status, to)) {
    audit(o, actor, 'transition_rejected', { from: o.status, to, note });
    return false;
  }
  audit(o, actor, 'status', { from: o.status, to, note: force && !canTransition(o.status, to) ? `${note ? `${note} · ` : ''}בחירה ידנית` : note });
  o.status = to;
  o.updatedAt = now();
  return true;
}

const MIME: Record<ProductionFileRef['kind'], string> = {
  'master-svg': 'image/svg+xml',
  'production-svg': 'image/svg+xml',
  'production-pdf': 'application/pdf',
  'production-eps': 'application/postscript',
  metadata: 'application/json',
  'preview-svg': 'image/svg+xml',
};

/** Runs the production engine for every item and stores the files (idempotent per item). */
export async function generateProductionFiles(o: Order): Promise<{ ok: boolean }> {
  const store = getStore();
  let ok = true;
  for (const [i, item] of o.items.entries()) {
    try {
      const { bundle, preflight, profile } = await runProductionEngine(item.design, {
        orderId: o.id,
        customer: o.customer.name,
        productName: item.productName,
        productId: item.productSlug,
        ink: item.ink,
        quantity: item.quantity,
        designVersion: item.designVersionId,
      });
      const base = `${bundle.baseName}_${i + 1}`;
      const files: [ProductionFileRef['kind'], string, Uint8Array | string][] = [
        ['master-svg', `${base}_master.svg`, bundle.masterSvg],
        ['production-svg', `${base}.svg`, bundle.productionSvg],
        ['production-pdf', `${base}.pdf`, bundle.pdf],
        ['metadata', `${base}.json`, bundle.metadata],
      ];
      if (bundle.eps) files.push(['production-eps', `${base}.eps`, bundle.eps]);
      item.files = [];
      for (const [kind, name, data] of files) {
        const p = `${o.id}/${name}`;
        await store.putFile(p, data, MIME[kind]);
        item.files.push({ kind, name, path: p, size: typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength });
      }
      item.preflight = preflight;
      item.profileId = profile.id;
      item.mirror = profile.mirror;
      item.productionJobId = `JOB-${o.id}-${i + 1}`;
      if (!preflight.ready) ok = false;
    } catch (e) {
      console.error('[production-engine]', o.id, i, e);
      item.preflight = { ready: false, score: 0, errors: ['יצירת קובץ הייצור נכשלה'], warnings: [] };
      ok = false;
    }
  }
  return { ok };
}

/** PREFLIGHT → READY / AWAITING_APPROVAL / PRODUCTION_FILE_ERROR */
export async function runPreflight(o: Order, actor = 'system') {
  transition(o, 'PREFLIGHT', actor);
  const { ok } = await generateProductionFiles(o);
  if (!ok) {
    transition(o, 'PRODUCTION_FILE_ERROR', actor);
    o.notificationsSent.push(...(await notify(o, 'order.production_error')));
    return;
  }
  const needsApproval = o.items.some((i) => i.profileId === 'dater');
  transition(o, needsApproval ? 'AWAITING_APPROVAL' : 'READY_FOR_PRODUCTION', actor);
}

// ------------------------------------------------------------------ checkout

export class CheckoutError extends Error {
  constructor(
    message: string,
    public status = 400,
    /** The checkout form field the message belongs to, when there is one. */
    public field?: CheckoutField,
    /** The index of the order line (in the order the items were sent) the message belongs to, when there is one. */
    public line?: number,
  ) {
    super(message);
  }
}

/**
 * A stamp-bot line (design.bot) is checked and drawn here, before the order is stored or any payment starts:
 * a line that cannot be produced is refused now, never discovered after the customer paid. Returns the design to
 * store: the drawing made now is frozen into it (bot.svg, never taken from the browser), and the production files are
 * built from that drawing from here on (stamp-bot/production.ts renderBot), whatever the engine draws later.
 * The one freeze of a bot line: the checkout (createOrder) and staff replacing a line through the bot (replaceItemBot)
 * both call it. A dater's line is marked here from the product, never from the browser, before its preflight and its
 * profile. line = the index of the order line the checkout's message belongs to.
 */
export function assertBotLine(design: Design, model: StampModel, product: Product, line?: number): Design {
  const slug = product.slug;
  const marked: Design = { ...design };
  delete marked.dateBand;
  if (model.dateBand) marked.dateBand = true;
  if (marked.elements.length !== 0 || marked.border.style !== 'none') throw new CheckoutError('חותמת מהבוט לא יכולה לכלול גם רכיבים מהעורך', 400, undefined, line);
  // the drawing is checked against the product itself (stamp-bot/order.ts orderableOn): a dater, a QR product or a
  // product of another family of the same size never takes it
  const got = botDrawing(marked, model, product);
  if ('err' in got) throw new CheckoutError(got.err, 400, undefined, line);
  const bot = marked.bot!;
  const frozen: Design = { ...marked, bot: { form: bot.form, ...(bot.hash ? { hash: bot.hash } : {}), svg: got.svg } };
  if (botProductionError(frozen, slug)) throw new CheckoutError('לא הצלחנו להכין את קובץ הייצור של החותמת. תקנו אותה או פנו אלינו', 400, undefined, line);
  return frozen;
}

/**
 * The production check of a stamp-bot line: its laser file is drawn and preflighted. null = it can be produced,
 * otherwise the reason, logged (it is for the studio, not the customer). The checkout runs it (assertBotLine), and so
 * does the home page's "continue to order" (stamp-bot/api.ts orderLines), so a stamp that cannot be produced is caught
 * on its own card before the checkout form.
 */
export function botProductionError(design: Design, slug: string): string | null {
  let reason: string | null = null;
  try {
    const errors = botPreflight(renderBot(design), design).filter((i) => i.severity === 'error');
    if (errors.length) reason = errors.map((i) => i.message).join(' · ');
  } catch (e) {
    reason = e instanceof Error ? e.message : String(e);
  }
  if (reason) console.error('[bot-order]', slug, reason);
  return reason;
}

export async function createOrder(input: CheckoutInput): Promise<Order> {
  const store = getStore();
  const existing = await store.findByIdempotencyKey(input.idempotencyKey);
  if (existing) return existing; // double click / refresh / retry (spec §146)

  const rules = await pricingRulesFor(input.couponCode);
  // a bot line's attached drawing (stamp-bot/art.ts) is loaded before assertBotLine draws it; one not found fails it
  await Promise.all(input.items.map((it) => loadArt((it.design as unknown as Design | undefined)?.bot?.form)));
  const items: OrderItem[] = input.items.map((it, i) => {
    const product = getProduct(it.productSlug);
    const model = product && designerModelForProduct(product);
    if (!product || !model || product.hidden) throw new CheckoutError(`מוצר לא זמין: ${it.productSlug}`);
    let design = it.design as unknown as Design;
    if (Math.abs(design.width - model.width) > 0.01 || Math.abs(design.height - model.height) > 0.01 || design.shape !== model.shape) {
      throw new CheckoutError(`מידות העיצוב אינן תואמות למוצר ${product.title}`);
    }
    if (design.bot) design = assertBotLine(design, model, product, i);
    // Prices are always recomputed on the server – never trusted from the client.
    const addons = it.addons ? Object.fromEntries(Object.entries(it.addons).filter(([k]) => ADDONS.some((a) => a.id === k))) : undefined;
    const q = quoteLine(lineInputFor({ basePrice: product.price, quantity: it.quantity, design, ink: design.inkColor, body: it.bodyColor, addons }), rules);
    // the bot card's name for the product, from the slug like the title: the cart's own is never taken
    const cardName = lineCardName(product.slug, design);
    return {
      id: `${i + 1}`,
      productSlug: product.slug,
      productName: product.title,
      ...(cardName ? { cardName } : {}),
      size: formatSize(model),
      width: model.width,
      height: model.height,
      ink: design.inkColor,
      bodyColor: it.bodyColor,
      quantity: q.quantity,
      unitPrice: q.unitPrice,
      total: q.total,
      priceLines: q.lines,
      addons,
      designVersionId: it.designVersionId ?? `DV-${crypto.createHash('sha1').update(JSON.stringify(design)).digest('hex').slice(0, 12)}`,
      design,
      profileId: 'standard',
      mirror: false,
      preflight: { ready: false, score: 0, errors: [], warnings: [] },
      files: [],
    };
  });

  const method = rules.shipping.find((s) => s.id === input.shipping.method);
  if (!method) throw new CheckoutError('שיטת משלוח לא תקינה');
  const need = addressNeed(method);
  if (need === 'full' && (!input.shipping.address?.street || !input.shipping.address?.city)) {
    const field = !input.shipping.address?.street ? 'street' : 'city';
    throw new CheckoutError(CHECKOUT_MESSAGES[field], 400, field);
  }
  if (need === 'city' && !input.shipping.address?.city) throw new CheckoutError(CHECKOUT_MESSAGES.city, 400, 'city');
  const cart = quoteCart(
    items.map((i) => i.total),
    { shippingId: method.id, couponCode: input.couponCode || undefined },
    rules,
  );
  if (input.couponCode && cart.couponError) throw new CheckoutError(cart.couponError);

  const provider = getPaymentProvider();
  const order: Order = {
    id: newOrderId(),
    token: crypto.randomBytes(18).toString('base64url'),
    idempotencyKey: input.idempotencyKey,
    createdAt: now(),
    updatedAt: now(),
    status: 'PAYMENT_PENDING',
    paymentStatus: provider.id === 'manual' ? 'unpaid' : 'pending',
    paymentMethod: provider.id,
    customer: { ...input.customer, email: input.customer.email || undefined },
    shipping: {
      method: method.id,
      label: method.label,
      price: cart.shipping,
      eta: method.eta || undefined,
      address: need === 'none' ? undefined : input.shipping.address,
      carrier: method.carrierAccount ? 'זיג זג' : undefined,
      carrierAccount: method.carrierAccount,
    },
    items,
    subtotal: cart.subtotal,
    discount: cart.discount,
    couponCode: cart.coupon?.code,
    shippingPrice: cart.shipping,
    total: cart.total,
    notes: input.notes,
    staffNotes: [],
    audit: [],
    notificationsSent: [],
  };
  audit(order, 'customer', 'created', { to: 'PAYMENT_PENDING' });

  // A personal code is single-use: mark it as redeemed by this order.
  if (cart.coupon) {
    const personal = await store.getCoupon(cart.coupon.code).catch(() => null);
    if (personal && !personal.usedAt) await store.saveCoupon({ ...personal, usedAt: now(), usedOrderId: order.id });
  }

  if (provider.id === 'manual') {
    if (manualAutoProduction()) await runPreflight(order);
    await store.saveOrder(order);
    await announce(order);
    await store.saveOrder(order);
  } else {
    // Card payment: files and e-mails wait for the payment confirmation (confirmPayment).
    await store.saveOrder(order);
  }
  return order;
}

/** "Order received" e-mails; the staff copy carries the production files. Idempotent per recipient. */
export async function announce(order: Order) {
  const store = getStore();
  const attachments: { filename: string; content: Buffer; contentType?: string }[] = [];
  for (const item of order.items) {
    for (const f of item.files.filter((x) => x.kind === 'production-pdf' || x.kind === 'production-svg' || x.kind === 'metadata')) {
      const file = await store.getFile(f.path);
      if (file) attachments.push({ filename: f.name, content: Buffer.from(file.data), contentType: file.contentType });
    }
    // The logo the customer uploaded goes with the order too (picture + CorelDRAW outlines).
    if (item.files.length) {
      try {
        const base = item.files.find((x) => x.kind === 'production-pdf')?.name.replace(/\.pdf$/, '') ?? `${order.id}_${order.items.indexOf(item) + 1}`;
        for (const l of await logoFiles(item.design, base)) attachments.push({ filename: l.name, content: Buffer.from(l.data), contentType: l.mime });
      } catch (e) {
        console.error('[announce] logo files', order.id, e);
      }
    }
  }
  if (order.status === 'AWAITING_APPROVAL') order.notificationsSent.push(...(await notify(order, 'order.awaiting_approval', attachments)));
  order.notificationsSent.push(...(await notify(order, 'order.created', attachments)));
}

/**
 * A confirmed card payment (from the provider's server notification). Idempotent:
 * a repeated notification for a paid order changes nothing.
 */
export async function confirmPayment(o: Order, payment: { ref?: string; amount: number; actor: string }): Promise<'paid' | 'already' | 'amount_mismatch'> {
  if (o.paymentStatus === 'paid') return 'already';
  if (Math.abs(payment.amount - o.total) > 0.009) {
    // Approved by the card company with another amount: the customer may have been charged, so no earlier
    // decline reason ("not charged") may stay on the order page.
    delete o.lastPaymentCode;
    audit(o, payment.actor, 'payment_rejected', { note: `סכום ${payment.amount} במקום ${o.total}` });
    await saveOrder(o);
    return 'amount_mismatch';
  }
  o.paymentStatus = 'paid';
  o.paymentRef = payment.ref;
  audit(o, payment.actor, 'payment', { note: `שולם ₪${payment.amount}${payment.ref ? ` · ${payment.ref}` : ''}` });
  if (o.status === 'PAYMENT_PENDING' || o.status === 'PAYMENT_FAILED') transition(o, 'PAID', payment.actor);
  await saveOrder(o); // record the payment before the slower steps
  if (o.status === 'PAID') await runPreflight(o, payment.actor);
  await issueReward(o).catch((e) => console.error('[reward]', o.id, e));
  await announce(o);
  await autoShip(o, payment.actor);
  await saveOrder(o);
  return 'paid';
}

/**
 * A paid ZigZag order goes straight to ZigZag (DataLogics). A failure never blocks
 * the order: it is written to the order history and the manual button stays in the admin.
 */
export async function autoShip(o: Order, actor: string) {
  // The studio approves every shipment by hand (the ZigZag button in the order); automatic only when switched on.
  if (process.env.ZIGZAG_AUTO_SHIP !== '1') return;
  const card = carrierCardFor(o);
  if (!card || o.shipping.method === 'pickup' || o.shipping.trackingNumber || !datalogicsConfigured()) return;
  try {
    const r = await createShipment(o);
    o.shipping.carrier = r.platform || 'זיג זג';
    o.shipping.trackingNumber = r.trackingNumber;
    o.shipping.labelUrl = r.labelUrl;
    audit(o, actor, 'shipment_created', { note: `זיג זג ${r.trackingNumber} · כרטיס ${card} (אוטומטי)` });
  } catch (e) {
    console.error('[zigzag:auto]', o.id, e);
    audit(o, actor, 'shipment_failed', { note: `שידור אוטומטי לזיג זג נכשל: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) });
  }
}

/**
 * A declined / cancelled card payment – the customer can try again from the order page. `code` = Tranzila's
 * response code, kept on the order so the page can say why. The same decline can be reported twice (server
 * notification and the customer's return), sometimes once without a code: a report without a code keeps the
 * code of the same failure, and only clears a code left from an earlier attempt.
 */
export async function failPayment(o: Order, actor: string, note?: string, code?: string) {
  if (o.paymentStatus === 'paid') return;
  if (code) o.lastPaymentCode = code;
  else if (o.status !== 'PAYMENT_FAILED') delete o.lastPaymentCode;
  o.paymentStatus = 'failed';
  transition(o, 'PAYMENT_FAILED', actor, note);
  await saveOrder(o);
}

// ------------------------------------------------------------------ staff / customer actions

export async function loadOrder(id: string) {
  return getStore().getOrder(id);
}

export async function saveOrder(o: Order) {
  o.updatedAt = now();
  await getStore().saveOrder(o);
}

const STATUS_EVENTS: Partial<Record<OrderStatus, Parameters<typeof notify>[1]>> = {
  IN_PRODUCTION: 'production.started',
  READY_FOR_SHIPPING: 'order.ready_for_pickup',
  SHIPPED: 'order.shipped',
};

/** The customer's status e-mail for a status, if it has one (in production / ready / shipped). */
export const statusEvent = (s: OrderStatus) => STATUS_EVENTS[s];

/**
 * Moves the order to `to`. The customer is e-mailed about the new status only when staff chose to
 * (`notifyCustomer`); the studio copy goes out as before. With `deferNotify` the e-mail is not awaited:
 * the event is returned so the caller sends it after answering (staff see the new status at once).
 */
export async function applyStatus(o: Order, to: OrderStatus, actor: string, note?: string, opts: { force?: boolean; deferNotify?: boolean; notifyCustomer?: boolean } = {}) {
  const from = o.status;
  if (!transition(o, to, actor, note, opts.force)) return false;
  const event = from !== to ? STATUS_EVENTS[to] : undefined;
  if (event && !opts.deferNotify) o.notificationsSent.push(...(await notify(o, event, undefined, { customer: !!opts.notifyCustomer })));
  if (to === 'PREFLIGHT' && from !== to) await runPreflight(o, actor);
  return event && opts.deferNotify ? event : true;
}

/** Sends a status e-mail that applyStatus deferred, and records it on the (fresh) order. */
export async function sendStatusEmail(id: string, event: Parameters<typeof notify>[1], customer = false, staff = true) {
  const o = await loadOrder(id);
  if (!o) return;
  const sent = await notify(o, event, undefined, { customer, staff });
  if (customer && sent.includes(`${event}:customer`)) audit(o, 'admin', 'customer_email', { note: event });
  if (!sent.length) return;
  o.notificationsSent.push(...sent);
  await saveOrder(o);
}

export const verifyToken = (o: Order | null, token: string | null) =>
  !!o && !!token && o.token.length === token.length && crypto.timingSafeEqual(Buffer.from(o.token), Buffer.from(token));

export { audit };

/** Admin: send the order e-mails that did not go out (each recipient at most once). */
export async function resendOrderEmails(o: Order): Promise<number> {
  const before = o.notificationsSent.length;
  if (o.paymentStatus === 'paid' || o.paymentMethod === 'manual') {
    await announce(o);
    if (o.rewardCode) o.notificationsSent.push(...(await notify(o, 'order.reward')));
  }
  return o.notificationsSent.length - before;
}

// ------------------------------------------------------------------ staff editing

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Re-price an edited order with today's rules. A coupon keeps the same share
 * of the subtotal it had (personal codes are already used by this order).
 */
export async function recalcOrder(o: Order) {
  const rules = await pricingRulesFor();
  const oldSubtotal = o.subtotal;
  for (const it of o.items) {
    const product = it.productSlug ? getProduct(it.productSlug) : undefined;
    if (!product || product.price == null) {
      it.total = round2(it.unitPrice * it.quantity);
      continue;
    }
    const q = quoteLine(lineInputFor({ basePrice: product.price, quantity: it.quantity, design: it.design, ink: it.ink, body: it.bodyColor, addons: it.addons }), rules);
    it.quantity = q.quantity;
    it.unitPrice = q.unitPrice;
    it.total = q.total;
    it.priceLines = q.lines;
  }
  const cart = quoteCart(
    o.items.map((i) => i.total),
    { shippingId: o.shipping.method },
    rules,
  );
  o.subtotal = cart.subtotal;
  o.discount = o.discount > 0 && oldSubtotal > 0 ? round2((cart.subtotal * o.discount) / oldSubtotal) : 0;
  o.shippingPrice = cart.shipping;
  o.shipping.price = cart.shipping;
  o.total = Math.max(0, round2(cart.subtotal - o.discount + cart.shipping + (o.adjustment ?? 0)));
}

export const editOrderSchema = z.object({
  customer: z.object({
    name: z.string().trim().min(2).max(120),
    phone: z.string().trim().min(7).max(30),
    email: z.string().trim().max(160).optional(),
    company: z.string().trim().max(160).optional(),
    companyId: z.string().trim().max(30).optional(),
    poNumber: z.string().trim().max(60).optional(),
  }),
  shipping: z.object({
    method: z.string().min(1).max(40),
    address: z.object({ street: z.string().trim().max(160), city: z.string().trim().max(80), zip: z.string().trim().max(12).optional(), notes: z.string().trim().max(300).optional() }).optional(),
  }),
  items: z
    .array(
      z.object({
        id: z.string(),
        quantity: z.number().int().min(1).max(999),
        ink: z.string(),
        addons: z.record(z.string(), z.number().int().min(0).max(99)).optional(),
      }),
    )
    .min(1),
  notes: z.string().max(2000).optional(),
  adjustment: z.number().min(-100000).max(100000).optional(),
});
export type EditOrderInput = z.infer<typeof editOrderSchema>;

const opt = (s?: string) => (s && s.trim() ? s.trim() : undefined);

/** Apply a staff edit (customer, shipping, items, price) and re-price. Returns a short change summary. */
export async function applyOrderEdit(o: Order, input: EditOrderInput, actor: string): Promise<string[]> {
  const rules = await pricingRulesFor();
  const changes: string[] = [];
  const c = input.customer;
  const nextCustomer = { name: c.name, phone: c.phone, email: opt(c.email), company: opt(c.company), companyId: opt(c.companyId), poNumber: opt(c.poNumber) };
  if (JSON.stringify(nextCustomer) !== JSON.stringify({ ...o.customer, email: opt(o.customer.email), company: opt(o.customer.company), companyId: opt(o.customer.companyId), poNumber: opt(o.customer.poNumber) })) changes.push('פרטי לקוח');
  o.customer = nextCustomer;

  const method = rules.shipping.find((s) => s.id === input.shipping.method);
  if (!method) throw new Error('שיטת משלוח לא תקינה');
  const need = addressNeed(method);
  const addr = input.shipping.address;
  if (need === 'full' && (!addr?.street || !addr?.city)) throw new Error('נא למלא רחוב ועיר למשלוח');
  if (need === 'city' && !addr?.city) throw new Error('נא למלא עיר');
  const nextAddress = need === 'none' || !addr ? undefined : { street: addr.street, city: addr.city, zip: opt(addr.zip), notes: opt(addr.notes) };
  if (method.id !== o.shipping.method) changes.push(`משלוח: ${o.shipping.label} → ${method.label}`);
  else if (JSON.stringify(nextAddress ?? null) !== JSON.stringify(o.shipping.address ?? null)) changes.push('כתובת');
  // The time text follows the method, so a changed method never keeps the old method's promise.
  o.shipping = { ...o.shipping, method: method.id, label: method.label, eta: method.eta, address: nextAddress, carrierAccount: method.carrierAccount, carrier: method.carrierAccount ? 'זיג זג' : o.shipping.carrier };

  // Items: keep / remove / update quantity, ink and extras.
  const kept: OrderItem[] = [];
  for (const it of o.items) {
    const e = input.items.find((x) => x.id === it.id);
    if (!e) {
      changes.push(`הוסר: ${it.productName}`);
      continue;
    }
    if (e.quantity !== it.quantity) changes.push(`${it.productName}: כמות ${it.quantity} → ${e.quantity}`);
    it.quantity = e.quantity;
    if (e.ink in INK_COLORS && e.ink !== it.ink) {
      changes.push(`${it.productName}: דיו ${INK_COLORS[it.ink]?.label} → ${INK_COLORS[e.ink as keyof typeof INK_COLORS].label}`);
      it.ink = e.ink as OrderItem['ink'];
      // A bot line keeps its frozen drawing (design.bot.svg): the ink is the pad's, the laser geometry stays the one approved.
      it.design = { ...it.design, inkColor: it.ink };
    }
    const addons = Object.fromEntries(Object.entries(e.addons ?? {}).filter(([k, v]) => ADDONS.some((a) => a.id === k) && v > 0));
    if (JSON.stringify(addons) !== JSON.stringify(Object.fromEntries(Object.entries(it.addons ?? {}).filter(([, v]) => (v ?? 0) > 0)))) changes.push(`${it.productName}: תוספות`);
    it.addons = Object.keys(addons).length ? addons : undefined;
    kept.push(it);
  }
  if (!kept.length) throw new Error('בהזמנה חייב להישאר לפחות פריט אחד');
  o.items = kept.map((it, i) => ({ ...it, id: `${i + 1}` }));

  if (opt(input.notes) !== opt(o.notes)) changes.push('הערת לקוח');
  o.notes = opt(input.notes);
  const adj = input.adjustment ? round2(input.adjustment) : undefined;
  if ((adj ?? 0) !== (o.adjustment ?? 0)) changes.push(`התאמת מחיר ${adj ?? 0}₪`);
  o.adjustment = adj;

  const before = o.total;
  await recalcOrder(o);
  if (o.total !== before) changes.push(`סה״כ ₪${before} → ₪${o.total}`);
  if (o.items.some((i) => i.files.length)) await generateProductionFiles(o);
  if (changes.length) audit(o, actor, 'edited', { note: changes.join(' · ') });
  return changes;
}

/** Replace one item's design (and possibly its product/size) from the editor. */
export async function replaceItemDesign(o: Order, index: number, productSlug: string, design: Design, actor: string) {
  const it = o.items[index];
  if (!it) throw new Error('פריט לא נמצא');
  // The editor cannot open a stamp-bot drawing, and its designs cannot carry one.
  if (it.design.bot || design.bot) throw new Error('חותמת מהבוט לא נערכת בעורך');
  const product = getProduct(productSlug);
  const model = product && designerModelForProduct(product);
  if (!product || !model) throw new Error('מוצר לא זמין');
  if (Math.abs(design.width - model.width) > 0.01 || Math.abs(design.height - model.height) > 0.01 || design.shape !== model.shape) throw new Error('מידות העיצוב אינן תואמות למוצר');
  const moved = product.slug !== it.productSlug;
  Object.assign(it, {
    productSlug: product.slug,
    productName: product.title,
    size: formatSize(model),
    width: model.width,
    height: model.height,
    ink: design.inkColor,
    design,
    designVersionId: `DV-${crypto.createHash('sha1').update(JSON.stringify(design)).digest('hex').slice(0, 12)}`,
  });
  const before = o.total;
  await recalcOrder(o);
  if (it.files.length || ['READY_FOR_PRODUCTION', 'IN_PRODUCTION', 'QUALITY_CHECK', 'AWAITING_APPROVAL', 'PRODUCTION_FILE_ERROR'].includes(o.status)) await generateProductionFiles(o);
  audit(o, actor, 'design_edited', { note: `פריט ${index + 1}${moved ? ` · מוצר: ${product.title}` : ''}${o.total !== before ? ` · סה״כ ₪${before} → ₪${o.total}` : ''}` });
}

// What a line replaced through the bot does to the order's production side, by status - the state a new order with
// this line would be in, as far as the status machine allows:
//  - not produced yet, on the preflight's own path (it may go to PREFLIGHT): the full preflight again (runPreflight):
//    files rebuilt, then ready / waiting for approval (a dater) / file error, exactly as after a payment
const PREFLIGHT_AGAIN: OrderStatus[] = ['PAID', 'PREFLIGHT', 'PRODUCTION_FILE_ERROR', 'CHANGE_REQUESTED'];
//  - not produced yet, past the preflight: files rebuilt; a file that cannot be built -> file error; a dater line on an
//    order that was ready goes back to wait for the customer's approval. An order already waiting keeps waiting
const PAST_PREFLIGHT: OrderStatus[] = ['AWAITING_APPROVAL', 'READY_FOR_PRODUCTION'];
//  - being made: files rebuilt; a file that cannot be built -> file error (never produced from the old files). No new
//    approval: the stamp is already on the machine
const BEING_MADE: OrderStatus[] = ['IN_PRODUCTION', 'QUALITY_CHECK'];
//  - everything else (not paid yet: the payment runs the preflight; made, shipped or closed): the files follow the new
//    drawing when the order had files, the status stays
const REPLACED_NOTE = 'החותמת הוחלפה דרך הצ׳אט';

async function afterLineReplaced(o: Order, it: OrderItem, hadFiles: boolean, actor: string) {
  if (PREFLIGHT_AGAIN.includes(o.status)) return runPreflight(o, actor);
  if (PAST_PREFLIGHT.includes(o.status) || BEING_MADE.includes(o.status)) {
    const { ok } = await generateProductionFiles(o);
    if (!ok) {
      // off the allowed paths (TRANSITIONS), so forced; staff are told as runPreflight tells them
      transition(o, 'PRODUCTION_FILE_ERROR', actor, REPLACED_NOTE, true);
      o.notificationsSent.push(...(await notify(o, 'order.production_error')));
    } else if (o.status === 'READY_FOR_PRODUCTION' && it.profileId === 'dater') {
      transition(o, 'AWAITING_APPROVAL', actor, REPLACED_NOTE, true);
    }
    return;
  }
  if (hadFiles) await generateProductionFiles(o);
}

/**
 * Admin: replace one item with a stamp drawn on the bot's card (/admin/orders/[id]/edit/stamp/[index]/). The caller
 * checks the role. Only the card's ask is taken (its form, product slug, ink and the hash of the drawing staff saw): the
 * line is built by the cart's own builder (stamp-bot/order.ts botLine) and frozen by the checkout's (assertBotLine), so
 * the product, the size, the date window and the drawing are the server's. ask.quantity is ignored: the item keeps its
 * quantity and extras. Works on a bot line and on a line designed in the old editor (its design is replaced; no history
 * of it is kept). Throws the reason in Hebrew when the stamp cannot go on that product; nothing on the order changes then.
 */
export async function replaceItemBot(o: Order, index: number, ask: LineAsk, actor: string) {
  const it = Number.isInteger(index) ? o.items[index] : undefined;
  if (!it) throw new Error('פריט לא נמצא');
  // staff save the drawing they saw: an ask without its hash is not taken
  if (typeof ask?.hash !== 'string' || !ask.hash) throw new Error('לא הצלחנו לקרוא את החותמת. נסו ליצור אותה שוב.');
  // the live catalog (hidden products, prices) and the stamp's attached drawing, before anything is drawn
  await ensureSettings();
  await loadArt(ask.form);
  const line = botLine(ask);
  if (typeof line === 'string') throw new Error(line);
  const product = getProduct(line.productSlug);
  const model = product && designerModelForProduct(product);
  if (!product || !model || product.hidden) throw new Error('מוצר לא זמין');
  const design = assertBotLine(line.design, model, product);

  const fromEditor = !it.design.bot;
  const moved = product.slug !== it.productSlug;
  const hadFiles = o.items.some((x) => x.files.length > 0);
  Object.assign(it, {
    productSlug: product.slug,
    productName: product.title,
    size: formatSize(model),
    width: model.width,
    height: model.height,
    ink: design.inkColor,
    design,
    designVersionId: `DV-${crypto.createHash('sha1').update(JSON.stringify(design)).digest('hex').slice(0, 12)}`,
    // the old design's files never stay on the line: rebuilt below, or none until the preflight runs
    files: [],
  });
  // the line is the bot's now: the customer reads it by the card's name of its (possibly new) product
  const cardName = cardNameOf(product.slug);
  if (cardName) it.cardName = cardName;
  else delete it.cardName;
  const before = o.total;
  await recalcOrder(o);
  audit(o, actor, 'design_edited', {
    note: `פריט ${index + 1} · הוחלף דרך הצ׳אט${fromEditor ? ' · עוצב קודם בעורך' : ''}${moved ? ` · מוצר: ${product.title}` : ''}${o.total !== before ? ` · סה״כ ₪${before} → ₪${o.total}` : ''}`,
  });
  await afterLineReplaced(o, it, hadFiles, actor);
}
