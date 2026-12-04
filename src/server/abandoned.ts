import 'server-only';
import { SITE } from '@/lib/config';
import { emailDetails, emailLayout, emailP } from '@/lib/email-template';
import { lineName } from '@/lib/line-name';
import { escapeHtml, sendMail } from '@/lib/mail';
import { lineCardName } from '@/stamp-bot/card-name';
import { trackingLink } from './notifications';
import { checkPaymentsAlive } from './payment-log';
import { db } from './store/neon';
import { claimMessages, dueReminderOrders, finishMessages, hasLaterPaidOrReminded, recentOrderForEmail } from './store/orders';

/** The message key of the "complete your payment" reminder (the old notificationsSent id). */
const REMINDER = 'payment.reminder';

/**
 * Abandoned checkout: the cart is saved once the checkout draft holds a valid e-mail (POST /api/me/, customer.ts).
 * 20 minutes later, if no order came in for that e-mail, the customer gets one
 * reminder with a link that puts the same cart back. Card orders that were
 * created but never paid get one "complete your payment" reminder instead.
 */
export const ABANDON_MINUTES = 20;

export interface CartSnapshotItem {
  productSlug?: string;
  productName: string;
  /** A bot line's card name: never stored from the browser, added when the cart is read back (getCart, withCardNames). */
  cardName?: string;
  modelId: string;
  size: string;
  design: unknown;
  ink: string;
  bodyColor?: string;
  quantity: number;
  unitPrice: number | null;
  addons?: Record<string, number>;
  previewSvg?: string;
}

/** An e-mail good enough to remind. */
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const money = (n: number) => `₪${Math.round(n * 100) / 100}`;
const first = (name?: string | null) => escapeHtml((name ?? '').trim().split(/\s+/)[0] || '');

/**
 * SQL: true when the e-mail `ref` (a lower-case value or column) asked to stop reminders, on any customer's contact.
 * Someone who asked to stop never gets another reminder; the row is still saved, so the leads screen shows it.
 */
const stopped = (ref: string) => `exists (select 1 from s2g_customer_contacts k where k.kind = 'email' and k.value = ${ref} and k.reminders_off_at is not null)`;

export async function saveCart(c: { id: string; email: string; name?: string; phone?: string; items: CartSnapshotItem[]; total?: number; customerId?: string }) {
  if (!EMAIL.test(c.email) || !/^[\w-]{16,64}$/.test(c.id) || !c.items.length) return;
  const sql = await db();
  const email = c.email.trim().toLowerCase();
  await sql`insert into s2g_carts (id, email, name, phone, items, total, customer_id)
    values (${c.id}, ${email}, ${c.name || null}, ${c.phone || null}, ${JSON.stringify(c.items)}::jsonb, ${c.total ?? null}, ${c.customerId ?? null})
    on conflict (id) do update set email = excluded.email, name = excluded.name, phone = excluded.phone, items = excluded.items, total = excluded.total,
      customer_id = coalesce(excluded.customer_id, s2g_carts.customer_id), updated_at = now()
    where s2g_carts.sent_at is null and s2g_carts.converted_order is null`;
}

/** An order was placed: no "you forgot" e-mail for this person. */
export async function markCartConverted(email: string | undefined, orderId: string) {
  if (!email) return;
  const sql = await db();
  await sql`update s2g_carts set converted_order = ${orderId} where lower(email) = ${email.trim().toLowerCase()} and converted_order is null`;
}

/**
 * The saved cart's lines with the card name of each bot line, derived here from its slug (stamp-bot/card-name.ts): the
 * cart came from the browser, so a name in it is never printed. A line not made on the bot card gets none.
 */
export function withCardNames(items: CartSnapshotItem[]): CartSnapshotItem[] {
  // undefined, not the browser's, when there is none: JSON drops it
  return items.map((i) => ({ ...i, cardName: lineCardName(i.productSlug, i.design) || undefined }));
}

export async function getCart(id: string): Promise<CartSnapshotItem[] | null> {
  if (!/^[\w-]{16,64}$/.test(id)) return null;
  const sql = await db();
  const [r] = await sql`select items from s2g_carts where id = ${id}`;
  // the restored cart names a bot stamp as the cart it came from did
  return r ? withCardNames(r.items as CartSnapshotItem[]) : null;
}

/**
 * "Don't send me reminders": every contact with this e-mail, at every customer, stops. When there is none yet, the
 * contact is made at the row's customer, or at a new customer for an old row that has none.
 */
