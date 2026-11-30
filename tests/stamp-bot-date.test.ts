/**
 * Date stamps (stage 3 of "the bot draws every stamp the shop sells"): the seven daters are drawn in the date layout -
 * the rows of a rect stamp cut in two around the date window, in the customer's order, one size per class of line, and
 * nothing in the window. A line on a dater is marked from the product (design.dateBand), its preflight keeps the window
 * clear, and its production profile is the dater's, so every dater goes to the customer's approval. A plain drawing never
 * goes on a dater and a date drawing never on a plain product. No test here calls the model.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { designerModelForProduct } from '@/designer/models';
import { profileForModel } from '@/designer/profiles';
import type { Design } from '@/designer/types';
import { dateBandRect } from '@/designer/validate';
import { getProduct } from '@/lib/content';
import { cleanForm, structure, type Form, type Msg } from '@/stamp-bot/form';
import { runTurn } from '@/stamp-bot/turn';
import { drawForm } from '@/stamp-bot/draw';
import { traced } from '@/stamp-bot/glyphs';
import { retyped, toStamp } from '@/stamp-bot/card';
import { botLine, checkBotDesign, orderableOn } from '@/stamp-bot/order';
import { botPreflight, convert, renderBot } from '@/stamp-bot/production';
import { drawable, families, productSurface } from '@/stamp-bot/families';
import { CheckoutError, checkoutSchema, createOrder } from '@/server/orders/service';
import { runProductionEngine } from '@/server/production-engine';
import { FIXED } from './stamp-bot-fixed-forms';

const DATERS = ['dater-c-4124', 'חותמת-תאריך-לעורך-דין-c-4124', 'dater-c-4530', 'חותמת-תאריך-לעורך-דין-c-4530', 'dater-c-4050', 'dater-c-4060', 'dater-c-7538'];
const PRINT_S = 'print-s-200'; // 41x24 like the C-4124 daters, a plain rect product
const TOL = 0.2; // mm: what validate.ts lets an element reach into the window

const lines = (texts: string[], extra: Record<string, unknown> = {}) => ({ tmpl: 'written', written: texts.map((text, i) => ({ text, level: i ? 3 : 1 })), ...extra });
const TWO = ['יוסי כהן', 'רואה חשבון'];
const FOUR = ['יוסי כהן', 'רואה חשבון', 'רחוב הרצל 12', '050-1234567'];

const lineOn = (slug: string, form: Form | string) => {
  const l = botLine({ form: typeof form === 'string' ? form : JSON.stringify(form), slug, ink: 'black', quantity: 1 });
  if (typeof l === 'string') throw new Error(l);
  return l;
};

// every drawn item outside the window with TOL to spare
function clearOfBand(design: Design) {
  const band = dateBandRect(design);
  const items = renderBot(design).items;
  expect(items.length).toBeGreaterThan(0);
  for (const it of items) {
    const b = it.bbox;
    expect(b.maxY <= band.y - TOL || b.minY >= band.y + band.h + TOL, `${it.id} ${b.minY}..${b.maxY} vs window ${band.y}..${band.y + band.h}`).toBe(true);
  }
}

describe('the seven daters', () => {
  it('are drawable, in the daters family, laid in the date layout', () => {
    for (const slug of DATERS) {
      expect(drawable(slug)).toBe(true);
      expect(productSurface(slug)!.kind).toBe('date');
    }
    const fam = families().find((f) => f.key === 'cat-28')!;
    expect(fam.label).toBe('חותמת תאריך');
    expect(fam.surfaces.map((s) => `${s.size.w}x${s.size.h}`)).toEqual(['41x24', '50x30', '50x40', '60x40', '75x38']);
  });

  for (const slug of DATERS) {
    for (const [name, text] of [
      ['two rows', TWO],
      ['four rows', FOUR],
    ] as const) {
      it(`${slug}: ${name} draw, convert and pass the preflight, nothing in the window`, () => {
        const form = cleanForm(lines(text, { on: slug }));
        expect(form.on).toBe(slug);
        const d = drawForm(form);
        expect(d.ok).toBe(true);
        expect([d.kind, d.layout]).toEqual(['rect', 'date']);
        expect(orderableOn(form, d, getProduct(slug)!)).toBe(true);
        const line = lineOn(slug, form);
        expect(line.design.dateBand).toBe(true);
        expect(convert(line.previewSvg).items.length).toBeGreaterThan(0);
        expect(botPreflight(renderBot(line.design), line.design).filter((i) => i.severity === 'error')).toEqual([]);
        clearOfBand(line.design);
        const s = toStamp(lines(text, { on: slug }));
        expect(s.orderable).toBe(true);
        expect(s.frame).toBeNull(); // no frame toggle on a dater
        expect(s.band).toBeDefined();
        expect(s.svg).not.toMatch(/\d\d\.\d\d\.\d{4}/); // the sample date is the card's, never the drawing's
      });
    }
  }

  it('one row stands over the window', () => {
    const d = drawForm(cleanForm(lines(['נתקבל'], { on: 'dater-c-4530' })));
    const items = convert(d.svg).items;
    const band = dateBandRect({ width: 50, height: 30 } as Design);
    expect(items.every((i) => i.bbox.maxY < band.y)).toBe(true);
  });

  it('the preflight refuses ink in the window', () => {
    const line = lineOn('dater-c-4124', cleanForm(lines(TWO, { on: 'dater-c-4124' })));
    const band = dateBandRect(line.design);
    const across = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 410 240" role="img"><title>x</title><g fill="#000"><rect x="20" y="${band.y * 10 + 5}" width="100" height="10"/></g></svg>`;
    const errors = botPreflight(convert(across), line.design).filter((i) => i.severity === 'error');
    expect(errors.map((e) => e.code)).toEqual(['date-band']);
    // the same drawing on a line that is no dater passes
    expect(botPreflight(convert(across), { ...line.design, dateBand: undefined }).filter((i) => i.severity === 'error')).toEqual([]);
  });
});

describe('the rows around the window', () => {
  // the rows drawn, in the order they are drawn, with the font size each was set at
  const drawnRows = (form: Form) => {
    const { out, lines: set } = traced(() => drawForm(form));
    const rows = set.filter((l) => out.svg.includes(`d="${l.d}"`));
    const seen = new Set<string>();
    return { d: out, rows: rows.filter((l) => !seen.has(l.d) && seen.add(l.d)) };
  };

  it('keep the customer order across the two areas, and a class of line has one size in both', () => {
    for (const slug of ['dater-c-4124', 'dater-c-4530', 'dater-c-7538']) {
      const form = cleanForm(lines(FOUR, { on: slug }));
      const { d, rows } = drawnRows(form);
      expect(d.ok).toBe(true);
      expect(rows.map((r) => r.text)).toEqual(FOUR);
      // drawn top to bottom, some over the window and the rest under it
      const ys = convert(d.svg).items.map((i) => i.bbox.minY);
      expect([...ys].sort((a, b) => a - b)).toEqual(ys);
      const m = designerModelForProduct(getProduct(slug)!)!;
      const band = dateBandRect({ width: m.width, height: m.height } as Design);
      const over = convert(d.svg).items.filter((i) => i.bbox.maxY < band.y).length;
      expect(over).toBeGreaterThan(0);
      expect(over).toBeLessThan(FOUR.length);
      // the three detail rows (level 3) one size, wherever they stand
      expect(new Set(rows.slice(1).map((r) => r.size.toFixed(4))).size).toBe(1);
    }
  });

  it('a cut nearest the middle: two rows each side of a C-4124', () => {
    const d = drawForm(cleanForm(lines(FOUR, { on: 'dater-c-4124' })));
    const band = dateBandRect({ width: 41, height: 24 } as Design);
    expect(convert(d.svg).items.filter((i) => i.bbox.maxY < band.y).length).toBe(2);
  });

  it('both styles of the rect stamp lay a dater', () => {
    const text = ['משרד עורכי דין כהן לוי', 'רחוב הרצל 12 תל אביב', 'טל. 03-5551234 | פקס 03-5551235', 'office@cohen-levi.co.il'];
    for (const look of ['classic', 'even']) {
      const d = drawForm(cleanForm(lines(text, { on: 'dater-c-7538', look })));
      expect([d.ok, d.layout, d.look]).toEqual([true, 'date', look]);
    }
  });

  it('a text too long for the two areas is not orderable, with the dense reason', () => {
    const text = ['משרד עורכי דין ונוטריונים כהן לוי ושות', 'רחוב הרצל 12 תל אביב יפו', 'טל. 03-5551234 | פקס 03-5551235', 'נייד 050-1234567', 'office@cohen-levi.co.il'];
    const s = toStamp(lines(text, { on: 'dater-c-4124' }));
    expect(s.orderable).toBe(false);
    expect(s.why).toBe('הטקסט צפוף מדי למוצר הזה: קצרו אותו או בחרו סוג אחר.');
    expect(s.remedy).toEqual({ kind: 'dense', bigger: false });
  });

  it('an attached mark stands over the rows, never in the window', () => {
    for (const iconPos of ['top', 'bottom', 'right']) {
      const form = cleanForm(lines(TWO, { on: 'dater-c-4530', icon: 'star', iconPos }));
      expect(form.icon).toBe('star');
      expect(drawForm(form).ok).toBe(true);
      clearOfBand(lineOn('dater-c-4530', form).design);
    }
  });
});

describe('a status word on a dater', () => {
  it('"נתקבל" with the daters family draws on a dater, the word over the window', () => {
    for (const extra of [{ family: 'cat-28' }, { on: 'dater-c-4124' }]) {
      const form = cleanForm({ tmpl: 'status', slots: { word: 'נתקבל' }, ...extra });
      expect(form.kind).toBe('status');
      const d = drawForm(form);
      expect([d.ok, d.kind, d.layout]).toEqual([true, 'status', 'date']);
      const s = toStamp(form);
      expect(s.orderable).toBe(true);
      const line = lineOn(s.bodies[0].slug, s.form);
      expect(line.design.dateBand).toBe(true);
      clearOfBand(line.design);
    }
  });
});

describe('ordering: a date drawing only on a dater', () => {
  it('a plain rect drawing of 41x24 never goes on a dater, nor a date drawing on PRINT S-200', () => {
    const plain = cleanForm(lines(TWO, { on: PRINT_S }));
    const dp = drawForm(plain);
    expect([dp.size, dp.layout]).toEqual(['41x24', 'rect']);
    const dater = getProduct('dater-c-4124')!;
    expect(orderableOn(plain, dp, dater)).toBe(false);
    expect(orderableOn(plain, { ...dp, layout: 'date' }, getProduct(PRINT_S)!)).toBe(false);
    const dated = cleanForm(lines(TWO, { on: 'dater-c-4124' }));
    const dd = drawForm(dated);
    expect(orderableOn(dated, dd, getProduct(PRINT_S)!)).toBe(false);
    expect(orderableOn(dated, dd, dater)).toBe(true);
    // the other 41x24 dater of the family takes it too
    expect(orderableOn(dated, dd, getProduct('חותמת-תאריך-לעורך-דין-c-4124')!)).toBe(true);
    // botLine: neither crosses
    expect(botLine({ form: JSON.stringify(plain), slug: dater.slug, ink: 'black', quantity: 1 })).toBeTypeOf('string');
    expect(botLine({ form: JSON.stringify(dated), slug: PRINT_S, ink: 'black', quantity: 1 })).toBeTypeOf('string');
  });

  it('the row lists the daters only to a stamp that asks for a date', () => {
    const has = (raw: Record<string, unknown>) => (toStamp(raw).types ?? []).some((x) => x.key === 'cat-28');
    // a plain business stamp: no dater
    expect(has(lines(TWO))).toBe(false);
    // a hand-fill line for a date, a status stamp: the dater is offered
    expect(has(lines(TWO, { fields: ['תאריך'] }))).toBe(true);
    expect(has(lines(['נתקבל'], { kind: 'status' }))).toBe(true);
  });

  it('a stamp with a date line lists the daters as a type when the text fits, and a click draws one', () => {
    const s = toStamp(lines(TWO, { fields: ['תאריך'] }));
    const t = (s.types ?? []).find((x) => x.key === 'cat-28');
    expect(t?.label).toBe('תאריכון'); // the card name; the family's label in the prompt stays 'חותמת תאריך'
    const next = retyped(s.form, 'cat-28')!;
    expect(next.band).toBeDefined();
    expect(JSON.parse(next.form).family).toBe('cat-28');
    expect(next.orderable).toBe(true);
  });

  it('a stamp that is a dater lists the daters as its type, on', () => {
    const s = toStamp(lines(TWO, { family: 'cat-28' }));
    expect((s.types ?? []).find((x) => x.key === 'cat-28')?.on).toBe(true);
  });

  describe('at the checkout', () => {
    const saved: Record<string, string | undefined> = {};
    let dir = '';
    const CLEAR = ['DATABASE_URL', 'POSTGRES_URL', 'NEON_DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'RESEND_API_KEY', 'SMTP_HOST', 'GREEN_API_INSTANCE', 'MANUAL_PAYMENT_AUTO_PRODUCTION', 'VERCEL'];
    beforeAll(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-date-'));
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

    it('a dater line is marked from the product, whatever the browser sent', async () => {
      const l = lineOn('dater-c-4124', cleanForm(lines(TWO, { on: 'dater-c-4124' })));
      const sent = { ...l.design };
      delete sent.dateBand;
      const order = await createOrder(input('dater-c-4124', sent));
      expect(order.items[0].design.dateBand).toBe(true);
      // a plain line sent as a dater is not one
      const p = lineOn(PRINT_S, cleanForm(lines(TWO, { on: PRINT_S })));
      const o2 = await createOrder(input(PRINT_S, { ...p.design, dateBand: true }));
      expect(o2.items[0].design.dateBand).toBeUndefined();
    }, 30_000);

    it('a plain drawing is refused on a dater, and a date drawing on PRINT S-200', async () => {
      const p = lineOn(PRINT_S, cleanForm(lines(TWO, { on: PRINT_S })));
      const dater = getProduct('dater-c-4124')!;
      expect(checkBotDesign({ ...p.design, modelId: dater.slug, dateBand: true }, designerModelForProduct(dater)!, dater)).toBeTypeOf('string');
      await expect(createOrder(input(dater.slug, { ...p.design, modelId: dater.slug }))).rejects.toBeInstanceOf(CheckoutError);
      const d = lineOn('dater-c-4124', cleanForm(lines(TWO, { on: 'dater-c-4124' })));
      await expect(createOrder(input(PRINT_S, { ...d.design, modelId: PRINT_S }))).rejects.toBeInstanceOf(CheckoutError);
    }, 30_000);

    it('a bot line on C-4060 gets the dater profile through the engine', async () => {
      const l = lineOn('dater-c-4060', cleanForm(lines(FOUR, { on: 'dater-c-4060' })));
      const order = await createOrder(input('dater-c-4060', l.design));
      const r = await runProductionEngine(order.items[0].design, { orderId: order.id, customer: 'בדיקה', productName: 'x', ink: 'black', quantity: 1, designVersion: 'v1' });
      expect(r.profile.id).toBe('dater');
      expect(r.profile.approval).toBe('customer');
      expect(r.preflight.errors).toEqual([]);
    }, 30_000);
  });
});

describe('a form that chose no product', () => {
  it('never reaches the date layout, whatever its fields', () => {
    for (const raw of [...Object.values(FIXED), lines(TWO), { tmpl: 'status', slots: { word: 'נתקבל' }, fields: ['תאריך'] }]) {
      const d = drawForm(cleanForm(raw));
      expect(d.layout).not.toBe('date');
      expect(toStamp(raw).band).toBeUndefined();
    }
  });
});

describe('the production profile of a dater', () => {
  it('every dater size is the dater profile, the wide ones too', () => {
    for (const [w, h] of [
      [41, 24],
      [50, 30],
      [50, 40],
      [60, 40],
      [75, 38],
    ]) {
      expect(profileForModel({ shape: 'rect', width: w, height: h, dateBand: true }).id).toBe('dater');
    }
    // and without a band the sizes keep their own
    expect(profileForModel({ shape: 'rect', width: 60, height: 40 }).id).toBe('large');
    expect(profileForModel({ shape: 'rect', width: 41, height: 24 }).id).toBe('standard');
  });
});

describe('the turn names the daters', () => {
  const turn = async (message: string, ex: Record<string, unknown>, place: Record<string, unknown>) => {
    const msgs: Msg[] = [{ role: 'user', text: message }];
    const t = await runTurn(msgs, {
      extract: async () => JSON.stringify({ text: null, fields: null, look: {}, exact: false, confirm: false, say: '', ...ex }),
      place: async () => JSON.stringify(place),
    });
    if ('err' in t) throw new Error(t.err);
    return t;
  };
  const STATUS = { tmpl: 'status', slots: { word: 'נתקבל' }, tail: { address: '', phones: [], email: '', web: '', extra: [] } };

  it('the family named gives a date stamp', async () => {
    const t = await turn('חותמת נתקבל, תאריכון', { text: ['נתקבל'], look: { family: 'cat-28' } }, STATUS);
    expect(t.form!.family).toBe('cat-28');
    const d = drawForm(t.form!);
    expect([d.ok, d.kind, d.layout]).toEqual([true, 'status', 'date']);
  });

  it('a hand-fill date field alone stays a field on a normal stamp', async () => {
    const t = await turn('חותמת נתקבל עם מקום לתאריך', { text: ['נתקבל'], fields: ['תאריך'], look: {} }, STATUS);
    expect(t.form!.family).toBe('');
    expect(t.form!.fields).toEqual(['תאריך']);
    const d = drawForm(t.form!);
    expect([d.ok, d.kind, d.layout]).toEqual([true, 'status', 'rect']);
    expect(structure(t.form!).map((b) => b.text)).toEqual(['נתקבל']);
  });

  // the owner's report (2026-11-30): "אני רוצה תאריכון" gave a card whose row offered plain stamps, and a click on one
  // left no dater to come back to. a dater asked for in words is the customer's choice: the row lists the daters alone
  it('a dater asked for in words: the row lists the daters alone, and a later correction keeps it so', async () => {
    const LAWYER = { tmpl: 'lawyer', slots: { name: 'משה כהן', license: '354425' }, tail: { address: '', phones: [], email: '', web: '', extra: [] } };
    const t = await turn('אני רוצה תאריכון, משה כהן, עו"ד, מ.ר. 354425', { text: ['משה כהן', 'עו"ד', 'מ.ר. 354425'], look: { family: 'cat-28' } }, LAWYER);
    expect(t.form).toMatchObject({ family: 'cat-28', named: true });
    const s = toStamp(t.form);
    expect(s.band).toBeDefined();
    expect((s.types ?? []).map((x) => [x.key, x.on])).toEqual([['cat-28', true]]);
    expect(s.bodies.every((b) => b.kind === 'date')).toBe(true);

    // the next message changes the text and names no family: code carries the mark
    const again = await runTurn([{ role: 'user', text: 'תוסיף טלפון 050-1234567', form: s.form }], {
      extract: async () => JSON.stringify({ text: ['משה כהן', 'עו"ד', 'מ.ר. 354425', 'טלפון 050-1234567'], fields: null, look: {}, exact: false, confirm: false, say: '' }),
      place: async () => JSON.stringify({ ...LAWYER, tail: { ...LAWYER.tail, phones: [{ label: 'טלפון', number: '050-1234567' }] } }),
    });
    if ('err' in again) throw new Error(again.err);
    expect(again.form).toMatchObject({ family: 'cat-28', named: true });
    expect((toStamp(again.form).types ?? []).map((x) => x.key)).toEqual(['cat-28']);
  });

  // the owner's second report that day: "חותמת עגולה" gave a round stamp whose row offered rect and square stamps
  it('a shape asked for in words: the row lists only stamps of that shape; a family taken off takes the mark along', async () => {
    const WRITTEN = { tmpl: 'written', levels: [1, 2, 3, 3] };
    const text = ['הילה ברומר', 'מעצבת שיער', '0508545745', 'נתן 19 רמת ישי'];
    const t = await turn('חותמת עגולה הילה ברומר מעצבת שיער\n0508545745\nנתן 19 רמת ישי', { text, look: { kind: 'round' } }, WRITTEN);
    expect(t.form).toMatchObject({ kind: 'round', family: '', named: true });
    const s = toStamp(t.form);
    expect(s.orderable).toBe(true);
    expect((s.types ?? []).filter((x) => x.on).map((x) => x.key)).toEqual(['round']);
    expect((s.types ?? []).filter((x) => ['rect', 'square', 'cat-25'].includes(x.key))).toEqual([]);

    // "not a dater after all": the family goes, and the mark with it - the kind was never asked for
    const dater = toStamp({ ...JSON.parse(s.form), kind: 'rect', family: 'cat-28', named: true });
    const plain = await runTurn([{ role: 'user', text: 'בלי תאריכון, חותמת רגילה', form: dater.form }], {
      extract: async () => JSON.stringify({ text: null, fields: null, look: { family: '' }, exact: false, confirm: false, say: '' }),
      place: async () => JSON.stringify(WRITTEN),
    });
    if ('err' in plain) throw new Error(plain.err);
    expect(plain.form).toMatchObject({ family: '', named: false });
  });
});
