import 'server-only';
import crypto from 'node:crypto';
import { z } from 'zod';
import { designerModelForProduct, formatSize } from '@/designer/models';
import type { Design, StampModel } from '@/designer/types';
import { INK_COLORS } from '@/designer/types';
import { getProduct } from '@/lib/content';
import type { Product } from '@/lib/types';
import { addressNeed, ADDONS, DEFAULT_RULES, lineInputFor, quoteCart, quoteLine, type PricingRules } from '@/lib/pricing';
import { notify, type NotifyEvent } from '../notifications';
import { ensureSettings } from '../settings';
import { getPaymentProvider, manualAutoProduction } from '../payments';
import { alertPaymentFailed } from '../payment-log';
import { logoFiles, runProductionEngine } from '../production-engine';
import { botDrawing, botLine } from '@/stamp-bot/order';
import { cardNameOf, lineCardName } from '@/stamp-bot/card-name';
import type { LineAsk } from '@/stamp-bot/card-types';
import { loadArt } from '@/stamp-bot/art-store';
import { botPreflight, renderBot } from '@/stamp-bot/production';
import { cancelShipment, carrierCardFor, createShipment, datalogicsConfigured, shipmentStatus, ShippingApiError } from '../shipping/datalogics';
import { getStore } from '../store';
import * as store from '../store/orders';
import { CouponUsedError, OrderConflictError, type ItemFiles, type ItemPatch, type OrderSums, type StaffEdit } from '../store/orders';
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

/**
 * After payment: a personal one-time code for the next order (7%), e-mailed and shown on the tracking page.
 * The store claim (reward_code is null) issues it exactly once; only the caller that issued it sends the e-mail.
 * Returns the fresh order.
 */
export async function issueReward(o: Order): Promise<Order> {
  if (o.rewardCode) return o;
  await ensureSettings();
  const rules = pricingRules();
  if (!rules.rewardPct) return o;
  const code = `S2G${rules.rewardPct}-${crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6)}`;
  const won = await store.issueReward(o.id, { code, pct: rules.rewardPct, note: `${code} (${rules.rewardPct}%)` });
  if (!won) return fresh(o.id);
  await notify(await fresh(o.id), 'order.reward');
  return fresh(o.id);
}

// ------------------------------------------------------------------ helpers

const newOrderId = () => {
  const d = new Date();
  const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `ORD-${ymd}-${crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 4)}`;
};

const now = () => new Date().toISOString();

/** Appends an audit entry to an order being built in memory (createOrder). Stored orders are changed only by store commands. */
function audit(o: Order, actor: string, action: string, extra: Partial<Order['audit'][number]> = {}) {
  o.audit.push({ at: now(), actor, action, ...extra });
}

/** The order as stored now; throws when it is gone (a command that just wrote it reads it back). */
async function fresh(id: string): Promise<Order> {
  const o = await store.getOrder(id);
  if (!o) throw new Error('order not found');
  return o;
}

/**
 * Pure: may `from` move to `to`? Staff may pick any step by hand (force); automatic flows stay on the allowed paths
 * (canTransition). `note` = 'בחירה ידנית' when a forced move is off the allowed paths (the caller joins it after its own
 * note with ' · '). Replaces the mutating transition(); the caller then runs store transitionStatus or, when not
 * allowed, addEvent('transition_rejected').
 */
export function planTransition(from: OrderStatus, to: OrderStatus, force = false): { allowed: boolean; note?: string } {
  if (from === to || canTransition(from, to)) return { allowed: true };
  if (force) return { allowed: true, note: 'בחירה ידנית' };
  return { allowed: false };
}

/**
 * Moves a stored order from the status the caller saw to `to`: planTransition, then the store's compare-and-set.
 * A lost CAS reloads once and plans again from the new status; a second loss throws OrderConflictError. A move the
 * plan refuses writes 'transition_rejected'. `changed` = this call changed the status (it holds the move).
 */
async function moveStatus(seen: Order, to: OrderStatus, actor: string, note?: string, force = false): Promise<{ ok: boolean; changed: boolean }> {
  let from = seen.status;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (from === to) return { ok: true, changed: false };
    const plan = planTransition(from, to, force);
    if (!plan.allowed) {
      await store.addEvent(seen.id, { actor, action: 'transition_rejected', from, to, note });
      return { ok: false, changed: false };
    }
    const text = plan.note ? `${note ? `${note} · ` : ''}${plan.note}` : note;
    if (await store.transitionStatus(seen.id, { from, to, actor, note: text })) return { ok: true, changed: true };
    from = (await fresh(seen.id)).status;
  }
  throw new OrderConflictError();
}

const MIME: Record<ProductionFileRef['kind'], string> = {
  'master-svg': 'image/svg+xml',
  'production-svg': 'image/svg+xml',
  'production-pdf': 'application/pdf',
  'production-eps': 'application/postscript',
  metadata: 'application/json',
  'preview-svg': 'image/svg+xml',
};

/**
 * Runs the production engine for the given items (all when itemIds is absent) and records each line's files with
 * store recordItemFiles(rev). Names `${bundle.baseName}_${item.id}`, paths `${o.id}/${item.id}.${item.rev}/${name}`,
 * job id `JOB-${o.id}-${item.id}`. `stale` = some line's rev moved on meanwhile, so its result was not recorded.
 * `ok` = every recorded line passed its preflight. A line whose engine run fails is recorded with no files and a
 * failed preflight.
 */
