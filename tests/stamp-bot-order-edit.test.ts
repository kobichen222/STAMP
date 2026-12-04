/**
 * Stage 5 of "the bot draws every stamp the shop sells": staff replace one line of a stored order with a stamp from the
 * bot's card (service.ts replaceItemBot, the admin action saveOrderItemBot). Only the card's ask goes in; the product,
 * size, price, date window and frozen drawing are the server's, and the production side follows the order's status.
 * The line keeps its id; its rev goes up, and its files live under the new rev. No test here calls the model.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { designerModelForProduct, formatSize } from '@/designer/models';
import type { Design, TextElement } from '@/designer/types';
import { getProduct } from '@/lib/content';
import { lineInputFor, quoteLine } from '@/lib/pricing';
import { ART_LOST } from '@/stamp-bot/art';
import { STAMP_CHANGED, drawingHash, toStamp } from '@/stamp-bot/card';
import type { LineAsk } from '@/stamp-bot/card-types';
import { botLine } from '@/stamp-bot/order';
import { openedCard } from '@/components/home/stamp-box-store';
import { applyStatus, checkoutSchema, createOrder, loadOrder, pricingRulesFor, replaceItemBot } from '@/server/orders/service';
import type { Order, OrderStatus } from '@/server/orders/types';
import { OrderConflictError } from '@/server/store/orders';
import { getStore } from '@/server/store';
import { ADMIN_COOKIE, createAdminToken } from '@/server/admin-auth';
import { useTestDatabase } from './helpers/test-db';

// the admin action reads the staff cookie and revalidates pages: both are Next's, stood in for here
let cookie: string | undefined;
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (name === ADMIN_COOKIE && cookie ? { name, value: cookie } : undefined) }) }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));

const PRINT_20 = 'חותמת-פרינט-20'; // 38x14
const PRINT_30 = 'חותמת-פרינט-30'; // 47x18
const PRINT_S = 'print-s-200'; // 41x24, a plain rect product
const DATER = 'dater-c-4124'; // 41x24 dater
const LINK = 'https://stamp2go.co.il/m';

const written = (texts: string[], extra: Record<string, unknown> = {}) => ({ tmpl: 'written', kind: 'rect', written: texts.map((text, i) => ({ text, level: i ? 3 : 1 })), ...extra });

function sizeOf(slug: string) {
  const m = designerModelForProduct(getProduct(slug)!)!;
  return `${m.width}x${m.height}`;
}

/** What the card sends on "שמירה בהזמנה": the form and drawing hash of the stamp it shows, on one of its bodies. */
function askOf(raw: Record<string, unknown>, slug: string, ink = 'black'): LineAsk {
  const s = toStamp({ ...raw, color: ink });
  return { form: s.form, slug, ink: s.ink, quantity: 1, hash: s.hash };
}

/** The form the line keeps: the card's, pinned to the size and look it was drawn in (botLine), as a cart line keeps it. */
function pinned(ask: LineAsk): string {
  const l = botLine(ask);
  if (typeof l === 'string') throw new Error(l);
  return l.design.bot!.form;
}

const TEXT = ['יוסי כהן', 'רואה חשבון'];
// one of the 12 main bodies: drawn in its size. any other product: chosen in advance (form.on), as from its page
const MAIN = [PRINT_20, PRINT_30];
const askOn = (slug: string, texts = TEXT, ink = 'black') => askOf(written(texts, MAIN.includes(slug) ? { size: sizeOf(slug) } : { on: slug }), slug, ink);

/** Replaces the first line of the stored order `o` (its id and rev as the page saw them). */
const replaceFirst = (o: Order, ask: LineAsk) => replaceItemBot(o.id, o.items[0].id, o.items[0].rev, ask, 'admin');

/** Staff put the order on `status` by hand (the order as stored, after it). */
const putOn = async (o: Order, status: OrderStatus) => (await applyStatus(o, status, 'admin', undefined, { force: true })).order;

