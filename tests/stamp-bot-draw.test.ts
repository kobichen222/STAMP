/**
 * The bot's drawer (draw/, glyphs.ts, kinds.ts): a long row breaks into rows at the same size before the size is given
 * up, the size walk keeps to what the product page promises, the other looks are tried before a stamp that does not
 * fit, no line is set under the production profile's minimum font, the small top line is laid in every kind, every
 * letter either prints or is reported, and a form that fits in one row per line draws exactly as it did.
 * No test here calls the model.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { profileForModel } from '@/designer/profiles';
import { PT_TO_MM } from '@/designer/types';
import { BODY_IDS, bodyById } from '@/stamp-bot/bodies';
import { SHAPES, drawForm, fitSizes } from '@/stamp-bot/draw';
import { breakLine, minFont, readable } from '@/stamp-bot/draw/kit';
import { badIds, checkDigit, cleanForm, getTemplate, structure, type Block, type Form } from '@/stamp-bot/form';
import { clean, linePath, setLine, traced, unprintable } from '@/stamp-bot/glyphs';
import { KINDS, sizeName, type Kind, type StampSize } from '@/stamp-bot/kinds';
import { SAMPLES } from '@/stamp-bot/samples';

const hash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 16);
const sizeOf = (kind: Kind, name: string) => KINDS[kind].sizes.find((s) => sizeName(s) === name)!;

// the lines a drawing printed, in the order they are drawn (the trace also holds lines set while other sizes were tried)
function printed(form: Form) {
  const { out, lines, missing } = traced(() => drawForm(form));
  const seen = new Set<string>();
  const rows = lines.filter((l) => out.svg.includes(`d="${l.d}"`) && !seen.has(l.d) && seen.add(l.d)).sort((a, b) => out.svg.indexOf(`d="${a.d}"`) - out.svg.indexOf(`d="${b.d}"`));
  return { d: out, rows, missing };
}

// one shape laid with hand-built blocks (what part A's structure() gives), and the rows it printed in drawing order
function laid(kind: Kind, blocks: Block[], size: string, look = '', extra: Record<string, unknown> = {}) {
  const form = cleanForm({ tmpl: 'written', kind, ...extra });
  const s = sizeOf(kind, size);
  const lk = look || SHAPES[kind].looks[0].id;
  const { out, lines } = traced(() => SHAPES[kind].lay(form, blocks, s, lk));
  const body = out?.body ?? '';
  const seen = new Set<string>();
  const rows = lines.filter((l) => body.includes(`d="${l.d}"`) && !seen.has(l.d) && seen.add(l.d)).sort((a, b) => body.indexOf(`d="${a.d}"`) - body.indexOf(`d="${b.d}"`));
  return { laid: out!, rows, form, size: s, ok: !!out && out.rows <= s.lines && readable(out, minFont(kind, s)) };
}

const LONG_ADDRESS = 'שדרות יצחק רבין 118 קומה 14 משרד 1402 מגדל הקריה החדשה ראשון לציון'; // 66 characters, no comma

describe('a long row breaks at the same size before the size is given up', () => {
  it('a 3-line lawyer stamp with a long address comes out in the size that holds the address on two rows, not the biggest', () => {
    const form = cleanForm({ tmpl: 'lawyer', slots: { name: 'רון אביטל', license: '51234' }, tail: { address: LONG_ADDRESS } });
    const { d, rows } = printed(form);
    expect(d.ok).toBe(true);
    expect(d.size).toBe('47x18');
    const addr = rows.filter((r) => clean(LONG_ADDRESS).includes(r.text));
    expect(addr.length).toBe(2);
    expect(addr.map((r) => r.text).join(' ')).toBe(clean(LONG_ADDRESS));
    // a shape tries the rows unbroken first and keeps them when they fit: two rows here mean one was not readable in
    // this size, so before the drawer could break it this stamp went up to 75x36
  });

  it('a row breaks into three rows when two are not enough', () => {
    const text = `${LONG_ADDRESS} מול תחנת הרכבת המרכזית`;
    const { rows, ok } = laid('rect', [{ slot: 'head', text: 'רון אביטל' }, { slot: 'contact', text }], '38x14');
    expect(ok).toBe(true);
    const parts = rows.slice(1).map((r) => r.text);
    expect(parts.length).toBe(3);
    expect(parts.join(' ')).toBe(clean(text));
  });

  it('a role line breaks too, its rows keeping one size', () => {
    const role = 'מומחה ליישוב סכסוכים מסחריים בינלאומיים ובוררויות';
    const { rows, ok } = laid('rect', [{ slot: 'head', text: 'רון אביטל' }, { slot: 'role', text: role }, { slot: 'id', text: 'מ.ר. 51234' }], '47x18');
    expect(ok).toBe(true);
    const got = rows.filter((r) => clean(role).includes(r.text));
    expect(got.length).toBeGreaterThan(1);
    expect(new Set(got.map((r) => r.size)).size).toBe(1); // the rows of one class keep one size
  });

  it('breaks at a comma when there is one, unless a row would then be too wide for the size', () => {
    expect(breakLine({ text: "רח' הרצל 15 דירה 4, תל אביב יפו" }, 2)).toEqual(["רח' הרצל 15 דירה 4,", 'תל אביב יפו']);
    expect(breakLine({ text: 'רחוב הרצל 15, קומה 3 דירה 7 בניין המשרדים החדש' }, 2)).toEqual(['רחוב הרצל 15,', 'קומה 3 דירה 7 בניין המשרדים החדש']);
    const { rows, ok } = laid('rect', [{ slot: 'head', text: 'רון אביטל' }, { slot: 'contact', text: 'רחוב הרצל 15, קומה 3 דירה 7 בניין המשרדים' }], '38x14');
    expect(ok).toBe(true);
    expect(rows.map((r) => r.text)).toEqual(['רון אביטל', 'רחוב הרצל 15,', 'קומה 3 דירה 7 בניין המשרדים']);
    // a comma that leaves one row too wide for the stamp gives way to an even split
    const fit = (row: string) => row.length <= 35;
    expect(breakLine({ text: 'שדרות יצחק רבין 118 קומה 14 משרד 1402, מגדל הקריה ראשון לציון' }, 2, fit)).toEqual(['שדרות יצחק רבין 118 קומה 14', 'משרד 1402, מגדל הקריה ראשון לציון']);
  });

  it('never tears a label from its number, never leaves בע"מ or a short word alone, and keeps a number whole', () => {
    expect(breakLine({ text: 'טל. 050-1234567' }, 2)).toBeNull();
    expect(breakLine({ text: 'ח.פ. 512345679 ירושלים' }, 2)).toEqual(['ח.פ. 512345679', 'ירושלים']);
    expect(breakLine({ text: 'נייד 050 123 4567' }, 2)).toBeNull();
    expect(breakLine({ text: 'אופטיקה רואים רחוק בע"מ' }, 2)).toEqual(['אופטיקה רואים', 'רחוק בע"מ']);
    expect(breakLine({ text: 'חברת הדוגמה בע"מ' }, 2)).toEqual(['חברת', 'הדוגמה בע"מ']);
    for (const t of ['כהן לוי ושות\' עורכי דין', 'BAREKET ENGINEERING AND PROJECT MANAGEMENT LTD', 'משרד של עורכי דין בתל אביב']) {
      for (let n = 2; n <= 4; n++) {
        for (const row of breakLine({ text: t }, n) ?? []) {
          const words = row.split(' ');
          expect(/^(בע"מ|ושות'|LTD)/i.test(words[0]), row).toBe(false);
          expect(/^[^\d]{1,2}$/.test(words[words.length - 1].replace(/[^\p{L}\d]/gu, '')), `${row} ends with a short word`).toBe(false);
          expect(words.length === 1 && words[0].replace(/[^\p{L}]/gu, '').length <= 2, `${row} is a lone short word`).toBe(false);
        }
      }
    }
  });

  it('a block with parts breaks only between its parts', () => {
    const parts = ['נייד 050-1234567', 'פקס 03-5551234', 'טל. 02-6251234', 'בית 08-9876543'];
    const block: Block = { slot: 'contact', text: parts.join(' | '), parts };
    expect(breakLine(block, 2)).toEqual([parts.slice(0, 2).join(' | '), parts.slice(2).join(' | ')]);
    for (const kind of ['rect', 'square', 'round'] as const) {
      const size = KINDS[kind].sizes[0];
      const { rows } = laid(kind, [{ slot: 'head', text: 'רון אביטל' }, block], sizeName(size));
      const rowTexts = rows.map((r) => r.text).filter((t) => /\d/.test(t));
      // every printed phones row is whole parts joined by bars
      for (const t of rowTexts) expect(t.split(' | ').every((p) => parts.map(clean).includes(p)), `${kind}: ${t}`).toBe(true);
    }
  });

  it('rows still count against the size', () => {
    const blocks: Block[] = [{ slot: 'head', text: 'רון אביטל' }, { slot: 'role', text: 'עורך דין' }, { slot: 'id', text: 'מ.ר. 51234' }, { slot: 'contact', text: LONG_ADDRESS }];
    const small = laid('rect', blocks, '38x14');
    expect(small.ok).toBe(false); // four lines and an address that needs two rows: five rows, the size holds four
    const big = laid('rect', blocks, '47x18');
    expect(big.ok).toBe(true);
    expect(big.laid.rows).toBeLessThanOrEqual(5);
  });
});

// drawn once with the engine as it was before the drawer could break any row (commit 0f57ec6), size 'auto' unless set.
// every one of them fits in one row per line, or on the long head's two rows: the drawing must not change by a byte
const ADDRESS = "רח' הדוגמה 1, תל אביב";
const FIXED: [string, Record<string, unknown>, string][] = [
  ['rect licensed', { tmpl: 'licensed', slots: { name: 'ישראל ישראלי', profession: 'רואה חשבון' }, tail: { phones: ['031234567'] } }, '6be445ed028f1cc8'],
  ['rect doctor 47x18', { tmpl: 'doctor', slots: { name: 'אבי כהן', specialty: 'רפואת משפחה', license: '12345' }, size: '47x18' }, '04340ebd3beeed0d'],
  ['rect five lines', { tmpl: 'licensed', slots: { name: 'ישראל ישראלי אדריכלים', profession: 'תכנון ועיצוב פנים', license: '12345' }, tail: { address: ADDRESS, phones: ['031234567', '0501234567'], email: 'office@example.co.il' } }, 'f287c4808957cb60'],
  ['rect split look', { tmpl: 'company', slots: { name: 'חברה לדוגמה בע"מ', number: '512345679' }, tail: { phones: ['031234567'] }, look: 'split' }, '27af759f5814d473'],
  ['rect long head on two rows', { tmpl: 'written', written: [{ text: 'מרכז הישראלי לחדשנות טכנולוגית בחינוך', level: 1 }, { text: 'ע.ר. 580990018', level: 3 }], size: '38x14' }, 'fc1e8be604238b1e'],
  ['rect bar look with an icon', { tmpl: 'licensed', slots: { name: 'משה לוי', profession: 'יועץ מס', license: '12345' }, look: 'bar', icon: 'scales', iconPos: 'right' }, 'a49b30f3ded7d1fc'],
  ['round lawyer', { tmpl: 'lawyer', slots: { name: 'אבי כהן', license: '12345' }, tail: { address: ADDRESS }, kind: 'round' }, 'ac045192c9570e9d'],
  ['round company', { tmpl: 'company', slots: { name: 'חברה לדוגמה בע"מ', signer: 'ישראל ישראלי', position: 'מנהל כללי', number: '512345679' }, tail: { address: ADDRESS, phones: ['031234567'] }, kind: 'round' }, '6a4fcc32fc63e3ce'],
  ['square employee', { tmpl: 'employee', slots: { name: 'דנה לוי', position: 'ממונת בטיחות', org: 'חברה לדוגמה בע"מ' }, kind: 'square' }, '00810ba124b5d571'],
  ['square licensed', { tmpl: 'licensed', slots: { name: 'משה לוי', profession: 'יועץ מס', license: '12345' }, tail: { address: ADDRESS, phones: ['031234567'] }, kind: 'square' }, '8129eaeb04ec5e4b'],
  ['status with a field', { tmpl: 'written', written: [{ text: 'שולם', level: 1 }], fields: ['תאריך'], kind: 'status' }, '33ac58b6717795df'],
];

describe('a form that fits in one row per line draws exactly as before', () => {
  for (const [name, raw, want] of FIXED) {
    it(name, () => {
      expect(hash(drawForm(cleanForm(raw)).svg)).toBe(want);
    });
  }
});

describe('the size walk and the looks', () => {
  const FOUR = { tmpl: 'licensed', slots: { name: 'אלכסנדר ישראלי', profession: 'מהנדס בניין', license: '12345' }, tail: { phones: ['031234567'] } };

  it('every size knows the rows its product page promises: only 38x14 promises fewer than it holds', () => {
    for (const kind of Object.keys(KINDS) as Kind[]) {
      for (const s of KINDS[kind].sizes) {
        expect(s.easy).toBeLessThanOrEqual(s.lines);
        if (kind === 'rect' && sizeName(s) === '38x14') expect([s.easy, s.lines]).toEqual([3, 4]);
        else expect(s.easy).toBe(s.lines);
      }
    }
  });

  it('a stamp of 4 rows comes out on 47x18 by itself, still draws on 38x14 when that is chosen, and both are offered', () => {
    const form = cleanForm(FOUR);
    expect(structure(form).length).toBe(4);
    const auto = drawForm(form);
    expect([auto.size, auto.ok]).toEqual(['47x18', true]);
    const pinned = drawForm({ ...form, size: '38x14' });
    expect([pinned.size, pinned.ok]).toEqual(['38x14', true]);
    expect(fitSizes(form).slice(0, 2)).toEqual(['38x14', '47x18']);
    expect(fitSizes({ ...form, size: '75x36' })).toEqual(fitSizes(form)); // the form's own size is not read
  });

  it('fitSizes lists every size the text fits by the hard rule, small to big, and none when nothing fits', () => {
    const three = cleanForm({ tmpl: 'licensed', slots: { name: 'ישראל ישראלי', profession: 'רואה חשבון' }, tail: { phones: ['031234567'] } });
    expect(fitSizes(three)).toEqual(KINDS.rect.sizes.map(sizeName));
    const written = Array.from({ length: 8 }, (_, i) => ({ text: `שורה ארוכה מאוד מספר ${i + 1} עם הרבה מאוד מילים שלא נגמרות לעולם`, level: 3 }));
    expect(fitSizes(cleanForm({ tmpl: 'written', written, kind: 'square' }))).toEqual([]);
  });

  it('when the asked look does not fit, the other looks are tried before a stamp that does not fit', () => {
    const form = cleanForm({ ...FOUR, size: '38x14', look: 'classic', tail: { phones: ['031234567'], address: ADDRESS } });
    const d = drawForm(form);
    const classic = SHAPES.rect.lay(form, structure(form), sizeOf('rect', '38x14'), 'classic')!;
    expect(readable(classic, minFont('rect', sizeOf('rect', '38x14'))) && classic.rows <= 4).toBe(false);
    expect(d.ok).toBe(true);
    expect(d.look).not.toBe('classic');
    // and when no look fits, it is the asked look's drawing that comes back
    const written = Array.from({ length: 8 }, (_, i) => ({ text: `שורה ארוכה מאוד מספר ${i + 1} עם הרבה מאוד מילים שלא נגמרות לעולם`, level: 3 }));
    const none = drawForm(cleanForm({ tmpl: 'written', written, kind: 'square', look: 'double' }));
    expect([none.ok, none.look]).toEqual([false, 'double']);
  });
});

describe('no line under the production profile minimum font', () => {
  const minPt = (kind: Kind, s: StampSize) => profileForModel({ shape: kind === 'round' ? 'round' : 'rect', width: s.w, height: s.h }).minFontPt;
  const FORMS: Record<string, unknown>[] = [
    ...BODY_IDS.flatMap((id) => (['rect', 'round', 'square', 'status'] as Kind[]).map((kind) => ({ ...SAMPLES[id], kind }))),
    { tmpl: 'written', written: [{ text: 'ISRAEL ISRAELI ARCHITECTS AND INTERIOR DESIGN STUDIO', level: 1 }] },
    { tmpl: 'written', written: [{ text: 'ישראל ישראלי', level: 1 }, { text: 'ISRAEL ISRAELI ARCHITECTS AND INTERIOR DESIGN', level: 2 }, { text: 'office@israeli-architects-and-design.co.il', level: 3 }] },
    { tmpl: 'written', written: [{ text: 'ישראל ישראלי', level: 1 }, { text: 'office@israeli-architects-and-interior-design-studio.co.il', level: 3 }] },
    { tmpl: 'written', written: [{ text: 'ישראל ישראלי', level: 1 }, { text: 'www.israeli-architects-and-design.co.il', level: 3 }], kind: 'square' },
    { tmpl: 'written', written: [{ text: 'ISRAEL ISRAELI', level: 1 }, { text: 'office@israeli-design.co.il', level: 3 }, { text: 'רואה חשבון', level: 2 }], kind: 'round' },
  ];

  it('on every size of every kind, an ok drawing has no line under the minimum font', () => {
    for (const raw of FORMS) {
      const form = cleanForm(raw);
      for (const s of KINDS[form.kind].sizes) {
        const { d, rows } = printed({ ...form, size: sizeName(s) });
        if (!d.ok) continue;
        for (const r of rows) expect(r.size / 10 / PT_TO_MM, `${form.kind} ${sizeName(s)}: ${r.text}`).toBeGreaterThanOrEqual(minPt(form.kind, s) - 0.01);
      }
    }
  }, 60_000); // draws every form in every size: a few seconds alone, over the default 5s when the whole suite runs

  it('a long latin name on a 58 mm stamp goes on two rows instead of under the 7pt minimum', () => {
    const { d, rows } = printed(cleanForm({ tmpl: 'written', written: [{ text: 'ISRAEL ISRAELI ARCHITECTS AND INTERIOR DESIGN STUDIO', level: 1 }], size: '58x22' }));
    expect(d.ok).toBe(true);
    expect(rows.length).toBe(2);
    for (const r of rows) expect(r.size / 10 / PT_TO_MM).toBeGreaterThanOrEqual(7 - 0.01);
  });
});

describe('the small line over everything (slot top)', () => {
  const blocks: Block[] = [{ slot: 'top', text: 'בס"ד' }, { slot: 'head', text: 'ישראל ישראלי' }, { slot: 'role', text: 'רואה חשבון' }, { slot: 'contact', text: 'טל. 03-1234567' }];
  for (const kind of Object.keys(KINDS) as Kind[]) {
    it(`${kind}: a row of its own, first (of the centre, on a seal), small, and counted`, () => {
      const size = KINDS[kind].sizes[KINDS[kind].sizes.length - 1];
      const { laid: l, rows } = laid(kind, blocks, sizeName(size));
      // a seal draws its ring first: the top line is the first line of the centre
      expect(rows.filter((r) => !r.curved)[0].text).toBe(clean('בס"ד'));
      expect(rows[0].size).toBeLessThan(Math.max(...rows.map((r) => r.size)));
      const without = laid(kind, blocks.slice(1), sizeName(size)).laid;
      expect(l.rows).toBe(without.rows + 1);
    });
  }

  it('rect: right-aligned in a right-aligned look, centred in the others', () => {
    const edge = (look: string) => {
      const { rows } = laid('rect', blocks, '58x22', look);
      const xs = (d: string) => (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number).filter((_, i) => i % 2 === 0);
      return { top: Math.max(...xs(rows[0].d)), head: Math.max(...xs(rows[1].d)), mid: (Math.max(...xs(rows[0].d)) + Math.min(...xs(rows[0].d))) / 2 };
    };
    // the lines of a right-aligned look end at one edge (the ink of their last letters a side bearing apart)
    const bar = edge('bar');
    expect(Math.abs(bar.top - bar.head)).toBeLessThan(6);
    expect(bar.mid).toBeGreaterThan(290 + 50);
    const classic = edge('classic');
    expect(Math.abs(classic.mid - 290)).toBeLessThan(3); // the middle of a 58 mm stamp
  });

  it('round: never on an arc', () => {
    const { rows } = laid('round', blocks, '40x40');
    const top = rows.find((r) => r.text === clean('בס"ד'))!;
    expect(top.curved).toBe(false);
    expect(rows.filter((r) => r.curved).map((r) => r.text)).not.toContain(clean('בס"ד'));
  });

  it('status: the word stays the status word under it', () => {
    const { rows } = laid('status', [{ slot: 'top', text: 'בס"ד' }, { slot: 'contact', text: 'שולם' }], '47x18');
    expect(rows.map((r) => r.text)).toEqual([clean('בס"ד'), 'שולם']);
    expect(rows[1].size).toBeGreaterThan(rows[0].size * 2);
  });
});

describe('every letter prints or is reported', () => {
  it('a Cyrillic line prints with no missing glyph', () => {
    expect(unprintable('Иван Петров, ООО Ромашка')).toEqual([]);
    const { d, missing } = printed(cleanForm({ tmpl: 'written', written: [{ text: 'Иван Петров', level: 1 }, { text: 'ישראל ישראלי', level: 2 }] }));
    expect(d.ok).toBe(true);
    expect(missing).toEqual([]);
  });

  it('a Cyrillic run inside a Hebrew line keeps its own order, left of the Hebrew', () => {
    const line = setLine('שלום Иван', 'sans', 'regular', 1);
    const at = (ch: string) => {
      const g = setLine(ch, 'sans', 'regular', 1).glyphs[0].g;
      return line.glyphs.find((x) => x.g === g)!.x;
    };
    expect(at('И')).toBeLessThan(at('в'));
    expect(at('в')).toBeLessThan(at('а'));
    expect(at('а')).toBeLessThan(at('н'));
    expect(at('н')).toBeLessThan(at('ש'));
    expect(at('ם')).toBeLessThan(at('ש')); // the Hebrew still runs right to left
  });

  it('an Arabic line is reported by unprintable() and never drawn', () => {
    expect(unprintable('שלום مرحبا')).toEqual(['م', 'ر', 'ح', 'ب', 'ا']);
    expect(unprintable('مرحبا مرحبا')).toEqual(['م', 'ر', 'ح', 'ب', 'ا']); // each once
    expect(setLine('مرحبا', 'sans', 'regular', 1).glyphs).toEqual([]);
    expect(unprintable('ישראל ישראלי 050-1234567 office@example.co.il')).toEqual([]);
  });

  it("בע''מ, בע\"מ and בע״מ are one outline", () => {
    const path = (t: string) => linePath(setLine(t, 'sans', 'bold', 40), (x) => ({ x, y: 0, a: 0 }));
    const want = path('חברה בע״מ');
    expect(path('חברה בע"מ')).toBe(want);
    expect(path("חברה בע''מ")).toBe(want);
    expect(clean("בע''מ")).toBe('בע״מ');
  });
});

describe('the 12 samples of the home catalog', () => {
  for (const id of BODY_IDS) {
    it(`${id}: ok on its own size, every number passing the check digit`, () => {
      const b = bodyById(id)!;
      const form = cleanForm({ ...SAMPLES[id], kind: b.kind, size: `${b.w}x${b.h}`, color: 'black', look: '' });
      const d = drawForm(form);
      expect([d.ok, d.size, d.warn]).toEqual([true, `${b.w}x${b.h}`, '']);
      expect(badIds(form)).toEqual([]);
      for (const s of getTemplate(form.tmpl)?.slots ?? []) if (s.check && form.slots[s.key]) expect(checkDigit(form.slots[s.key]), `${id} ${s.key}`).toBe(true);
    });
  }
});
