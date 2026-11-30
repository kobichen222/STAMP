/**
 * The form carries the product (stage 1 of "the bot draws every stamp the shop sells"): a product picked in advance
 * (form.on) or a family named in words (form.family). Every product of the catalog either draws and makes production
 * geometry, or is refused for a plain drawing; a form with neither field draws exactly what it drew before; `on` survives
 * the redraws that need no model and a cart line built on it goes only on its own product (or its family's on the same
 * surface); the small round stamps hold two short lines readably. No test here calls the model.
 */
import { createHash } from 'node:crypto';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { designerModelForProduct } from '@/designer/models';
import type { Design } from '@/designer/types';
import { getProduct, visibleProducts } from '@/lib/content';
import { cleanForm, structure, type Form, type Msg } from '@/stamp-bot/form';
import { extractSystem } from '@/stamp-bot/prompt';
import { dropped } from '@/stamp-bot/check';
import { runTurn } from '@/stamp-bot/turn';
import { drawForm, fitSizes, surfacesOf } from '@/stamp-bot/draw';
import { MIN_CAP, minFont, readable } from '@/stamp-bot/draw/kit';
import { ROUND } from '@/stamp-bot/draw/seal';
import { reframed, reinked, resized, retyped, toStamp, unpinned } from '@/stamp-bot/card';
import { checkBotDesign, botLine, orderableOn } from '@/stamp-bot/order';
import { botPreflight, renderBot } from '@/stamp-bot/production';
import { cardName, drawable, familyBodies, families, familyOf, markOf, onBodies, productSurface } from '@/stamp-bot/families';
import { KINDS } from '@/stamp-bot/kinds';
import { BODY_IDS, bodyById } from '@/stamp-bot/bodies';
import type { Stamp } from '@/stamp-bot/card-types';
import { CheckoutError, checkoutSchema, createOrder } from '@/server/orders/service';
import { FIXED } from './stamp-bot-fixed-forms';

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const word = (on: string, extra: Record<string, unknown> = {}) => cleanForm({ tmpl: 'written', written: [{ text: 'שלום', level: 1 }], on, ...extra });
const lines = (texts: string[], extra: Record<string, unknown> = {}) => ({ tmpl: 'written', written: texts.map((text, i) => ({ text, level: i ? 3 : 1 })), ...extra });
// the body the card selects on a stamp: the first of the size and layout drawn, else the first (as the card's pickBody)
const selectedBody = (s: Stamp) => {
  const layout = s.band ? 'date' : s.kind === 'status' ? 'rect' : s.kind;
  return s.bodies.find((b) => b.size === s.size && (!b.kind || b.kind === layout)) ?? s.bodies[0];
};

const PRINT_S = 'print-s-200';
const DATER = 'dater-c-4124'; // 41x24 like PRINT S-200, a dater
const PEN = 'חותמת-עט-כסף-קלאסי';
const BOOKS_ROUND = 'חותמת-לספרים-עגולה-30';
const R530 = 'print-r-530'; // round 30 like the round books stamp, one of the 12 bodies

// the drawings of FIXED (tests/stamp-bot-fixed-forms.ts), hashed with the drawer as it was before the form carried a
// product (2026-11-30, before draw/index.ts walked surfaces and seal.ts laid the small round stamp)
const BEFORE: Record<string, string> = {
  'rect lawyer auto': '6c7d67d5557823e4',
  'rect classic framed': '73b59987740d3c0b',
  'rect icon left 38x14': '8b7591cc18814738',
  'rect long 75x36': 'b914e6705825111d',
  'rect dense pinned 38x14': 'e18f9a26b4498199',
  'round company modern': 'cb7ddacafdf8c6bb',
  'round icon sides': 'ff5be25fa49d3200',
  'round icon center 30x30': '6de7d9481b2ffb15',
  'square employee auto': 'e5689aa94c493eff',
  'status paid with a date': '98ee32dd406cb5f6',
};
// the forms of FIXED whose automatic size moved when the row rule gave way to the ideal letter height (2026-12-01):
// pinned to the size they came out in before, they lay exactly as before. [the size before, the size 'auto' gives now]
const MOVED: Record<string, [string, string]> = {
  'rect lawyer auto': ['38x14', '47x18'],
  'round company modern': ['30x30', '40x40'],
  'round icon sides': ['30x30', '40x40'],
  'status paid with a date': ['47x18', '38x14'],
};

