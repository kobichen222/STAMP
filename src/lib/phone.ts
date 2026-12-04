/**
 * The one place a customer's phone number is normalized. Every comparison, grouping, lookup and
 * outgoing format (WhatsApp, shipping) goes through normalizePhone, so two spellings of the same
 * number always give the same string.
 *
 * Canonical forms:
 *   Israeli numbers  → local form with a leading 0, digits only: 0501234567, 031234567, 0771234567
 *   foreign numbers  → "+" and the international digits: +442079460958
 *   anything else    → null
 */

/** Israeli mobile: 05X + 7 digits. */
const MOBILE = /^05\d{8}$/;
/** Israeli local numbers: mobiles and 07X (10 digits), landlines 02/03/04/08/09 (9 digits). */
const ISRAELI = /^(?:0[57]\d{8}|0[23489]\d{7})$/;
/** A foreign international number: no country code starts with 0; E.164 allows up to 15 digits. */
const FOREIGN = /^[1-9]\d{7,14}$/;

/** The Israeli part after a 972 country code ("972 0 50…" happens too), in local form, or null. */
function israeliFrom972(d: string): string | null {
  const local = `0${d.slice(3).replace(/^0/, '')}`;
  return ISRAELI.test(local) ? local : null;
}

/**
 * Normalizes a phone number in any common spelling: 050-123 4567, 0501234567, +972 50 123 4567,
 * 972501234567, 00972501234567, 501234567 (a mobile without its 0), 03-1234567, 077-1234567,
 * or a foreign number written with "+" or "00". Returns null when it is not a plausible phone.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  const text = String(raw ?? '').trim();
  const d = text.replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('00')) {
    const intl = d.slice(2);
    if (intl.startsWith('972')) return israeliFrom972(intl);
    return FOREIGN.test(intl) ? `+${intl}` : null;
  }
  if (d.startsWith('972')) return israeliFrom972(d);
  if (d.startsWith('0')) return ISRAELI.test(d) ? d : null;
  if (d.length === 9 && d.startsWith('5')) return `0${d}`;
  if (text.startsWith('+')) return FOREIGN.test(d) ? `+${d}` : null;
  return null;
}

/** Whether a normalized number is an Israeli mobile (05X…). */
export function isIsraeliMobile(norm: string | null | undefined): boolean {
  return !!norm && MOBILE.test(norm);
}

/** Whether a normalized number is Israeli (mobile, 07X or landline), as opposed to foreign. */
export function isIsraeli(norm: string | null | undefined): boolean {
  return !!norm && ISRAELI.test(norm);
}

/** A normalized number in international digits without "+": 0501234567 → 972501234567, +44… → 44…. */
export function toInternational(norm: string): string {
  return norm.startsWith('0') ? `972${norm.slice(1)}` : norm.replace(/^\+/, '');
}

/** Whether two raw spellings are the same phone number. Unparseable numbers never match. */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizePhone(a);
  return na !== null && na === normalizePhone(b);
}
