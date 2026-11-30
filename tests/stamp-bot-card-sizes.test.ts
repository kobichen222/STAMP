/**
 * The card offers the bodies of more than one size (card.ts offered): the size it is drawn in and every size the text
 * fits (every letter readable), small to big; 'auto' draws it in the first size whose letters reach their ideal height
 * (1.8 mm). A size with no visible product is skipped, a body of another size is ordered after a no-model redraw in its
 * size (resized), and a number that is not 9 digits is confirmed like a failing one.
 * The size walk itself is the drawer's: where a test sets 'auto' and fitSizes they are forced, else they are the real ones.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Stamp } from '@/stamp-bot/card-types';

// what the automatic size comes out as, and the sizes the text fits; null = the drawer's own answer
const ctl = vi.hoisted(() => ({ auto: null as string | null, fit: null as string[] | null, hidden: new Set<string>() }));

vi.mock('@/stamp-bot/draw', async (load) => {
  const real = await load<typeof import('@/stamp-bot/draw')>();
  const { KINDS, sizeName } = await import('@/stamp-bot/kinds');
  type Form = Parameters<typeof real.drawForm>[0];
  const drawForm = (f: Form) => (f.size === 'auto' && ctl.auto ? real.drawForm({ ...f, size: ctl.auto }) : real.drawForm(f));
  // until the drawer has its own: every size whose pinned drawing is ok
  const own = (real as { fitSizes?: (f: Form) => string[] }).fitSizes;
  const fallback = (f: Form) => KINDS[f.kind].sizes.map(sizeName).filter((s) => real.drawForm({ ...f, size: s }).ok);
  return { ...real, drawForm, fitSizes: (f: Form) => ctl.fit ?? (own ?? fallback)(f) };
});

// a size whose every product the admin hid
vi.mock('@/stamp-bot/bodies', async (load) => {
  const real = await load<typeof import('@/stamp-bot/bodies')>();
  return { ...real, bodiesFor: (kind: string, size: string) => (ctl.hidden.has(size) ? [] : real.bodiesFor(kind, size)) };
});

vi.mock('@/server/settings', () => ({ ensureSettings: async () => undefined }));

const { confirmedStamp, resized, toStamp } = await import('@/stamp-bot/card');
const { botLine } = await import('@/stamp-bot/order');
const { pickBody } = await import('@/components/home/stamp-card-logic');
const { bodiesFor } = await import('@/stamp-bot/bodies');
const { KINDS, sizeName } = await import('@/stamp-bot/kinds');

const RECT = KINDS.rect.sizes.map(sizeName); // 38x14, 47x18, 58x22, 69x30, 75x36
const SMALL = '38x14';
const MID = '47x18';
const BIG = '58x22';
const PRINT20 = 'חותמת-פרינט-20';
const PRINT30 = 'חותמת-פרינט-30';

const written = (lines: string[], size = 'auto') => ({ tmpl: 'written', kind: 'rect', size, written: lines.map((text, i) => ({ text, level: i === 0 ? 1 : 3 })) });
// measured smallest letter per size: 38x14 1.87 mm, 47x18 2.41 - at its ideal height in the smallest size
const THREE = written(['יוסי כהן', 'רואה חשבון', 'טל. 03-5551234']);
// 38x14 1.50 mm (readable, under the ideal), 47x18 1.89
const FOUR = written(['יוסי כהן', 'רואה חשבון', 'רחוב הרצל 12, תל אביב', 'טל. 03-5551234']);
// 38x14 1.30 mm (not readable), 47x18 1.51, 58x22 1.84
const FIVE = written(['יוסי כהן', 'רואה חשבון', 'רחוב הרצל 12, תל אביב', 'טל. 03-5551234', 'פקס 03-5551235']);
const sizesOf = (s: Stamp) => [...new Set(s.bodies.map((b) => b.size))];

afterEach(() => {
  ctl.auto = null;
  ctl.fit = null;
  ctl.hidden.clear();
});

describe('the bodies of more than one size', () => {
  it('every size the text fits is offered, small to big, drawn in the first whose letters reach their ideal height', () => {
    const s = toStamp(THREE);
    expect(s.size).toBe(SMALL);
    expect(sizesOf(s)).toEqual(RECT);
    // a size where a letter falls under 1.5 mm is not offered: 38x14 for five rows, drawn in 58x22 (47x18 is 1.51 mm)
    const five = toStamp(FIVE);
    expect(five.size).toBe(BIG);
    expect(sizesOf(five)).toEqual(RECT.slice(1));
  });

  it('letters readable but under their ideal height in the smaller size: drawn in the next one, the smaller one offered', () => {
    const s = toStamp(FOUR);
    expect(s.size).toBe(MID);
    expect(sizesOf(s)).toEqual(RECT); // cheapest size first
    expect(s.bodies.filter((b) => b.size === SMALL).map((b) => b.slug)).toContain(PRINT20);
    expect(s.bodies.find((b) => b.size === MID)?.slug).toBe(PRINT30);
    // the chosen body follows the drawn size: the cheapest of 47x18, never another size's
    expect(pickBody(s, '')).toBe(PRINT30);
    expect(pickBody(s, PRINT20)).toBe(PRINT30);
  });

  it('the size the drawer gives has no visible product: drawn in the next fitting size that has one, the form left loose', () => {
    ctl.auto = SMALL;
    ctl.fit = [SMALL, MID, BIG];
    ctl.hidden.add(SMALL);
    const s = toStamp(FOUR);
    expect(s.size).toBe(MID);
    expect(JSON.parse(s.form).size).toBe('auto');
    expect(sizesOf(s)).toEqual([MID, BIG]); // the hidden size lists nothing, the bigger fitting ones stay
    expect(pickBody(s, '')).toBe(PRINT30);
    // "continue to order" draws it the same way, so the line is the one the card showed
    const l = botLine({ form: s.form, slug: PRINT30, ink: 'black', quantity: 1, hash: s.hash });
    if (typeof l === 'string') throw new Error(l);
    expect(l.design.width).toBe(47);
    expect(l.previewSvg).toBe(s.svg);
  });

  it('no fitting size with a product: the drawing stays, with nothing to order', () => {
    ctl.auto = SMALL;
    ctl.fit = [SMALL];
    ctl.hidden.add(SMALL);
    const s = toStamp(FOUR);
    expect(s.size).toBe(SMALL);
    expect(s.bodies).toEqual([]);
  });

  it('every body carries the size it is ordered in', () => {
    const s = toStamp(written(['יוסי כהן']));
    expect(s.bodies.some((b) => b.size === s.size)).toBe(true);
    // each body is one of the products of the size it carries
    expect(s.bodies.every((b) => !!b.size && bodiesFor('rect', b.size).some((x) => x.slug === b.slug))).toBe(true);
  });
});

describe('a body of another size redraws the same text in its size, no model call', () => {
  it('picking the smaller size pins it; picking the default size back lets it loose', () => {
    const first = toStamp(FOUR); // drawn in 47x18 by itself, readable in 38x14
    const small = resized(first.form, SMALL)!;
    expect(small.size).toBe(SMALL);
    expect(JSON.parse(small.form).size).toBe(SMALL);
    expect(small.svg).not.toBe(first.svg);
    expect(small.orderable).toBe(true);
    expect(sizesOf(small)).toEqual(RECT); // the way back is still offered
    expect(pickBody(small, PRINT20)).toBe(PRINT20); // the body that was picked is kept
    const back = resized(small.form, MID)!;
    expect(back.size).toBe(MID);
    expect(JSON.parse(back.form).size).toBe('auto');
    expect(back.svg).toBe(first.svg);
  });

  it('the line of the redrawn stamp is ordered on the smaller body, and not on the other size', () => {
    ctl.auto = MID;
    ctl.fit = [SMALL, MID, BIG];
    const small = resized(toStamp(FOUR).form, SMALL)!;
    const l = botLine({ form: small.form, slug: PRINT20, ink: 'black', quantity: 1, hash: small.hash });
    if (typeof l === 'string') throw new Error(l);
    expect(l.design.width).toBe(38);
    expect(l.previewSvg).toBe(small.svg);
    expect(botLine({ form: small.form, slug: PRINT30, ink: 'black', quantity: 1 })).toBe('הדגם הזה לא זמין לחותמת במידה הזו.');
  });

  it('a size the text is not offered in, or an unreadable form: null', () => {
    const s = toStamp(FIVE); // a letter under 1.5 mm in 38x14
    expect(resized(s.form, SMALL)).toBeNull();
    expect(resized(s.form, '1x1')).toBeNull();
    expect(resized('not json', SMALL)).toBeNull();
    expect(resized(s.form, 5)).toBeNull();
  });

  it('the action is a server action next to the others', async () => {
    ctl.auto = MID;
    ctl.fit = [SMALL, MID, BIG];
    const { sizeStamp } = await import('@/stamp-bot/api');
    const s = await sizeStamp(toStamp(FOUR).form, SMALL);
    expect(s?.size).toBe(SMALL);
  }, 60_000); // the first import of the server actions loads the orders service
});

describe('a number whose digit count is not 9 is confirmed like a failing one', () => {
  it('its own sentence, the confirm remedy, and confirming it makes the stamp orderable', () => {
    const s = toStamp(written(['יוסי כהן', 'ח.פ. 12345678']));
    expect(s.orderable).toBe(false);
    expect(s.why).toBe('למספר 12345678 יש 8 ספרות ולא 9: אשרו או תקנו אותו.');
    expect(s.remedy).toEqual({ kind: 'confirm', numbers: ['12345678'] });
    const ok = confirmedStamp(s.form)!;
    expect(ok.orderable).toBe(true);
    expect(JSON.parse(ok.form).confirmed).toEqual(['12345678']);
    expect(ok.svg).toBe(s.svg);
  });

  it('with a failing number too: both sentences, both numbers in one confirm', () => {
    const s = toStamp(written(['יוסי כהן', 'ח.פ. 123456789', 'ע.מ. 1234567']));
    expect(s.why).toBe('אשרו או תקנו את המספר 123456789. למספר 1234567 יש 7 ספרות ולא 9: אשרו או תקנו אותו.');
    expect(s.remedy).toEqual({ kind: 'confirm', numbers: ['123456789', '1234567'] });
    expect(confirmedStamp(s.form)!.orderable).toBe(true);
  });

  it('two such numbers: the plural sentence', () => {
    const s = toStamp(written(['יוסי כהן', 'ח.פ. 12345678', 'ע.מ. 1234567']));
    expect(s.why).toBe('למספרים 12345678, 1234567 אין 9 ספרות: אשרו או תקנו אותם.');
  });
});