describe('the families come from the catalog', () => {
  it('PRINT S, the daters, the pens, the books stamps, the wedding stamp and the QR stamps, each named for the screen', () => {
    const got = Object.fromEntries(families().map((f) => [f.key, f.label]));
    expect(got).toEqual({ 'cat-25': 'PRINT S', 'cat-28': 'חותמת תאריך', 'cat-30': 'עט חותמת', 'cat-31': 'חותמת לספרים', 'cat-33': 'חותמת חתונה', 'cat-36': 'חותמת QR' });
  });

  it('the surfaces of a family are its products sizes, small to big', () => {
    const pens = families().find((f) => f.key === 'cat-30')!;
    expect(pens.surfaces).toEqual([{ kind: 'rect', size: { w: 35, h: 7 } }]);
    const books = families().find((f) => f.key === 'cat-31')!;
    expect(books.surfaces.map((s) => `${s.kind} ${s.size.w}x${s.size.h}`)).toEqual(['round 30x30', 'square 30x30', 'round 40x40', 'square 40x40']);
    // a surface of the 12 bodies is their very size
    expect(books.surfaces[0].size).toEqual(KINDS.round.sizes[0]);
  });

  it('a surface carries only its layout and its area: the rows a product page promises are not read', () => {
    for (const slug of ['print-q-510', 'print-r-510', PEN]) {
      const s = productSurface(slug)!;
      expect(Object.keys(s).sort()).toEqual(['kind', 'size']);
      expect(Object.keys(s.size).sort()).toEqual(['h', 'w']);
    }
  });

  it('a hidden product is not drawable, and its family loses it', () => {
    const p = getProduct('חותמת-לחתונה-40')!;
    const was = p.hidden;
    p.hidden = true;
    try {
      expect(drawable(p.slug)).toBe(false);
      expect(families().some((f) => f.key === 'cat-33')).toBe(false);
      // a saved form of it falls back to the automatic choice
      expect(word(p.slug).on).toBe('');
      expect(cleanForm({ ...lines(['שלום']), family: 'cat-33' }).family).toBe('');
    } finally {
      p.hidden = was;
    }
    expect(drawable(p.slug)).toBe(true);
  });
});

describe('every product of the catalog', () => {
  const products = visibleProducts().filter((p) => designerModelForProduct(p) && typeof p.price === 'number' && p.price > 0);

  it('the sweep covers the products the 12 bodies leave out', () => {
    const slugs = products.filter((p) => drawable(p.slug)).map((p) => p.slug);
    for (const s of ['print-s-5633', PEN, 'חותמת-לספרים-40', 'חותמת-לחתונה-40', 'print-q-510', 'print-r-510', 'print-r-524', 'חותמת-רופא-דגם-עכבר', 'חותמת-לעורך-דין-print-r-540']) expect(slugs).toContain(s);
  });

  for (const p of products) {
    if (drawable(p.slug)) {
      it(`${p.title}: a word pinned to it draws, orders and builds production geometry`, () => {
        // a QR product takes only a stamp with a QR code (stage 4): its sample is a code alone (the small one holds no
        // text beside its code)
        const form = markOf(p) === 'qr' ? cleanForm({ tmpl: 'written', on: p.slug, qr: 'https://stamp2go.co.il' }) : word(p.slug);
        expect(form.on).toBe(p.slug);
        const d = drawForm(form);
        expect(d.ok).toBe(true);
        expect(orderableOn(form, d, p)).toBe(true);
        const line = botLine({ form: JSON.stringify(form), slug: p.slug, ink: 'black', quantity: 1 });
        if (typeof line === 'string') throw new Error(line);
        expect(line.productSlug).toBe(p.slug);
        const errors = botPreflight(renderBot(line.design), line.design).filter((i) => i.severity === 'error');
        expect(errors).toEqual([]);
        expect(checkBotDesign(line.design, designerModelForProduct(p)!, p)).toBeNull();
      });
    } else {
      it(`${p.title}: not drawable, and a plain drawing of its size is refused on it`, () => {
        expect(markOf(p)).not.toBe('');
        const m = designerModelForProduct(p)!;
        const kind = m.shape === 'round' ? 'round' : m.width === m.height ? 'square' : 'rect';
        const form = cleanForm({ ...lines(['שלום']), kind });
        const d = { ...drawForm(form), size: `${m.width}x${m.height}`, kind } as const;
        expect(orderableOn(form, d, p)).toBe(false);
        expect(word(p.slug).on).toBe('');
      });
    }
  }
});

describe('a form with no product draws as before', () => {
  for (const [name, raw] of Object.entries(FIXED)) {
    it(name, () => {
      const moved = MOVED[name];
      const pinned = moved ? { ...raw, size: moved[0] } : raw;
      const form = cleanForm(pinned);
      expect(form.on).toBe('');
      expect(form.family).toBe('');
      expect(hash(drawForm(form).svg)).toBe(BEFORE[name]);
      expect(toStamp(pinned).hash).toBe(BEFORE[name]);
      if (moved) expect(drawForm(cleanForm(raw)).size).toBe(moved[1]);
    });
  }

  it('the round stamps of 25 mm and more keep their ring text', () => {
    const form = cleanForm(lines(['עמותת אור לילדים', 'ירושלים'], { kind: 'round' }));
    for (const s of KINDS.round.sizes) expect(s.w).toBeGreaterThanOrEqual(25);
    // readable in every round size, the smallest included; by itself it comes out in the first at the ideal letter height
    expect(fitSizes(form)).toEqual(KINDS.round.sizes.map((s) => `${s.w}x${s.h}`));
    expect(drawForm(form).size).toBe('40x40');
  });
});

