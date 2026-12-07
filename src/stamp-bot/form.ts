// TEMPLATES and the stamp FORM.
// a template is a RECORD, not code: the lines of a kind of stamp with their fixed text ('{name}, עו"ד', 'מ.ר. {license}'),
// the slots the customer's details go into, which parts of the common tail it takes, and optionally a locked design.
// templates.json holds the general ones (account null); an account's own templates will be records of the same shape.
// the model only picks a template and fills its slots. code sets the lines: the same form is always the same stamp.
// whatever the model or the browser sends is untrusted - it becomes a Form only through cleanForm
import { INKS, KINDS, KIND_NAMES, sizeName, type Family, type IconPos, type Ink, type Kind } from './kinds'
import { QR_FAMILY, drawableProduct, familyByKey, familySurfaces, kindOn, layoutOfKind, layoutTakes, markOf as productMark, productSurface, surfaceName, type Surface } from './families'
import { isIcon } from './icons'
import { isArtKey } from './art'
import { quotes } from './norm'
import { styleOf } from './draw/styles'
import GENERAL from './templates.json'

export type { Family, IconPos, Ink, Kind } from './kinds'
export type IconSize = 's' | 'm' | 'l'

// ---- templates ----

// the class of a line, which is all a shape needs to set it (sizes, which line rides which arc).
// 'top' = a small line above everything (בס"ד, ב"ה, "משרד אדריכלות" over a name): drawn small, on a row of its own, first
export type Slot = 'head' | 'sub' | 'role' | 'org' | 'id' | 'contact' | 'extra' | 'status' | 'top'
// text: as typed. number: the digits joined (dashes kept when typed). check: a number whose Israeli check digit is
// checked (and whose digit count, 9, is). options: a closed choice, the first is the default ("" first = no choice made
// yet). ask: when the slot is empty while its line prints, the customer is asked for it (asks); nothing prints in its
// place. sign: the slot prints the template's sign phrase (its options are sign words) - code sets it to the phrase the
// customer wrote (check.ts signSlots), so the template never prints a different word than the customer's
export type SlotDef = { key: string; label: string; type?: 'text' | 'number'; need?: boolean; check?: boolean; options?: string[]; ask?: boolean; sign?: boolean }
// parts are joined with a space. a part is left out when a slot in it is empty; the line is left out when all its
// parts with slots are, or when its `req` slot is empty. an empty `need` slot shows its label as a placeholder
export type LineDef = { parts: string[]; slot: Slot; req?: string }
export type TailPart = 'address' | 'phones' | 'email' | 'web' | 'extra' | 'fields'
// what a template fixes about the look. a fixed field is not the customer's choice anymore
export type Design = { kind?: Kind; look?: string; size?: string; color?: Ink; font?: Family; icon?: string; iconPos?: IconPos; iconSize?: IconSize; logo?: string }
// words: phrases, one of which must be in the customer's text. slots: slot keys, one of which must be filled.
// a template is the right one only when at least one of its signs holds. no `signs` = no code check (the model decides)
export type Signs = {
  words?: string[]
  slots?: string[]
  own?: boolean // the template prints the sign itself (עו"ד, ד"ר, ועד הבית), so the customer's sign words need not be printed
}
export type Template = { id: string; label: string; hint: string; account: string | null; slots: SlotDef[]; lines: LineDef[]; tail: TailPart[]; design: Design; signs?: Signs }

export const TAIL_PARTS: TailPart[] = ['address', 'phones', 'email', 'web', 'extra', 'fields']
export const WRITTEN = 'written' // the template id of "exactly as I wrote it"

export const TEMPLATES: Template[] = (GENERAL as Template[]).map(cleanTemplate)

// the templates a user may use: the general ones and their account's own (accounts come later)
export function templatesFor(account: string | null = null) {
  return TEMPLATES.filter((t) => t.account === null || t.account === account)
}

export function getTemplate(id: string) {
  return TEMPLATES.find((t) => t.id === id) ?? null
}