export async function generateProductionFiles(o: Order, itemIds?: string[]): Promise<{ ok: boolean; stale: boolean }> {
  const files = getStore();
  let ok = true;
  let stale = false;
  for (const item of o.items) {
    if (itemIds && !itemIds.includes(item.id)) continue;
    let result: ItemFiles;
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
      const base = `${bundle.baseName}_${item.id}`;
      const out: [ProductionFileRef['kind'], string, Uint8Array | string][] = [
        ['master-svg', `${base}_master.svg`, bundle.masterSvg],
        ['production-svg', `${base}.svg`, bundle.productionSvg],
        ['production-pdf', `${base}.pdf`, bundle.pdf],
        ['metadata', `${base}.json`, bundle.metadata],
      ];
      if (bundle.eps) out.push(['production-eps', `${base}.eps`, bundle.eps]);
      const refs: ProductionFileRef[] = [];
      for (const [kind, name, data] of out) {
        // the rev segment keeps a stale run from overwriting the bytes of a newer one
        const path = `${o.id}/${item.id}.${item.rev}/${name}`;
        await files.putFile(path, data, MIME[kind]);
        refs.push({ kind, name, path, size: typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength });
      }
      result = { files: refs, preflight, profileId: profile.id, mirror: profile.mirror, productionJobId: `JOB-${o.id}-${item.id}` };
    } catch (e) {
      console.error('[production-engine]', o.id, item.id, e);
      result = {
        files: [],
        preflight: { ready: false, score: 0, errors: ['יצירת קובץ הייצור נכשלה'], warnings: [] },
        profileId: item.profileId,
        mirror: item.mirror,
        productionJobId: item.productionJobId ?? `JOB-${o.id}-${item.id}`,
      };
    }
    if (!(await store.recordItemFiles(o.id, item.id, item.rev, result))) stale = true;
    else if (!result.preflight.ready) ok = false;
  }
  return { ok, stale };
}

/**
 * The preflight once this caller holds the order in PREFLIGHT: files for every line (again when a line changed during
 * the run), then PREFLIGHT → READY_FOR_PRODUCTION / AWAITING_APPROVAL (a dater line) / PRODUCTION_FILE_ERROR.
 */
async function preflightClaimed(id: string, actor: string): Promise<Order> {
  let r = { ok: false, stale: true };
  for (let attempt = 0; attempt < 3 && r.stale; attempt++) r = await generateProductionFiles(await fresh(id));
  // still stale: a newer change keeps moving the lines; its own run decides the status
  if (r.stale) return fresh(id);
  const o = await fresh(id);
  if (!r.ok) {
    if (await store.transitionStatus(id, { from: 'PREFLIGHT', to: 'PRODUCTION_FILE_ERROR', actor })) await notify(await fresh(id), 'order.production_error');
    return fresh(id);
  }
  const needsApproval = o.items.some((i) => i.profileId === 'dater');
  await store.transitionStatus(id, { from: 'PREFLIGHT', to: needsApproval ? 'AWAITING_APPROVAL' : 'READY_FOR_PRODUCTION', actor });
  return fresh(id);
}

/**
 * PREFLIGHT → READY / AWAITING_APPROVAL / PRODUCTION_FILE_ERROR. The move seen → PREFLIGHT is the claim: an automatic
 * flow that loses it (or finds the order already in PREFLIGHT) does not run. Staff (staffRetry) may re-run an order
 * stuck in PREFLIGHT, and from a status that cannot go back to PREFLIGHT they rebuild the files without a status
 * change (as before). The engine runs outside the claim. Returns the fresh order.
 */
export async function runPreflight(o: Order, actor = 'system', opts: { staffRetry?: boolean } = {}): Promise<Order> {
  if (o.status === 'PREFLIGHT') return opts.staffRetry ? preflightClaimed(o.id, actor) : fresh(o.id);
  if (!planTransition(o.status, 'PREFLIGHT').allowed) {
    await store.addEvent(o.id, { actor, action: 'transition_rejected', from: o.status, to: 'PREFLIGHT' });
    if (!opts.staffRetry) return fresh(o.id);
    const { ok } = await generateProductionFiles(o);
    if (!ok) await notify(await fresh(o.id), 'order.production_error');
    return fresh(o.id);
  }
  if (!(await store.transitionStatus(o.id, { from: o.status, to: 'PREFLIGHT', actor }))) return fresh(o.id);
  return preflightClaimed(o.id, actor);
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

/**
 * The checkout. One order per idempotency key (a double click, refresh or retry gets the existing order). The order,
 * its lines (ids '1'..'n', rev 1), the 'created' event and the redemption of a personal code are written in one store
 * command (insertOrder); a personal code already used refuses the checkout. A manual-payment order is then prepared
 * for production (when switched on) and announced; a card order waits for its payment (confirmPayment).
 */
export async function createOrder(input: CheckoutInput): Promise<Order> {
  const existing = await store.getOrderByIdempotencyKey(input.idempotencyKey);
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
      rev: 1,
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

  // A personal code is single-use: insertOrder redeems it together with the order, or refuses both.
  let personalCoupon: string | undefined;
  if (cart.coupon) {
    const personal = await getStore()
      .getCoupon(cart.coupon.code)
      .catch(() => null);
    if (personal && !personal.usedAt) personalCoupon = personal.code;
  }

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
    version: 1,
  };
  audit(order, 'customer', 'created', { to: 'PAYMENT_PENDING' });

  // an id collision (two orders the same day with the same random part) retries with a new id, three times
  for (let attempt = 0; ; attempt++) {
    let r: Awaited<ReturnType<typeof store.insertOrder>>;
    try {
      r = await store.insertOrder(order, { personalCoupon });
    } catch (e) {
      // the code was redeemed by another order since the cart was priced: the same answer as an unknown code
      if (e instanceof CouponUsedError) throw new CheckoutError('קוד קופון לא תקין');
      throw e;
    }
    if (r === 'created') break;
    if (r === 'duplicate_key') {
      const other = await store.getOrderByIdempotencyKey(input.idempotencyKey);
      if (other) return other;
      throw new Error('order with this idempotency key not found');
    }
    if (attempt >= 3) throw new Error('could not allocate an order id');
    order.id = newOrderId();
  }

  if (provider.id !== 'manual') return fresh(order.id); // card payment: files and e-mails wait for confirmPayment
  let o = await fresh(order.id);
  if (manualAutoProduction()) o = await runPreflight(o);
  await announce(o);
  return fresh(order.id);
}

