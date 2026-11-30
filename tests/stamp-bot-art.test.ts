/**
 * A drawing the customer attaches (stage 2 of "the bot draws every stamp the shop sells": a logo, a signature, a
 * finished stamp file). The form holds only its key; the drawing lives in the store and is drawn from the cache that
 * loadArt fills. Covered here: it draws in every kind and every place of the kind, alone too, and makes production
 * geometry (even-odd) that passes the preflight; a key that is not loaded is never orderable; a mark-only stamp is
 * ordered; the key survives a turn, every redraw with no model and cleanForm, and the model can neither set nor clear
 * it; the store round trip; the upload's checks. No test here calls the model.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Resvg } from '@resvg/resvg-js';
import { designerModelForProduct } from '@/designer/models';
import { toProductionSvg } from '@/designer/production';
import type { Design } from '@/designer/types';
import { getProduct } from '@/lib/content';
import { ART_DENSE, ART_LOST, ART_TYPE, ART_UNREADABLE, artFromPath, artKey, artOf, isArtKey, readArt, type Art } from '@/stamp-bot/art';
import { ensureArt, loadArt, saveArt, uploadArt } from '@/stamp-bot/art-store';
import { confirmedStamp, reframed, reinked, remarked, resized, restyled, retyped, toStamp, unpinned, withArt } from '@/stamp-bot/card';
import type { Stamp } from '@/stamp-bot/card-types';
import { drawForm } from '@/stamp-bot/draw';
import { cleanForm, WRITTEN, type Form, type Msg } from '@/stamp-bot/form';
import { INKS, KINDS, KIND_NAMES, type Kind } from '@/stamp-bot/kinds';
import { botDrawing, botLine } from '@/stamp-bot/order';
import { botPreflight, convert, renderBot } from '@/stamp-bot/production';
import { extractRequest, extractSystem } from '@/stamp-bot/prompt';
import { runTurn } from '@/stamp-bot/turn';
import { checkoutSchema, createOrder } from '@/server/orders/service';

// the store is the filesystem back end in a folder of its own; no database, no mail
const saved: Record<string, string | undefined> = {};
let dir = '';
const CLEAR = ['DATABASE_URL', 'POSTGRES_URL', 'NEON_DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'RESEND_API_KEY', 'SMTP_HOST', 'GREEN_API_INSTANCE', 'MANUAL_PAYMENT_AUTO_PRODUCTION', 'VERCEL'];
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-art-'));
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

// a wide drawing with a hole (a frame around a bar), and a tall one: path data normalised to width 1
const WIDE = 'M0 0L1 0L1 .4L0 .4ZM.1 .1L.9 .1L.9 .3L.1 .3Z';
const TALL = 'M0 0L1 0L1 2.5L0 2.5ZM.25 .3L.75 .3L.75 2.2L.25 2.2Z';
const NOT_SAVED = 'f'.repeat(32);

function art(d: string, ratio: number): Art {
  const a = artFromPath(d, ratio);
  if (typeof a === 'string') throw new Error(a);
  return a;
}

let wide = '';
let tall = '';
beforeAll(async () => {
  wide = await saveArt(art(WIDE, 0.4));
  tall = await saveArt(art(TALL, 2.5));
});

const TEXT = ['נועה בר', 'אדריכלית'];
const written = (texts: string[], extra: Record<string, unknown> = {}) => ({ tmpl: WRITTEN, written: texts.map((text, i) => ({ text, level: i ? 3 : 1 })), ...extra });

// production geometry of a drawing, and the preflight's errors on it
function produce(svg: string, kind: Kind, size: string) {
  const [w, h] = size.split('x').map(Number);
  const render = convert(svg, kind === 'round' ? 'round' : 'rect');
  const design: Design = { version: 1, modelId: 'bot-test', shape: render.shape, width: w, height: h, border: { style: 'none', thickness: 0, inset: 0, gap: 0 }, elements: [], inkColor: 'black' };
  return { render, errors: botPreflight(render, design).filter((i) => i.severity === 'error') };
}

const formOf = (s: Stamp) => JSON.parse(s.form) as Form;

describe('an attached drawing is drawn as the stamp mark', () => {
  for (const kind of KIND_NAMES) {
    for (const iconPos of KINDS[kind].iconPos) {
      for (const [name, key] of [
        ['wide', () => wide],
        ['tall', () => tall],
      ] as const) {
        it(`${kind}, ${iconPos}, ${name}: ok, even-odd in production, preflight clean`, () => {
          const form = cleanForm(written(kind === 'status' ? ['שולם'] : TEXT, { kind, art: key(), iconPos }));
          expect(form.art).toBe(key());
          const d = drawForm(form);
          expect(d.ok).toBe(true);
          expect(d.svg).toContain(`fill-rule="evenodd"`);
          const { render, errors } = produce(d.svg, d.kind, d.size);
          expect(render.items.some((i) => i.kind === 'path' && i.fillRule === 'evenodd')).toBe(true);
          expect(errors).toEqual([]);
        });
      }
    }
    it(`${kind}: the drawing alone fills the stamp`, () => {
      const d = drawForm(cleanForm({ tmpl: WRITTEN, kind, art: wide }));
      expect(d.ok).toBe(true);
      const { render, errors } = produce(d.svg, d.kind, d.size);
      expect(errors).toEqual([]);
      const mark = render.items.find((i) => i.kind === 'path' && i.fillRule === 'evenodd')!;
      expect(mark).toBeDefined();
      // as wide as most of what the stamp leaves inside its frame or rings
      expect((mark.bbox.maxX - mark.bbox.minX) / render.width).toBeGreaterThan(0.5);
    });
  }

  it('the laser file covers the pixels the customer saw, the hole of the drawing included', () => {
    const d = drawForm(cleanForm(written(TEXT, { art: wide, iconPos: 'right', color: 'blue' })));
    const prod = toProductionSvg(produce(d.svg, d.kind, d.size).render);
    expect(prod).toContain('fill-rule="evenodd"');
    const [w] = d.size.split('x').map(Number);
    // `pixels` is a copy made on every read: read it once
    const raster = (svg: string) => new Resvg(svg, { fitTo: { mode: 'width', value: w * 20 }, background: 'white' }).render().pixels;
    const a = raster(d.svg.split(INKS.blue).join('#000000'));
    const b = raster(prod);
    let inked = 0;
    let diff = 0;
    for (let i = 0; i < Math.min(a.length, b.length); i += 4) {
      if (a[i] < 128) inked++;
      if (Math.abs(a[i] - b[i]) > 128) diff++;
    }
    expect(inked).toBeGreaterThan(0);
    expect(diff / inked).toBeLessThan(0.001);
  });

  it('a round stamp of the drawing alone draws it once, in the center, even when it was placed on the sides', () => {
    const d = drawForm(cleanForm({ tmpl: WRITTEN, kind: 'round', art: wide, iconPos: 'sides' }));
    expect(d.svg.split('fill-rule="evenodd"').length - 1).toBe(1);
  });
});

describe('a drawing that is not loaded is never ordered', () => {
  const raw = written(TEXT, { art: NOT_SAVED });

  it('the store does not have it', async () => {
    expect(await ensureArt(NOT_SAVED)).toBe(false);
    expect(await ensureArt('not a key')).toBe(false);
  });

  it('toStamp: drawn without it, not orderable, the attach remedy', () => {
    const s = toStamp(raw);
    expect(formOf(s).art).toBe(NOT_SAVED);
    expect(s.svg).not.toContain('evenodd');
    expect(s.orderable).toBe(false);
    expect(s.why).toBe(ART_LOST);
    expect(s.remedy).toEqual({ kind: 'art' });
    expect(s.mark).toBeUndefined();
    expect(drawForm(cleanForm(raw)).ok).toBe(false);
  });

  it('botLine and botDrawing say so, and renderBot fails closed', () => {
    const good = toStamp(written(TEXT, { art: wide }));
    const slug = good.bodies.find((b) => b.size === good.size)!.slug;
    const line = botLine({ form: good.form, slug, ink: 'black', quantity: 1 });
    if (typeof line === 'string') throw new Error(line);
    const lost = JSON.stringify({ ...JSON.parse(line.design.bot!.form), art: NOT_SAVED });
    expect(botLine({ form: lost, slug, ink: 'black', quantity: 1, hash: good.hash })).toBe(ART_LOST);
    const product = getProduct(slug)!;
    const design: Design = { ...line.design, bot: { form: lost, hash: line.design.bot!.hash } };
    expect(botDrawing(design, designerModelForProduct(product)!, product)).toEqual({ err: ART_LOST });
    expect(() => renderBot(design)).toThrow();
  });
});

describe('a stamp of the drawing alone', () => {
  it('is made with no model call, and is ordered', async () => {
    const s = withArt('', wide)!;
    expect(s.orderable).toBe(true);
    expect(s.why).toBe('');
    expect(s.mark).toEqual({ places: [], size: 'm' });
    expect(formOf(s).art).toBe(wide);
    const body = s.bodies.find((b) => b.size === s.size)!;
    const line = botLine({ form: s.form, slug: body.slug, ink: 'black', quantity: 1, hash: s.hash });
    if (typeof line === 'string') throw new Error(line);
    const product = getProduct(body.slug)!;
    const got = botDrawing(line.design, designerModelForProduct(product)!, product);
    expect('svg' in got).toBe(true);
    expect(produce(line.previewSvg, s.kind as Kind, s.size).errors).toEqual([]);
    // the checkout loads the drawing itself (createOrder) before it freezes the line
    const order = await createOrder(
      checkoutSchema.parse({
        idempotencyKey: `test-${crypto.randomBytes(6).toString('hex')}`,
        customer: { name: 'בדיקה בדיקה', phone: '0501234567' },
        shipping: { method: 'pickup' },
        items: [{ productSlug: body.slug, design: line.design, ink: 'black', quantity: 1 }],
      }),
    );
    expect(order.items[0].design.bot?.svg).toContain('evenodd');
  }, 30_000);

  it('nothing to attach to a new stamp, or a key that is not one: null', () => {
    expect(withArt('', '')).toBeNull();
    expect(withArt('', 'nope')).toBeNull();
  });
});

describe('the key is carried by code', () => {
  let prev: Form;
  beforeAll(() => {
    prev = cleanForm(written(TEXT, { art: wide, iconPos: 'left' }));
  });

  async function turn(look: Record<string, unknown>, text: string[] | null, from: Form = prev, message = 'שינוי') {
    const msgs: Msg[] = [{ role: 'user', text: message, form: JSON.stringify(from) }];
    const t = await runTurn(msgs, {
      extract: async () => JSON.stringify({ text, fields: null, look, exact: false, confirm: false, say: '' }),
      place: async () => JSON.stringify({ tmpl: 'written', levels: (text ?? []).map((_, i) => (i ? 3 : 1)) }),
    });
    if ('err' in t) throw new Error(t.err);
    return t.form!;
  }

  it('through a text change and a look change', async () => {
    const a = await turn({}, [...TEXT, 'טל 054-1112233'], prev, 'תוסיף טל 054-1112233');
    expect(a.written.map((w) => w.text)).toEqual([...TEXT, 'טל 054-1112233']);
    expect(a.art).toBe(wide);
    expect(a.iconPos).toBe('left');
    const b = await turn({ color: 'blue', iconPos: 'top', iconSize: 'l' }, null);
    expect([b.art, b.color, b.iconPos, b.iconSize]).toEqual([wide, 'blue', 'top', 'l']);
  });

  it('the model can neither clear it nor set it, nor add an icon beside it', async () => {
    const a = await turn({ art: '', icon: 'star', color: 'red' }, null);
    expect([a.art, a.icon, a.color]).toEqual([wide, '', 'red']);
    const plain = cleanForm(written(TEXT));
    const b = await turn({ art: wide, color: 'red' }, null, plain);
    expect(b.art).toBe('');
  });

  it('through every redraw with no model', () => {
    const json = JSON.stringify(prev);
    const all: (Stamp | null)[] = [
      reinked(json, 'blue'),
      reframed(json, true),
      retyped(json, 'round'),
      restyled(json, 'even'),
      unpinned(json, 'black'),
      confirmedStamp(json),
      remarked(json, 'right', 's'),
      resized(json, toStamp(prev).bodies.at(-1)!.size),
    ];
    for (const s of all) {
      expect(s).not.toBeNull();
      expect(formOf(s!).art).toBe(wide);
    }
    const moved = remarked(json, 'right', 's')!;
    expect(moved.mark?.places.find((p) => p.on)?.key).toBe('right');
    expect(moved.mark?.size).toBe('s');
  });

  it('cleanForm: kept, an invalid one dropped; attaching clears the icon, and an icon is taken once it is off', () => {
    expect(cleanForm(JSON.parse(JSON.stringify(prev))).art).toBe(wide);
    expect(cleanForm({ ...prev, art: 'XYZ' }).art).toBe('');
    expect(isArtKey(wide)).toBe(true);
    const withIcon = cleanForm(written(TEXT, { icon: 'star' }));
    expect(withIcon.icon).toBe('star');
    expect(cleanForm({ ...withIcon, art: wide })).toMatchObject({ art: wide, icon: '' });
    const on = formOf(withArt(JSON.stringify(withIcon), wide)!);
    expect([on.art, on.icon]).toEqual([wide, '']);
    const off = formOf(withArt(JSON.stringify(on), '')!);
    expect(off.art).toBe('');
    expect(cleanForm({ ...off, icon: 'star' })).toMatchObject({ art: '', icon: 'star' });
  });

  it('the extract request says a logo is attached, and the prompt tells the truth about logos', () => {
    expect(extractRequest(prev, [], 'x')).toContain('attached a logo');
    expect(extractRequest(cleanForm(written(TEXT)), [], 'x')).not.toContain('attached a logo');
    const sys = extractSystem({ rect: [], round: [], square: [], status: [] });
    expect(sys).not.toContain('no logo or picture upload');
    expect(sys).toContain('צירוף לוגו או חתימה');
  });
});

describe('the store', () => {
  it('the same drawing is the same key, and a fresh process loads it from the store', async () => {
    const a = art(WIDE, 0.4);
    expect(await saveArt(a)).toBe(wide);
    expect(artKey(a.d)).toBe(wide);
    expect(fs.existsSync(path.join(dir, 'files', 'stamp-bot', 'art', `${wide}.json`))).toBe(true);
    vi.resetModules();
    const store = await import('@/stamp-bot/art-store');
    const cache = await import('@/stamp-bot/art');
    expect(cache.artOf(wide)).toBeNull();
    await store.loadArt(JSON.stringify(cleanForm(written(TEXT, { art: wide }))));
    expect(cache.artOf(wide)).toEqual(a);
    expect(artOf(wide)).toEqual(a);
  });

  it('a record that is not the drawing of its key is not taken', async () => {
    const a = art(WIDE, 0.4);
    expect(readArt(a, wide)).toEqual(a);
    expect(readArt({ ...a, d: a.d + 'Z' }, wide)).toBeNull();
    expect(readArt({ d: a.d }, wide)).toBeNull();
    await loadArt('not json'); // never throws
    await loadArt(null);
  });
});

describe('the upload', () => {
  // 8-bit RGBA PNG (what the browser's canvas makes): a black ring on transparent
  function ringPng(size = 120): string {
    const raw = Buffer.alloc((size * 4 + 1) * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const r = Math.hypot(x - size / 2, y - size / 2);
        if (r < size * 0.45 && r > size * 0.25) raw[y * (size * 4 + 1) + 1 + x * 4 + 3] = 255;
      }
    }
    const chunk = (t: string, d: Buffer) => {
      const td = Buffer.concat([Buffer.from(t), d]);
      const out = Buffer.alloc(12 + d.length);
      out.writeUInt32BE(d.length, 0);
      td.copy(out, 4);
      out.writeUInt32BE(zlib.crc32(td) >>> 0, 8 + d.length);
      return out;
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    return `data:image/png;base64,${png.toString('base64')}`;
  }

  it('a good PNG is traced, stored and drawn', async () => {
    const got = await uploadArt({ png: ringPng() });
    if ('err' in got) throw new Error(got.err);
    expect(isArtKey(got.key)).toBe(true);
    expect(got.ratio).toBeGreaterThan(0.9);
    expect(got.ratio).toBeLessThan(1.1);
    const d = drawForm(cleanForm(written(TEXT, { art: got.key })));
    expect(d.ok).toBe(true);
    expect(produce(d.svg, d.kind, d.size).errors).toEqual([]);
  }, 30_000);

  it('a path sent directly is taken inside its box, and refused outside it', async () => {
    const got = await uploadArt({ d: WIDE, ratio: 0.4 });
    expect(got).toEqual({ key: wide, ratio: 0.4 });
    expect(await uploadArt({ d: 'M0 0L1.5 0L1.5 .4L0 .4Z', ratio: 0.4 })).toEqual({ err: ART_UNREADABLE });
    expect(await uploadArt({ d: 'M0 0L1 0L1 .9L0 .9Z', ratio: 0.4 })).toEqual({ err: ART_UNREADABLE });
    expect(await uploadArt({ d: 'M0 0L1 0<script>', ratio: 0.4 })).toEqual({ err: ART_UNREADABLE });
  });

  it('a path too long to keep is refused', async () => {
    const pts: string[] = [];
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 40000; i++) pts.push(`${rnd().toFixed(5)} ${(rnd() * 0.5).toFixed(5)}`);
    expect(await uploadArt({ d: `M${pts.join('L')}Z`, ratio: 0.5 })).toEqual({ err: ART_DENSE });
  });

  it('anything else is not a format it takes', async () => {
    expect(await uploadArt({})).toEqual({ err: ART_TYPE });
    expect(await uploadArt({ png: 'data:image/jpeg;base64,AAAA' })).toEqual({ err: ART_TYPE });
    expect(await uploadArt({ png: `data:image/png;base64,${Buffer.from('GIF89a not a png at all, really').toString('base64')}` })).toEqual({ err: ART_TYPE });
  });
});