// a template record from anywhere (the json, later a database) checked into shape
export function cleanTemplate(raw: Template): Template {
  const keys = new Set(raw.slots.map((s) => s.key))
  for (const l of raw.lines) for (const k of keysOf(l.parts.join(' '))) if (!keys.has(k)) throw new Error(`template ${raw.id}: line uses an unknown slot {${k}}`)
  return { ...raw, account: raw.account ?? null, tail: raw.tail.filter((p) => TAIL_PARTS.includes(p)), design: raw.design ?? {} }
}

function keysOf(text: string) {
  return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1])
}

// ---- the form ----

// label '' = no label of its own: the phones row prints the shared "טל." for it
export type Phone = { label: string; number: string }
// top: lines above the template's lines. mid: lines between the template's lines and the address. extra: lines at the
// end. all three are the customer's own lines that no slot holds; code (turn.ts), not the model, decides which of them
// a line goes to, by where the customer wrote it
export type Tail = { address: string; phones: Phone[]; email: string; web: string; top: string[]; mid: string[]; extra: string[] }
export type Level = 1 | 2 | 3 // a written line: the main one, a second one, a detail
export type WrittenLine = { text: string; level: Level }

export type Form = {
  tmpl: string // a template id, or WRITTEN
  slots: Record<string, string>
  tail: Tail
  written: WrittenLine[] // the customer's own lines in their own order, when tmpl is WRITTEN
  fields: string[] // a label with a blank line to fill in by hand: תאריך, חתימה
  confirmed: string[] // numbers (digits) the customer confirmed although their check digit fails
  // the look - the customer's choice, unless the template fixes it
  kind: Kind
  color: Ink
  font: Family
  size: string // 'auto' or one of the kind's sizes: '47x18'
  look: string // a style id of the kind (draw/styles.ts): the same structure with other proportions. '' = the default one
  frame: '' | 'none' | 'single' // FRAME_KINDS only: the customer's frame (the card's toggle, or asked in words). 'single' = a single frame; '' and 'none' = none
  icon: string // '' = none, else a name of the icon library
  iconPos: IconPos
  iconSize: IconSize
  path: string // always '': the outline of a hand-drawn icon, which this site has no editor for. kept so an old form still reads
  // the product the customer chose for this stamp (families.ts). both '' = none, and everything is as before they existed.
  // on = the slug of the catalog product picked in advance (the product page): the stamp is drawn on it only. code
  // carries it from turn to turn, the model never sets or clears it. family = the key of a product family the customer
  // named in words: the stamp is drawn in that family's sizes. the model sets it (a look key). on wins over family
  on: string
  family: string
  // the stamp's type is the customer's own words - its family ("אני רוצה תאריכון"), or with no family its kind ("חותמת
  // עגולה") - not the bot's choice and not a chip of the card's row "חותמת" clicked: the row then lists that family
  // alone, or only the types of that shape (card.ts typesOf). the turn sets it when the model names a family or a
  // kind, a click on another type clears it, code carries it from turn to turn. a family that is let go takes it along
  named: boolean
  // the key of a drawing the customer attached (a logo, a signature, a finished stamp file: art.ts), '' = none. the
  // drawing itself is kept on the server under this key, never in the form. code carries it from turn to turn, the model
  // never sets or clears it: it only moves and sizes it, through iconPos and iconSize, as it does an icon
  art: string
  // the link or text of the stamp's QR code (qr.ts), character for character; '' = none. the model reports it (a look
  // key) and code keeps it only when the customer wrote it verbatim (turn.ts). it is the stamp's one mark, and a stamp
  // with one is drawn and ordered on the QR products only (families.ts QR_FAMILY, order.ts orderableOn)
  qr: string
}

// a line of the finished stamp. ph = a placeholder the customer still has to replace. parts: when set, text ===
// parts.join(' | ') and a row may be broken ONLY between parts (the phones row: one part per phone with its label)
export type Block = { slot: Slot; text: string; ph?: boolean; parts?: string[] }

// what goes between the browser, the server and the model
// form = the form as JSON: after the turn (ai), as the customer saw it (user). copy = a customer message that asks for a
// NEW stamp starting from `form` ("עוד חותמת עם הפרטים האלה"): its text says what is different on the new one
export type Msg = { role: 'user' | 'ai'; text: string; form?: string; svg?: string; secs?: number; copy?: boolean }
export type LookShot = { id: string; label: string; svg: string } // svg '' = this look cannot hold this text
export type Shown = {
  svg: string
  size: string // the size it came out in: '38x14'
  look: string // the look it came out in - the asked one, or the default when the asked one cannot hold the text
  warn: string // '' or a sentence for the customer: too much text for the size
  route: 'catalog' | 'written'
  form: string // the clean form as JSON
  looks: LookShot[]
  bad: string[] // digits of numbers whose check digit fails and the customer did not confirm
}
export type TurnResult = { err: true; msg: string } | { err: false; text: string; shown: Shown | null }