/**
 * "Order received" e-mails; the staff copy carries the production files (and the customer's logo files).
 * Idempotent per recipient through notify → claimMessages / finishMessages. Returns the keys sent now.
 */
export async function announce(order: Order): Promise<string[]> {
  const files = getStore();
  const attachments: { filename: string; content: Buffer; contentType?: string }[] = [];
  for (const item of order.items) {
    for (const f of item.files.filter((x) => x.kind === 'production-pdf' || x.kind === 'production-svg' || x.kind === 'metadata')) {
      const file = await files.getFile(f.path);
      if (file) attachments.push({ filename: f.name, content: Buffer.from(file.data), contentType: file.contentType });
    }
    // The logo the customer uploaded goes with the order too (picture + CorelDRAW outlines).
    if (item.files.length) {
      try {
        const base = item.files.find((x) => x.kind === 'production-pdf')?.name.replace(/\.pdf$/, '') ?? `${order.id}_${item.id}`;
        for (const l of await logoFiles(item.design, base)) attachments.push({ filename: l.name, content: Buffer.from(l.data), contentType: l.mime });
      } catch (e) {
        console.error('[announce] logo files', order.id, e);
      }
    }
  }
  const sent: string[] = [];
  if (order.status === 'AWAITING_APPROVAL') sent.push(...(await notify(order, 'order.awaiting_approval', attachments)));
  sent.push(...(await notify(order, 'order.created', attachments)));
  return sent;
}

/**
 * A confirmed card payment (from the provider's server notification). The store's confirmPaid is the claim: exactly
 * one caller wins the payment (the amount is checked inside it), and only the winner runs the preflight, the reward,
 * the e-mails and the automatic shipment. A lost claim reloads and tries again (at most 3 more times) when the order
 * is still unpaid. 'already' = paid before (or by a concurrent caller). Returns the result and the fresh order.
 */
export async function confirmPayment(o: Order, p: { ref?: string; amount: number; actor: string }): Promise<{ result: 'paid' | 'already' | 'amount_mismatch'; order: Order }> {
  let cur = o;
  let won = false;
  for (let attempt = 0; attempt < 4 && !won; attempt++) {
    if (attempt > 0) cur = await fresh(o.id);
    if (cur.paymentStatus === 'paid') return { result: 'already', order: cur };
    if (Math.abs(p.amount - cur.total) > 0.009) {
      // Approved by the card company with another amount: the customer may have been charged, so no earlier
      // decline reason ("not charged") may stay on the order page.
      await store.recordAmountMismatch(cur.id, { amount: p.amount, actor: p.actor, note: `סכום ${p.amount} במקום ${cur.total}` });
      return { result: 'amount_mismatch', order: await fresh(cur.id) };
    }
    won = await store.confirmPaid(cur.id, { seenStatus: cur.status, amount: p.amount, ref: p.ref, actor: p.actor });
  }
  if (!won) throw new OrderConflictError();

  let paid = await fresh(o.id);
  if (paid.status === 'PAID') paid = await runPreflight(paid, p.actor);
  paid = await issueReward(paid).catch((e) => {
    console.error('[reward]', o.id, e);
    return paid;
  });
  await announce(paid);
  return { result: 'paid', order: await autoShip(await fresh(o.id), p.actor) };
}

/**
 * A paid ZigZag order goes straight to ZigZag (DataLogics) when ZIGZAG_AUTO_SHIP=1: claimShipment, createShipment
 * outside the claim, then recordShipment, or releaseShipment with the failure in the history. A failure never blocks
 * the order: the manual button stays in the admin. Returns the fresh order.
 */
