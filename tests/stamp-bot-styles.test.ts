/**
 * The styles stage: every kind keeps one structure (its default look of before), and a style is that structure with
 * other proportions. rect has two: `classic` (the default, drawing exactly what it drew) and `even` (a smaller head,
 * bigger details, a long detail row broken to grow them). A look that no longer exists is cleaned to the default.
 * The card names every style of the stamp's kind in a row of words, and a click redraws with no model call.
 * No test here calls the model.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SHAPES, drawForm } from '@/stamp-bot/draw';
import { U, minFont, readable } from '@/stamp-bot/draw/kit';
import { layRect } from '@/stamp-bot/draw/rect';
import { STYLES } from '@/stamp-bot/draw/styles';
import { cleanForm, structure } from '@/stamp-bot/form';
import { KINDS, KIND_NAMES, sizeName, type StampSize } from '@/stamp-bot/kinds';
import { SAMPLES } from '@/stamp-bot/samples';
import { restyled, toStamp } from '@/stamp-bot/card';
import { FIXED, REMOVED } from './stamp-bot-fixed-forms';

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const mm = (v: number) => Math.round((v / U) * 100) / 100;

// the size as the walk knows it, or one built like it (a size of no body of the 12)
function sizeOf(w: number, h: number): StampSize {
  return KINDS.rect.sizes.find((s) => sizeName(s) === `${w}x${h}`) ?? { w, h };
}

// the letter heights the layout set, in mm: the biggest head letter and the smallest detail letter. ok = every letter
// readable on the size (the one rule of what a size holds)
function letters(raw: Record<string, unknown>, size: StampSize, look: string) {
  const form = cleanForm({ ...raw, kind: 'rect' });
  const l = layRect(form, structure(form), size, look);
  return { head: mm(l.head), detail: mm(l.detail), texts: l.texts, rows: l.rows, ok: readable(l, minFont('rect', size)) };
}

const LAWYER = {
  tmpl: 'lawyer',
  slots: { name: 'משה כהן', license: '35442' },
  tail: { address: "רח' הדוגמה 1, תל אביב", phones: [{ label: '', number: '031234567' }], email: 'moshe@cohen-law.co.il' },
};
const SHOP = {
  tmpl: 'business',
  slots: { name: 'פרחי העמק', description: 'משלוחי פרחים לכל הארץ' },
  tail: { address: "שדרות ירושלים 125, קניון העמק, קומה ב', עפולה", phones: [{ label: '', number: '046677889' }] },
};

describe('one structure per kind', () => {
  it('rect has the default and `even`; the other kinds one style, the default look of before', () => {
    expect(STYLES.rect.map((s) => [s.id, s.label])).toEqual([
      ['classic', 'רגיל'],
      ['even', 'מאוזן'],
    ]);
    expect(STYLES.round.map((s) => s.id)).toEqual(['modern']);
    expect(STYLES.square.map((s) => s.id)).toEqual(['single']);
    expect(STYLES.status.map((s) => s.id)).toEqual(['double']);
    for (const k of KIND_NAMES) expect(SHAPES[k].looks).toEqual(STYLES[k]);
  });

  it("'' and the default id draw the same stamp, in every fixed form", () => {
    for (const [name, raw] of Object.entries(FIXED)) {
      const form = cleanForm(raw);
      const def = SHAPES[form.kind].looks[0].id;
      expect(hash(drawForm(cleanForm({ ...raw, look: def })).svg), name).toBe(hash(drawForm(cleanForm({ ...raw, look: '' })).svg));
    }
  });

  it('a look that no longer exists is cleaned to the default and draws it', () => {
    for (const [name, raw] of Object.entries(REMOVED)) {
      const form = cleanForm(raw);
      expect(form.look, name).toBe('');
      expect(drawForm(form).svg, name).toBe(drawForm(cleanForm({ ...raw, look: '' })).svg);
    }
    // a style of another kind is not one of this kind's
    expect(cleanForm({ ...LAWYER, kind: 'rect', look: 'modern' }).look).toBe('');
    expect(cleanForm({ ...LAWYER, kind: 'round', look: 'even' }).look).toBe('');
    expect(cleanForm({ ...LAWYER, kind: 'rect', look: 'even' }).look).toBe('even');
  });

  it('the frame toggle draws a single frame in both styles', () => {
    for (const look of ['classic', 'even']) {
      const plain = drawForm(cleanForm({ ...LAWYER, look })).svg;
      const framed = drawForm(cleanForm({ ...LAWYER, look, frame: 'single' })).svg;
      expect(plain.match(/<rect /g)?.length ?? 0).toBe(0);
      expect(framed.match(/<rect /g)?.length).toBe(1);
    }
  });
});

describe('the style `even`: a smaller head, bigger details', () => {
  it('the lawyer on 69x30 and the doctor sample on 58x22 land on the measured numbers', () => {
    const lawyer = sizeOf(69, 30);
    expect(letters(LAWYER, lawyer, 'classic')).toMatchObject({ head: 4.43, detail: 2.37 });
    expect(letters(LAWYER, lawyer, 'even')).toMatchObject({ head: 3.95, detail: 2.76 });
    const doctor = sizeOf(58, 22);
    expect(letters(SAMPLES['print-40'], doctor, 'classic')).toMatchObject({ head: 3.22, detail: 1.73 });
    expect(letters(SAMPLES['print-40'], doctor, 'even')).toMatchObject({ head: 2.9, detail: 2.03 });
  });

  it('a long address on 58x22 breaks into two rows, and its letters come out taller than in the default', () => {
    const size = sizeOf(58, 22);
    const classic = letters(SHOP, size, 'classic');
    const even = letters(SHOP, size, 'even');
    const form = cleanForm({ ...SHOP, kind: 'rect' });
    const at = structure(form).findIndex((b) => b.text === SHOP.tail.address);
    expect(classic.texts[at]).toHaveLength(1);
    expect(even.texts[at]).toHaveLength(2);
    expect(even.texts[at].join(' ')).toBe(SHOP.tail.address);
    expect(even.detail).toBeGreaterThan(classic.detail);
    // the extra row costs nothing a size counts: both styles stay readable on 58x22
    expect([classic.ok, even.ok]).toEqual([true, true]);
    expect(even.rows).toBe(classic.rows + 1);
  });
});

describe('the row "סגנון" of the card', () => {
  it('lists both styles of a rect stamp, the current one marked', () => {
    const s = toStamp(LAWYER);
    expect(s.styles?.map((x) => [x.id, x.label, x.on])).toEqual([
      ['classic', 'רגיל', true],
      ['even', 'מאוזן', false],
    ]);
    // the styles travel as names only: the card writes them as words
    for (const x of s.styles!) expect(Object.keys(x).sort()).toEqual(['id', 'label', 'on']);
    // a click draws another stamp, in the style clicked
    const even = restyled(s.form, 'even')!;
    expect(even.svg).not.toBe(s.svg);
    expect(even.styles?.find((x) => x.on)?.id).toBe('even');
  });

  it('no row for a kind with one style; a rect stamp always lists both, with nothing drawn to decide it', () => {
    expect(toStamp({ ...LAWYER, kind: 'round' }).styles).toBeUndefined();
    expect(toStamp({ tmpl: 'status', slots: { word: 'שולם' } }).styles).toBeUndefined();
    // one word as a detail line: no head to make smaller, no gap, nothing to break - both styles draw it the same.
    // the row lists both all the same: a click there changes nothing
    const one = { tmpl: 'written', written: [{ text: 'שלום', level: 3 }] };
    expect(drawForm(cleanForm({ ...one, look: 'even' })).svg).toBe(drawForm(cleanForm(one)).svg);
    expect(toStamp(one).styles?.map((x) => [x.id, x.on])).toEqual([
      ['classic', true],
      ['even', false],
    ]);
  });

  it('a click redraws in that style with no model call, keeping the product chosen and the frame', () => {
    const on = toStamp({ ...LAWYER, on: 'print-s-200', frame: 'single' });
    const f0 = JSON.parse(on.form);
    const even = restyled(on.form, 'even')!;
    const f1 = JSON.parse(even.form);
    expect([f1.look, f1.on, f1.frame]).toEqual(['even', f0.on, 'single']);
    expect(even.svg).not.toBe(on.svg);
    // back to the default: the form keeps '' and draws the stamp it drew
    const back = restyled(even.form, 'classic')!;
    expect(JSON.parse(back.form).look).toBe('');
    expect(back.svg).toBe(on.svg);
    // a family stays
    const fam = toStamp({ ...LAWYER, family: 'cat-25' });
    expect(JSON.parse(restyled(fam.form, 'even')!.form).family).toBe('cat-25');
    // a style of another kind, or none at all: nothing to draw
    expect(restyled(on.form, 'modern')).toBeNull();
    expect(restyled(on.form, 'bar')).toBeNull();
    expect(restyled('not json', 'even')).toBeNull();
  });
});
