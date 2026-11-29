/**
 * The stamp workshop's inspection core: every catalog sample comes out clean and measured, the flags catch a cut value,
 * a letter no font has and a text no size holds, and the trace that measures the lines never changes a drawing.
 * No test here calls the model.
 */
import { describe, expect, it } from 'vitest';
import { BODY_IDS, bodyById } from '@/stamp-bot/bodies';
import { drawForm } from '@/stamp-bot/draw';
import { cleanForm, LIMITS, WRITTEN } from '@/stamp-bot/form';
import { KINDS, sizeName } from '@/stamp-bot/kinds';
import { SAMPLES } from '@/stamp-bot/samples';
import { inspect } from '@/stamp-bot/workshop/inspect';

const codes = (r: ReturnType<typeof inspect>) => r.flags.map((f) => f.code);

describe('stamp workshop inspect', () => {
  for (const id of BODY_IDS) {
    it(`${id}: the sample is ok, measured, and walked over every size of its kind`, () => {
      const b = bodyById(id)!;
      const r = inspect({ ...SAMPLES[id], kind: b.kind, size: `${b.w}x${b.h}`, color: 'black', look: '' });
      expect(r.ok).toBe(true);
      expect(r.lines.length).toBeGreaterThan(0);
      expect(r.lines.every((l) => l.pt !== null && l.capMm !== null && l.narrow !== null)).toBe(true);
      expect(r.tries.map((t) => t.size)).toEqual(KINDS[b.kind].sizes.map(sizeName));
      expect(r.tries.find((t) => t.size === r.size)?.fits).toBe(true);
      expect(r.minPt).not.toBeNull();
      expect(r.minCapMm).toBeGreaterThan(0);
      expect(r.marginMm).not.toBeNull();
      // the sample numbers are made up and still pass the check digit: a sample carries no error at all, and no line
      // under the production profile's minimum font
      expect(r.flags.filter((f) => f.level === 'error')).toEqual([]);
      expect(r.flags.find((f) => f.code === 'small-letter')).toBeUndefined();
    });
  }

  it('a slot longer than its limit is flagged as cut', () => {
    const long = LIMITS.text + 30; // one word over the limit: the only value str() cuts inside a word
    const r = inspect({ tmpl: 'licensed', slots: { name: 'א'.repeat(long), profession: 'רואה חשבון' } });
    const cut = r.flags.find((f) => f.code === 'cut');
    expect(cut?.level).toBe('error');
    expect(cut?.text).toContain(String(long));
    expect(cut?.text).toContain(String(LIMITS.text));
    expect(cut?.text).toContain(String(long - LIMITS.text));
  });

  it('a letter no font prints is flagged and named, a Cyrillic one prints', () => {
    const line = (ch: string) => inspect({ tmpl: WRITTEN, written: [{ text: `ישראל ${ch}ישראלי`, level: 1 }, { text: 'רואה חשבון', level: 2 }] });
    for (const ch of ['ش', '😀']) {
      const g = line(ch).flags.find((f) => f.code === 'glyph');
      expect(g?.level).toBe('error');
      expect(g?.text).toContain(ch);
    }
    expect(line('Ж').flags.find((f) => f.code === 'glyph')).toBeUndefined();
  });

  it('a text too long for every size gets no-fit', () => {
    const written = Array.from({ length: 8 }, (_, i) => ({ text: `שורה ארוכה מאוד מספר ${i + 1} עם הרבה מאוד מילים שלא נגמרות לעולם`, level: 3 }));
    const r = inspect({ tmpl: WRITTEN, written, kind: 'square' });
    expect(r.ok).toBe(false);
    expect(r.pinned).toBe(false);
    expect(r.autoSize).toBe('');
    expect(r.tries.every((t) => !t.fits)).toBe(true);
    expect(codes(r)[0]).toBe('no-fit');
  });

  it('the trace changes nothing: the same drawing before, during and after an inspect', async () => {
    const { traced } = await import('@/stamp-bot/glyphs');
    for (const id of BODY_IDS) {
      const b = bodyById(id)!;
      const form = cleanForm({ ...SAMPLES[id], kind: b.kind, size: 'auto', color: 'black' });
      const before = drawForm(form).svg;
      const during = traced(() => drawForm(form)).out.svg;
      const r = inspect(form);
      const after = drawForm(form).svg;
      expect(during).toBe(before);
      expect(r.svg).toBe(before);
      expect(after).toBe(before);
    }
  });
});