export async function autoShip(o: Order, actor: string): Promise<Order> {
  // The studio approves every shipment by hand (the ZigZag button in the order); automatic only when switched on.
  if (process.env.ZIGZAG_AUTO_SHIP !== '1') return o;
  const card = carrierCardFor(o);
  if (!card || o.shipping.method === 'pickup' || o.shipping.trackingNumber || !datalogicsConfigured()) return o;
  if (!(await store.claimShipment(o.id))) return fresh(o.id);
  try {
    const r = await createShipment(o);
    await store.recordShipment(o.id, { carrier: r.platform || 'זיג זג', trackingNumber: r.trackingNumber, labelUrl: r.labelUrl, actor, note: `זיג זג ${r.trackingNumber} · כרטיס ${card} (אוטומטי)` });
  } catch (e) {
    console.error('[zigzag:auto]', o.id, e);
    await store.releaseShipment(o.id, { actor, note: `שידור אוטומטי לזיג זג נכשל: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) });
  }
  return fresh(o.id);
}

/**
 * A declined / cancelled card payment – the customer can try again from the order page. `code` = Tranzila's
 * response code (a report without a code keeps the code of the same failure, and only clears a code left from an
 * earlier attempt). The store's failPaymentCas never touches a paid order; a lost CAS reloads and tries again.
 * When the status may not move to PAYMENT_FAILED, nextStatus = the seen status (the store records
 * 'transition_rejected'). Returns the fresh order.
 */
export async function failPayment(o: Order, actor: string, note?: string, code?: string): Promise<Order> {
  let cur = o;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) cur = await fresh(o.id);
    if (cur.paymentStatus === 'paid') return attempt > 0 ? cur : fresh(o.id);
    const nextStatus: OrderStatus = planTransition(cur.status, 'PAYMENT_FAILED').allowed ? 'PAYMENT_FAILED' : cur.status;
    if (await store.failPaymentCas(cur.id, { seenStatus: cur.status, nextStatus, code, actor, note })) return fresh(o.id);
  }
  throw new OrderConflictError();
}

/**
 * The studio's "card payment failed" alert, at most once per order while it goes out: the 'payment.failed:staff'
 * message is claimed first (a failed one is claimed again), only the claimer sends it, and the outcome is recorded.
 * The notify and return routes may both report the same decline; one of them sends. true = this call sent it.
 */
export async function alertPaymentFailedOnce(o: Order, code: string | undefined, where: string): Promise<boolean> {
  const key = 'payment.failed:staff';
  const claimed = await store.claimMessages(o.id, [{ key, event: 'payment.failed', recipient: 'staff', channel: 'email' }], { retryFailed: true });
  if (!claimed.includes(key)) return false;
  let sent = false;
  let error: string | undefined;
  try {
    sent = await alertPaymentFailed(o, code, where);
    if (!sent) error = 'the alert e-mail was not sent';
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  await store.finishMessages(o.id, [sent ? { key, status: 'sent' } : { key, status: 'failed', error: error?.slice(0, 500) }]);
  return sent;
}

/** The customer retries a failed card payment: store restartPayment CAS PAYMENT_FAILED → PAYMENT_PENDING. Returns the fresh order. */
export async function restartPayment(o: Order): Promise<Order> {
  if (o.status === 'PAYMENT_FAILED') await store.restartPayment(o.id, 'customer');
  return fresh(o.id);
}

/**
 * Staff mark an order paid by hand: store markPaid, applyStatus(PAID) when it was waiting for payment, issueReward,
 * autoShip. Returns the fresh order.
 */
export async function markPaid(id: string, p: { ref?: string; actor: string }): Promise<Order> {
  await store.markPaid(id, { ref: p.ref, actor: p.actor });
  let o = await fresh(id);
  if (o.status === 'PAYMENT_PENDING' || o.status === 'PAYMENT_FAILED') o = (await applyStatus(o, 'PAID', p.actor)).order;
  o = await issueReward(o);
  return autoShip(o, p.actor);
}

// ------------------------------------------------------------------ staff / customer actions

export async function loadOrder(id: string) {
  return store.getOrder(id);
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
 * (`notifyCustomer`); the studio copy goes out as before. With `deferNotify` the e-mail is not sent:
 * the event is returned so the caller sends it after answering (staff see the new status at once).
 * Forced moves start from the status the caller saw; a lost CAS reloads once, then OrderConflictError.
 * ok = the status is now `to`; deferredEvent = the status e-mail the caller sends later (sendStatusEmail).
 */
export async function applyStatus(
  o: Order,
  to: OrderStatus,
  actor: string,
  note?: string,
  opts: { force?: boolean; deferNotify?: boolean; notifyCustomer?: boolean } = {},
): Promise<{ ok: boolean; order: Order; deferredEvent?: NotifyEvent }> {
  const moved = await moveStatus(o, to, actor, note, opts.force);
  if (!moved.ok) return { ok: false, order: await fresh(o.id) };
  const event = moved.changed ? STATUS_EVENTS[to] : undefined;
  if (event && !opts.deferNotify) await notify(await fresh(o.id), event, undefined, { customer: !!opts.notifyCustomer });
  // this call moved the order into PREFLIGHT, so it holds the preflight claim
  const order = to === 'PREFLIGHT' && moved.changed ? await preflightClaimed(o.id, actor) : await fresh(o.id);
  return { ok: true, order, ...(event && opts.deferNotify ? { deferredEvent: event } : {}) };
}

/**
 * Sends a status e-mail that applyStatus deferred: notify on the fresh order (messages are recorded by
 * claimMessages / finishMessages) and addEvent('customer_email') when the customer copy went out.
 */
export async function sendStatusEmail(id: string, event: NotifyEvent, customer = false, staff = true): Promise<void> {
  const o = await store.getOrder(id);
  if (!o) return;
  const sent = await notify(o, event, undefined, { customer, staff });
  if (customer && sent.includes(`${event}:customer`)) await store.addEvent(id, { actor: 'admin', action: 'customer_email', note: event });
}

export const verifyToken = (o: Order | null, token: string | null) =>
  !!o && !!token && o.token.length === token.length && crypto.timingSafeEqual(Buffer.from(o.token), Buffer.from(token));

export { audit };

/**
 * Admin: send the order e-mails that did not go out (each recipient at most once: sent keys are never claimed again,
 * failed ones are), and record 'emails_resent' with the count. Returns how many went out now.
 */
export async function resendOrderEmails(o: Order, actor = 'admin'): Promise<number> {
  let n = 0;
  if (o.paymentStatus === 'paid' || o.paymentMethod === 'manual') {
    n += (await announce(o)).length;
    if (o.rewardCode) n += (await notify(o, 'order.reward')).length;
  }
  await store.addEvent(o.id, { actor, action: 'emails_resent', note: `${n} נשלחו` });
  return n;
}

/**
 * The customer answers a proof (spec §137): 'approve' → READY_FOR_PRODUCTION, 'change' → CHANGE_REQUESTED plus the
 * 'change_request' event (R15). CAS from AWAITING_APPROVAL; null = the CAS was lost (the route answers 409).
 * Neither status has a status e-mail (STATUS_EVENTS), so nothing is sent.
 */
export async function customerDecision(o: Order, action: 'approve' | 'change', note?: string): Promise<Order | null> {
  if (o.status !== 'AWAITING_APPROVAL') return null;
  const text = action === 'approve' ? 'אישור לקוח להגהה' : String(note ?? '').slice(0, 1000);
  const to: OrderStatus = action === 'approve' ? 'READY_FOR_PRODUCTION' : 'CHANGE_REQUESTED';
  if (!(await store.transitionStatus(o.id, { from: 'AWAITING_APPROVAL', to, actor: 'customer', note: text }))) return null;
  if (action === 'change') await store.addEvent(o.id, { actor: 'customer', action: 'change_request', note: text });
  return fresh(o.id);
}

// ------------------------------------------------------------------ staff commands (one store command each)

/** ZigZag: claimShipment → createShipment outside it → recordShipment / releaseShipment. Returns the message for staff; throws ShippingApiError. */
export async function shipZigZag(id: string, actor: string): Promise<string> {
  const o = await fresh(id);
  if (!(await store.claimShipment(id))) {
    throw new ShippingApiError((await fresh(id)).shipping.trackingNumber ? 'למשלוח הזה כבר יש מספר מעקב' : 'המשלוח כבר משודר לזיג זג. נסו שוב בעוד דקה');
  }
  try {
    const r = await createShipment(o);
    await store.recordShipment(id, {
      carrier: r.platform || 'זיג זג',
      trackingNumber: r.trackingNumber,
      labelUrl: r.labelUrl,
      actor,
      note: `זיג זג ${r.trackingNumber}${o.shipping.carrierAccount ? ` · כרטיס ${o.shipping.carrierAccount}` : ''}`,
    });
    return `המשלוח שודר – מספר מעקב ${r.trackingNumber}`;
  } catch (e) {
    await store.releaseShipment(id, { actor, note: `שידור לזיג זג נכשל: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) });
    throw e;
  }
}

