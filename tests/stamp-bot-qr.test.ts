/**
 * QR stamps (stage 4 of "the bot draws every stamp the shop sells"). The encoder (src/stamp-bot/qr.ts) is checked
 * against published known answers piece by piece, and then against an independent decoder written here from the
 * specification: it reads a matrix back (format information with its BCH check, unmasking, the codewords in placement
 * order, de-interleaving, Reed-Solomon syndromes all zero, the byte-mode segment). End to end, a stamp with a QR is drawn,
 * converted to the production file, rasterised, sampled at the centre of every module (where the card says the code
 * is, never from the encoder's matrix) and decoded back to the text. That proves the drawing and the laser file carry
 * the matrix; it does not prove that a phone reads the stamped code. No test here calls the model.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Resvg } from '@resvg/resvg-js';
import { designerModelForProduct } from '@/designer/models';
import { toProductionSvg } from '@/designer/production';
import type { Design } from '@/designer/types';
import { getProduct } from '@/lib/content';
import { confirmedStamp, reframed, reinked, remarked, resized, restyled, retyped, toStamp, unpinned, withArt } from '@/stamp-bot/card';
import type { Stamp } from '@/stamp-bot/card-types';
import { dropped } from '@/stamp-bot/check';
import { drawForm, qrSurfaces } from '@/stamp-bot/draw';
import { QR_ASK, QR_LONG, QR_LONG_HERE, QR_MIN_MODULE, QR_QUIET, markOf } from '@/stamp-bot/draw/kit';
import { drawable, families, QR_FAMILY } from '@/stamp-bot/families';
import { cleanForm, qrText, WRITTEN, type Form, type Msg } from '@/stamp-bot/form';
import { botDrawing, botLine, orderableOn } from '@/stamp-bot/order';
import { botPreflight, convert, renderBot } from '@/stamp-bot/production';
import { extractRequest, extractSystem, LOOK_KEYS } from '@/stamp-bot/prompt';
import { runTurn } from '@/stamp-bot/turn';
import { checkoutSchema, createOrder } from '@/server/orders/service';
import { dataCodewords, formatBits, gfMul, qrEncode, qrSize, qrVersion, rsRemainder, versionBits } from '@/stamp-bot/qr';

// ---------------------------------------------------------------- an independent decoder (tests only)

// GF(256) of the specification: primitive element 2, x^8 + x^4 + x^3 + x^2 + 1
const POW: number[] = [];
{
  let v = 1;
  for (let i = 0; i < 255; i++) {
    POW.push(v);
    v = v & 0x80 ? ((v << 1) ^ 0x11d) & 0xff : v << 1;
  }
}
function mul(a: number, b: number) {
  if (!a || !b) return 0;
  return POW[(POW.indexOf(a) + POW.indexOf(b)) % 255];
}

// level M blocks per version (ISO/IEC 18004 table 9): [error correction codewords per block, data codewords per block...]
const M_BLOCKS: Record<number, [number, number[]]> = {
  1: [10, [16]],
  2: [16, [28]],
  3: [26, [44]],
  4: [18, [32, 32]],
  5: [24, [43, 43]],
  6: [16, [27, 27, 27, 27]],
  7: [18, [31, 31, 31, 31]],
  8: [22, [38, 38, 39, 39]],
  9: [22, [36, 36, 36, 37, 37]],
  10: [26, [43, 43, 43, 43, 44]],
};
// alignment pattern centres (ISO/IEC 18004 annex E)
const CENTRES: Record<number, number[]> = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };

// the remainder of a polynomial (bit list, highest first) divided by a generator (as a number of `deg + 1` bits)
function bchRemainder(value: number, bits: number, gen: number, deg: number) {
  let v = value;
  for (let i = bits - 1; i >= deg; i--) if ((v >> i) & 1) v ^= gen << (i - deg);
  return v;
}

// row r, column c: the module is part of a function pattern
function functionMap(size: number, version: number): boolean[][] {
  const f = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fill = (r0: number, c0: number, h: number, w: number) => {
    for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) if (r >= 0 && c >= 0 && r < size && c < size) f[r][c] = true;
  };
  // the three finders with their separators and the format areas next to them (9x9 top left, 9x8 / 8x9 at the others)
  fill(0, 0, 9, 9);
  fill(0, size - 8, 9, 8);
  fill(size - 8, 0, 8, 9);
  // an alignment pattern stands wherever its centre is not inside a finder's area
  const cs = CENTRES[version];
  for (const r of cs) for (const c of cs) if (!f[r][c]) fill(r - 2, c - 2, 5, 5);
  fill(6, 0, 1, size); // timing
  fill(0, 6, size, 1);
  if (version >= 7) {
    fill(0, size - 11, 6, 3);
    fill(size - 11, 0, 3, 6);
  }
  return f;
}

const MASK_RULE: ((i: number, j: number) => boolean)[] = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (_, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i * j) % 3) + ((i + j) % 2)) % 2 === 0,
];

// a matrix (m[row][column], true = dark) -> its text. throws on anything that does not check
function decode(m: boolean[][]): string {
  const size = m.length;
  const version = (size - 17) / 4;
  if (!Number.isInteger(version) || !M_BLOCKS[version]) throw new Error(`no version for ${size} modules`);
  // the format information, copy 1: column 8 rows 0-5, 7, 8; row 8 columns 7, 5-0 (bit 0 first)
  const cells: [number, number][] = [[0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8], [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0]];
  // copy 2: row 8 from the right edge, then column 8 up to the bottom edge
  const cells2: [number, number][] = [...Array.from({ length: 8 }, (_, i): [number, number] => [8, size - 1 - i]), ...Array.from({ length: 7 }, (_, k): [number, number] => [size - 7 + k, 8])];
  let format = -1;
  for (const list of [cells, cells2]) {
    const raw = list.reduce((a, [r, c], i) => a | ((m[r][c] ? 1 : 0) << i), 0) ^ 0x5412;
    if (bchRemainder(raw, 15, 0x537, 10) === 0) {
      format = raw >> 10;
      break;
    }
  }
  if (format < 0) throw new Error('format information does not check');
  if (format >> 3 !== 0) throw new Error(`level ${format >> 3} is not M`);
  if (!m[size - 8][8]) throw new Error('no dark module');
  const rule = MASK_RULE[format & 7];
  if (version >= 7) {
    const v = Array.from({ length: 18 }, (_, i): number => (m[Math.floor(i / 3)][size - 11 + (i % 3)] ? 1 : 0)).reduce((a, b, i) => a | (b << i), 0);
    if (v >> 12 !== version || bchRemainder(v, 18, 0x1f25, 12) !== 0) throw new Error('version information does not check');
  }
  // the bits, in placement order, unmasked
  const fn = functionMap(size, version);
  const bits: number[] = [];
  let up = true;
  for (let c = size - 1; c > 0; c -= 2) {
    if (c === 6) c = 5;
    for (let k = 0; k < size; k++) {
      const r = up ? size - 1 - k : k;
      for (const cc of [c, c - 1]) if (!fn[r][cc]) bits.push((m[r][cc] ? 1 : 0) ^ (rule(r, cc) ? 1 : 0));
    }
    up = !up;
  }
  const [ec, data] = M_BLOCKS[version];
  const total = data.reduce((a, b) => a + b, 0) + ec * data.length;
  const words = Array.from({ length: total }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((a, b) => (a << 1) | b, 0));
  // de-interleaved
  const blocks = data.map(() => [] as number[]);
  let at = 0;
  for (let i = 0; i < Math.max(...data); i++) data.forEach((len, b) => i < len && blocks[b].push(words[at++]));
  for (let i = 0; i < ec; i++) blocks.forEach((b) => b.push(words[at++]));
  // the syndromes: every block (data + ec, highest power first) is zero at a^0 .. a^(ec-1)
  for (const b of blocks) {
    for (let i = 0; i < ec; i++) {
      const s = b.reduce((acc, w) => mul(acc, POW[i]) ^ w, 0);
      if (s !== 0) throw new Error('a Reed-Solomon syndrome is not zero');
    }
  }
  const stream = blocks.flatMap((b, i) => b.slice(0, data[i]));
  const sbits = stream.flatMap((w) => Array.from({ length: 8 }, (_, i) => (w >> (7 - i)) & 1));
  let p = 0;
  const read = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | sbits[p++];
    return v;
  };
  if (read(4) !== 0b0100) throw new Error('not byte mode');
  const n = read(version < 10 ? 8 : 16);
  const bytes = Uint8Array.from({ length: n }, () => read(8));
  if (p > sbits.length) throw new Error('the count runs past the data');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

// ---------------------------------------------------------------- the encoder's pieces

describe('the encoder, piece by piece', () => {
  it('GF(256) with 0x11D', () => {
    expect(gfMul(2, 128)).toBe(0x1d);
    expect(gfMul(3, 7)).toBe(9);
    for (let a = 1; a < 256; a += 17) for (let b = 1; b < 256; b += 13) expect(gfMul(a, b)).toBe(mul(a, b));
  });

  it('the ten error correction codewords of a published block', () => {
    expect(rsRemainder([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17], 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });

  it('format and version information', () => {
    expect(formatBits('M', 0).toString(2).padStart(15, '0')).toBe('101010000010010');
    expect(formatBits('L', 0).toString(2).padStart(15, '0')).toBe('111011111000100');
    expect(versionBits(7).toString(2).padStart(18, '0')).toBe('000111110010010100');
  });

  it('the data codewords end in the pad bytes and fill the version', () => {
    const w = dataCodewords(new TextEncoder().encode('ab'), 1);
    expect(w).toHaveLength(16);
    expect(w.slice(0, 4)).toEqual([0x40, 0x26, 0x16, 0x20]);
    expect(w.slice(4, 8)).toEqual([0xec, 0x11, 0xec, 0x11]);
  });

  it('the smallest version that holds the bytes, none past version 10', () => {
    expect(qrVersion('a'.repeat(14))).toBe(1);
    expect(qrVersion('a'.repeat(15))).toBe(2);
    expect(qrVersion('a'.repeat(26))).toBe(2);
    expect(qrVersion('a'.repeat(27))).toBe(3);
    expect(qrVersion('a'.repeat(42))).toBe(3);
    expect(qrVersion('a'.repeat(62))).toBe(4);
    expect(qrVersion('a'.repeat(213))).toBe(10);
    expect(qrVersion('a'.repeat(214))).toBeNull();
    expect(qrVersion('')).toBeNull();
    expect(qrVersion('ש'.repeat(13))).toBe(2); // two bytes a letter
    expect(qrEncode('a'.repeat(214))).toBeNull();
  });
});

describe('the encoder against the independent decoder', () => {
  const texts = ['https://stamp2go.co.il', 'HELLO WORLD', 'https://Example.com/Menu?id=17&lang=HE%20x#top', 'חותמת עם קוד QR', '😀 emoji', ' x ', '0'];
  for (let n = 1; n <= 213; n += 7) texts.push('https://example.com/' + 'abcdefghij'.repeat(30).slice(0, Math.max(0, n - 20)));
  for (const t of texts) {
    it(`${t.length} chars: decodes back`, () => {
      const code = qrEncode(t)!;
      expect(code.size).toBe(qrSize(code.version));
      expect(code.dark.length).toBe(code.size);
      expect(decode(code.dark)).toBe(t);
    });
  }

  it('every version 1 to 10 is reached', () => {
    const seen = new Set(texts.map((t) => qrEncode(t)!.version));
    for (let v = 1; v <= 10; v++) expect(seen.has(v)).toBe(true);
  });
});

// ---------------------------------------------------------------- the QR stamps

const QR_RECT = 'חותמת-qr-דגם-1438'; // 38x14
const QR_SMALL = 'חותמת-qr-דגם-1414'; // 14x14
const QR_SQUARE = 'חותמת-qr-דגם-4040'; // 40x40
const QR_ROUND = 'חותמת-qr-עגולה-דגם-4040'; // round 40
const QR_PRODUCTS = [QR_SMALL, QR_RECT, QR_ROUND, QR_SQUARE];
// the same surfaces sold without a QR, for much less
const PRINT_20 = 'חותמת-פרינט-20';
const Q540 = 'print-q-540';
const R540 = 'print-r-540';

const LINK = 'https://stamp2go.co.il/m'; // 24 characters: version 2
const LONG = 'https://stamp2go.co.il/menu/pizza?table=12&lang=he&ref=stamp'; // 60 characters: version 4
const HEBREW = 'חותמות בקלות ובמהירות'; // two bytes a letter: 40 bytes, version 3
const MIXED = 'https://Example.com/Menu%20A?id=17&Lang=HE#Top';

const lines = (texts: string[], extra: Record<string, unknown> = {}) => ({ tmpl: WRITTEN, written: texts.map((text, i) => ({ text, level: i ? 3 : 1 })), ...extra });
const formOf = (s: Stamp) => JSON.parse(s.form) as Form;
const errorsOf = (design: Design) => botPreflight(renderBot(design), design).filter((i) => i.severity === 'error');

function lineOf(s: Stamp, slug = s.bodies.find((b) => b.size === s.size)!.slug) {
  const l = botLine({ form: s.form, slug, ink: 'black', quantity: 1, hash: s.hash });
  if (typeof l === 'string') throw new Error(l);
  return l;
}

type Ex = { text?: string[] | null; look?: Record<string, string> };
async function turn(message: string, ex: Ex, prev: Form | null = null, history: Msg[] = []) {
  const msgs: Msg[] = [...history, { role: 'user', text: message, form: prev ? JSON.stringify(prev) : undefined }];
  const t = await runTurn(msgs, {
    extract: async () => JSON.stringify({ text: null, fields: null, look: {}, exact: false, confirm: false, say: '', ...ex }),
    place: async () => JSON.stringify({ tmpl: 'written', levels: (ex.text ?? []).map((_, i) => (i ? 3 : 1)) }),
  });
  if ('err' in t) throw new Error(t.err);
  return t;
}

describe('the QR products are drawn, each with its code', () => {
  it('the four are drawable, one family of four surfaces', () => {
    for (const slug of QR_PRODUCTS) expect(drawable(slug)).toBe(true);
    const fam = families().find((f) => f.key === QR_FAMILY)!;
    expect(fam.label).toBe('חותמת QR');
    expect([...fam.slugs].sort()).toEqual([...QR_PRODUCTS].sort());
    expect(fam.surfaces.map((s) => `${s.kind} ${s.size.w}x${s.size.h}`)).toEqual(['square 14x14', 'rect 38x14', 'round 40x40', 'square 40x40']);
  });

  it('a code alone, made in a turn, is ordered on the 14x14', async () => {
    const t = await turn(`חותמת QR עם הקישור ${LINK}`, { look: { qr: LINK } });
    expect(t.outcome).toBe('ok');
    expect(t.left).toEqual([]);
    expect(t.form!.qr).toBe(LINK);
    const s = toStamp(t.form);
    expect([s.size, s.kind, s.orderable]).toEqual(['14x14', 'square', true]);
    expect(s.bodies.map((b) => b.slug)).toContain(QR_SMALL);
    const l = lineOf(s, QR_SMALL);
    expect(l.productSlug).toBe(QR_SMALL);
    expect(errorsOf(l.design)).toEqual([]);
  });

  it('a code with two lines lands on the 38x14 or bigger, and is ordered there', async () => {
    const text = ['פיצה הגפן', '03-5551234'];
    const t = await turn(`חותמת עם QR ${LINK}: פיצה הגפן, 03-5551234`, { text, look: { qr: LINK } });
    const s = toStamp(t.form);
    expect(['38x14', '40x40']).toContain(s.size);
    expect(s.orderable).toBe(true);
    const l = lineOf(s);
    expect(QR_PRODUCTS).toContain(l.productSlug);
    expect(errorsOf(l.design)).toEqual([]);
  });

  for (const slug of QR_PRODUCTS) {
    it(`${slug}: a code (with a line where it holds one) converts to production geometry and passes the preflight`, () => {
      const s = toStamp(lines(slug === QR_SMALL ? [] : ['פיצה הגפן'], { on: slug, qr: LINK }));
      expect(s.orderable).toBe(true);
      expect(s.qr?.n).toBe(25);
      const [w] = s.size.split('x').map(Number);
      // the module is never under the smallest one
      expect((s.qr!.box!.w * w) / s.qr!.n!).toBeGreaterThanOrEqual(QR_MIN_MODULE - 1e-9);
      const l = lineOf(s, slug);
      expect(l.productSlug).toBe(slug);
      expect(errorsOf(l.design)).toEqual([]);
    });
  }

  it('a status stamp with a code stands on the rect QR stamp, the code beside its word', () => {
    const s = toStamp({ tmpl: 'status', slots: { word: 'שולם' }, qr: LINK });
    expect([s.kind, s.size, s.orderable]).toEqual(['status', '38x14', true]);
    expect(s.svg).not.toContain('<rect');
    expect(s.qr!.places.map((p) => p.key)).toEqual(['right', 'left']);
    expect(errorsOf(lineOf(s, QR_RECT).design)).toEqual([]);
  });

  it('no frame on a stamp with a QR; a seal keeps its rings, with the code inside them', () => {
    const rect = cleanForm(lines(['פיצה הגפן'], { qr: LINK, frame: 'single' }));
    expect(rect.frame).toBe('');
    expect(drawForm(rect).svg).not.toContain('<rect');
    expect(toStamp(rect).frame).toBeNull();
    expect(reframed(JSON.stringify(rect), true)!.svg).not.toContain('<rect');
    expect(drawForm(cleanForm(lines(['פיצה הגפן'], { qr: LINK, kind: 'square' }))).svg).not.toContain('<rect');
    expect(drawForm(cleanForm(lines([], { qr: LINK, kind: 'square' }))).svg).not.toContain('<rect');
    expect(drawForm(cleanForm(lines(['פיצה הגפן'], { qr: LINK, kind: 'round' }))).svg).toContain('<ellipse');
  });

  it('the code is a mark with a smallest side and a light margin', () => {
    const m = markOf(cleanForm(lines([], { qr: LINK })))!;
    expect(m.kind).toBe('qr');
    expect(m.min).toBeCloseTo(25 * QR_MIN_MODULE * 10);
    expect(m.quiet(100)).toBeCloseTo((100 * QR_QUIET) / 25);
    expect(markOf(cleanForm(lines(['x'], { icon: 'star' })))!.min).toBe(0);
  });

  it('the card says where the code may stand, and moves it with no model', () => {
    const rect = toStamp(lines(['פיצה הגפן'], { qr: LINK }));
    expect(rect.qr!.places.map((p) => `${p.key}${p.on ? '*' : ''}`)).toEqual(['right*', 'left']);
    const left = remarked(rect.form, 'left', '')!;
    expect(left.qr!.places.find((p) => p.on)!.key).toBe('left');
    expect(left.qr!.box!.x).toBeLessThan(0.5);
    expect(rect.qr!.box!.x).toBeGreaterThan(0.5);
    expect(formOf(left).iconSize).toBe(formOf(rect).iconSize);
    expect(toStamp(lines(['פיצה הגפן'], { qr: LINK, kind: 'round' })).qr!.places).toEqual([]);
    // a stamp with no code has none
    expect(toStamp(lines(['פיצה הגפן'])).qr).toBeUndefined();
  });
});

describe('a stamp with a QR goes on a QR product only, and a QR product takes only one', () => {
  const pairs: [string, string][] = [
    [QR_RECT, PRINT_20],
    [QR_SQUARE, Q540],
    [QR_ROUND, R540],
  ];
  for (const [qr, plain] of pairs) {
    it(`${qr} and ${plain}: the same surface, never the other one's stamp`, () => {
      const p = getProduct(plain)!;
      const q = getProduct(qr)!;
      const mp = designerModelForProduct(p)!;
      const mq = designerModelForProduct(q)!;
      expect([mp.width, mp.height, mp.shape]).toEqual([mq.width, mq.height, mq.shape]);

      // a stamp with a QR, drawn on the QR product: not on the plain one
      const withQr = toStamp(lines(['פיצה הגפן'], { on: qr, qr: LINK }));
      expect(withQr.orderable).toBe(true);
      const f = cleanForm(formOf(withQr));
      const d = drawForm(f);
      expect(orderableOn(f, d, q)).toBe(true);
      expect(orderableOn(f, d, p)).toBe(false);
      expect(botLine({ form: withQr.form, slug: plain, ink: 'black', quantity: 1 })).toBeTypeOf('string');
      const l = lineOf(withQr, qr);
      expect(botDrawing({ ...l.design, modelId: plain }, mp, p)).toHaveProperty('err');
      expect(botDrawing(l.design, mq, q)).toHaveProperty('svg');

      // a stamp without one, drawn on the plain product: not on the QR one
      const plainStamp = toStamp(lines(['פיצה הגפן'], { on: plain }));
      expect(plainStamp.orderable).toBe(true);
      const g = cleanForm(formOf(plainStamp));
      const e = drawForm(g);
      expect(orderableOn(g, e, p)).toBe(true);
      expect(orderableOn(g, e, q)).toBe(false);
      expect(botLine({ form: plainStamp.form, slug: qr, ink: 'black', quantity: 1 })).toBeTypeOf('string');
      const pl = lineOf(plainStamp, plain);
      expect(botDrawing({ ...pl.design, modelId: qr }, mq, q)).toHaveProperty('err');
    });
  }

  it('a code forces the QR family: a plain product chosen in advance, or another family, is let go', () => {
    const f = cleanForm(lines(['פיצה הגפן'], { on: PRINT_20, family: 'cat-30', qr: LINK }));
    expect([f.on, f.family]).toEqual(['', QR_FAMILY]);
    expect(cleanForm(lines(['פיצה הגפן'], { on: QR_RECT, qr: LINK })).on).toBe(QR_RECT);
  });

  it('a QR product (or the family) with no link yet asks for the link', () => {
    for (const raw of [lines(['פיצה הגפן'], { on: QR_RECT }), lines(['פיצה הגפן'], { family: QR_FAMILY }), lines([], { on: QR_SMALL })]) {
      const s = toStamp(raw);
      expect(s.orderable).toBe(false);
      expect(s.why).toBe(QR_ASK);
    }
  });

  it('the type row offers the QR stamps only to a stamp with a code', () => {
    const plain = toStamp(lines(['פיצה הגפן']));
    expect((plain.types ?? []).some((t) => t.key.startsWith(QR_FAMILY))).toBe(false);
    const qr = toStamp(lines(['פיצה הגפן'], { qr: LINK }));
    const keys = (qr.types ?? []).map((t) => t.key);
    expect(keys.every((k) => k.startsWith(QR_FAMILY))).toBe(true);
    expect(keys.length).toBeGreaterThanOrEqual(2);
  });

  describe('through the checkout', () => {
    const saved: Record<string, string | undefined> = {};
    let dir = '';
    const CLEAR = ['DATABASE_URL', 'POSTGRES_URL', 'NEON_DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'RESEND_API_KEY', 'SMTP_HOST', 'GREEN_API_INSTANCE', 'MANUAL_PAYMENT_AUTO_PRODUCTION', 'VERCEL'];
    beforeAll(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-qr-'));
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

    it('a QR stamp is ordered on its QR product, and refused on the plain one of its size', async () => {
      const l = lineOf(toStamp(lines(['פיצה הגפן'], { on: QR_RECT, qr: LINK })), QR_RECT);
      const order = await createOrder(input(QR_RECT, l.design));
      expect(order.items[0].productSlug).toBe(QR_RECT);
      expect(order.items[0].design.bot?.svg).toContain('fill-rule="nonzero"');
      await expect(createOrder(input(PRINT_20, { ...l.design, modelId: PRINT_20 }))).rejects.toThrow();
    }, 30_000);
  });
});

describe('the text of the code is the customer\'s, character for character', () => {
  it('its own cleaner: only control characters go and the ends are trimmed; over 300 characters it is not kept', () => {
    expect(qrText(MIXED)).toBe(MIXED);
    expect(qrText(`  ${MIXED}\u0007\n`)).toBe(MIXED);
    expect(qrText('a "quoted" ״word״   with  spaces')).toBe('a "quoted" ״word״   with  spaces');
    expect(qrText('x'.repeat(300))).toHaveLength(300);
    expect(qrText('x'.repeat(301))).toBe('');
    expect(qrText(17)).toBe('');
    const f = cleanForm(lines(['פיצה הגפן'], { qr: MIXED }));
    expect(f.qr).toBe(MIXED);
    expect(cleanForm(JSON.parse(JSON.stringify(f))).qr).toBe(MIXED);
  });

  it('setting it clears the icon and the attached drawing: one mark per stamp', () => {
    const f = cleanForm(lines(['פיצה הגפן'], { qr: LINK, icon: 'star', art: 'a'.repeat(32) }));
    expect([f.qr, f.icon, f.art]).toEqual([LINK, '', '']);
    const s = toStamp(f);
    expect(formOf(withArt(s.form, 'b'.repeat(32))!).art).toBe('');
  });

  it('a turn keeps what the customer wrote verbatim, and drops anything else', async () => {
    const a = await turn(`תעשו חותמת QR לקישור ${MIXED} עם השם פיצה הגפן`, { text: ['פיצה הגפן'], look: { qr: MIXED } });
    expect(a.form!.qr).toBe(MIXED);
    expect(a.left).toEqual([]);
    // the case changed, a character added: not the customer's
    for (const wrong of [MIXED.toLowerCase(), MIXED + '/']) {
      const b = await turn(`תעשו חותמת QR לקישור ${MIXED} עם השם פיצה הגפן`, { text: ['פיצה הגפן'], look: { qr: wrong } });
      expect(b.form!.qr).toBe('');
      expect(b.why).toContain('qr:');
    }
    // an earlier message of the customer counts
    const history: Msg[] = [
      { role: 'user', text: `הקישור הוא ${MIXED}` },
      { role: 'ai', text: 'הכנתי חותמת מהשורות שכתבת.' },
    ];
    const c = await turn('תוסיף אותו כ-QR', { look: { qr: MIXED } }, cleanForm(lines(['פיצה הגפן'])), history);
    expect(c.form!.qr).toBe(MIXED);
  });

  it('it survives a text change and a look change, and the model takes it off with ""', async () => {
    const prev = cleanForm(lines(['פיצה הגפן'], { qr: LINK }));
    const a = await turn('תוסיף 03-5551234', { text: ['פיצה הגפן', '03-5551234'] }, prev);
    expect(a.form!.qr).toBe(LINK);
    const b = await turn('בכחול', { look: { color: 'blue' } }, a.form);
    expect([b.form!.qr, b.form!.color]).toEqual([LINK, 'blue']);
    const c = await turn('בלי QR', { look: { qr: '' } }, b.form);
    expect([c.form!.qr, c.form!.family]).toEqual(['', '']);
  });

  it('the link that became the code is not left out; a second link on no line still is', () => {
    const f = cleanForm(lines(['פיצה הגפן'], { qr: MIXED }));
    expect(dropped(`חותמת QR ${MIXED} פיצה הגפן`, f, ['פיצה הגפן'], [])).toEqual([]);
    expect(dropped(`חותמת QR ${MIXED} פיצה הגפן, www.other-site.co.il`, f, ['פיצה הגפן'], [])).toEqual(['www.other-site.co.il']);
    expect(dropped(`חותמת QR ${MIXED} פיצה הגפן`, cleanForm(lines(['פיצה הגפן'])), ['פיצה הגפן'], [])).toEqual([MIXED]);
  });

  it('every redraw with no model keeps it, and so do the pinned cart line and its card opened back', () => {
    const s = toStamp(lines(['פיצה הגפן'], { qr: MIXED }));
    const json = s.form;
    const all: (Stamp | null)[] = [
      reinked(json, 'blue'),
      reframed(json, true),
      retyped(json, `${QR_FAMILY}:round`),
      restyled(json, 'even'),
      unpinned(json, 'black'),
      confirmedStamp(json),
      remarked(json, 'left', ''),
      // a code alone on the small square, redrawn on the big one
      resized(toStamp(lines([], { qr: MIXED, kind: 'square' })).form, '40x40', 'square'),
    ];
    for (const x of all) {
      expect(x).not.toBeNull();
      expect(formOf(x!).qr).toBe(MIXED);
      expect(x!.qr?.text).toBe(MIXED);
    }
    // 46 characters need a module the 38x14 cannot give: the line is ordered on the big square
    expect(s.orderable).toBe(false);
    const l = lineOf(toStamp(lines(['פיצה הגפן'], { qr: MIXED, kind: 'square' })));
    expect(l.productSlug).toBe(QR_SQUARE);
    expect(JSON.parse(l.design.bot!.form).qr).toBe(MIXED);
    expect(formOf(unpinned(l.design.bot!.form, 'black')!).qr).toBe(MIXED);
  });

  it('the prompt has the key, and the request shows the code', () => {
    expect(LOOK_KEYS).toContain('qr');
    const sys = extractSystem({ rect: [], round: [], square: [], status: [] });
    expect(sys).toContain('"qr": "" (none) or the link or text');
    expect(sys).toContain(`${QR_FAMILY} (`);
    expect(extractRequest(cleanForm(lines(['פיצה הגפן'], { qr: MIXED })), [], 'x')).toContain(JSON.stringify(MIXED).slice(1, -1));
  });
});

describe('a link too long for the stamp', () => {
  it('too long for any QR stamp: says to shorten it', () => {
    const long = 'https://stamp2go.co.il/' + 'a'.repeat(240); // past version 10
    expect(qrSurfaces(long)).toEqual([]);
    const s = toStamp(lines(['פיצה הגפן'], { qr: long }));
    expect(s.orderable).toBe(false);
    expect(s.why).toBe(QR_LONG);
    expect(s.qr?.box).toBeUndefined();
    expect(toStamp(lines([], { qr: long })).why).toBe(QR_LONG);
  });

  it('too long for the size chosen: says to shorten it or choose a bigger size; the family walk goes on to a bigger one', () => {
    expect(qrSurfaces(LONG).map((s) => `${s.kind} ${s.size.w}x${s.size.h}`)).toEqual(['round 40x40', 'square 40x40']);
    const small = toStamp(lines([], { on: QR_SMALL, qr: LONG }));
    expect(small.orderable).toBe(false);
    expect(small.why).toBe(QR_LONG_HERE);
    const pinned = toStamp(lines([], { kind: 'square', size: '14x14', qr: LONG }));
    expect(pinned.why).toBe(QR_LONG_HERE);
    expect(pinned.remedy).toEqual({ kind: 'dense', bigger: true });
    const walked = toStamp(lines([], { kind: 'square', qr: LONG }));
    expect([walked.size, walked.orderable]).toEqual(['40x40', true]);
  });
});

// ---------------------------------------------------------------- end to end: the laser file read back

describe('the production file carries the code: rasterised, sampled where the card says the code is, decoded', () => {
  const PX = 40; // pixels per mm: a 0.4 mm module is 16 pixels

  // the production svg of the stamp's drawing (the laser file's path), rasterised
  function raster(s: Stamp) {
    const [w] = s.size.split('x').map(Number);
    const prod = toProductionSvg(convert(s.svg, s.kind === 'round' ? 'round' : 'rect'));
    const img = new Resvg(prod, { fitTo: { mode: 'width', value: w * PX }, background: 'white' }).render();
    const px = img.pixels;
    return { px, W: img.width, H: img.height, dark: (x: number, y: number) => px[(y * img.width + x) * 4] < 128 };
  }

  let read = 0;
  for (const text of [LINK, LONG, HEBREW]) {
    for (const slug of QR_PRODUCTS) {
      it(`${text.length} characters on ${slug}`, () => {
        const sized = toStamp(lines([], { on: slug, qr: text }));
        if (!sized.orderable) {
          // the products that cannot hold this code say so, and are exactly those the code needs a smaller module on
          expect(sized.why).toBe(QR_LONG_HERE);
          expect(text).toBe(LONG);
          expect([QR_SMALL, QR_RECT]).toContain(slug);
          return;
        }
        // with a line beside it where the stamp holds one
        const withLine = toStamp(lines(['סטמפ טו גו'], { on: slug, qr: text }));
        const s = withLine.orderable ? withLine : sized;
        const [w, h] = s.size.split('x').map(Number);
        const { box, n } = s.qr as Required<NonNullable<Stamp['qr']>>;
        const r = raster(s);
        const m = (box.w * w) / n; // mm per module
        expect(m).toBeGreaterThanOrEqual(QR_MIN_MODULE - 1e-9);
        const at = (v: number) => Math.floor(v * PX);
        const matrix = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => r.dark(at(box.x * w + (j + 0.5) * m), at(box.y * h + (i + 0.5) * m))));
        expect(decode(matrix)).toBe(text);
        // the light margin: no ink within four modules of the code, inside the stamp (beyond its edge is paper)
        const q = QR_QUIET * m;
        const x0 = box.x * w;
        const y0 = box.y * h;
        const side = box.w * w;
        let ink = 0;
        for (let y = Math.max(0, at(y0 - q) + 1); y < Math.min(r.H, at(y0 + side + q) - 1); y++) {
          for (let x = Math.max(0, at(x0 - q) + 1); x < Math.min(r.W, at(x0 + side + q) - 1); x++) {
            const inside = x >= at(x0) - 1 && x <= at(x0 + side) + 1 && y >= at(y0) - 1 && y <= at(y0 + side) + 1;
            if (!inside && r.dark(x, y)) ink++;
          }
        }
        expect(ink).toBe(0);
        read++;
      });
    }
  }

  it('the short link and the Hebrew text on all four, the long link on the two big ones', () => {
    expect(read).toBe(10);
  });

  it('on screen, two neighbouring dark modules show no seam between them, at any scale', () => {
    const code = qrEncode(LINK)!;
    const s = toStamp(lines(['פיצה הגפן'], { qr: LINK }));
    const [w, h] = s.size.split('x').map(Number);
    const { box, n } = s.qr as Required<NonNullable<Stamp['qr']>>;
    const m = (box.w * w) / n;
    const inkLevel = parseInt(s.svg.match(/<g fill="#([0-9a-f]{2})/i)![1], 16); // the red channel of the ink
    for (const scale of [7.3, 11.17, 23.9]) {
      const img = new Resvg(s.svg, { fitTo: { mode: 'width', value: Math.round(w * scale) }, background: 'white' }).render();
      const px = img.pixels;
      const k = img.width / w;
      let lightest = 0;
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          if (!code.dark[i][j]) continue;
          // the edge it shares with the module under it, and with the one to its right
          if (i + 1 < n && code.dark[i + 1][j]) {
            const x = Math.floor((box.x * w + (j + 0.5) * m) * k);
            const y = Math.floor((box.y * h + (i + 1) * m) * k);
            for (const yy of [y - 1, y, y + 1]) lightest = Math.max(lightest, px[(yy * img.width + x) * 4]);
          }
          if (j + 1 < n && code.dark[i][j + 1]) {
            const x = Math.floor((box.x * w + (j + 1) * m) * k);
            const y = Math.floor((box.y * h + (i + 0.5) * m) * k);
            for (const xx of [x - 1, x, x + 1]) lightest = Math.max(lightest, px[(y * img.width + xx) * 4]);
          }
        }
      }
      expect(lightest).toBeLessThanOrEqual(inkLevel + 2);
    }
  });
});
