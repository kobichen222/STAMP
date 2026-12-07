// NOT a 'use server' file on purpose - server-internal, shared by api.ts and the evals.
// one turn in three stations. 1 extract: the model writes down the lines of the stamp in the customer's words and the
// look keys asked for. 2 place: the model puts those lines into ONE closed template - every line, and every part of a
// line, into a slot, a tail part or the free lines - or answers "written" for a stamp that is none of the templates.
// code checks after each station that no word was invented, that nothing is printed twice, and what did not get onto
// the stamp (check.ts). every word the customer wrote has a place: a placement code cannot use is not refused - the
// stamp is made from the customer's own lines ("written"), and the miss is logged. the customer is told exactly which
// words were left out (a limit, a character no font draws, a word station 1 dropped)
import { composed, dropped, forWhom, fromCustomer, hasSign, locate, overPrinted, placed, sameLines, signSlots, sourceLines, tokens, typed } from './check'
import {
  asks,
  badIds,
  cleanForm,
  getTemplate,
  LIMITS,
  lockedLook,
  oddIds,
  qrText,
  templatesFor,
  untied,
  WRITTEN,
  type Form,
  type IconPos,
  type Ink,
  type Kind,
  type Level,
  type Msg,
  type Phone,
  type Template,
} from './form'
import { unprintable } from './glyphs'
import { quotes } from './norm'
import { isIcon } from './icons'
import { INKS, KINDS, KIND_NAMES, sizeName } from './kinds'
import { QR_FAMILY, familyByKey, familyOf, familySurfaces, kindOn, layoutTakes, productSurface, surfaceName } from './families'
import { extractRequest, HISTORY, LOOK_KEYS, placeRequest, type Extracted, type Placed, type Said } from './prompt'
import { walkedKind } from './draw'

export type Outcome = 'ok' | 'look' | 'chat' | 'none' | 'unread'
// ok = content placed (maybe with a look change). look = only the look changed. chat = nothing changed, Extracted.say
// is the answer. none = a new stamp with nothing on it that can be printed. unread = station 1's reply is not usable
export type Turned = { say: string; form: Form | null; prev: Form | null; outcome: Outcome; text: string[]; left: string[]; why: string; same: boolean }
// text = the clean text of station 1 ([] when none). left = the customer's words that did not get onto the stamp.
// why = for the log and the evals: which check failed and on which words. same = the stamp did not change this turn:
// form is the one the customer sent (a 'chat' answer, or a refusal that keeps the stamp as it was)
export type Miss = { at: string; outcome: Outcome; message: string; text: string[]; tmpl: string; why: string }
export type Stations = { extract: (req: string) => Promise<string>; place: (req: string) => Promise<string>; log?: (m: Miss) => void }

const MAX_REPLY = 12000
const MAX_FORM = 16000
export const MAX_TEXT = 4000 // one customer message; split.ts cuts its input to the same length
// a bound on a reply, not a content limit: the form's own limits (form.ts LIMITS) cut later, where check B sees the cut
const MAX_LINES = 40
const MAX_LINE = 400
const MAX_SAY = 600

// what the customer is told. composed by code, the same words every time - only a 'chat' answer is the model's
const SAY = {
  none: 'לא מצאתי בהודעה טקסט שאפשר להדפיס על החותמת.',
  unread: 'לא הצלחתי להבין מה צריך להיות כתוב על החותמת. אפשר לכתוב שוב רק את מה שמופיע עליה?',
  change: 'עדכנתי את החותמת.',
  look: 'עדכנתי את המראה.',
  written: 'הכנתי חותמת מהשורות שכתבת.',
  made: 'הכנתי את החותמת.', // a new stamp with no line: its QR code alone
}
const made = (label: string) => `הכנתי חותמת בתבנית "${label}".`
const leftOut = (words: string[]) => `לא נכנס לחותמת: ${words.join(', ')}.`
// a number the customer confirmed although code asked about it: the change is in `confirmed`, not on the stamp
const kept = (d: string) => `המספר ${d} נשאר כמו שהוא.`
// the fixed questions about a checked number, asked by code
const badDigit = (d: string) => `המספר ${d} לא עובר את בדיקת ספרת הביקורת — הוא נכון?`
const oddLength = (d: string) => `במספר ${d} יש ${d.length} ספרות ולא 9 — הוא נכון?`