/** ZigZag: cancelShipment, then store clearShipment(seenTracking). Returns the message for staff; throws ShippingApiError. */
export async function cancelZigZag(id: string, actor: string): Promise<string> {
  const o = await fresh(id);
  await cancelShipment(o);
  const seen = o.shipping.trackingNumber;
  if (seen) await store.clearShipment(id, { seenTracking: seen, actor });
  else await store.addEvent(id, { actor, action: 'shipment_cancelled' });
  return 'המשלוח בוטל';
}

/** ZigZag: shipmentStatus, then store setShippingHistory(seenTracking). Returns the message for staff; throws ShippingApiError. */
export async function refreshZigZag(id: string, actor: string): Promise<string> {
  void actor; // reading the status writes no history entry (as before)
  const o = await fresh(id);
  const history = await shipmentStatus(o);
  if (o.shipping.trackingNumber) await store.setShippingHistory(id, { seenTracking: o.shipping.trackingNumber, history });
  const last = history.at(-1);
  return last ? `סטטוס: ${last.status}` : 'אין עדיין עדכוני סטטוס';
}

/** Store setTracking; with opts.ship then applyStatus(SHIPPED, notifyCustomer = opts.notify). Returns the fresh order. */
export async function setTracking(
  id: string,
  t: { carrier?: string; trackingNumber?: string; trackingUrl?: string },
  actor: string,
  opts: { ship?: boolean; notify?: boolean },
): Promise<Order> {
  await store.setTracking(id, { carrier: t.carrier, trackingNumber: t.trackingNumber, trackingUrl: t.trackingUrl, actor });
  const o = await fresh(id);
  if (!opts.ship) return o;
  return (await applyStatus(o, 'SHIPPED', actor, undefined, { notifyCustomer: !!opts.notify })).order;
}

/** Store addStaffNote (note and 'note' event). Returns the fresh order. */
export async function addStaffNote(id: string, text: string, actor: string): Promise<Order> {
  await store.addStaffNote(id, { by: actor, text });
  return fresh(id);
}

/** Store toggleUrgent. Returns the fresh order. */
export async function toggleUrgent(id: string, actor: string): Promise<Order> {
  await store.toggleUrgent(id, actor);
  return fresh(id);
}

const workerName = (worker: string) => worker.trim().slice(0, 40) || 'ייצור';

/** Production station (spec §141): setItemsWork(worker, startedAt), then applyStatus(IN_PRODUCTION). Returns the fresh order. */
export async function startJob(id: string, worker: string): Promise<Order> {
  const name = workerName(worker);
  await store.setItemsWork(id, { worker: name, startedAt: now() });
  return (await applyStatus(await fresh(id), 'IN_PRODUCTION', name)).order;
}

