/**
 * A stamp that was ordered is frozen: the order keeps the drawing the server made when it was created, and the
 * production files come from that drawing, whatever the engine draws later. A cart line or a card whose drawing is
 * no longer the one the customer saw is not ordered. "The engine changed" is played here by a drawForm that draws
 * every form in the other font from the moment the test says so. No model.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Design } from '@/designer/types';

const ctl = vi.hoisted(() => ({ changed: false, calls: 0 }));

vi.mock('@/stamp-bot/draw', async (load) => {
  const real = await load<typeof import('@/stamp-bot/draw')>();
  type Form = Parameters<typeof real.drawForm>[0];
  const drawForm = (f: Form) => {
    ctl.calls++;
    return real.drawForm(ctl.changed ? { ...f, font: f.font === 'serif' ? 'sans' : 'serif' } : f);
  };
  // until the drawer has its own: every size whose pinned drawing is ok
  const { KINDS, sizeName } = await import('@/stamp-bot/kinds');
  const own = (real as { fitSizes?: (f: Form) => string[] }).fitSizes;
  const fitSizes = own ?? ((f: Form) => KINDS[f.kind].sizes.map(sizeName).filter((s) => real.drawForm({ ...f, size: s }).ok));
  return { ...real, drawForm, fitSizes };
});
vi.mock('@/server/settings', () => ({ ensureSettings: async () => undefined }));
vi.mock('@/server/notifications', () => ({ notify: async () => [] }));

const { designerModelForProduct } = await import('@/designer/models');
const { getProduct } = await import('@/lib/content');
const { cleanForm } = await import('@/stamp-bot/form');
const { STAMP_CHANGED, drawingHash, toStamp } = await import('@/stamp-bot/card');
const { LINE_CHANGED, botForm, botLine } = await import('@/stamp-bot/order');
const { convert, renderBot } = await import('@/stamp-bot/production');
const { drawForm } = await import('@/stamp-bot/draw');
const { CheckoutError, applyOrderEdit, checkoutSchema, createOrder } = await import('@/server/orders/service');
const { runProductionEngine } = await import('@/server/production-engine');
const { getStore } = await import('@/server/store');

const SLUG = 'חותמת-פרינט-20';

function form(lines = ['יוסי כהן', 'רואה חשבון', 'רחוב הרצל 12, תל אביב']) {
  const model = designerModelForProduct(getProduct(SLUG)!)!;
  return JSON.stringify(cleanForm({ tmpl: 'written', kind: 'rect', size: `${model.width}x${model.height}`, written: lines.map((text, i) => ({ text, level: i === 0 ? 1 : 3 })) }));
}

function line(f = form()) {
  const l = botLine({ form: f, slug: SLUG, ink: 'black', quantity: 1 });
  if (typeof l === 'string') throw new Error(l);
  return l;
}

const input = (designs: Design[]) =>
  checkoutSchema.parse({
    idempotencyKey: `test-${crypto.randomBytes(6).toString('hex')}`,
    customer: { name: 'בדיקה בדיקה', phone: '0501234567' },
    shipping: { method: 'pickup' },
    items: designs.map((design) => ({ productSlug: SLUG, design, ink: design.inkColor, quantity: 1 })),
  });

const meta = { orderId: 'ORD-TEST-0002', customer: 'בדיקה', productName: 'פרינט 20', productId: SLUG, ink: 'black', quantity: 1, designVersion: 'DV-test' };
const geometry = (design: Design) => JSON.stringify(renderBot(design).items.map((i) => (i.kind === 'path' ? i.path : null)));

const saved: Record<string, string | undefined> = {};
let dir = '';
const CLEAR = ['DATABASE_URL', 'POSTGRES_URL', 'NEON_DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'RESEND_API_KEY', 'SMTP_HOST', 'GREEN_API_INSTANCE', 'MANUAL_PAYMENT_AUTO_PRODUCTION', 'VERCEL'];

beforeAll(() => {
  // local files in a temp dir, manual payment, nothing sent anywhere
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-frozen-'));
  const keys = [...CLEAR, 'DATA_DIR', 'PAYMENT_PROVIDER', ...Object.keys(process.env).filter((k) => /_(DATABASE_URL|POSTGRES_URL)/.test(k))];
  for (const k of keys) saved[k] = process.env[k];
  for (const k of keys) delete process.env[k];
  process.env.DATA_DIR = dir;
  process.env.PAYMENT_PROVIDER = 'manual';
});

afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  ctl.changed = false;
});

describe('the order keeps the drawing made when it was created', () => {
  it('stored with the line, and the production files come from it after the engine changed', async () => {
    const l = line();
    const order = await createOrder(input([l.design]));
    const stored = order.items[0].design;
    expect(stored.bot?.svg).toBe(l.previewSvg);
    expect(stored.bot?.form).toBe(l.design.bot!.form);
    expect(stored.bot?.hash).toBe(l.design.bot!.hash);
    expect(order.items[0].preflight.ready).toBe(true);
    const before = await runProductionEngine(stored, meta);

    ctl.changed = true;
    ctl.calls = 0;
    const after = await runProductionEngine(stored, meta);
    expect(ctl.calls).toBe(0); // the form is never drawn again
    expect(after.bundle.productionSvg).toBe(before.bundle.productionSvg);
    expect(after.preflight.ready).toBe(true);
    // the same form without its frozen drawing would now come out otherwise: the engine really changed
    expect(geometry({ ...stored, bot: { form: stored.bot!.form } })).not.toBe(geometry(stored));
  }, 60_000);

  it('an order with no stored drawing (from before) is drawn from its form, as it always was', () => {
    const l = line();
    ctl.changed = true;
    ctl.calls = 0;
    const old: Design = { ...l.design, bot: { form: l.design.bot!.form } };
    expect(geometry(old)).toBe(JSON.stringify(convert(drawForm(botForm(old)).svg, old.shape).items.map((i) => (i.kind === 'path' ? i.path : null))));
    expect(ctl.calls).toBeGreaterThan(0);
  });

  it('a drawing sent by the browser is never stored: the schema drops it, and createOrder writes its own', async () => {
    const l = line();
    const evil: Design = { ...l.design, bot: { ...l.design.bot!, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 140"></svg>' } };
    const parsed = input([evil]);
    expect((parsed.items[0].design as unknown as Design).bot).toEqual({ form: l.design.bot!.form, hash: l.design.bot!.hash });
    // even past the schema, the server's own drawing is what is kept
    const raw = { ...parsed, items: [{ ...parsed.items[0], design: evil }] } as unknown as Parameters<typeof createOrder>[0];
    const order = await createOrder(raw);
    expect(order.items[0].design.bot?.svg).toBe(l.previewSvg);
  }, 60_000);
});

describe('a cart line knows the drawing that was approved', () => {
  it('a line whose drawing changed since it went into the cart is refused at checkout, on its own line', async () => {
    const before = line();
    ctl.changed = true;
    const now = line(); // put in the cart after the change: the drawing it was put in with is today's
    const err = await createOrder(input([now.design, before.design])).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(CheckoutError);
    expect(err).toMatchObject({ message: LINE_CHANGED, line: 1 });
  }, 60_000);

  it('a line that matches goes through, and so does a line from before hashes', async () => {
    const before = line();
    ctl.changed = true;
    const now = line();
    expect((await createOrder(input([now.design]))).items[0].design.bot?.svg).toBe(now.previewSvg);
    const noHash: Design = { ...before.design, bot: { form: before.design.bot!.form } };
    const order = await createOrder(input([noHash]));
    expect(order.items[0].design.bot?.svg).toBe(now.previewSvg); // frozen as drawn today, as such a line was always drawn
  }, 60_000);

  it('the order route tells which line', async () => {
    const before = line();
    ctl.changed = true;
    const { POST } = await import('@/app/api/orders/route');
    const body = { ...input([before.design]) };
    const res = await POST(new Request('http://x/api/orders/', { method: 'POST', headers: { 'x-forwarded-for': String(Math.random()) }, body: JSON.stringify(body) }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: LINE_CHANGED, line: 0 });
  }, 60_000);

  it('"continue to order": a card whose drawing changed is refused with the sentence and the drawing as it is now', async () => {
    const { orderLines } = await import('@/stamp-bot/api');
    const s = toStamp(JSON.parse(form()));
    expect(s.hash).toBe(drawingHash(s.svg));
    ctl.changed = true;
    const ask = { id: 'c1', form: s.form, slug: SLUG, ink: s.ink, quantity: 1 };
    const res = await orderLines([{ ...ask, hash: s.hash }]);
    expect(res.err).toBe(true);
    if (!res.err) return;
    expect(res.cards).toHaveLength(1);
    const miss = res.cards![0];
    expect(miss.msg).toBe(STAMP_CHANGED);
    expect(miss.stamp?.svg).not.toBe(s.svg);
    expect(miss.stamp?.hash).toBe(drawingHash(miss.stamp!.svg));
    // ordered again from the card that now shows the new drawing: it goes through
    const again = await orderLines([{ ...ask, hash: miss.stamp!.hash }]);
    expect(again.err).toBe(false);
    if (!again.err) expect(again.lines[0].previewSvg).toBe(miss.stamp!.svg);
    // an ask with no hash (a page from before) is not compared, as before
    expect((await orderLines([ask])).err).toBe(false);
  }, 60_000);
});

describe('editing an order in the admin', () => {
  it('does not redraw a frozen bot line: its files are rebuilt from the stored drawing', async () => {
    const order = await createOrder(input([line().design]));
    const it0 = order.items[0];
    const file = it0.files.find((f) => f.kind === 'production-svg')!;
    const store = getStore();
    const was = Buffer.from((await store.getFile(file.path))!.data).toString('utf8');

    ctl.changed = true;
    ctl.calls = 0;
    const changes = await applyOrderEdit(order, { customer: { name: 'בדיקה בדיקה', phone: '0501234567' }, shipping: { method: 'pickup' }, items: [{ id: '1', quantity: 3, ink: 'blue' }] }, 'admin');
    expect(changes.length).toBeGreaterThan(0);
    expect(ctl.calls).toBe(0);
    const edited = order.items[0];
    expect(edited.design.bot?.svg).toBe(it0.design.bot?.svg);
    expect(edited.preflight.ready).toBe(true);
    const now = edited.files.find((f) => f.kind === 'production-svg')!;
    expect(Buffer.from((await store.getFile(now.path))!.data).toString('utf8')).toBe(was);
  }, 60_000);
});