// text is a safety bound, not a content limit. the others are how many of each the form holds: one over a limit is
// not on the stamp, and check B (check.ts placed) names its words to the customer as left out
export const LIMITS = { text: 200, phones: 6, fields: 6, top: 2, mid: 4, extra: 4, written: 10, confirmed: 6 }

// a value as the form stores it: control characters and nikud go, quote marks read one way (norm.ts), spaces
// collapsed, and a value over `max` cut at a word boundary - never inside a word
export function str(v: unknown, max = LIMITS.text) {
  if (typeof v !== 'string' && typeof v !== 'number') return ''
  const s = quotes(String(v).replace(/[\u0000-\u001f\u007f֑-ׇ]/g, ' ')) // control characters and nikud
    .replace(/\s+/g, ' ')
    .trim()
  if (s.length <= max) return s
  const at = s.lastIndexOf(' ', max) // the last space at or before the limit: every word before it ends inside it
  return at > 0 ? s.slice(0, at) : s.slice(0, max) // one word longer than the limit is the only cut inside a word
}

// the text of a QR code as the form stores it: exactly the customer's characters - only control characters go and the
// ends are trimmed. no quote marks read one way, no spaces collapsed, no cut: a link cut or changed by one character is
// another link, so one longer than QR_MAX is not kept at all
export const QR_MAX = 300

export function qrText(v: unknown): string {
  if (typeof v !== 'string') return ''
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()
  return s.length <= QR_MAX ? s : ''
}

function strs(v: unknown, max: number) {
  return (Array.isArray(v) ? v : []).map((x) => str(x)).filter(Boolean).slice(0, max)
}

// ---- phones ----

// the words a customer writes before a phone number. they mean "a phone": a phone labelled with one of the plain ones
// prints with the row's shared "טל.", the others print with their number, as the customer typed them. check.ts excuses
// all of PHONE_WORDS when they do not print (the stamp prints "טל." instead); a fax word is never excused - a fax that
// prints as "טל." is a different word than the customer's
const PHONE_PLAIN = ['טל', "טל'", 'טלפון', 'טלפונים', 'tel', 'telephone', 'phone']
export const PHONE_WORDS = [...PHONE_PLAIN, 'נייד', 'סלולרי', 'סלולארי', 'נ', 'mobile', 'mob', 'cell']
export const FAX_WORDS = ['פקס', "פקס'", 'פקסימיליה', 'fax']