/** Production station: setItemsWork(finishedAt), then applyStatus(READY_FOR_SHIPPING, 'הושלם בייצור'). Returns the fresh order. */
export async function finishJob(id: string, worker: string): Promise<Order> {
  const name = workerName(worker);
  await store.setItemsWork(id, { finishedAt: now() });
  return (await applyStatus(await fresh(id), 'READY_FOR_SHIPPING', name, 'הושלם בייצור')).order;
}

/** Print station: AWAITING_APPROVAL → READY_FOR_PRODUCTION → IN_PRODUCTION, applyStatus each (CAS). Returns the fresh order. */
export async function markInProduction(id: string, actor: string): Promise<Order> {
  let o = await fresh(id);
  if (o.status === 'AWAITING_APPROVAL') o = (await applyStatus(o, 'READY_FOR_PRODUCTION', actor, 'נשלח להדפסה')).order;
  if (o.status === 'READY_FOR_PRODUCTION') o = (await applyStatus(o, 'IN_PRODUCTION', actor, 'נשלח להדפסה')).order;
  return o;
}

/** Print log: addEvent('print', itemId); the note says `פריט ${position + 1}`. */
export async function logPrint(id: string, info: { itemId: string; printer: string; mirror: boolean; size: string; device: string }, actor: string): Promise<void> {
  const o = await fresh(id);
  const position = o.items.findIndex((i) => i.id === info.itemId);
  const printer = info.printer.trim().slice(0, 80) || 'לא צוין';
  await store.addEvent(id, {
    actor,
    action: 'print',
    itemId: info.itemId,
    note: `פריט ${position >= 0 ? position + 1 : info.itemId} · ${info.size} · ${info.mirror ? 'מראה' : 'רגיל'} · מדפסת: ${printer} · ${info.device.slice(0, 160)}`,
  });
}

/** Recycle bin: store softDelete. */
export async function deleteOrder(id: string, by: string): Promise<void> {
  await store.softDelete(id, by);
}

/** Recycle bin: store restore. null = the order is not in the recycle bin. */
export async function restoreOrder(id: string, actor: string): Promise<Order | null> {
  const o = await store.getOrder(id, { includeDeleted: true });
  if (!o?.deletedAt) return null;
  await store.restore(id, actor);
  return store.getOrder(id);
}

/** Recycle bin: store purge (only an order that is in the bin). */
export async function purgeOrder(id: string): Promise<void> {
  await store.purge(id);
}

// ------------------------------------------------------------------ staff editing

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Re-price an edited order with today's rules. A coupon keeps the same share of the subtotal it had (personal codes
 * are already used by this order). Returns a repriced copy; the argument is not mutated. Async only for the rules.
 */
export async function recalcOrder(o: Order): Promise<Order> {
  const rules = await pricingRulesFor();
  const items = o.items.map((it): OrderItem => {
    const product = it.productSlug ? getProduct(it.productSlug) : undefined;
    if (!product || product.price == null) return { ...it, total: round2(it.unitPrice * it.quantity) };
    const q = quoteLine(lineInputFor({ basePrice: product.price, quantity: it.quantity, design: it.design, ink: it.ink, body: it.bodyColor, addons: it.addons }), rules);
    return { ...it, quantity: q.quantity, unitPrice: q.unitPrice, total: q.total, priceLines: q.lines };
  });
  const cart = quoteCart(
    items.map((i) => i.total),
    { shippingId: o.shipping.method },
    rules,
  );
  const discount = o.discount > 0 && o.subtotal > 0 ? round2((cart.subtotal * o.discount) / o.subtotal) : 0;
  return {
    ...o,
    items,
    subtotal: cart.subtotal,
    discount,
    shippingPrice: cart.shipping,
    shipping: { ...o.shipping, price: cart.shipping },
    total: Math.max(0, round2(cart.subtotal - discount + cart.shipping + (o.adjustment ?? 0))),
  };
}

const sumsOf = (o: Order): OrderSums => ({ subtotal: o.subtotal, discount: o.discount, shippingPrice: o.shippingPrice, total: o.total });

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

/**
 * Apply a staff edit (customer, shipping, items, price) and re-price; item ids are kept (no renumbering). The same
 * checks and change summary as before, then store saveStaffEdit(expectVersion = version) — a stale form throws
 * OrderConflictError and writes nothing — then generateProductionFiles for the lines that had files (every kept line
 * got a new rev, R12). Returns the change summary and the fresh order.
 */