// ---- reading the replies: everything in them is untrusted ----

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

// the one json object of a reply - tolerates code fences and text around it. null = no object in it
export function parseObj(raw: string): Record<string, unknown> | null {
  const s = String(raw ?? '')
    .replace(/```\w*/g, '')
    .trim()
    .slice(0, MAX_REPLY)
  const a = s.indexOf('{')
  const z = s.lastIndexOf('}')
  if (a < 0 || z < a) return null
  try {
    return obj(JSON.parse(s.slice(a, z + 1)))
  } catch {
    return null
  }
}

function line(v: unknown) {
  return typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim().slice(0, MAX_LINE) : ''
}

// a list of lines; a single string is taken as lines split at newlines. not a list = null
function lines(v: unknown, max: number): string[] | null {
  const list = typeof v === 'string' ? v.split('\n') : v
  return Array.isArray(list) ? list.map(line).filter(Boolean).slice(0, max) : null
}

function readExtracted(o: Record<string, unknown> | null): Extracted | null {
  if (!o) return null
  const rl = obj(o.look) ?? {}
  // the values are checked against the form when they are laid on it (withLook)
  const look: Record<string, string> = {}
  for (const k of LOOK_KEYS) if (typeof rl[k] === 'string') look[k] = (rl[k] as string).trim()
  return {
    text: lines(o.text, MAX_LINES),
    // more than the form holds are passed on: cleanForm cuts them, and check B names the ones that are gone
    fields: lines(o.fields, MAX_LINES),
    look: look as Extracted['look'],
    exact: o.exact === true,
    confirm: o.confirm === true,
    say: typeof o.say === 'string' ? o.say.trim().slice(0, MAX_SAY) : '',
  }
}

// phones as { label, number } objects; a plain string is a phone with no label
function phonesOf(v: unknown): Phone[] {
  const list = typeof v === 'string' ? v.split('\n') : Array.isArray(v) ? v : []
  return list
    .map((x) => {
      const o = typeof x === 'string' || typeof x === 'number' ? { number: x } : (obj(x) ?? {})
      return { label: line(o.label), number: line(o.number) }
    })
    .filter((p) => p.number)
    .slice(0, MAX_LINES)
}

// the levels of written lines: a list of 1 | 2 | 3, else null
function levelsOf(v: unknown): Level[] | null {
  if (!Array.isArray(v) || !v.length) return null
  const l = v.map(Number)
  return l.every((x) => x === 1 || x === 2 || x === 3) ? (l as Level[]) : null
}

function readPlaced(o: Record<string, unknown> | null): Placed | null {
  if (!o) return null
  const slots: Record<string, string> = {}
  for (const [k, v] of Object.entries(obj(o.slots) ?? {})) if (line(v)) slots[k] = line(v)
  const t = obj(o.tail) ?? {}
  // more phones or free lines than the form holds are passed on: cleanForm cuts them, and check B sees the ones gone
  return {
    tmpl: line(o.tmpl),
    slots,
    tail: { address: line(t.address), phones: phonesOf(t.phones), email: line(t.email), web: line(t.web), extra: lines(t.extra, MAX_LINES) ?? [] },
    levels: levelsOf(o.levels),
  }
}

// ---- the form ----

// a form from the browser or from the history: untrusted json -> a clean form, or null
export function readForm(json: unknown): Form | null {
  if (typeof json !== 'string' || !json || json.length > MAX_FORM) return null
  try {
    return cleanForm(JSON.parse(json))
  } catch {
    return null
  }
}

// the fixed questions about the numbers code asks about: a failing check digit, a digit count that is not 9
export function badQuestion(form: Form | null) {
  return form ? [...badIds(form).map(badDigit), ...oddIds(form).map(oddLength)].join(' ') : ''
}

function sameTokens(a: string[], b: string[]) {
  return tokens(a.join(' ')).join(' ') === tokens(b.join(' ')).join(' ')
}

// the sizes the model may pin a form to: the chosen product's, the named family's, or those of the kind
function sizesOf(form: Form, kind: Kind): string[] {
  const at = form.on ? productSurface(form.on) : null
  if (at) return [surfaceName(at)]
  const fam = familyByKey(form.family)
  if (fam) return familySurfaces(fam, kind).map(surfaceName)
  return KINDS[kind].sizes.map(sizeName)
}

function lookOf(form: Form | null) {
  return form ? Object.fromEntries(LOOK_KEYS.map((k) => [k, form[k]])) : {}
}

// the look keys station 1 asked for, laid over the form. a value the form does not take is dropped, never defaulted;
// cleanForm then enforces what the template locks
function withLook(prev: Form | null, form: Form, look: Extracted['look']): Form {
  const r = look as Record<string, unknown>
  const raw: Form = { ...form }
  const lock = getTemplate(form.tmpl)?.design.kind
  // a kind the old template forced (a status word) is not the new one's choice - the editor's setTmpl rule
  if (prev && prev.tmpl !== form.tmpl && getTemplate(prev.tmpl)?.design.kind && !lock) raw.kind = 'rect'
  // the QR code: '' takes it off - and with it the QR stamps it put the stamp on, unless this message named them. a value
  // was checked against the customer's own messages before (runTurn)
  if (typeof r.qr === 'string') {
    raw.qr = r.qr
    if (!r.qr && prev?.qr && raw.family === QR_FAMILY && r.family !== QR_FAMILY) {
      raw.family = ''
      raw.named = false
    }
  }
  // a family the customer named: one of the catalog's, or '' = none. naming another family than the chosen product's
  // lets the product go
  const named = r.family === '' || !!familyByKey(r.family)
  if (named) {
    // the customer's own words: the card's row lists this family alone (card.ts typesOf). a family taken off takes
    // the mark with it
    if (r.family) raw.named = true
    else if (raw.family) raw.named = false
    raw.family = r.family as string
    if (raw.on && r.family && familyOf(raw.on)?.key !== r.family) raw.on = ''
  }
  if (KIND_NAMES.includes(r.kind as Kind)) {
    const asked = r.kind as Kind
    // another kind than the stamp is drawn in lets the chosen product and the family go: the customer asked for that
    // kind in words. a product or a family that comes with this very message (a new stamp, a family named now) stays
    // when it has a size of that kind
    const at = raw.on ? productSurface(raw.on) : null
    const kindNow = prev?.kind ?? (at ? kindOn(at.kind, 'rect') : undefined)
    if (raw.on && (kindNow ?? asked) !== asked) raw.on = ''
    if (raw.family) {
      const fam = familyByKey(raw.family)
      const has = !!fam && familySurfaces(fam, asked).some((s) => layoutTakes(s.kind, asked))
      const fresh = !prev || (named && raw.family !== prev.family)
      if (fresh ? !has : prev?.kind !== asked) raw.family = ''
    }
    raw.kind = asked
    raw.named = true // a shape asked for in words: the card's row lists only the types of that shape
  }
  const kind = lock ?? raw.kind
  const def = KINDS[kind]
  if (typeof r.color === 'string' && r.color in INKS) raw.color = r.color as Ink
  if (r.font === 'sans' || r.font === 'serif') raw.font = r.font
  if (r.size === 'auto' || sizesOf(raw, kind).includes(r.size as string)) raw.size = r.size as string
  // a style id belongs to its kind: cleanForm cleans one that is not the new kind's to the default. a style has no
  // frame of its own: the frame is a key of its own
  if (typeof r.look === 'string') raw.look = r.look
  // with or without a frame: cleanForm keeps it only on a kind whose frame is the customer's (form.ts FRAME_KINDS)
  if (r.frame === 'single' || r.frame === 'none') raw.frame = r.frame
  // an icon only from the list
  if (r.icon === '' || isIcon(r.icon)) raw.icon = r.icon as string
  if (def.iconPos.includes(r.iconPos as IconPos)) raw.iconPos = r.iconPos as IconPos
  if (r.iconSize === 's' || r.iconSize === 'm' || r.iconSize === 'l') raw.iconSize = r.iconSize
  let out = cleanForm(raw)
  // a stamp that has just got its QR code, with no kind asked: the smallest QR stamp it fits, of any layout (a code
  // alone on the small square, a code with two lines beside them on the rect one). from then on it stays in that layout
  if (out.qr && out.qr !== prev?.qr && r.kind === undefined && !lock) {
    const k = walkedKind(out)
    if (k && k !== out.kind) out = cleanForm({ ...out, kind: k })
  }
  // a kind change carries a color still at the old kind's default over to the new kind's default (today every kind's default is black, so this changes nothing until one differs)
  if (prev && out.kind !== prev.kind && r.color === undefined && out.color === prev.color && prev.color === KINDS[prev.kind].ink && !lockedLook(out).includes('color')) out.color = KINDS[out.kind].ink
  return out
}

// the needed slots still empty (the stamp shows a placeholder for each), and the `ask` slots the customer is asked for
// (a dealer's ע.מ. or ע.פ.: nothing prints in its place)
function needed(form: Form) {
  const need = (getTemplate(form.tmpl)?.slots ?? []).filter((s) => s.need && !form.slots[s.key]).map((s) => s.label)
  const labels = [...new Set([...need, ...asks(form)])]
  return labels.length ? `חסר: ${labels.join(', ')}.` : ''
}

function numbersIn(text: string) {
  return text
    .split(/\s+/)
    .map((w) => w.replace(/\D/g, ''))
    .filter(Boolean)
}

// ---- placing ----

// a place in station 1's lines as one number: earlier lines first, then earlier tokens in a line
const at = (p: [number, number]) => p[0] * 10000 + p[1]

// the free lines of a placement, by the customer's own order among station 1's lines: before the first line that went
// into a template slot -> top; after it and before the first tail detail (address, phone, email, web) -> mid; else
// extra. a free line is the station's (`placed`, a line or the unplaced rest of one) or carried from the stamp before
// (`carried`, whole lines). null = a placed free line is not the customer's: no line of station 1 holds it (guard 1)
function freeLines(tpl: Template, p: Placed, carried: string[], all: string[]): { top: string[]; mid: string[]; extra: string[] } | null {
  const lines: { text: string; pos: number }[] = []
  for (const x of p.tail.extra) {
    const pos = locate(x, all)
    if (!pos) return null
    lines.push({ text: x, pos: at(pos) })
  }
  for (const x of carried) {
    if (lines.some((l) => sameTokens([l.text], [x]))) continue
    const pos = locate(x, all)
    if (pos) lines.push({ text: x, pos: at(pos) })
  }
  lines.sort((a, b) => a.pos - b.pos)

  const where = (vs: string[]) => Math.min(...vs.map((v) => locate(v, all)).flatMap((q) => (q ? [at(q)] : [])))
  const slot = where(tpl.slots.filter((s) => !s.options).map((s) => p.slots[s.key] ?? ''))
  const t = p.tail
  const tail = where([t.address, ...t.phones.map((x) => x.number), t.email, t.web])
  const out = { top: [] as string[], mid: [] as string[], extra: [] as string[] }
  for (const l of lines) {
    if (Number.isFinite(slot) && l.pos < slot) out.top.push(l.text)
    else if (l.pos < tail) out.mid.push(l.text)
    else out.extra.push(l.text)
  }
  return out
}

// the free text of a form in the customer's own characters, so the same message prints the same way whatever the
// model re-joined or cut: A - every text slot, the address, the email, the website, every free line and every written
// line is taken back from the customer's text (check.ts typed); B - the address never keeps a tying letter on its label
// word (form.ts untied). not the number slots, the phones, the closed choices or the fields: code formats or chooses
// those itself. a value taken back with a character the fonts cannot draw keeps the model's spelling, so taking it back
// never takes it off the stamp. B is for the address only: the address words are also plain words (דרך, כיכר), and only
// the address slot says a line is an address - a free line "בדרך הנכונה" is a slogan. the result is cleaned as always
// quotation marks that wrap a WHOLE value mark it, they are not part of it: the customer wrote "תלתלים" to say which
// words are the name. one pair around everything goes; marks inside a value (בית הספר "אורות", בע"מ) stay
function bare(v: string) {
  const m = /^"([^"]+)"$/.exec(quotes(v).trim())
  return m ? m[1].trim() : v
}

function asTyped(form: Form, sources: string[]): Form {
  const back = (v: string) => {
    if (!v) return v
    const t = typed(v, sources)
    const bad = new Set(unprintable(v))
    return bare(unprintable(t).some((c) => !bad.has(c)) ? v : t)
  }
  const slots = { ...form.slots }
  for (const s of getTemplate(form.tmpl)?.slots ?? []) if (!s.options && s.type !== 'number') slots[s.key] = back(slots[s.key] ?? '')
  const t = form.tail
  return cleanForm({
    ...form,
    slots,
    tail: { ...t, address: untied(back(t.address)), email: back(t.email), web: back(t.web), top: t.top.map(back), mid: t.mid.map(back), extra: t.extra.map(back) },
    written: form.written.map((w) => ({ ...w, text: back(w.text) })),
  })
}

// A12: a value with a character no bundled font can draw is never placed on the stamp (it would print as a hole): it
// is taken off, and check B names its words as left out. so a missing glyph can never print as a blank, whatever the script
function printable(form: Form): Form {
  const ok = (v: string) => !v || !unprintable(v).length
  const slots = { ...form.slots }
  for (const s of getTemplate(form.tmpl)?.slots ?? []) if (!s.options && !ok(slots[s.key] ?? '')) slots[s.key] = ''
  const t = form.tail
  return {
    ...form,
    slots,
    tail: {
      address: ok(t.address) ? t.address : '',
      phones: t.phones.filter((x) => ok(x.label) && ok(x.number)),
      email: ok(t.email) ? t.email : '',
      web: ok(t.web) ? t.web : '',
      top: t.top.filter(ok),
      mid: t.mid.filter(ok),
      extra: t.extra.filter(ok),
    },
    fields: form.fields.filter(ok),
    written: form.written.filter((w) => ok(w.text)),
  }
}

// ---- the turn ----

// the last msg is the customer's new message; its form is the form as the customer sees it now (maybe hand-edited,
// maybe in the editor's "exactly as I wrote it" mode - the same flow applies, its lines are sourceLines(prev)).
// st = the two stations, each sends one request text to the model and returns its raw answer.
// start = what a NEW stamp starts with: on = the slug of the product the customer came from (the home page's ?on=),
// untrusted - cleanForm keeps it only when the bot can draw that product. a stamp that exists carries its own.
// store = the shop's facts (prompt.ts storeFacts), sent with station 1's request for a question that is not about the
// stamp; '' = none.
// a last message with `copy` asks for a NEW stamp that starts from its form: station 1 is told so, and from there it is
// a turn on that form like any other (the new stamp keeps the form's product, look and confirmed numbers)
export async function runTurn(msgs: Msg[], st: Stations, start: { on?: unknown; store?: string } = {}): Promise<Turned | { err: string }> {
  const clean = msgs.slice(-60).map(
    (m): Msg => ({ role: m.role === 'ai' ? 'ai' : 'user', text: String(m.text ?? '').slice(0, MAX_TEXT), form: typeof m.form === 'string' ? m.form : undefined, ...(m.role !== 'ai' && m.copy === true ? { copy: true } : {}) }),
  )
  const last = clean.at(-1)
  if (!last || last.role !== 'user' || !last.text.trim()) return { err: 'לא התקבלה הודעה' }
  // the form on the new message; when the browser sent none, the latest one in the conversation
  const prev = readForm(last.form) ?? readForm(clean.findLast((m) => m.form)?.form)
  const history: Said[] = clean.slice(0, -1).slice(-HISTORY).map((m) => ({ role: m.role, text: m.text }))
  const asked = history.findLast((m) => m.role === 'ai')?.text ?? ''

  // STATION 1
  const ex = readExtracted(parseObj(await st.extract(extractRequest(prev, history, last.text, { copy: !!prev && last.copy === true, store: start.store ?? '' }))))
  if (!ex) return { err: 'קלוד החזיר תשובה שלא ניתן לקרוא, נסה שוב' }

  const prevText = sourceLines(prev)
  const prevFields = prev?.fields ?? []
  const theirs = [last.text, ...history.filter((m) => m.role === 'user').map((m) => m.text).reverse()] // the customer's messages, the new one first
  // the QR code station 1 reports is kept only when it is the customer's own text: verbatim and case-sensitive in one of
  // their messages of this conversation. a link one character off is another link, so anything else is dropped by code
  // (the stamp keeps the code it had) and logged
  let qrWhy = ''
  if (typeof ex.look.qr === 'string' && ex.look.qr) {
    const v = qrText(ex.look.qr)
    if (v && theirs.some((m) => m.includes(v))) ex.look.qr = v
    else {
      qrWhy = `qr: not the customer's text verbatim: ${ex.look.qr.slice(0, 120)}`
      delete ex.look.qr
    }
  }
  const qrNew = !!ex.look.qr
  // the words that only say whose or what the stamp is for are taken off station 1's lines by code (check.ts forWhom).
  // a text with no word in it is no text: as if the content did not change
  const content = ex.text && forWhom(ex.text, theirs, prevText)
  const text = content && tokens(content.join(' ')).length ? content : null
  const fields = ex.fields ?? prevFields
  const said = text ?? []

  // logged: every refusal, every placement code could not use, and a stamp made with words left out
  const done = (outcome: Outcome, form: Form | null, say: string, why = '', tmpl = '', left: string[] = []): Turned => {
    if (outcome === 'none' || outcome === 'unread' || left.length || why) {
      try {
        st.log?.({ at: new Date().toISOString(), outcome, message: last.text, text: said, tmpl, why })
      } catch {} // the log never fails the turn
    }
    // the stamp did not change: a 'chat' answer or a refusal hands back the very form the customer sent
    return { say: [say, badQuestion(form)].filter(Boolean).join(' '), form, prev, outcome, text: said, left, why, same: !!form && form === prev }
  }
  // the stamp stays exactly as it was
  const refuse = (outcome: 'none' | 'unread', why: string, tmpl = '') => done(outcome, prev, SAY[outcome], why, tmpl)

  // CHECK A: every word station 1 wrote is the customer's - in their messages or already on the stamp
  const sources = [...history.filter((m) => m.role === 'user').map((m) => m.text), last.text, ...prevText, ...prevFields]
  const a = fromCustomer([...(ex.text ?? []), ...(ex.fields ?? [])], sources) // station 1's own lines, before code cut them
  if (!a.ok) return refuse('unread', `extract: not the customer's words: ${a.words.join(' ')}`)
  // THE GUARD ON COPYING: a line station 1 composed of the message's words instead of copying them in a row is kept as
  // it is - no real stamp is refused - and logged (check.ts composed)
  const glued = composed(text ?? [], last.text, sources)

  // a first message with nothing to write on the stamp and no field to fill in: a question or a greeting gets its
  // answer. anything else (a look alone, or a message station 1 found nothing in) gets the unread sentence - there is no
  // stamp to lay a look on yet. a first message of hand-fill fields only is a stamp (below)
  // a first message of a QR code alone is a stamp too
  if (!prev && !text && !ex.fields?.length && !qrNew) return ex.say ? done('chat', null, ex.say) : refuse('unread', 'extract: no lines for a new stamp')

  const changed = (!!text && !sameTokens(text, prevText)) || !sameTokens(fields, prevFields) || (!prev && qrNew)
  let form = prev
  let label = ''
  let left: string[] = []
  let why = ''
  if (changed) {
    const all = text ?? prevText
    const words = [...all, ...fields]
    // the look as it is (the frame among its keys); carried by code, never by the model: the confirmed numbers, the
    // product chosen in advance, that the family is the customer's own words, the drawing the customer attached (the
    // model only moves and sizes it: iconPos, iconSize)
    const base = { ...lookOf(prev), confirmed: prev?.confirmed ?? [], fields, on: prev ? prev.on : typeof start.on === 'string' ? start.on : '', named: prev?.named ?? false, art: prev?.art ?? '' }
    // the customer's lines as they are: station 1's lines in order, at the levels station 2 gave, or the first line the
    // main one and the rest details
    const asWritten = (levels: Level[] | null | undefined) => {
      const lv = levels && levels.length === all.length ? levels : all.map((_, i): Level => (i ? 3 : 1))
      return cleanForm({ ...base, tmpl: WRITTEN, written: all.map((t, i) => ({ text: t, level: lv[i] })) })
    }

    // the free lines a previous turn placed, or the customer added by hand, are carried by code: station 2 never places
    // them again. one the customer removed is not in station 1's lines anymore and goes with it
    const prevFree = prev && getTemplate(prev.tmpl) ? [...prev.tail.top, ...prev.tail.mid, ...prev.tail.extra] : []
    const carried = prevFree.filter((x) => all.some((l) => sameTokens([x], [l])))
    const seen = all.filter((l) => !carried.some((x) => sameTokens([x], [l])))

    let next: Form | null = null
    let levels: Level[] | null = null
    if (seen.length) {
      // STATION 2
      const p = readPlaced(parseObj(await st.place(placeRequest(seen, prev))))
      const tpl = p ? templatesFor(null).find((t) => t.id === p.tmpl) : undefined
      if (!p) why = 'place: the reply cannot be read'
      else if (p.tmpl === WRITTEN) levels = p.levels ?? null
      // the id is checked BEFORE cleanForm, which would turn an unknown one into the first template
      else if (!tpl) why = !p.tmpl || p.tmpl === 'none' ? 'place: none' : `place: not a template "${p.tmpl}"`
      else {
        const free = freeLines(tpl, p, carried, all)
        const f = free && cleanForm({ ...base, tmpl: tpl.id, slots: signSlots(tpl, all, p.slots), tail: { ...p.tail, ...free } })
        let b: ReturnType<typeof placed> | null = null
        let twice: string[] = []
        if (!f) why = `guard: a free line that is not a line of the customer's: ${p.tail.extra.filter((x) => !locate(x, all)).join(' | ')}`
        // the sign proves a template on the turn it is chosen. a stamp that stays in its template is not asked again:
        // the customer may have picked it in the editor, or its sign sat only in a placeholder line ('שם, עו"ד')
        else if (prev?.tmpl !== tpl.id && !hasSign(tpl, all, f)) why = `sign: none of the signs of "${tpl.id}"`
        // CHECK B: a word on the stamp the customer did not write
        else if ((b = placed(words, f)).invented.length) why = `place: invented ${b.invented.join(' ')}`
        // GUARD 2: no token of the customer's is printed more times than the customer wrote it
        else if ((twice = overPrinted(words, f)).length) why = `guard: printed twice ${twice.join(' ')}`
        else if (ex.exact && !sameLines(all, f)) why = 'place: exact lines asked, the template prints them otherwise'
        else {
          next = f
          label = tpl.label
        }
      }
    }
    // a placement code cannot use is not a refusal: the stamp is made from the customer's own lines, as written
    if (!next) {
      next = asWritten(levels)
      if (why) why += ' -> written'
    }

    // every route ends here (a template placement, "written", the fallback to written): the customer's own characters.
    // the sources by how new they are: the new message, the lines on the stamp now (maybe edited by hand), then the
    // earlier messages from the latest back
    next = asTyped(next, [last.text, ...prevText, ...history.filter((m) => m.role === 'user').map((m) => m.text).reverse()])
    form = printable(next)
    left = placed(words, form).unused
    // a new stamp whose every value was taken off as unprintable: there is nothing to show. (a stamp of placeholders
    // only, "עורך דין" with no name, is a stamp: the customer is asked for the name)
    if (!prev && JSON.stringify(form) !== JSON.stringify(next) && !sourceLines(form).length && !form.fields.length) {
      return done('none', null, [SAY.none, left.length ? leftOut(left) : ''].filter(Boolean).join(' '), why || 'nothing printable', form.tmpl, left)
    }
  }
  if (!form) return refuse('unread', 'extract: no lines') // not reached: with no prev a text or a field is always a change

  // LOOK, then CONFIRM: only a number the last message asked about, and only on the customer's yes
  let next = withLook(prev, form, ex.look)
  const askedAbout = prev ? [...badIds(prev), ...oddIds(prev)] : []
  const add = ex.confirm ? askedAbout.filter((d) => numbersIn(asked).includes(d) && !next.confirmed.includes(d)) : []
  if (add.length) next = { ...next, confirmed: [...next.confirmed, ...add].slice(-LIMITS.confirmed) }

  const looked = !!prev && (LOOK_KEYS.some((k) => next[k] !== prev[k]) || next.on !== prev.on)
  if (!changed && !looked && !add.length) {
    // nothing on the stamp changed: the model's answer, or - when it has none - the customer said nothing usable
    return ex.say ? done('chat', prev, ex.say, qrWhy) : refuse('unread', ['extract: nothing changed and nothing to say', qrWhy].filter(Boolean).join('; '))
  }
  // CHECK OF THE MESSAGE: what the message holds that station 1 dropped is on no line check B read (check.ts dropped)
  // the family this message named is a word about the order: its name and its products' titles are not left out
  const fam = ex.look.family && next.family === ex.look.family ? familyByKey(next.family) : null
  const order = fam ? [fam.label, ...fam.titles] : []
  left = [...new Set([...left, ...dropped(last.text, next, said, [...prevText, ...prevFields], order)])]

  const head = changed ? (prev ? SAY.change : label ? made(label) : said.length || next.fields.length ? SAY.written : SAY.made) : looked ? SAY.look : ''
  // the part of the request that cannot be done (an effect that does not exist, an icon not in the list), in the model's words
  const cannot = ex.say.replace(/\s+/g, ' ').trim().slice(0, 200)
  const say = [head, cannot, ...add.map(kept), left.length ? leftOut(left) : '', needed(next)].filter(Boolean).join(' ')
  const reason = [why, qrWhy, glued.length ? `extract: not copied in a row: ${glued.join(' | ')}` : '', left.length ? `left out: ${left.join(', ')}` : ''].filter(Boolean).join('; ')
  return done(changed ? 'ok' : 'look', next, say, reason, reason ? next.tmpl : '', left)
}