describe('replacing an order line through the bot', () => {
  useTestDatabase();
  const saved: Record<string, string | undefined> = {};
  const CLEAR = ['RESEND_API_KEY', 'SMTP_HOST', 'GREEN_API_INSTANCE', 'MANUAL_PAYMENT_AUTO_PRODUCTION', 'VERCEL', 'ADMIN_SECRET', 'ADMIN_PASSWORD'];

  beforeAll(() => {
    // A database of this file, manual payment (the order is prepared for production at once), nothing sent anywhere.
    const keys = [...CLEAR, 'PAYMENT_PROVIDER'];
    for (const k of keys) saved[k] = process.env[k];
    for (const k of keys) delete process.env[k];
    process.env.PAYMENT_PROVIDER = 'manual';
    process.env.ADMIN_SECRET = 'order-edit-test-secret';
  });

  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  /** A stored order with one line of `design` on `slug`, three of it and one ink bottle. */
  async function orderOf(slug: string, design: Design, ink: string): Promise<Order> {
    return createOrder(
      checkoutSchema.parse({
        idempotencyKey: `test-${crypto.randomBytes(6).toString('hex')}`,
        customer: { name: 'בדיקה בדיקה', phone: '0501234567' },
        shipping: { method: 'pickup' },
        items: [{ productSlug: slug, design, ink, quantity: 3, addons: { 'ink-bottle': 1 } }],
      }),
    );
  }

  /** A stored order with one bot line on `slug`, three of it and one ink bottle. */
  async function orderWith(slug: string, ask: LineAsk = askOn(slug)): Promise<Order> {
    const l = botLine(ask);
    if (typeof l === 'string') throw new Error(l);
    return orderOf(l.productSlug, l.design, l.ink);
  }

  async function expectedLine(slug: string, o: Order, i = 0) {
    const it = o.items[i];
    return quoteLine(lineInputFor({ basePrice: getProduct(slug)!.price, quantity: it.quantity, design: it.design, ink: it.ink, body: it.bodyColor, addons: it.addons }), await pricingRulesFor());
  }

  it('a bot line replaced by the same stamp with other text: new form, a drawing frozen by the server, new version, price, one audit entry', async () => {
    const o = await orderWith(PRINT_20);
    const old = o.items[0];
    const ask = askOn(PRINT_20, ['דנה לוי', 'עורכת דין'], 'blue');
    const audits = o.audit.length;
    const after = await replaceFirst(o, ask);
    const it = after.items[0];
    // the line keeps its id; its rev goes up and its files live under the new rev
    expect(it.id).toBe(old.id);
    expect(it.rev).toBe(old.rev + 1);
    expect(it.files.length).toBeGreaterThan(0);
    for (const f of it.files) expect(f.path.startsWith(`${o.id}/${it.id}.${it.rev}/`)).toBe(true);
    expect(it.design.bot!.form).toBe(pinned(ask));
    expect(it.design.bot!.form).toContain('דנה לוי');
    // the drawing is the server's, the very one the card showed
    expect(it.design.bot!.svg).toBeTruthy();
    expect(drawingHash(it.design.bot!.svg!)).toBe(ask.hash);
    expect(it.ink).toBe('blue');
    expect(it.design.inkColor).toBe('blue');
    expect(it.designVersionId).not.toBe(old.designVersionId);
    // the hash of the drawing as the service built it; jsonb reorders its keys, so it is not recomputed from the stored one
    expect(it.designVersionId).toMatch(/^DV-[0-9a-f]{12}$/);
    // the line keeps its quantity and extras; the price is recalculated (blue ink costs more)
    expect(it.quantity).toBe(3);
    expect(it.addons).toEqual({ 'ink-bottle': 1 });
    const q = await expectedLine(PRINT_20, after);
    expect(it.total).toBe(q.total);
    expect(it.total).toBeGreaterThan(old.total);
    expect(after.total).toBeGreaterThan(0);
    const mine = after.audit.slice(audits).filter((a) => a.action === 'design_edited');
    expect(mine).toHaveLength(1);
    expect(mine[0].note).toContain('הוחלף דרך הצ׳אט');
    expect(mine[0].note).not.toContain('עוצב קודם בעורך');
    expect(mine[0].note).toContain('סה״כ');
    // still ready: no dater, and the files were rebuilt
    expect(after.status).toBe('READY_FOR_PRODUCTION');
    expect(it.preflight.ready).toBe(true);
    // the stored order is the one returned
    expect((await loadOrder(o.id))!.items[0].design.bot!.form).toBe(pinned(ask));
  }, 60_000);

  it('a line designed in the old editor is replaced by a bot stamp, and the audit says so', async () => {
    const l = botLine(askOn(PRINT_20));
    if (typeof l === 'string') throw new Error(l);
    // the line as the old editor saved it: elements, no bot form
    const text: TextElement = { id: 't1', type: 'text', x: 19, y: 7, rotation: 0, text: 'שלום', font: 'heebo', bold: false, size: 10, align: 'center', letterSpacing: 0, lineHeight: 1.2, maxWidth: 0 };
    const editor: Design = { ...l.design, elements: [text] };
    delete editor.bot;
    const o = await orderOf(PRINT_20, editor, l.ink);
    expect(o.items[0].design.bot).toBeUndefined();
    const ask = askOn(PRINT_20, ['דנה לוי']);
    const after = await replaceFirst(o, ask);
    const it = after.items[0];
    expect(it.design.elements).toEqual([]);
    expect(it.design.bot!.form).toBe(pinned(ask));
    expect(drawingHash(it.design.bot!.svg!)).toBe(ask.hash);
    expect(after.audit.filter((a) => a.action === 'design_edited').at(-1)!.note).toContain('עוצב קודם בעורך');
  }, 60_000);

  it('another product through the card (print 20 -> print 30): product, size and price follow it', async () => {
    const o = await orderWith(PRINT_20);
    const before = o.items[0].total;
    const after = await replaceFirst(o, askOn(PRINT_30));
    const it = after.items[0];
    const p30 = getProduct(PRINT_30)!;
    const m30 = designerModelForProduct(p30)!;
    expect(it.productSlug).toBe(PRINT_30);
    expect(it.productName).toBe(p30.title);
    expect(it.size).toBe(formatSize(m30));
    expect([it.width, it.height]).toEqual([m30.width, m30.height]);
    expect([it.design.width, it.design.height]).toEqual([m30.width, m30.height]);
    expect(it.total).toBe((await expectedLine(PRINT_30, after)).total);
    expect(it.total).not.toBe(before);
    expect(after.audit.filter((a) => a.action === 'design_edited').at(-1)!.note).toContain(`מוצר: ${p30.title}`);
  }, 60_000);

  it('a page opened before another change (an old rev) is refused, and nothing is written', async () => {
    const o = await orderWith(PRINT_20);
    await replaceFirst(o, askOn(PRINT_20, ['דנה לוי']));
    const stored = JSON.stringify(await loadOrder(o.id));
    // the same page again: it still holds the line's first rev
    await expect(replaceFirst(o, askOn(PRINT_20, ['משה']))).rejects.toBeInstanceOf(OrderConflictError);
    expect(JSON.stringify(await loadOrder(o.id))).toBe(stored);
  }, 60_000);

  describe('refused, and the order is left as it was', () => {
    const NOT_ON = 'הדגם הזה לא זמין לחותמת במידה הזו.';
    const UNREADABLE = 'לא הצלחנו לקרוא את החותמת. נסו ליצור אותה שוב.';
    const refusals: [string, () => LineAsk, string][] = [
      ['a QR stamp on print 20', () => askOf(written(['פיצה הגפן'], { qr: LINK }), PRINT_20), NOT_ON],
      ['a plain stamp on a dater', () => ({ ...askOn(PRINT_S, TEXT), slug: DATER }), NOT_ON],
      ['a drawing attached that is not in the store', () => askOf(written(TEXT, { size: sizeOf(PRINT_20), art: 'a'.repeat(32) }), PRINT_20), ART_LOST],
      ['a hash that is not the drawing\'s', () => ({ ...askOn(PRINT_20, ['דנה לוי']), hash: '0123456789abcdef' }), STAMP_CHANGED],
      ['no hash at all', () => ({ ...askOn(PRINT_20, ['דנה לוי']), hash: undefined }), UNREADABLE],
      ['an unreadable form', () => ({ ...askOn(PRINT_20), form: '{not json' }), UNREADABLE],
    ];
    for (const [name, make, why] of refusals) {
      it(name, async () => {
        const o = await orderWith(PRINT_20);
        const ask = make();
        const snapshot = JSON.stringify(await loadOrder(o.id));
        await expect(replaceFirst(o, ask)).rejects.toThrow(why);
        expect(JSON.stringify(await loadOrder(o.id))).toBe(snapshot);
      }, 60_000);
    }

    it('an item that is not there', async () => {
      const o = await orderWith(PRINT_20);
      const snapshot = JSON.stringify(await loadOrder(o.id));
      await expect(replaceItemBot(o.id, '2', 1, askOn(PRINT_20), 'admin')).rejects.toThrow('פריט לא נמצא');
      await expect(replaceItemBot(o.id, '0', 1, askOn(PRINT_20), 'admin')).rejects.toThrow('פריט לא נמצא');
      expect(JSON.stringify(await loadOrder(o.id))).toBe(snapshot);
    }, 60_000);
  });

  describe('the production side follows the status', () => {
    it('a dater line makes an order that is ready but not yet made wait for the customer\'s approval', async () => {
      const o = await orderWith(PRINT_S);
      expect(o.status).toBe('READY_FOR_PRODUCTION');
      const after = await replaceFirst(o, askOn(DATER));
      const it = after.items[0];
      expect(it.productSlug).toBe(DATER);
      expect(it.design.dateBand).toBe(true);
      expect(it.profileId).toBe('dater');
      expect(after.status).toBe('AWAITING_APPROVAL');
    }, 60_000);

    it('an order with a file error goes through the full preflight again', async () => {
      const o = await putOn(await orderWith(PRINT_S), 'PRODUCTION_FILE_ERROR');
      expect(o.status).toBe('PRODUCTION_FILE_ERROR');
      expect((await replaceFirst(o, askOf(written(TEXT, { on: DATER }), DATER))).status).toBe('AWAITING_APPROVAL');
      const o2 = await putOn(await orderWith(PRINT_20), 'PRODUCTION_FILE_ERROR');
      expect((await replaceFirst(o2, askOn(PRINT_20, ['דנה לוי']))).status).toBe('READY_FOR_PRODUCTION');
    }, 60_000);

    it('the files are rebuilt from the new drawing when the order had files; an order in production stays in production', async () => {
      const made = await orderWith(PRINT_20);
      expect(made.items[0].files.length).toBeGreaterThan(0);
      const o = await putOn(made, 'IN_PRODUCTION');
      expect(o.status).toBe('IN_PRODUCTION');
      const ask = askOn(PRINT_20, ['דנה לוי', 'עורכת דין']);
      const after = await replaceFirst(o, ask);
      const it = after.items[0];
      expect(after.status).toBe('IN_PRODUCTION');
      const meta = it.files.find((f) => f.kind === 'metadata');
      expect(meta).toBeDefined();
      expect(meta!.path.startsWith(`${o.id}/${it.id}.${it.rev}/`)).toBe(true);
      const file = await getStore().getFile(meta!.path);
      const md = JSON.parse(Buffer.from(file!.data).toString('utf8')) as { design: Design };
      expect(md.design.bot?.form).toBe(pinned(ask));
      expect(md.design.bot?.svg).toBe(it.design.bot!.svg);
      expect(it.preflight.ready).toBe(true);
    }, 60_000);

    it('an order not paid yet keeps its status and gets no files: the payment runs the preflight', async () => {
      // manual payment without the production run: the order waits for its payment, with no files
      process.env.MANUAL_PAYMENT_AUTO_PRODUCTION = 'false';
      let o: Order;
      try {
        o = await orderWith(PRINT_20);
      } finally {
        delete process.env.MANUAL_PAYMENT_AUTO_PRODUCTION;
      }
      expect(o.status).toBe('PAYMENT_PENDING');
      expect(o.items[0].files).toEqual([]);
      const after = await replaceFirst(o, askOf(written(TEXT, { on: DATER }), DATER));
      expect(after.status).toBe('PAYMENT_PENDING');
      expect(after.items[0].files).toEqual([]);
      expect(after.items[0].design.dateBand).toBe(true);
    }, 60_000);
  });

  describe('the admin action', () => {
    it('refuses anyone who is not an admin, and saves for an admin', async () => {
      const { saveOrderItemBot } = await import('@/app/admin/order-edit-actions');
      const o = await orderWith(PRINT_20);
      const { id, rev } = o.items[0];
      const ask = askOn(PRINT_20, ['דנה לוי']);
      cookie = undefined;
      await expect(saveOrderItemBot(o.id, id, rev, ask)).rejects.toThrow('unauthorized');
      cookie = await createAdminToken('production');
      await expect(saveOrderItemBot(o.id, id, rev, ask)).rejects.toThrow('unauthorized');
      expect((await loadOrder(o.id))!.items[0].design.bot!.form).not.toBe(pinned(ask));

      cookie = await createAdminToken('admin');
      const r = await saveOrderItemBot(o.id, id, rev, ask);
      expect(r.ok).toBe(true);
      const stored = (await loadOrder(o.id))!;
      expect(stored.items[0].design.bot!.form).toBe(pinned(ask));
      // a refusal comes back as the action's error, and nothing is stored
      const bad = await saveOrderItemBot(o.id, id, stored.items[0].rev, { ...askOn(PRINT_20, ['משה']), hash: '0123456789abcdef' });
      expect(bad.ok).toBe(false);
      expect((await loadOrder(o.id))!.items[0].design.bot!.form).toBe(pinned(ask));
      cookie = undefined;
    }, 60_000);
  });
});

describe('the box of one order line', () => {
  it('opens the line\'s stamp as a card to redraw (lineStamp), with the line\'s model and quantity', () => {
    const c = openedCard({ form: '{"tmpl":"written"}', ink: 'blue', body: PRINT_20, qty: 4 }, 'k1', 'g1');
    expect(c).toMatchObject({ id: 'k1', group: 'g1', msgs: [], stamp: null, body: PRINT_20, qty: 4, busy: false, inking: false, panel: null });
    expect(c.restore).toEqual({ form: '{"tmpl":"written"}', ink: 'blue', unpin: true });
    expect(c.line).toBeUndefined(); // no cart line to replace
  });
});