export async function unsubscribeCart(id: string): Promise<boolean> {
  if (!/^[\w-]{16,64}$/.test(id)) return false;
  const sql = await db();
  const [r] = await sql`select email, customer_id from s2g_carts where id = ${id}`;
  if (!r) return false;
  const email = String(r.email).trim().toLowerCase();
  const off = await sql`update s2g_customer_contacts set reminders_off_at = coalesce(reminders_off_at, now())
    where kind = 'email' and value = ${email} returning id`;
  if (off.length) return true;
  const [owner] = r.customer_id ? await sql`select id from s2g_customers where id = ${String(r.customer_id)}` : [];
  if (owner) {
    await sql`insert into s2g_customer_contacts (customer_id, kind, value, reminders_off_at) values (${String(owner.id)}, 'email', ${email}, now())
      on conflict (customer_id, kind, value) do update set reminders_off_at = coalesce(s2g_customer_contacts.reminders_off_at, now())`;
  } else {
    await sql`with c as (insert into s2g_customers (id) values ('CUS-' || substr(md5(random()::text || clock_timestamp()::text), 1, 12)) returning id)
      insert into s2g_customer_contacts (customer_id, kind, value, reminders_off_at) select id, 'email', ${email}::text, now() from c`;
  }
  return true;
}

export async function listCarts(limit = 50) {
  const sql = await db();
  const rows = await sql.query(
    `select id, email, name, phone, items, total, updated_at, sent_at, converted_order, ${stopped('lower(email)')} as unsubscribed
     from s2g_carts order by updated_at desc limit $1`,
    [limit],
  );
  return rows.map((r) => ({
    id: String(r.id),
    email: String(r.email),
    name: (r.name as string) ?? '',
    phone: (r.phone as string) ?? '',
    items: (r.items as CartSnapshotItem[]).map((i) => `${i.productName}${i.quantity > 1 ? ` ×${i.quantity}` : ''}`).join(', '),
    total: r.total == null ? null : Number(r.total),
    updatedAt: new Date(r.updated_at as string).toISOString(),
    sentAt: r.sent_at ? new Date(r.sent_at as string).toISOString() : null,
    convertedOrder: (r.converted_order as string) ?? null,
    unsubscribed: !!r.unsubscribed,
  }));
}

export function cartEmail(c: { id: string; name?: string | null; items: CartSnapshotItem[]; total?: number | null }) {
  const restore = `${SITE.url}/cart/restore/?c=${encodeURIComponent(c.id)}`;
  const stop = `${SITE.url}/api/abandoned/stop/?c=${encodeURIComponent(c.id)}`;
  const name = first(c.name);
  const rows = withCardNames(c.items).map((i) => [`${lineName(i)}${i.size ? ` · ${i.size}` : ""}`, i.quantity > 1 ? `${i.quantity} יח׳` : '1 יח׳'] as [string, string]);
  return emailLayout({
    preheader: 'העיצוב שלך שמור – נשאר רק לסיים את ההזמנה',
    badge: '🛒 העגלה שלך מחכה',
    tone: 'orange',
    title: name ? `${name}, החותמת שלך כמעט מוכנה` : 'החותמת שלך כמעט מוכנה',
    body:
      emailP('ראינו שהתחלת הזמנה ולא סיימת – אולי משהו הפריע באמצע? שמרנו לך את העיצוב בדיוק כמו שהשארת אותו.') +
      emailDetails([...rows, ...(c.total ? ([['סה״כ', money(c.total)]] as [string, string][]) : [])]) +
      emailP('לחיצה אחת מחזירה אותך לקופה עם אותה עגלה. מרגע האישור החותמת מיוצרת תוך דקות.') +
      emailP(`יש שאלה או שמשהו לא עבד? כתבו לנו <a href="${SITE.whatsapp}" style="color:#12a150">בוואטסאפ</a> או חייגו <a href="${SITE.phoneHref}" style="color:#2457ff">${escapeHtml(SITE.phone)}</a> – נשמח לעזור לסיים.`),
    cta: { label: 'להשלמת ההזמנה', url: restore },
    note: `קיבלת את המייל כי התחלת הזמנה באתר. <a href="${stop}" style="color:#8a94a6">לא לשלוח לי תזכורות</a>`,
  });
}

let lastSweep = 0;