// a label word compared: quote marks one way, the punctuation around it and a final dot gone, Latin lower-cased
export function labelKey(w: string) {
  return quotes(w)
    .trim()
    .replace(/^[,;:!?()[\]{}<>|"]+|[,;:!?()[\]{}<>|"]+$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase()
}

const PLAIN_KEYS = new Set(PHONE_PLAIN.map(labelKey))
const LABEL_KEYS = new Set([...PHONE_WORDS, ...FAX_WORDS].map(labelKey))

// the label a phone stores: the customer's word when it is one of the label words and not a plain one, else ''
export function phoneLabel(raw: string) {
  const w = raw.replace(/[\s:,;]+$/, '').trim()
  const k = labelKey(w)
  return k && LABEL_KEYS.has(k) && !PLAIN_KEYS.has(k) ? w : ''
}

// ---- the address ----

// the label words a Hebrew address opens with: a street, an avenue, a road, an alley, a square, a neighbourhood, a path,
// a kibbutz, a moshav, with their short forms. a closed list: a word not in it is never read as one
export const ADDRESS_WORDS = ['רחוב', "רח'", 'רח', 'שדרות', "שד'", 'שד', 'דרך', 'סמטת', 'סמטה', 'כיכר', 'ככר', 'שכונת', 'משעול', 'קיבוץ', 'מושב']
const ADDRESS_KEYS = new Set(ADDRESS_WORDS.map(labelKey))
// the letters that tie a detail to the sentence around it ("לועד הבית ברחוב הגפן"). not ה: it is the article, and a
// street may be named with it (הדרך)
const TIE = 'בלמושכ'

// B: an address whose first word is 1-2 tying letters stuck to a label word of ADDRESS_WORDS (ברחוב, וברח', ב-שדרות)
// loses the letters: the stamp prints "רחוב הגפן 12" however the model cut the word. any other first word is untouched
// - בן יהודה 5, בית הכרם 3, באר שבע print as typed
export function untied(address: string) {
  const [word, ...rest] = address.split(' ')
  for (let n = 1; n <= 2 && n < word.length; n++) {
    if (![...word.slice(0, n)].every((c) => TIE.includes(c))) break
    const base = word.slice(n).replace(/^[-־]/, '')
    if (ADDRESS_KEYS.has(labelKey(base))) return [base, ...rest].join(' ')
  }
  return address
}

// ---- who the stamp is for ----

// the possessive pronouns of של (mine, ours, yours, hers, theirs): the word right before one says whose a thing is, not
// what is printed (check.ts forWhom). a closed list. not שלו: it is a surname as well
export const POSSESSIVE_WORDS = ['שלי', 'שלנו', 'שלך', 'שלכם', 'שלכן', 'שלה', 'שלהם', 'שלהן']
// the word for a company before its name, and the legal forms that say in the name itself that it is one: "לחברת X
// בע"מ" is a stamp FOR the company X בע"מ (check.ts forWhom)
export const COMPANY_WORD = 'חברת'
export const LEGAL_FORMS = ['בע"מ', 'Ltd', 'Limited']

// a phone from anywhere: an object { label, number }, or a plain string (an old form, an old reply) = no label
function phoneOf(v: unknown): Phone | null {
  const o = typeof v === 'string' || typeof v === 'number' ? { number: v } : obj(v)
  const number = str(o.number)
  return number ? { label: phoneLabel(str(o.label, 20)), number } : null
}

function pick<T extends string>(v: unknown, opts: readonly T[], def: T): T {
  return opts.includes(v as T) ? (v as T) : def
}

function obj(v: unknown) {
  return (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>
}

// the kinds whose frame is the customer's choice (form.frame): the others draw their own frame, always
export const FRAME_KINDS: Kind[] = ['rect']

// every icon place of every kind, once
const ICON_PLACES = [...new Set(KIND_NAMES.flatMap((k) => KINDS[k].iconPos))]

// an empty form, and an unknown template, start from the first template of the list
export function emptyForm(tmpl = TEMPLATES[0].id): Form {
  return cleanForm({ tmpl })
}

export function cleanForm(raw: unknown): Form {
  const r = obj(raw)
  const t = getTemplate(str(r.tmpl, 40))
  const tmpl = t ? t.id : r.tmpl === WRITTEN ? WRITTEN : TEMPLATES[0].id
  const tpl = getTemplate(tmpl)

  // the slots of the template and nothing else. a closed choice falls back to its first option
  const rs = obj(r.slots)
  const slots: Record<string, string> = {}
  for (const s of tpl?.slots ?? []) {
    const v = str(rs[s.key], s.type === 'number' ? 24 : LIMITS.text)
    slots[s.key] = s.options ? pick(v, s.options, s.options[0]) : v
  }

  const rt = obj(r.tail)
  const phones = (Array.isArray(rt.phones) ? rt.phones : []).map(phoneOf).filter((p): p is Phone => !!p).slice(0, LIMITS.phones)
  const tail: Tail = {
    address: str(rt.address),
    phones,
    email: str(rt.email),
    web: str(rt.web),
    top: strs(rt.top, LIMITS.top),
    mid: strs(rt.mid, LIMITS.mid),
    extra: strs(rt.extra, LIMITS.extra),
  }
  const written = (Array.isArray(r.written) ? r.written : [])
    .map((x) => {
      const o = typeof x === 'string' ? { text: x } : obj(x)
      const lv = Number(o.level)
      return { text: str(o.text), level: (lv === 1 || lv === 2 ? lv : 3) as Level }
    })
    .filter((l) => l.text)
    .slice(0, LIMITS.written)

  // the look: the template's fixed design wins over the customer's choice
  const d = tpl?.design ?? {}
  let kind = pick(d.kind ?? r.kind, KIND_NAMES, 'rect')

  // the QR code: kept while the shop sells QR stamps (their family has a drawable product). a stamp with one is drawn
  // in that family only: a product chosen in advance that is not a QR product is let go, and any other family named
  const qrs = familyByKey(QR_FAMILY)
  const qr = qrs ? qrText(r.qr) : ''

  // the product chosen in advance: kept while the bot can draw it, in a layout the kind allows (a status stamp stands
  // on a rect product; a template that fixes another kind than the product's drops it). it decides the kind, and the
  // one size the form may be pinned to. one that cannot be drawn now (hidden, removed) falls back to the automatic choice
  let on = ''
  const drawn = drawableProduct(r.on)
  const product = drawn && (!qr || productMark(drawn) === 'qr') ? drawn : null
  const at = product && productSurface(product.slug)
  if (product && at) {
    const status = kind === 'status' && layoutTakes(at.kind, 'status')
    if (status || !d.kind) {
      on = product.slug
      if (!status) kind = kindOn(at.kind, kind)
    }
  }
  // the family named in words: kept while it exists and has a size for this kind (a status stamp: a rect one). a size
  // pinned in it is one of its surfaces, of the form's kind when two surfaces share a size (a round 30 and a square 30)
  let family = ''
  let pinned: Surface | null = null
  const fam = on ? null : qr ? qrs : familyByKey(r.family)
  const fs = fam ? familySurfaces(fam, kind) : []
  if (fam && fs.length) {
    family = fam.key
    const want = str(d.size ?? r.size, 20)
    const same = fs.filter((s) => surfaceName(s) === want)
    pinned = same.find((s) => s.kind === layoutOfKind(kind)) ?? (same.length === 1 ? same[0] : null)
    if (pinned && kind !== 'status' && !d.kind) kind = kindOn(pinned.kind, kind)
  }

  const def = KINDS[kind]
  // the sizes the form may be pinned to: the chosen product's, the family surface asked for, or the kind's
  const sizes = on && at ? [surfaceName(at)] : family ? (pinned ? [surfaceName(pinned)] : []) : def.sizes.map(sizeName)
  // a family walks surfaces of several kinds: an icon place of any kind is kept, and each surface takes it when it can
  const places = family ? ICON_PLACES : def.iconPos
  // the stamp's ONE mark, the first of these that is set: a QR code, a template's fixed icon (its '' included), an
  // attached drawing, a library icon. the others are cleared - attaching a drawing clears the icon, and an icon is only
  // taken while no drawing is attached; while a QR is set neither is. a hand-drawn icon ('custom' with a path) is not
  // taken: nothing here can draw or make it
  const art = !qr && d.icon === undefined && isArtKey(r.art) ? r.art : ''
  const want = d.icon ?? r.icon
  const icon = !qr && !art && isIcon(want) ? want : ''

  return {
    tmpl,
    slots,
    tail,
    written: tmpl === WRITTEN ? written : [],
    fields: tmpl === WRITTEN || tpl?.tail.includes('fields') ? strs(r.fields, LIMITS.fields) : [],
    confirmed: strs(r.confirmed, LIMITS.confirmed).map(digits).filter(Boolean),
    kind,
    color: pick(d.color ?? r.color, Object.keys(INKS) as Ink[], def.ink),
    font: pick(d.font ?? r.font, ['sans', 'serif'] as const, 'sans'),
    size: pick(d.size ?? r.size, ['auto', ...sizes], 'auto'),
    // a style of the kind (draw/styles.ts); a look that is none of them - one that no longer exists - is the default
    look: styleOf(kind, str(d.look ?? r.look, 20)),
    // a stamp with a QR has no frame: a frame beside the code would break the light margin it needs (draw/kit.ts)
    frame: !qr && (FRAME_KINDS.includes(kind) || family) ? pick(r.frame, ['', 'none', 'single'] as const, '') : '',
    icon,
    iconPos: pick(d.iconPos ?? r.iconPos, places, def.iconPos[0]),
    iconSize: pick(d.iconSize ?? r.iconSize, ['s', 'm', 'l'] as const, 'm'),
    path: '',
    on,
    family,
    // a family the form came with and does not keep (no longer sold, no size of this kind) takes the mark with it:
    // it was about that family, not about the kind
    named: r.named === true && (!!family || !str(r.family, 40)),
    art,
    qr,
  }
}

// the fields of the look a template fixes - the editor does not offer them
export function lockedLook(form: Form): (keyof Design)[] {
  return Object.keys(getTemplate(form.tmpl)?.design ?? {}) as (keyof Design)[]
}

// ---- formatting values (never deciding what is written) ----

function digits(s: string) {
  return s.replace(/\D/g, '')
}

// the spelling table of the official prefixes: any spelling -> the standard one (עוסק מורשה -> ע.מ.).
// one the table does not know stays as typed. check.ts uses it to see the customer's spelling of a printed prefix
const PREFIX: [RegExp, string][] = [
  [/^(חפ|חברהפרטית)$/, 'ח.פ.'],
  [/^(עמ|עוסקמורשה)$/, 'ע.מ.'],
  [/^(עפ|עוסקפטור)$/, 'ע.פ.'],
  [/^(ער|עמותה|מסעמותה|מספרעמותה)$/, 'ע.ר.'],
  [/^(תז|תעודתזהות)$/, 'ת.ז.'],
]

export function prefixText(p: string) {
  const l = p.replace(/[^א-תa-zA-Z]/g, '')
  if (!l) return ''
  return PREFIX.find(([re]) => re.test(l))?.[1] ?? p
}

// spaces are dictation and go; dashes stay when the customer wrote them (51-690001-6 is how some companies write it)
export function numberText(n: string) {
  return /-/.test(n) ? n.replace(/\s/g, '') : digits(n)
}

// 0501234567 -> 050-1234567, 035551234 -> 03-5551234. anything else stays as written
export function phoneText(p: string) {
  const d = digits(p)
  if (/^0(5\d|7\d)\d{7}$/.test(d)) return `${d.slice(0, 3)}-${d.slice(3)}`
  if (/^0[2-9]\d{7}$/.test(d)) return `${d.slice(0, 2)}-${d.slice(2)}`
  return p
}

// the Israeli check digit of a 9 digit number (ח.פ., ע.מ., ע.פ., ע.ר., ת.ז.): a typo in dictation breaks it
export function checkDigit(num: string) {
  const d = digits(num)
  if (d.length !== 9) return false
  let s = 0
  for (let i = 0; i < 9; i++) {
    const v = Number(d[i]) * (i % 2 ? 2 : 1)
    s += v > 9 ? v - 9 : v
  }
  return s % 10 === 0
}

// a number behind an official prefix in a written line, the prefix in any spelling the customer types it (ח.פ., ח"פ,
// ח'פ, חפ, ח. פ., חברה פרטית, ע"מ, עוסק מורשה ...), its digits in groups or with dashes
const CHECKED_WRITTEN =
  /(?<![א-ת])(?:ח\s?["'.]?\s?פ|ע\s?["'.]?\s?[מפר]|ת\s?["'.]?\s?ז|חברה פרטית|עוסק מורשה|עוסק פטור|עמותה|תעודת זהות)\.?\s*:?\s*(\d[\d -]*\d|\d)/g

// the numbers of the stamp whose check digit is checked: the `check` slots, and the numbers behind a prefix in written lines
function checkedIds(form: Form) {
  const nums: string[] = []
  const tpl = getTemplate(form.tmpl)
  for (const s of tpl?.slots ?? []) if (s.check && form.slots[s.key]) nums.push(digits(form.slots[s.key]))
  for (const l of form.written) for (const m of l.text.matchAll(CHECKED_WRITTEN)) nums.push(digits(m[1]))
  return [...new Set(nums)].filter((d) => d && !form.confirmed.includes(d))
}

// the numbers to ask the customer about: 9 digits, the check digit fails, not confirmed yet
export function badIds(form: Form) {
  return checkedIds(form).filter((d) => d.length === 9 && !checkDigit(d))
}

// the numbers to ask the customer about: a checked number whose digit count is not 9, not confirmed yet
export function oddIds(form: Form) {
  return checkedIds(form).filter((d) => d.length !== 9)
}

// ---- the lines ----

// a slot's value as the stamp prints it
export function slotValue(form: Form, s: SlotDef) {
  const v = form.slots[s.key] ?? ''
  if (s.type === 'number') return numberText(v)
  return v
}

// one line of a template filled in, or null when it does not print
function fillLine(form: Form, defs: Map<string, SlotDef>, line: LineDef): Block | null {
  if (line.req && !slotValue(form, defs.get(line.req)!)) return null
  let ph = false
  let keyed = 0
  const parts: string[] = []
  for (const part of line.parts) {
    const keys = keysOf(part)
    let text = part
    let empty = false
    for (const k of keys) {
      const def = defs.get(k)!
      let v = slotValue(form, def)
      if (!v && def.need) {
        v = def.label
        ph = true
      }
      if (!v) empty = true
      text = text.replace(`{${k}}`, v)
    }
    if (keys.length && empty) continue
    if (keys.length) keyed++
    parts.push(text)
  }
  if (line.parts.some((p) => keysOf(p).length) && !keyed) return null
  return { slot: line.slot, text: parts.join(' '), ...(ph ? { ph } : {}) }
}

// the labels of the `ask` slots that are empty while their line prints: the customer is asked for them
export function asks(form: Form): string[] {
  const tpl = getTemplate(form.tmpl)
  if (!tpl) return []
  const defs = new Map(tpl.slots.map((s) => [s.key, s]))
  const out: string[] = []
  for (const line of tpl.lines) {
    if (!fillLine(form, defs, line)) continue
    for (const k of keysOf(line.parts.join(' '))) {
      const def = defs.get(k)!
      if (def.ask && !slotValue(form, def) && !out.includes(def.label)) out.push(def.label)
    }
  }
  return out
}

const LEVEL: Record<Level, Slot> = { 1: 'head', 2: 'role', 3: 'contact' }

// the phones row's parts, one per phone: a phone with a label of its own prints it before its number, as the customer
// typed it; a phone with none prints the shared "טל." when it opens the row or follows a labelled phone (so it never
// reads as a second number of that label). two phones with no label: "טל. 050-1234567 | 03-5551234", as always
export function phoneParts(phones: Phone[]): string[] {
  return phones.map((p, i) => {
    const n = phoneText(p.number)
    if (p.label) return `${p.label} ${n}`
    return i === 0 || phones[i - 1].label ? `טל. ${n}` : n
  })
}

// the lines of the stamp, in order: the top lines, the template's lines with the slots filled in, the mid lines, then
// the common tail - the address, the phones, the email, the website, the extra lines - in the parts the template takes.
// a form with no top or mid lines and no phone labels prints exactly what it printed before they existed
export function structure(form: Form): Block[] {
  if (form.tmpl === WRITTEN) {
    return form.written.map((l, i) => ({ slot: l.level === 1 && i > 0 ? 'sub' : LEVEL[l.level], text: l.text }))
  }
  const tpl = getTemplate(form.tmpl)
  if (!tpl) return []
  const defs = new Map(tpl.slots.map((s) => [s.key, s]))
  const out: Block[] = []
  const t = form.tail
  const take = (p: TailPart) => tpl.tail.includes(p)

  // the free lines ride on the 'extra' part: every template takes it
  if (take('extra')) for (const x of t.top) out.push({ slot: 'top', text: x })
  for (const line of tpl.lines) {
    const b = fillLine(form, defs, line)
    if (b) out.push(b)
  }
  if (take('extra')) for (const x of t.mid) out.push({ slot: 'extra', text: x })

  if (take('address') && t.address) out.push({ slot: 'contact', text: t.address })
  // the phones share a line behind a bar - the bar keeps them separate runs, so the first stands on the right
  if (take('phones') && t.phones.length) {
    const parts = phoneParts(t.phones)
    out.push({ slot: 'contact', text: parts.join(' | '), parts })
  }
  if (take('email') && t.email) out.push({ slot: 'contact', text: t.email })
  if (take('web') && t.web) out.push({ slot: 'contact', text: t.web })
  if (take('extra')) for (const x of t.extra) out.push({ slot: 'extra', text: x })
  return out
}