export async function applyOrderEdit(id: string, version: number, input: EditOrderInput, actor: string): Promise<{ changes: string[]; order: Order }> {
  const o = await fresh(id);
  if (o.version !== version) throw new OrderConflictError();
  const rules = await pricingRulesFor();
  const changes: string[] = [];
  const c = input.customer;
  const customer = { name: c.name, phone: c.phone, email: opt(c.email), company: opt(c.company), companyId: opt(c.companyId), poNumber: opt(c.poNumber) };
  if (JSON.stringify(customer) !== JSON.stringify({ ...o.customer, email: opt(o.customer.email), company: opt(o.customer.company), companyId: opt(o.customer.companyId), poNumber: opt(o.customer.poNumber) })) changes.push('פרטי לקוח');

  const method = rules.shipping.find((s) => s.id === input.shipping.method);
  if (!method) throw new Error('שיטת משלוח לא תקינה');
  const need = addressNeed(method);
  const addr = input.shipping.address;
  if (need === 'full' && (!addr?.street || !addr?.city)) throw new Error('נא למלא רחוב ועיר למשלוח');
  if (need === 'city' && !addr?.city) throw new Error('נא למלא עיר');
  const address = need === 'none' || !addr ? undefined : { street: addr.street, city: addr.city, zip: opt(addr.zip), notes: opt(addr.notes) };
  if (method.id !== o.shipping.method) changes.push(`משלוח: ${o.shipping.label} → ${method.label}`);
  else if (JSON.stringify(address ?? null) !== JSON.stringify(o.shipping.address ?? null)) changes.push('כתובת');
  // The time text follows the method, so a changed method never keeps the old method's promise.
  const shipping = { ...o.shipping, method: method.id, label: method.label, eta: method.eta, address, carrierAccount: method.carrierAccount, carrier: method.carrierAccount ? 'זיג זג' : o.shipping.carrier };

  // Items: keep / remove / update quantity, ink and extras. Ids stay as they are.
  const kept: OrderItem[] = [];
  for (const it of o.items) {
    const e = input.items.find((x) => x.id === it.id);
    if (!e) {
      changes.push(`הוסר: ${it.productName}`);
      continue;
    }
    const next: OrderItem = { ...it };
    if (e.quantity !== it.quantity) changes.push(`${it.productName}: כמות ${it.quantity} → ${e.quantity}`);
    next.quantity = e.quantity;
    if (e.ink in INK_COLORS && e.ink !== it.ink) {
      changes.push(`${it.productName}: דיו ${INK_COLORS[it.ink]?.label} → ${INK_COLORS[e.ink as keyof typeof INK_COLORS].label}`);
      next.ink = e.ink as OrderItem['ink'];
      // A bot line keeps its frozen drawing (design.bot.svg): the ink is the pad's, the laser geometry stays the one approved.
      next.design = { ...it.design, inkColor: next.ink };
    }
    const addons = Object.fromEntries(Object.entries(e.addons ?? {}).filter(([k, v]) => ADDONS.some((a) => a.id === k) && v > 0));
    if (JSON.stringify(addons) !== JSON.stringify(Object.fromEntries(Object.entries(it.addons ?? {}).filter(([, v]) => (v ?? 0) > 0)))) changes.push(`${it.productName}: תוספות`);
    next.addons = Object.keys(addons).length ? addons : undefined;
    kept.push(next);
  }
  if (!kept.length) throw new Error('בהזמנה חייב להישאר לפחות פריט אחד');

  const notes = opt(input.notes);
  if (notes !== opt(o.notes)) changes.push('הערת לקוח');
  const adjustment = input.adjustment ? round2(input.adjustment) : undefined;
  if ((adjustment ?? 0) !== (o.adjustment ?? 0)) changes.push(`התאמת מחיר ${adjustment ?? 0}₪`);

  const priced = await recalcOrder({ ...o, customer, shipping, items: kept, notes, adjustment });
  if (priced.total !== o.total) changes.push(`סה״כ ₪${o.total} → ₪${priced.total}`);

  const edit: StaffEdit = {
    customer,
    shipping: { method: shipping.method, label: shipping.label, eta: shipping.eta, address: shipping.address, carrier: shipping.carrier, carrierAccount: shipping.carrierAccount },
    notes,
    adjustment,
    sums: sumsOf(priced),
    items: priced.items.map((it) => ({ id: it.id, quantity: it.quantity, ink: it.ink, design: it.design, addons: it.addons, unitPrice: it.unitPrice, total: it.total, priceLines: it.priceLines })),
    ...(changes.length ? { event: { actor, note: changes.join(' · ') } } : {}),
  };
  await store.saveStaffEdit(id, version, edit);

  const hadFiles = kept.filter((it) => it.files.length).map((it) => it.id);
  if (hadFiles.length) await generateProductionFiles(await fresh(id), hadFiles);
  return { changes, order: await fresh(id) };
}

/** The repriced lines and sums after one line of `o` is replaced by `line` (replaceItemDesign / replaceItemBot). */
async function priceReplaced(o: Order, line: OrderItem) {
  const priced = await recalcOrder({ ...o, items: o.items.map((x) => (x.id === line.id ? line : x)) });
  return {
    priced,
    prices: priced.items.map((it) => ({ id: it.id, quantity: it.quantity, unitPrice: it.unitPrice, total: it.total, priceLines: it.priceLines })),
  };
}

/**
 * Replace one item's design (and possibly its product/size) from the editor. The same checks as before, then store
 * replaceItem(version, itemId, rev) — a stale designer throws OrderConflictError — then the line's files are rebuilt
 * when it had files or the order is past the payment. Returns the fresh order.
 */