/** Send the reminders that are due. Safe to call often: throttled, and each reminder is claimed once. */
export async function sweepAbandoned(force = false): Promise<{ carts: number; payments: number }> {
  const done = { carts: 0, payments: 0 };
  if (!force && Date.now() - lastSweep < 60_000) return done;
  lastSweep = Date.now();
  const sql = await db();

  // 1) Carts left at checkout.
  const due = await sql.query(
    `update s2g_carts set sent_at = now()
     where id in (
       select id from s2g_carts
       where sent_at is null and converted_order is null and not ${stopped('lower(s2g_carts.email)')}
         and updated_at < now() - make_interval(mins => $1::int)
         and updated_at > now() - interval '2 days'
       order by updated_at limit 20
     ) and sent_at is null
     returning id, email, name, items, total`,
    [ABANDON_MINUTES],
  );
  for (const r of due) {
    const email = String(r.email);
    // An order for the same e-mail since the cart was saved means it wasn't abandoned.
    const orderId = await recentOrderForEmail(email, 3);
    if (orderId) {
      await sql`update s2g_carts set converted_order = ${orderId} where id = ${String(r.id)}`;
      continue;
    }
    try {
      await sendMail({ to: [email], subject: 'שכחת משהו? החותמת שלך מחכה לך 🛒', html: cartEmail({ id: String(r.id), name: r.name as string, items: r.items as CartSnapshotItem[], total: r.total == null ? null : Number(r.total) }) });
      done.carts++;
    } catch (e) {
      console.error('[abandoned] cart mail', email, e);
      await sql`update s2g_carts set sent_at = null where id = ${String(r.id)}`;
    }
  }

  // 2) Card orders created but never paid (live, card, with an e-mail, 20 minutes to 2 days old, no reminder sent).
  // Newest first: one reminder per person, for their latest unpaid order only.
  const pending = await dueReminderOrders({ minutes: ABANDON_MINUTES, limit: 50 });
  const seen = new Set<string>();
  for (const o of pending) {
    if (!o.customer.email) continue;
    const email = o.customer.email.toLowerCase();
    const [{ stop }] = await sql.query(`select ${stopped('$1')} as stop`, [email.trim()]);
    // Already reminded about another order, or paid a later one (a retry that went through).
    const dup = seen.has(email) || (await hasLaterPaidOrReminded(email, o.id));
    seen.add(email);
    // A reminder that should not go out is simply not claimed (R13); the next sweep looks again.
    if (stop || dup) continue;
    // One reminder ever: a failed one is not claimed again.
    const claimed = await claimMessages(o.id, [{ key: REMINDER, event: REMINDER, recipient: 'customer', channel: 'email', address: o.customer.email }], { retryFailed: false });
    if (!claimed.includes(REMINDER)) continue;
    try {
      await sendMail({
        to: [o.customer.email],
        subject: `ההזמנה ${o.id} מחכה לתשלום`,
        html: emailLayout({
          preheader: 'ההזמנה והעיצוב שמורים – נשאר רק לשלם',
          badge: '⏳ ממתין לתשלום',
          tone: 'orange',
          title: `${first(o.customer.name) || 'היי'}, נשאר רק צעד אחד`,
          body:
            emailP('ההזמנה שלך נשמרה אבל התשלום עוד לא הושלם. ברגע שהתשלום יאושר, החותמת נכנסת לייצור.') +
            emailDetails([...o.items.map((i) => [`${lineName(i)} · ${i.size}${i.quantity > 1 ? ` × ${i.quantity}` : ''}`, money(i.total)] as [string, string]), ['סה״כ לתשלום', money(o.total)], ['מספר הזמנה', o.id]]) +
            emailP(`משהו לא עבד בתשלום? כתבו לנו <a href="${SITE.whatsapp}" style="color:#12a150">בוואטסאפ</a> – נסדר יחד.`),
          cta: { label: 'להשלמת התשלום', url: trackingLink(o) },
        }),
      });
      done.payments++;
      await finishMessages(o.id, [{ key: REMINDER, status: 'sent' }]);
    } catch (e) {
      console.error('[abandoned] payment mail', o.id, e);
      await finishMessages(o.id, [{ key: REMINDER, status: 'failed', error: (e instanceof Error ? e.message : String(e)).slice(0, 500) }]);
    }
  }
  await checkPaymentsAlive().catch((e) => console.error('[payment-log] alive', e));
  return done;
}
