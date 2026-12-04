import { describe, expect, it } from 'vitest';
import { isIsraeli, isIsraeliMobile, normalizePhone, samePhone, toInternational } from '@/lib/phone';

describe('normalizePhone', () => {
  it.each([
    ['050-123-4567', '0501234567'],
    ['050-123 4567', '0501234567'],
    ['0501234567', '0501234567'],
    ['(050) 1234567', '0501234567'],
    ['+972 50 123 4567', '0501234567'],
    ['+972-050-1234567', '0501234567'],
    ['972501234567', '0501234567'],
    ['00972501234567', '0501234567'],
    ['00972 0501234567', '0501234567'],
    ['501234567', '0501234567'],
    ['03-1234567', '031234567'],
    ['+972 3 123 4567', '031234567'],
    ['077-1234567', '0771234567'],
    ['+44 20 7946 0958', '+442079460958'],
    ['0044 20 7946 0958', '+442079460958'],
    ['+1 (212) 555-0123', '+12125550123'],
  ])('%s → %s', (raw, want) => {
    expect(normalizePhone(raw)).toBe(want);
  });

  it.each([
    [''],
    ['   '],
    [null],
    [undefined],
    ['abc'],
    ['12345'],
    ['050123456'], // a digit short
    ['05012345678'], // a digit too many
    ['0123456789'], // no Israeli area code 01
    ['442079460958'], // foreign without + or 00 is ambiguous
    ['+0501'],
    ['+1234567890123456'], // longer than E.164
    ['000501234567'],
  ])('%s → null', (raw) => {
    expect(normalizePhone(raw)).toBeNull();
  });
});

describe('helpers', () => {
  it('isIsraeliMobile', () => {
    expect(isIsraeliMobile('0501234567')).toBe(true);
    expect(isIsraeliMobile('031234567')).toBe(false);
    expect(isIsraeliMobile('0771234567')).toBe(false);
    expect(isIsraeliMobile('+442079460958')).toBe(false);
    expect(isIsraeliMobile(null)).toBe(false);
  });

  it('isIsraeli', () => {
    expect(isIsraeli('0501234567')).toBe(true);
    expect(isIsraeli('031234567')).toBe(true);
    expect(isIsraeli('+442079460958')).toBe(false);
  });

  it('toInternational', () => {
    expect(toInternational('0501234567')).toBe('972501234567');
    expect(toInternational('031234567')).toBe('97231234567');
    expect(toInternational('+442079460958')).toBe('442079460958');
  });

  it('samePhone', () => {
    expect(samePhone('050-123 4567', '+972501234567')).toBe(true);
    expect(samePhone('03-1234567', '+972 3 1234567')).toBe(true);
    expect(samePhone('0501234567', '0521234567')).toBe(false);
    expect(samePhone('abc', 'abc')).toBe(false);
    expect(samePhone('+44 501234567', '0501234567')).toBe(false);
  });
});