export async function replaceItemDesign(id: string, itemId: string, rev: number, productSlug: string, design: Design, actor: string): Promise<Order> {
  const o = await fresh(id);
  const position = o.items.findIndex((i) => i.id === itemId);
  const it = o.items[position];
  if (!it) throw new Error('פריט לא נמצא');
  if (it.rev !== rev) throw new OrderConflictError();
  // The editor cannot open a stamp-bot drawing, and its designs cannot carry one.
  if (it.design.bot || design.bot) throw new Error('חותמת מהבוט לא נערכת בעורך');
  const product = getProduct(productSlug);
  const model = product && designerModelForProduct(product);
  if (!product || !model) throw new Error('מוצר לא זמין');
  if (Math.abs(design.width - model.width) > 0.01 || Math.abs(design.height - model.height) > 0.01 || design.shape !== model.shape) throw new Error('מידות העיצוב אינן תואמות למוצר');
  const moved = product.slug !== it.productSlug;
  const patch: ItemPatch = {
    productSlug: product.slug,
    productName: product.title,
    cardName: it.cardName ?? null,
    size: formatSize(model),
    width: model.width,
    height: model.height,
    ink: design.inkColor,
    design,
    designVersionId: `DV-${crypto.createHash('sha1').update(JSON.stringify(design)).digest('hex').slice(0, 12)}`,
  };
  const { priced, prices } = await priceReplaced(o, { ...it, ...patch, cardName: patch.cardName ?? undefined });
  await store.replaceItem(id, {
    expectVersion: o.version,
    itemId,
    expectRev: rev,
    item: patch,
    prices,
    sums: sumsOf(priced),
    event: { actor, note: `פריט ${position + 1}${moved ? ` · מוצר: ${product.title}` : ''}${priced.total !== o.total ? ` · סה״כ ₪${o.total} → ₪${priced.total}` : ''}` },
  });
  if (it.files.length || ['READY_FOR_PRODUCTION', 'IN_PRODUCTION', 'QUALITY_CHECK', 'AWAITING_APPROVAL', 'PRODUCTION_FILE_ERROR'].includes(o.status)) {
    await generateProductionFiles(await fresh(id), [itemId]);
  }
  return fresh(id);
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

/** The rules above, on the fresh order `o` right after line `itemId` was replaced. Returns the fresh order. */
async function afterLineReplaced(o: Order, itemId: string, hadFiles: boolean, actor: string): Promise<Order> {
  // staff replaced the line, so an order caught in PREFLIGHT is run again
  if (PREFLIGHT_AGAIN.includes(o.status)) return runPreflight(o, actor, { staffRetry: true });
  if (PAST_PREFLIGHT.includes(o.status) || BEING_MADE.includes(o.status)) {
    const { ok, stale } = await generateProductionFiles(o, [itemId]);
    if (stale) return fresh(o.id); // the line changed again meanwhile: that change rebuilds it
    if (!ok) {
      // off the allowed paths (TRANSITIONS), so forced; staff are told as runPreflight tells them
      if ((await moveStatus(o, 'PRODUCTION_FILE_ERROR', actor, REPLACED_NOTE, true)).changed) await notify(await fresh(o.id), 'order.production_error');
    } else if (o.status === 'READY_FOR_PRODUCTION' && (await fresh(o.id)).items.find((i) => i.id === itemId)?.profileId === 'dater') {
      await moveStatus(o, 'AWAITING_APPROVAL', actor, REPLACED_NOTE, true);
    }
    return fresh(o.id);
  }
  if (hadFiles) await generateProductionFiles(o, [itemId]);
  return fresh(o.id);
}

/**
 * Admin: replace one item with a stamp drawn on the bot's card (/admin/orders/[id]/edit/stamp/[item]/). The caller
 * checks the role. Only the card's ask is taken (its form, product slug, ink and the hash of the drawing staff saw): the
 * line is built by the cart's own builder (stamp-bot/order.ts botLine) and frozen by the checkout's (assertBotLine), so
 * the product, the size, the date window and the drawing are the server's. ask.quantity is ignored: the item keeps its
 * id, quantity and extras. Works on a bot line and on a line designed in the old editor (its design is replaced; no
 * history of it is kept). Throws the reason in Hebrew when the stamp cannot go on that product; nothing changes then.
 * Store replaceItem(version, itemId, rev) — a stale page throws OrderConflictError — then afterLineReplaced.
 * Returns the fresh order.
 */
export async function replaceItemBot(id: string, itemId: string, rev: number, ask: LineAsk, actor: string): Promise<Order> {
  const o = await fresh(id);
  const position = o.items.findIndex((i) => i.id === itemId);
  const it = o.items[position];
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
  if (it.rev !== rev) throw new OrderConflictError();

  const fromEditor = !it.design.bot;
  const moved = product.slug !== it.productSlug;
  const hadFiles = o.items.some((x) => x.files.length > 0);
  // the line is the bot's now: the customer reads it by the card's name of its (possibly new) product
  const patch: ItemPatch = {
    productSlug: product.slug,
    productName: product.title,
    cardName: cardNameOf(product.slug) || null,
    size: formatSize(model),
    width: model.width,
    height: model.height,
    ink: design.inkColor,
    design,
    designVersionId: `DV-${crypto.createHash('sha1').update(JSON.stringify(design)).digest('hex').slice(0, 12)}`,
  };
  const { priced, prices } = await priceReplaced(o, { ...it, ...patch, cardName: patch.cardName ?? undefined });
  await store.replaceItem(id, {
    expectVersion: o.version,
    itemId,
    expectRev: rev,
    item: patch,
    prices,
    sums: sumsOf(priced),
    event: {
      actor,
      note: `פריט ${position + 1} · הוחלף דרך הצ׳אט${fromEditor ? ' · עוצב קודם בעורך' : ''}${moved ? ` · מוצר: ${product.title}` : ''}${priced.total !== o.total ? ` · סה״כ ₪${o.total} → ₪${priced.total}` : ''}`,
    },
  });
  return afterLineReplaced(await fresh(id), itemId, hadFiles, actor);
}