describe('the chosen product travels with the form', () => {
  const start = () => toStamp(lines(['יוסי כהן', 'רואה חשבון', '050-1234567'], { on: PRINT_S }));

  it('is drawn on that product only, and offers it first', () => {
    const s = start();
    expect(JSON.parse(s.form).on).toBe(PRINT_S);
    expect(s.size).toBe('41x24');
    expect(s.bodies[0].slug).toBe(PRINT_S);
    expect(s.bodies.every((b) => b.size === '41x24')).toBe(true);
    expect(s.orderable).toBe(true);
  });

  it('survives an ink change, the frame toggle and a cart line opened back', () => {
    const s = start();
    for (const next of [reinked(s.form, 'blue'), reframed(s.form, true), unpinned(s.form, 'black')]) {
      expect(next).not.toBeNull();
      expect(JSON.parse(next!.form).on).toBe(PRINT_S);
      expect(next!.size).toBe('41x24');
    }
  });

  it('a status template stays status on a rect product, and drops a round one', () => {
    const f = cleanForm({ tmpl: 'status', slots: { word: 'שולם' }, on: PRINT_S });
    expect([f.kind, f.on]).toEqual(['status', PRINT_S]);
    const d = drawForm(f);
    expect([d.kind, d.size, d.ok]).toEqual(['status', '41x24', true]);
    expect(cleanForm({ tmpl: 'status', slots: { word: 'שולם' }, on: R530 }).on).toBe('');
  });

  it('a dense text says so and offers no bigger size', () => {
    const s = toStamp(lines(['שורה ראשונה של הטקסט', 'שורה שנייה של הטקסט', 'שורה שלישית של הטקסט'], { on: PEN }));
    expect(s.orderable).toBe(false);
    expect(s.why).toBe('הטקסט צפוף מדי למוצר הזה: קצרו אותו או בחרו סוג אחר.');
    expect(s.remedy).toEqual({ kind: 'dense', bigger: false });
    expect(resized(s.form, '47x18')).toBeNull();
  });

  describe('a cart line built on it', () => {
    const saved: Record<string, string | undefined> = {};
    let dir = '';
    const CLEAR = ['DATABASE_URL', 'POSTGRES_URL', 'NEON_DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'RESEND_API_KEY', 'SMTP_HOST', 'GREEN_API_INSTANCE', 'MANUAL_PAYMENT_AUTO_PRODUCTION', 'VERCEL'];
    beforeAll(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-families-'));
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
    const input = (productSlug: string, design: Design) =>
      checkoutSchema.parse({
        idempotencyKey: `test-${crypto.randomBytes(6).toString('hex')}`,
        customer: { name: 'בדיקה בדיקה', phone: '0501234567' },
        shipping: { method: 'pickup' },
        items: [{ productSlug, design, ink: design.inkColor, quantity: 1 }],
      });
    const lineOn = (slug: string, form: string) => {
      const l = botLine({ form, slug, ink: 'black', quantity: 1 });
      if (typeof l === 'string') throw new Error(l);
      return l;
    };

    it('is accepted on its own product', async () => {
      const l = lineOn(PRINT_S, start().form);
      expect(JSON.parse(l.design.bot!.form).on).toBe(PRINT_S);
      const order = await createOrder(input(PRINT_S, l.design));
      expect(order.items[0].productSlug).toBe(PRINT_S);
    }, 30_000);

    it('is refused on a product of another family with the same size', async () => {
      const l = lineOn(PRINT_S, start().form);
      const dater = getProduct(DATER)!;
      const m = designerModelForProduct(dater)!;
      expect([m.width, m.height]).toEqual([l.design.width, l.design.height]);
      expect(botLine({ form: start().form, slug: DATER, ink: 'black', quantity: 1 })).toBeTypeOf('string');
      expect(checkBotDesign({ ...l.design, modelId: DATER }, m, dater)).toBeTypeOf('string');
      await expect(createOrder(input(DATER, { ...l.design, modelId: DATER }))).rejects.toBeInstanceOf(CheckoutError);
    }, 30_000);

    it('a round books stamp does not go on the round body of its size', async () => {
      const form = toStamp(lines(['מהספרים של נועם'], { on: BOOKS_ROUND })).form;
      const l = lineOn(BOOKS_ROUND, form);
      const r530 = getProduct(R530)!;
      expect(checkBotDesign({ ...l.design, modelId: R530 }, designerModelForProduct(r530)!, r530)).toBeTypeOf('string');
      await expect(createOrder(input(R530, { ...l.design, modelId: R530 }))).rejects.toBeInstanceOf(CheckoutError);
    }, 30_000);

    it('a body sold twice: a line on the lawyer twin passes the order checks wherever its plain product does', async () => {
      const pens = families().find((f) => f.key === 'cat-30')!;
      const twin = getProduct(pens.slugs[pens.titles.indexOf(`${getProduct(PEN)!.title} לעורך דין`)])!;
      expect(twin).toBeTruthy();
      const m = designerModelForProduct(twin)!;
      // built from the twin's own page: the line is on the twin
      const own = lineOn(twin.slug, toStamp(lines(['יוסי כהן'], { on: twin.slug })).form);
      expect(own.productSlug).toBe(twin.slug);
      expect(checkBotDesign(own.design, m, twin)).toBeNull();
      expect((await createOrder(input(twin.slug, own.design))).items[0].productSlug).toBe(twin.slug);
      // a line of the pens' family put on the twin (as one built before the card listed the body once): the drawing is
      // orderable on it as on the plain pen
      const form = toStamp(lines(['יוסי כהן'], { family: 'cat-30' })).form;
      const l = lineOn(PEN, form);
      const f = cleanForm(JSON.parse(l.design.bot!.form));
      expect(orderableOn(f, drawForm(f), twin)).toBe(true);
      expect(checkBotDesign({ ...l.design, modelId: twin.slug }, m, twin)).toBeNull();
      expect((await createOrder(input(twin.slug, { ...l.design, modelId: twin.slug }))).items[0].productSlug).toBe(twin.slug);
    }, 30_000);
  });
});

describe('a family named in words', () => {
  it('walks its surfaces small to big and offers the products the text fits', () => {
    const s = toStamp(lines(['משפחת כהן'], { family: 'cat-31' }));
    const form = JSON.parse(s.form);
    expect(form.family).toBe('cat-31');
    expect(s.size).toBe('30x30');
    expect(form.kind).toBe(s.kind); // the kind it came out in
    expect(s.bodies.every((b) => familyOf(b.slug)?.key === 'cat-31')).toBe(true);
    expect(s.orderable).toBe(true);
  });

  it('a pinned size of a family is one of its surfaces, of the kind asked', () => {
    const f = cleanForm({ ...lines(['משפחת כהן']), family: 'cat-31', kind: 'square', size: '40x40' });
    expect([f.kind, f.size]).toEqual(['square', '40x40']);
    expect(surfacesOf(f)!.map((s) => s.kind)).toEqual(['square']);
    expect(drawForm(f).kind).toBe('square');
    // a size the family does not have goes back to automatic
    expect(cleanForm({ ...lines(['שלום']), family: 'cat-30', size: '47x18' }).size).toBe('auto');
  });

  it('a family of two layouts honours the kind asked for', () => {
    const text = ['מהספרים של', 'משפחת כהן'];
    for (const kind of ['round', 'square'] as const) {
      const f = cleanForm({ ...lines(text), family: 'cat-31', kind });
      expect(surfacesOf(f)!.every((s) => s.kind === kind)).toBe(true);
      const s = toStamp({ ...lines(text), family: 'cat-31', kind });
      expect(s.kind).toBe(kind);
      expect(s.bodies.every((b) => b.kind === kind)).toBe(true);
      expect(JSON.parse(s.form).kind).toBe(kind);
    }
  });

  it('with the default kind every layout is walked, and the form written back redraws the very same stamp', () => {
    for (const text of [['מהספרים של', 'משפחת כהן'], ['ספריית בית הספר היסודי', 'אורות', 'רחוב הרצל 12, תל אביב']]) {
      const s = toStamp({ ...lines(text), family: 'cat-31' });
      expect(s.orderable).toBe(true);
      const again = toStamp(JSON.parse(s.form));
      expect(again.svg).toBe(s.svg);
      expect(again.form).toBe(s.form);
      expect(drawForm(cleanForm(JSON.parse(s.form))).svg).toBe(s.svg);
    }
  });

  it('the type row keeps the other layout of the family', () => {
    const s = toStamp({ ...lines(['מהספרים של', 'משפחת כהן']), family: 'cat-31', kind: 'round' });
    const keys = (s.types ?? []).map((t) => `${t.key}${t.on ? '*' : ''}`);
    expect(keys).toContain('cat-31:round*');
    expect(keys).toContain('cat-31:square');
    expect((s.types ?? []).find((t) => t.key === 'cat-31:square')!.label).toBe('חותמת לספרים ריבועית');
    const square = retyped(s.form, 'cat-31:square')!;
    expect([square.kind, JSON.parse(square.form).family]).toEqual(['square', 'cat-31']);
    expect(retyped(s.form, 'cat-31:rect')).toBeNull();
  });

  it('a pen holds one short line and refuses three', () => {
    expect(drawForm(cleanForm({ ...lines(['יוסי כהן']), family: 'cat-30' })).ok).toBe(true);
    expect(fitSizes(cleanForm({ ...lines(['יוסי כהן']), family: 'cat-30' }))).toEqual(['35x7']);
  });
});

describe('the type row', () => {
  it('lists the kinds and families the same text draws in, with the current one on', () => {
    const s = toStamp(lines(['יוסי כהן', 'רואה חשבון']));
    const types = s.types ?? [];
    expect(types.filter((t) => t.on).map((t) => t.key)).toEqual(['rect']);
    expect(types.map((t) => t.key)).toEqual(expect.arrayContaining(['rect', 'round', 'square']));
    expect(new Set(types.map((t) => t.key)).size).toBe(types.length);
    for (const t of types) expect(t.price).toBeGreaterThan(0);
  });

  it('a click redraws the same text in that type, the product let go', () => {
    const pen = (toStamp(lines(['יוסי כהן'])).types ?? []).find((t) => t.key === 'cat-30');
    expect(pen).toBeTruthy();
    const s = toStamp(lines(['יוסי כהן'], { on: PRINT_S }));
    const next = retyped(s.form, 'cat-30')!;
    const form = JSON.parse(next.form);
    expect([form.on, form.family, next.size]).toEqual(['', 'cat-30', '35x7']);
    // the price is the one of the product the card selects after the click: the first body of the size and layout drawn
    expect(selectedBody(next).price).toBe(pen!.price);
    expect(retyped(s.form, 'no-such-type')).toBeNull();
  });

  it('a kind is named and priced by the product the card selects in it', () => {
    const s = toStamp(lines(['יוסי כהן', 'רואה חשבון']));
    const round = (s.types ?? []).find((t) => t.key === 'round')!;
    expect(round).toBeTruthy();
    const b = selectedBody(retyped(s.form, 'round')!);
    expect(round.label).toBe(b.short);
    expect(round.price).toBe(b.price);
    // the current type too: the body the card selects now
    const rect = (s.types ?? []).find((t) => t.on)!;
    expect(rect.label).toBe(selectedBody(s).short);
  });

  it('the row keeps the same chips in the same places whichever kind or model is chosen', () => {
    // the row as the card lists it: the current type as the stamp's models, another kind as its models, a family as one chip
    const row = (s: Stamp) => (s.types ?? []).flatMap((t) => (t.on ? s.bodies.map((b) => b.slug) : (t.bodies?.map((b) => b.slug) ?? [t.key])));
    for (const text of [['יוסי כהן', 'רואה חשבון'], ['הילה ברומר', 'מעצבת שיער', 'נתן 19 רמת ישי', 'טל. 050-8545745']]) {
      const s = toStamp(lines(text));
      const first = row(s);
      // a kind the stamp is not of lists more than a name: its models, each with its layout
      const rect = s.bodies.map((b) => b.slug);
      expect(first.slice(0, rect.length)).toEqual(rect);
      for (const key of ['round', 'square']) {
        const next = retyped(s.form, key);
        if (!next) continue;
        expect(row(next)).toEqual(first);
        expect((next.types ?? []).find((t) => t.key === 'rect')!.bodies!.every((b) => b.kind === 'rect')).toBe(true);
        // a model of another kind clicked: back in rect, drawn in that model's size, the row as it was
        for (const b of (next.types ?? []).find((t) => t.key === 'rect')!.bodies!) {
          const back = retyped(next.form, 'rect', b.size)!;
          expect([back.kind, back.size]).toEqual(['rect', b.size]);
          expect(row(back)).toEqual(first);
        }
      }
    }
  });

  it('PRINT S is "מלבן גבוה" on the card, its label in the prompt stays PRINT S', () => {
    const s = toStamp(lines(['יוסי כהן', 'רואה חשבון']));
    const ps = (s.types ?? []).find((t) => t.key === 'cat-25')!;
    expect(ps.label).toBe('מלבן גבוה');
    const next = retyped(s.form, 'cat-25')!;
    expect(next.bodies.length).toBeGreaterThan(0);
    for (const b of next.bodies) expect(b.short).toBe('מלבן גבוה');
    expect(families().find((f) => f.key === 'cat-25')!.label).toBe('PRINT S');
  });

  it('the 12 bodies are named in the customer\'s words: the shape and a number', () => {
    const got = Object.fromEntries(BODY_IDS.map((id) => [id, bodyById(id)!.short]));
    expect(got).toEqual({
      'print-20': 'מלבן 20',
      mouse: 'עכבר 20',
      slider: 'סליידר 20',
      'print-30': 'מלבן 30',
      'print-40': 'מלבן 40',
      'print-50': 'מלבן 50',
      'print-60': 'מלבן 60',
      'r-530': 'עגול 30',
      'r-540': 'עגול 40',
      'r-550': 'עגול 50',
      'q-530': 'מרובע 30',
      'q-540': 'מרובע 40',
    });
  });

  it('is not listed when a template locks the kind', () => {
    expect(toStamp({ tmpl: 'status', slots: { word: 'שולם' } }).types).toBeUndefined();
  });

  // the owner's decision (2026-11-30): a family the customer asked for is not the bot's guess, so the row lists it alone
  describe('a family the customer asked for themselves', () => {
    const keys = (s: Stamp) => (s.types ?? []).map((t) => `${t.key}${t.on ? '*' : ''}`);

    it('named in words: the row lists that family alone', () => {
      for (const family of ['cat-28', 'cat-30', 'cat-25', 'cat-33']) {
        const s = toStamp(lines(['יוסי כהן'], { family, named: true }));
        expect(s.orderable).toBe(true);
        expect(keys(s)).toEqual([`${family}*`]);
        expect(JSON.parse(s.form).named).toBe(true);
      }
    });

    it('reached by a click on the row: every other type stays listed, and a click on one clears the mark', () => {
      const s = retyped(toStamp(lines(['יוסי כהן'])).form, 'cat-30')!;
      expect(JSON.parse(s.form)).toMatchObject({ family: 'cat-30', named: false });
      expect(keys(s)).toEqual(expect.arrayContaining(['rect', 'round', 'cat-30*']));
      // out of a named family, through the way out of a text that does not fit: the row is whole again
      const out = retyped(JSON.stringify(cleanForm({ ...lines(['יוסי כהן']), family: 'cat-30', named: true })), 'rect')!;
      expect(JSON.parse(out.form)).toMatchObject({ family: '', named: false });
      expect(keys(out)).toEqual(expect.arrayContaining(['rect*', 'round', 'cat-30']));
    });

    it('its other layout is a type of it, and stays the customer\'s choice after a click', () => {
      const s = toStamp({ ...lines(['מהספרים של', 'משפחת כהן']), family: 'cat-31', kind: 'round', named: true });
      expect(keys(s).sort()).toEqual(['cat-31:round*', 'cat-31:square']);
      const square = retyped(s.form, 'cat-31:square')!;
      expect(JSON.parse(square.form)).toMatchObject({ family: 'cat-31', named: true });
      expect(keys(square).sort()).toEqual(['cat-31:round', 'cat-31:square*']);
    });

    it('a text that does not fit it: the other types are listed as the way out', () => {
      const s = toStamp({ ...lines(['הילה ברומר', 'מעצבת שיער', 'נתן 19 רמת ישי', 'טל. 050-8545745']), family: 'cat-30', named: true });
      expect(s.orderable).toBe(false);
      expect((s.types ?? []).some((t) => !t.on)).toBe(true);
    });

    it('a family product chosen on its page: the row lists its family alone; one of the 12 bodies keeps the whole row', () => {
      expect(keys(toStamp(lines(['יוסי כהן'], { on: PRINT_S })))).toEqual(['cat-25*']);
      const body = toStamp(lines(['יוסי כהן'], { on: bodyById('print-30')!.slug }));
      expect(keys(body)).toEqual(expect.arrayContaining(['rect*', 'round']));
    });

    it('the mark is a boolean, and goes with a family the form does not keep', () => {
      expect(cleanForm({ ...lines(['יוסי כהן']), family: 'cat-30', named: 'yes' }).named).toBe(false);
      expect(cleanForm({ ...lines(['יוסי כהן']), family: 'cat-30' }).named).toBe(false);
      expect(cleanForm({ ...lines(['יוסי כהן']), family: 'no-such-family', named: true })).toMatchObject({ family: '', named: false });
    });
  });

  // the owner's report (2026-11-30): "חותמת עגולה" gave a round stamp whose row offered rect and square stamps
  describe('a shape the customer asked for in words', () => {
    const keys = (s: Stamp) => (s.types ?? []).map((t) => `${t.key}${t.on ? '*' : ''}`);
    const HILA = ['הילה ברומר', 'מעצבת שיער', 'טל. 050-8545745', 'נתן 19 רמת ישי'];
    const layoutOf = (key: string) => (key.includes(':') ? key.split(':')[1] : (families().find((f) => f.key === key)?.surfaces[0].kind ?? key));

    it('the row lists only the types of that shape', () => {
      for (const kind of ['round', 'rect', 'square']) {
        for (const text of [['יוסי כהן', 'רואה חשבון'], HILA]) {
          const s = toStamp(lines(text, { kind, named: true }));
          if (!s.orderable) continue;
          expect(keys(s)).toContain(`${kind}*`);
          for (const t of s.types ?? []) expect(layoutOf(t.key)).toBe(kind);
          expect(s.bodies.every((b) => (b.kind ?? kind) === kind)).toBe(true);
        }
      }
      // a rect stamp asked for keeps the families whose stamps are rect too (the taller rect stamps, the pens), never the daters
      const rect = keys(toStamp(lines(['יוסי כהן', 'רואה חשבון'], { kind: 'rect', named: true })));
      expect(rect).toEqual(expect.arrayContaining(['rect*', 'cat-25']));
      expect(rect).not.toContain('cat-28');
    });

    it('a shape the bot chose, or one clicked on the row, keeps the whole row', () => {
      const s = toStamp(lines(HILA));
      expect(keys(s)).toEqual(expect.arrayContaining(['rect*', 'round']));
      const round = retyped(s.form, 'round')!;
      expect(JSON.parse(round.form).named).toBe(false);
      expect(keys(round)).toEqual(expect.arrayContaining(['rect', 'round*']));
    });

    it('a text that does not fit the shape: the other types are listed as the way out', () => {
      // eight rows in a round stamp: its smallest letter is 1.11 mm even in round 50, under the 1.5 mm a letter needs
      const raw = lines([...HILA, 'ימים א-ה 9:00-19:00', 'בתיאום מראש בלבד', 'hila.bromer.hair@example.co.il', 'www.hila-bromer-hair-design.co.il'], { kind: 'round', named: true });
      expect(fitSizes(cleanForm(raw))).toEqual([]);
      const s = toStamp(raw);
      expect(s.orderable).toBe(false);
      expect((s.types ?? []).some((t) => !t.on && layoutOf(t.key) !== 'round')).toBe(true);
    });
  });
});

describe('the products of the families on the card', () => {
  const fam = (key: string) => families().find((f) => f.key === key)!;
  const shorts = (key: string) => fam(key).surfaces.flatMap((s) => familyBodies(fam(key), s).map((b) => b.short));

  it('are named by what they are: the daters "תאריכון", a theme by its shape and side, the pens by their title', () => {
    expect(new Set(shorts('cat-28'))).toEqual(new Set(['תאריכון']));
    expect(cardName(fam('cat-28'))).toBe('תאריכון');
    expect(fam('cat-28').label).toBe('חותמת תאריך');
    expect(shorts('cat-31').sort()).toEqual(['ספרים מרובע 30', 'ספרים מרובע 40', 'ספרים עגול 30', 'ספרים עגול 40'].sort());
    expect(shorts('cat-33')).toEqual(['חתונה עגול 40']);
    expect(shorts('cat-36').sort()).toEqual(['QR מלבן', 'QR מרובע 14', 'QR מרובע 40', 'QR עגול 40'].sort());
    expect(shorts('cat-30').sort()).toEqual(['עט כסף קלאסי', 'עט מנומר אדום', 'עט קלאסי ושחור מוזהב'].sort());
  });

  it('a body sold twice under a lawyer\'s title is listed once, and its own page still offers it first', () => {
    let twins = 0;
    for (const key of ['cat-28', 'cat-30']) {
      const f = fam(key);
      const listed = f.surfaces.flatMap((s) => familyBodies(f, s));
      expect(listed.some((b) => b.title.includes('לעורך דין'))).toBe(false);
      for (const [i, title] of f.titles.entries()) {
        if (!title.includes(' לעורך דין')) continue;
        twins++;
        const plain = title.replace(' לעורך דין', '');
        expect(listed.some((b) => b.title === plain)).toBe(true);
        const on = onBodies(f.slugs[i]);
        expect(on[0].slug).toBe(f.slugs[i]);
        expect(on.some((b) => b.title === plain)).toBe(false);
        expect(new Set(on.map((b) => b.slug)).size).toBe(on.length);
      }
    }
    expect(twins).toBe(5);
  });
});

describe('the words about the order are excused in the check of the message (check.ts dropped)', () => {
  const pS = () => families().find((f) => f.key === 'cat-25')!;
  const order = () => [pS().label, ...pS().titles];
  const form = cleanForm(lines(['נועה בר']));

  it('a product number of the family named is not reported', () => {
    expect(dropped('חותמת PRINT S-5030 לנועה בר', form, ['נועה בר'], [])).toEqual(['5030']);
    expect(dropped('חותמת PRINT S-5030 לנועה בר', form, ['נועה בר'], [], order())).toEqual([]);
  });

  it('a number that is in no product title of that family is still reported', () => {
    expect(dropped('חותמת PRINT S-5030 לנועה בר 03-5551234', form, ['נועה בר'], [], order())).toEqual(['03-5551234']);
    expect(dropped('חותמת PRINT S לנועה בר, מספר 7788', form, ['נועה בר'], [], order())).toEqual(['7788']);
  });
});

describe('the small round stamps', () => {
  for (const slug of ['print-r-510', 'print-r-524']) {
    it(`${slug}: two short lines, readable, in a centred stack inside the ring, made into production geometry`, () => {
      const form = cleanForm({ ...lines(['יוסי כהן', 'רמת גן']), on: slug });
      const d = drawForm(form);
      expect(d.ok).toBe(true);
      const s = productSurface(slug)!;
      const laid = ROUND.lay(form, structure(form), s.size, 'modern')!;
      expect(laid.rows).toBe(2);
      expect(laid.cap).toBeGreaterThanOrEqual(MIN_CAP - 0.01);
      expect(readable(laid, minFont('round', s.size))).toBe(true);
      const line = botLine({ form: JSON.stringify(form), slug, ink: 'black', quantity: 1 });
      if (typeof line === 'string') throw new Error(line);
      expect(botPreflight(renderBot(line.design), line.design).filter((i) => i.severity === 'error')).toEqual([]);
    });
  }
});

describe('the turn', () => {
  type Ex = { text?: string[] | null; look?: Record<string, string> };
  const turn = async (message: string, ex: Ex, prev: Form | null = null, on?: string) => {
    const msgs: Msg[] = [{ role: 'user', text: message, form: prev ? JSON.stringify(prev) : undefined }];
    const t = await runTurn(
      msgs,
      {
        extract: async () => JSON.stringify({ text: null, fields: null, look: {}, exact: false, confirm: false, say: '', ...ex }),
        place: async () => JSON.stringify({ tmpl: 'written', levels: (ex.text ?? []).map((_, i) => (i ? 3 : 1)) }),
      },
      on === undefined ? {} : { on },
    );
    if ('err' in t) throw new Error(t.err);
    return t;
  };

  it('a new stamp takes the product the visitor came from, when the bot can draw it', async () => {
    expect((await turn('יוסי כהן', { text: ['יוסי כהן'] }, null, PRINT_S)).form!.on).toBe(PRINT_S);
    // a dater is drawn since stage 3, a QR stamp since stage 4
    expect((await turn('יוסי כהן', { text: ['יוסי כהן'] }, null, DATER)).form!.on).toBe(DATER);
    expect((await turn('יוסי כהן', { text: ['יוסי כהן'] }, null, 'חותמת-qr-דגם-1438')).form!.on).toBe('חותמת-qr-דגם-1438');
    expect((await turn('יוסי כהן', { text: ['יוסי כהן'] }, null, 'no-such-product')).form!.on).toBe('');
  });

  it('a stamp that exists keeps its own product, whatever the request carries', async () => {
    const prev = cleanForm({ ...lines(['יוסי כהן']), on: PRINT_S });
    const t = await turn('תוסיף רואה חשבון', { text: ['יוסי כהן', 'רואה חשבון'] }, prev, PEN);
    expect(t.form!.on).toBe(PRINT_S);
    const plain = await turn('תוסיף רואה חשבון', { text: ['יוסי כהן', 'רואה חשבון'] }, cleanForm(lines(['יוסי כהן'])), PEN);
    expect(plain.form!.on).toBe('');
  });

  it('another kind asked in words lets the product and the family go', async () => {
    const onPrev = cleanForm({ ...lines(['יוסי כהן']), on: PRINT_S });
    const a = await turn('תעשה אותה עגולה', { look: { kind: 'round' } }, onPrev);
    expect([a.form!.on, a.form!.kind]).toEqual(['', 'round']);
    const famPrev = cleanForm({ ...lines(['יוסי כהן']), family: 'cat-30' });
    const b = await turn('תעשה אותה עגולה', { look: { kind: 'round' } }, famPrev);
    expect([b.form!.family, b.form!.kind]).toEqual(['', 'round']);
    // the same kind it is drawn in changes nothing
    const c = await turn('מלבנית', { look: { kind: 'rect' } }, onPrev);
    expect(c.form!.on).toBe(PRINT_S);
  });

  it('the model names a family; one the catalog does not have is dropped', async () => {
    const a = await turn('עט חותמת יוסי כהן', { text: ['יוסי כהן'], look: { family: 'cat-30' } });
    expect(a.form!.family).toBe('cat-30');
    const b = await turn('חותמת יוסי כהן', { text: ['יוסי כהן'], look: { family: 'cat-999' } });
    expect(b.form!.family).toBe('');
    // a new stamp asked round and in a family that has round sizes keeps both
    const c = await turn('חותמת לספרים עגולה: משפחת כהן', { text: ['משפחת כהן'], look: { family: 'cat-31', kind: 'round' } });
    expect([c.form!.family, c.form!.kind]).toEqual(['cat-31', 'round']);
  });

  it('a family named in this message: the names of its products are words about the order, not left out', async () => {
    const t = await turn('חותמת PRINT S-5030 לנועה בר', { text: ['נועה בר'], look: { family: 'cat-25' } });
    expect(t.form!.family).toBe('cat-25');
    expect(t.left).toEqual([]);
    // with no family named, the same number is reported
    const u = await turn('חותמת PRINT S-5030 לנועה בר', { text: ['נועה בר'] });
    expect(u.left).toEqual(['5030']);
  });

  it('the extract prompt lists the families from the catalog', () => {
    const sys = extractSystem({ rect: [], status: [], round: [], square: [] });
    // a family is listed by its key and its label, or by the catalog category's own name when that holds the label
    for (const f of families()) expect(sys).toContain(`${f.key} (${f.name.includes(f.label) ? f.name : f.label}): `);
    expect(sys).toContain('cat-28 (חותמת תאריך / תאריכון): ');
    expect(sys).toContain('cat-25 (PRINT S): ');
  });
});
