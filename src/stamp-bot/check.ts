// CHECKS between the model and the customer's stamp. the models COPY the customer's words; code compares letters.
// these pure functions are the only code guard that what came back is the customer's own words, in the right template,
// and they tell which of the customer's words did not get onto the stamp. no model, no I/O
import { COMPANY_WORD, getTemplate, LEGAL_FORMS, PHONE_WORDS, phoneText, POSSESSIVE_WORDS, prefixText, slotValue, structure, type Form, type Template } from './form'
import { quotes } from './norm'

const PREFIX_LETTERS = 'ובלמהכש'

// ---- spelling that is not a difference ----

// whitespace, nikud and other marks, invisible characters and the many quote and geresh characters (norm.ts). nothing
// else: a letter added, a typo fixed or digit groups joined are differences
function plain(s: string) {
  return quotes(
    s
      .replace(/\p{Cc}/gu, ' ') // control characters separate words, like form.ts does
      .replace(/[\p{M}\p{Cf}]/gu, ''), // nikud, other marks, direction marks and zero-width characters
  )
    .replace(/\s+/g, ' ')
    .trim()
}

// a word without the punctuation around it (comma, colon, brackets, quotes, a final dot), as the customer wrote it
function written(raw: string) {
  let w = raw.replace(/^[,;:!?()[\]{}<>|"]+|[,;:!?()[\]{}<>|"]+$/g, '')
  if (/\.$/.test(w) && !/\..*\./.test(w)) w = w.slice(0, -1) // "אביב." -> "אביב", but "ח.פ." stays
  return w
}

// ---- tokens: the letters and digits of a word, for comparing what code prints with what the customer wrote ----

type Chunk = { raw: string; toks: string[] }

// letters are any script's letters (so an Arabic or Russian line is checked too, not skipped), digits only 0-9
function chunkTokens(raw: string) {
  const bare = raw.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}0-9]/gu, '')
  return bare.match(/\p{L}+|[0-9]+/gu) ?? []
}

function chunks(s: string): Chunk[] {
  return plain(s)
    .split(' ')
    .map((raw) => ({ raw, toks: chunkTokens(raw) }))
    .filter((c) => c.toks.length)
}

// per whitespace chunk: every char that is not a letter or a digit dropped (עו"ד -> עוד, 050-1234567 -> 0501234567),
// split at every letter/digit boundary (ח.פ.514174358 -> חפ + 514174358), Latin lower-cased
export function tokens(s: string): string[] {
  return chunks(s).flatMap((c) => c.toks)
}

const isDigits = (t: string) => /^[0-9]+$/.test(t)

function uniq(a: string[]) {
  return [...new Set(a)]
}

// `word` is `base` behind 1..max Hebrew prefix letters (ו ב ל מ ה כ ש), and `base` has 2+ letters
function behindPrefix(word: string, base: string, max = 2) {
  const n = word.length - base.length
  if (n < 1 || n > max || base.length < 2 || isDigits(base) || !word.endsWith(base)) return false
  return [...word.slice(0, n)].every((c) => PREFIX_LETTERS.includes(c))
}

// ---- the customer's words ----

// the words of `text` that are not a substring of any source, as written. cutting a prefix letter off is taking a
// substring (עו"ד from לעו"ד); adding a letter, fixing a typo or joining digit groups is not
function notIn(text: string, sources: string[]) {
  return plain(text)
    .split(' ')
    .map(written)
    .filter((w) => chunkTokens(w).length && !sources.some((s) => s.includes(w)))
}

export function sourceLines(form: Form | null): string[] {
  if (!form) return []
  return structure(form)
    .filter((b) => !b.ph)
    .map((b) => b.text)
}

export type Check = { ok: true } | { ok: false; words: string[] }

// CHECK A - every word of `text` is a substring of one of `sources`
export function fromCustomer(text: string[], sources: string[]): Check {
  const src = sources.map(plain)
  const words = uniq(text.flatMap((l) => notIn(l, src)))
  return words.length ? { ok: false, words } : { ok: true }
}

// ---- signs ----

// the phrase's tokens appear in a row in the line's tokens; the first may carry prefix letters when it has 3+ letters
// (a short sign like דר would otherwise match the name הדר)
function hasPhrase(line: string[], phrase: string[]) {
  if (!phrase.length) return false
  for (let i = 0; i + phrase.length <= line.length; i++) {
    const first = line[i] === phrase[0] || (phrase[0].length >= 3 && behindPrefix(line[i], phrase[0]))
    if (first && phrase.every((w, k) => k === 0 || line[i + k] === w)) return true
  }
  return false
}

// a slot is filled when it prints something, formatted the way structure() prints it
function filled(tpl: Template, form: Form, key: string) {
  const def = tpl.slots.find((s) => s.key === key)
  return !!def && tokens(slotValue(form, def)).length > 0
}

// tokens with every run that spells an official prefix another way in its standard tokens - the canonical tokens check
// B compares on (prefixRuns / form.ts PREFIX): "ח. פ." and "חברה פרטית" read as ח.פ. does
function canon(toks: string[]) {
  const runs = new Map(prefixRuns(toks).map(([i, n, std]) => [i, [n, std] as const]))
  const out: string[] = []
  for (let i = 0; i < toks.length; i++) {
    const r = runs.get(i)
    if (!r) out.push(toks[i])
    else {
      out.push(...r[1].split(' '))
      i += r[0] - 1
    }
  }
  return out
}

// one of the template's signs holds (true when the template has no signs). a sign is found as typed, or on the canonical
// tokens: a sign typed with spaces or dots ("ח. פ.", "ע. מ.", "ע. ר.") is the sign
export function hasSign(tpl: Template, text: string[], form: Form): boolean {
  const words = tpl.signs?.words ?? []
  const slots = tpl.signs?.slots ?? []
  if (!words.length && !slots.length) return true
  const lines = text.map(tokens)
  const canons = lines.map(canon)
  if (words.some((w) => lines.some((l) => hasPhrase(l, tokens(w))) || canons.some((l) => hasPhrase(l, canon(tokens(w)))))) return true
  return slots.some((k) => filled(tpl, form, k))
}

// A8: the sign slots of a template set to the sign phrase the customer wrote - the option the lines hold as a phrase
// (a prefix letter allowed on its first word), the longest when several do. a slot whose phrases are in no line keeps
// its value (cleanForm then gives the default: an old form prints what it printed)
export function signSlots(tpl: Template, text: string[], slots: Record<string, string>): Record<string, string> {
  const lines = text.map(tokens)
  const out = { ...slots }
  for (const s of tpl.slots) {
    if (!s.sign || !s.options) continue
    const hits = s.options.filter((o) => lines.some((l) => hasPhrase(l, tokens(o))))
    const best = hits.sort((a, b) => tokens(b).length - tokens(a).length)[0]
    if (best) out[s.key] = best
  }
  return out
}

// ---- CHECK B ----

// a word as an excuse compares it: as written, without a final dot, Latin lower-cased (מ.ר. = מ.ר, Tel. = tel)
function key(w: string) {
  return written(plain(w)).replace(/\.+$/, '').toLowerCase()
}

// the words that only label a part (a phone, an email, a website, an address, a number, a license, a name, a position).
// the customer writes them and the stamp prints the part without them (a phone label that prints is on the stamp
// anyway). never a word that can be content of its own: פקס (a fax prints with its label - form.ts FAX_WORDS), מס
// without its geresh (tax), דואר, אינטרנט, פלאפון (names of businesses)
const DROP = new Set(
  [
    ...PHONE_WORDS,
    'מייל', 'אימייל', 'אמייל', 'אי-מייל', 'דוא"ל', 'אתר',
    'כתובת', 'רחוב', "רח'",
    'מספר', "מס'", 'רישיון', 'רשיון', 'מ.ר', 'מ.ר.מ',
    'שם', 'תפקיד', 'חותם',
    'email', 'e-mail', 'mail', 'web', 'website', 'site',
    'address', 'no', 'number', 'lic', 'license', 'licence', 'name',
  ].map(key),
)

// the words the stamp prints in its own way. the template's sign words only when it prints its sign itself
// (עו"ד for עורכת דין); a company's בע"מ or a status word is content and must be printed
function excusesOf(tpl: Template | null) {
  const ex = new Set(DROP)
  if (tpl?.signs?.own) for (const w of tpl.signs.words ?? []) for (const p of plain(w).split(' ')) ex.add(key(p))
  return ex
}

function excused(raw: string, ex: Set<string>) {
  const k = key(raw)
  if (!k) return false
  if (ex.has(k)) return true
  for (const e of ex) if (behindPrefix(k, e)) return true
  return false
}

// the tokens of runs of 1-3 letter words that spell an official prefix another way: [start, length, standard tokens]
function prefixRuns(toks: string[]) {
  const out: [number, number, string][] = []
  for (let i = 0; i < toks.length; i++) {
    for (let n = Math.min(3, toks.length - i); n >= 1; n--) {
      const run = toks.slice(i, i + n)
      if (run.some(isDigits)) continue
      const std = prefixText(run.join(' '))
      if (std && std !== run.join(' ')) {
        out.push([i, n, tokens(std).join(' ')])
        break
      }
    }
  }
  return out
}

// an option word is backed by the text: the same token, the customer's spelling of that official prefix
// (עוסק מורשה backs ע.מ.), or one prefix letter either way (נוטריון backs ונוטריון)
function backed(word: string, text: string[]) {
  const w = tokens(word).join(' ')
  if (!w) return true
  return text.some((l) => {
    const toks = tokens(l)
    if (toks.some((t) => t === w || behindPrefix(t, w, 1) || behindPrefix(w, t, 1))) return true
    return prefixRuns(toks).some(([, , std]) => std === w)
  })
}

const sameDigitsAndLetters = (a: string, b: string) => tokens(a).join('') === tokens(b).join('')

// the stored values that print in full: their words are on the stamp even when code formats them (5141 743 58 prints
// as 514174358, 050 123 4567 as 050-1234567). a value that prints partly (a number slot with letters in it) or not at
// all (a part the template does not take) does not count
function printedValues(form: Form, tpl: Template | null, lines: string[]) {
  const out: string[] = []
  for (const s of tpl?.slots ?? []) {
    const v = form.slots[s.key] ?? ''
    const shown = slotValue(form, s)
    if (s.options || !v || !shown || !sameDigitsAndLetters(v, shown)) continue
    if (lines.some((l) => l.includes(shown))) out.push(v)
  }
  const t = form.tail
  const take = (p: 'address' | 'phones' | 'email' | 'web') => !!tpl?.tail.includes(p)
  if (take('address')) out.push(t.address)
  if (take('phones')) out.push(...t.phones.map((p) => p.number).filter((n) => sameDigitsAndLetters(n, phoneText(n))))
  if (take('email')) out.push(t.email)
  if (take('web')) out.push(t.web)
  return out.filter(Boolean)
}

// CHECK B, on a clean form. invented: the stored words that are not the customer's. unused: the customer's words that
// are not on the stamp (the words to tell the customer were left out)
export function placed(text: string[], form: Form): { invented: string[]; unused: string[] } {
  const tpl = getTemplate(form.tmpl)
  const src = text.map(plain)

  const invented: string[] = []
  for (const s of tpl?.slots ?? []) {
    const v = form.slots[s.key] ?? ''
    if (!v) continue
    if (s.options) {
      // the first option is the template's own default ("" or עו"ד): only what another option adds needs backing
      if (v === s.options[0]) continue
      const base = new Set(plain(s.options[0]).split(' '))
      for (const w of plain(v).split(' ')) if (!base.has(w) && !backed(w, text)) invented.push(written(w))
      continue
    }
    invented.push(...notIn(v, src))
  }
  const t = form.tail
  const free = [...t.top, ...t.mid, ...t.extra]
  for (const v of [t.address, ...t.phones.flatMap((p) => [p.label, p.number]), t.email, t.web, ...free, ...form.fields, ...form.written.map((w) => w.text)]) {
    invented.push(...notIn(v, src))
  }

  // unused: decided on the words AS WRITTEN - the quote mark inside ד"ר or בע"מ is part of the word, so הדר is not
  // ה + ד"ר. what code formats is matched through the stored copy it was printed from (5141 743 58 -> 514174358)
  const used = stampWords(form)
  const ex = excusesOf(tpl)
  const unused: string[] = []
  for (const line of text) {
    const ws = wordsOf(line).filter((w) => !excused(w, ex))
    const ok = ws.map(used.used)
    // the customer's spelling of a printed prefix in more than one word (חברה פרטית for ח.פ.)
    for (let i = 0; i < ws.length; i++) {
      for (let n = Math.min(3, ws.length - i); n >= 2; n--) {
        const run = ws.slice(i, i + n)
        if (run.some((w) => /\d/.test(w))) continue
        const std = prefixText(run.join(' '))
        if (std === run.join(' ') || !used.has(std)) continue
        for (let k = i; k < i + n; k++) ok[k] = true
        break
      }
    }
    ws.forEach((w, i) => ok[i] || unused.push(w))
  }
  return { invented: uniq(invented), unused: uniq(unused) }
}

type Words = { has: (w: string) => boolean; used: (w: string) => boolean }

// the words of some texts, and whether a customer's word is among them
function wordSet(texts: string[]): Words {
  const set = new Set(texts.flatMap(wordsOf))
  // the word is there, or is a word there behind 1-2 prefix letters (לפיצוחים, לד"ר), or a word there is it behind one
  // prefix letter (ונוטריון for נוטריון), or it is the customer's spelling of a printed prefix (ח'פ for ח.פ.)
  const printed = (w: string) => {
    if (set.has(w) || set.has(prefixText(w))) return true
    for (const p of set) if (behindPrefix(w, p) || behindPrefix(p, w, 1)) return true
    return false
  }
  // a word glued to a number (ח.פ.514174358) is there when both of its pieces are
  const used = (w: string) => {
    if (printed(w)) return true
    const ps = pieces(w)
    return ps.length > 1 && ps.every(printed)
  }
  return { has: (w) => set.has(w), used }
}

// the words the stamp prints: its lines, its fields, and the stored copies of the values code formats
function stampWords(form: Form): Words {
  const lines = sourceLines(form)
  return wordSet([...lines, ...form.fields, ...printedValues(form, getTemplate(form.tmpl), lines)])
}

// ---- the two guards on what the stamp prints (A2): what keeps free lines honest ----

// where a value sits in the customer's lines: [line, first token] of the first place where one line holds all its
// tokens in a row, or null when no line does. a free line must be found: it is, token for token, a whole line of
// station 1 or a contiguous part of one
export function locate(value: string, lines: string[]): [number, number] | null {
  const v = tokens(value)
  if (!v.length) return null
  for (let i = 0; i < lines.length; i++) {
    const l = tokens(lines[i])
    for (let k = 0; k + v.length <= l.length; k++) if (v.every((t, j) => l[k + j] === t)) return [i, k]
  }
  return null
}

// ---- the customer's own characters (A): what keeps the punctuation inside a value as the customer typed it ----

// the letters and digits of a text, as tokens() reads them, each with where it comes from: `at` = its character's index
// in the text, `end` = the index after that character. gap = what stands before it: 2 = a new word (whitespace or a
// control character before it, or the start), 1 = a mark inside the word (טל-אור, לוי,פרץ), 0 = nothing (nikud and
// invisible marks do not count)
type Letter = { c: string; at: number; end: number; gap: 0 | 1 | 2; digit: boolean }
function letters(s: string): Letter[] {
  const out: Letter[] = []
  let word = true
  let last = -1 // the index after the last letter, and after the nikud and invisible marks right behind it
  for (let i = 0; i < s.length; ) {
    const ch = String.fromCodePoint(s.codePointAt(i)!)
    const end = i + ch.length
    if (/[\s\p{Cc}]/u.test(ch)) word = true
    else {
      const bare = ch.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}0-9]/gu, '')
      for (const c of bare) {
        out.push({ c, at: i, end, gap: word ? 2 : i === last || i === out.at(-1)?.at ? 0 : 1, digit: isDigits(c) })
        word = false
        last = end
      }
      if (!bare && last === i && /[\p{M}\p{Cf}]/u.test(ch)) last = end
    }
    i = end
  }
  return out
}

// a token starts at letter j: a new word, or a letter/digit change (ח.פ.514 -> חפ + 514)
const starts = (x: Letter[], j: number) => j === 0 || x[j].gap === 2 || x[j].digit !== x[j - 1].digit
// what separates letter j from the one before it in the customer's text: 2 = a word break, 1 = a mark or a letter/digit
// change inside a word, 0 = nothing
const sep = (x: Letter[], j: number) => (x[j].gap === 2 ? 2 : x[j].gap === 1 || x[j].digit !== x[j - 1].digit ? 1 : 0)
// the tokens as letters() reads them, to compare with tokens()
const tokensOf = (x: Letter[]) => x.map((l, j) => (j && starts(x, j) ? ' ' : '') + l.c).join('')

// what may sit between the first and the last token of a value taken back from the customer's text: letters, digits,
// marks, punctuation (comma, dash, dot, apostrophe, quote marks, brackets), currency and math signs, spaces and tabs.
// never a line break (two details the customer typed on two lines are two, whatever the model joined), never an emoji
// or another symbol, never an invisible direction mark
const TYPED_INSIDE = /^[\p{L}\p{N}\p{M}\p{P}\p{Sc}\p{Sm}\p{Sk}\p{Zs}\t]*$/u

// A: a value as the customer typed it. when the value's letters and digits are, in a row, those of one of `sources` -
// from the start of a word of the customer's to the end of one - the value is the source's own characters from the
// first of them to the last: the comma, dash, dot, apostrophe, quote marks and spacing inside it come back, whatever
// the model re-joined or split. the rules:
//   - the value may break a word only where the customer's word has a mark (טל אור for טל-אור), never inside a plain
//     run of letters; and every word break of the customer's is a break of the value
//   - the sources are tried in the order given, and in a source the first place that holds the value is taken
//   - the first word may be the customer's word behind 1-2 tying letters (לד"ר for ד"ר): the cut the value made stays
//   - the marks at the very edges stay the value's own (its quote marks around a slogan, the geresh of ושות'): the
//     source's comma after the last word never comes in
//   - a pair of marks is never left half open: a quote mark or a bracket opened inside the value takes the customer's
//     closing mark just outside it (and the other way round) when the value has no edge mark of its own on that side;
//     when that does not close it, the place is not taken
//   - a place whose characters cross a line break, or hold a character TYPED_INSIDE does not allow, is not taken
// a value no source holds in a row stays as written (the checks already passed on it)
export function typed(value: string, sources: string[]): string {
  const val = valueLetters(value)
  if (!val) return value
  const { v } = val
  const n = v.length
  const lead = value.slice(0, v[0].at)
  const trail = value.slice(v[n - 1].end)
  for (const s of sources) {
    const x = sourceLetters(s)
    if (!x) continue
    for (const { q } of places(val, x)) {
      const a = x[q].at
      const z = x[q + n - 1].end
      // the span as is, then with one of the customer's marks just outside it on a side the value has no edge mark on
      const mark = (i: number) => /\p{P}/u.test(s[i] ?? '')
      const spans: [number, number][] = [[a, z]]
      if (!trail && mark(z)) spans.push([a, z + 1])
      if (!lead && mark(a - 1)) spans.push([a - 1, z])
      if (!trail && !lead && mark(z) && mark(a - 1)) spans.push([a - 1, z + 1])
      for (const [b, e] of spans) {
        const inside = s.slice(b, e)
        const out = lead + inside + trail
        if (TYPED_INSIDE.test(inside) && paired(out)) return out
      }
    }
  }
  return value
}

// a value's letters, and how many letters its first token has (a cut needs 2+ letters behind it, as behindPrefix does).
// null = a safety net, here and for each source (sourceLetters): a text the two readings split differently is not used
type ValueLetters = { v: Letter[]; first: number }
function valueLetters(value: string): ValueLetters | null {
  const v = letters(value)
  if (!v.length || tokensOf(v) !== tokens(value).join(' ')) return null
  let first = 1
  while (first < v.length && !starts(v, first)) first++
  return { v, first }
}

function sourceLetters(s: string): Letter[] | null {
  const x = letters(s)
  return tokensOf(x) === tokens(s).join(' ') ? x : null
}

// every place where a value's letters are, in a row, those of a source - from the start of a word of the customer's to
// the end of one, by typed()'s rules: q = the source letter the value starts at, cut = the tying letters (0-2) its first
// word lost there
function* places({ v, first }: ValueLetters, x: Letter[]): Generator<{ q: number; cut: number }> {
  const n = v.length
  for (let p = 0; p < x.length; p++) {
    if (x[p].gap !== 2) continue
    for (let cut = 0; cut <= 2 && p + cut + n <= x.length; cut++) {
      const q = p + cut
      if (cut && (!PREFIX_LETTERS.includes(x[q - 1].c) || sep(x, q) === 2 || x[q].digit || first < 2)) break
      const same = v.every((l, j) => l.c === x[q + j].c && (j === 0 || (starts(v, j) ? sep(x, q + j) >= 1 : sep(x, q + j) <= 1)))
      if (!same || (q + n < x.length && sep(x, q + n) === 0)) continue // not these letters, or the value ends inside a word
      yield { q, cut }
    }
  }
}

// ---- who the stamp is for (C): what code, not the model, decides is chat in station 1's lines ----

const POSSESSIVE = new Set(POSSESSIVE_WORDS.map(key))
const LEGAL = new Set(LEGAL_FORMS.flatMap(tokens))
// what separates two details in a customer's text: a comma, a semicolon, a colon, a bar, a slash, a line break, a dash
// standing alone
const SEPARATOR = /[,;:|/\n]|\s[-–—]\s/

// a customer's message with every possessive pronoun outside quotation marks taken out (its punctuation stays), and
// where the word right before each one now sits in it. a possessive inside quotation marks is part of a name ("הפינה
// שלי"), and a word inside them is never what a possessive owns
type Owned = { text: string; owned: [number, number][] }
function withoutPossessives(message: string): Owned {
  const s = quotes(message)
  let text = ''
  const owned: [number, number][] = []
  let last: [number, number] | null = null // the last word outside quotation marks, when nothing came after it yet
  let quoted = false
  for (const [raw] of s.matchAll(/\s+|\S+/g)) {
    if (/^\s/.test(raw)) {
      text += raw
      continue
    }
    const opens = /^[(\[]*"/.test(raw)
    const closes = /"[)\].,;:!?]*$/.test(raw) && (!opens || raw.replace(/^[(\[]*"/, '').length > 0)
    const inside = quoted || opens
    if (!inside && POSSESSIVE.has(key(raw))) {
      if (last) owned.push(last)
      const w = written(raw)
      const at = raw.indexOf(w)
      text = text.replace(/\s+$/, '') + raw.slice(0, at) + raw.slice(at + w.length)
      last = null
    } else {
      const start = text.length
      text += raw
      last = inside ? null : [start, text.length]
    }
    if (opens) quoted = true
    if (closes) quoted = false
  }
  return { text, owned }
}

// a line split at its spaces: each word with the indexes of its characters
function wordsAt(line: string): { w: string; a: number; z: number }[] {
  return [...line.matchAll(/\S+/g)].map((m) => ({ w: m[0], a: m.index!, z: m.index! + m[0].length }))
}

// the line without the words whose every letter `gone` holds (j = the line's letter index)
function without(line: string, v: Letter[], gone: (j: number) => boolean): string {
  return wordsAt(line)
    .filter((w) => {
      const js = v.flatMap((l, j) => (l.at >= w.a && l.at < w.z ? [j] : []))
      return !js.length || !js.every(gone)
    })
    .map((w) => w.w)
    .join(' ')
}

// C: station 1's lines without the words that only say whose or what the stamp is for. the model reads these one way in
// one run and another way in the next; code reads them the same way every time, by two rules:
//   1 whose it is: a word of a line that, in the customer's message, stands right before a possessive pronoun
//     (form.ts POSSESSIVE_WORDS) the line does not carry is not printed - "למספרה שלי "X"" is a stamp for X. when the
//     line's first word lost its tying letter there ("ל") and nothing separates it from the possessive, the whole run
//     up to the possessive goes with it: that run is what the stamp is "for" ("לבית הקפה שלי")
//   2 a company: a line that opens with the company word (form.ts COMPANY_WORD) that the customer wrote fused with the
//     tying letter ל, and whose own words carry a legal form (form.ts LEGAL_FORMS), loses that word: the name already
//     says it is a company. a name the customer typed opening with the word, with no ל, keeps it
// a line is never touched when it is, as it stands, anywhere else: on the stamp before (`stamp`), or in a message with
// none of its words owned by a possessive (the same word may be chat once and part of the name once). a line left
// with no word is gone
export function forWhom(lines: string[], messages: string[], stamp: string[]): string[] {
  const said = messages.map(withoutPossessives)
  return lines.map((l) => company(owner(l, said, stamp), said, stamp)).filter((l) => tokens(l).length)
}

// the places of a line in the sources: in each message (its possessives out), with the words they own
function placesIn(val: ValueLetters, said: Owned[]) {
  const n = val.v.length
  return said.flatMap((s) => {
    const x = sourceLetters(s.text)
    if (!x) return []
    return [...places(val, x)].map(({ q, cut }) => {
      const pos = (j: number) => x[q + j].at
      const owned = s.owned.filter(([a, z]) => Array.from({ length: n }, (_, j) => pos(j)).some((p) => p >= a && p < z))
      return { q, cut, x, s, pos, owned }
    })
  })
}

function onStamp(val: ValueLetters, stamp: string[]) {
  return stamp.some((s) => {
    const x = sourceLetters(s)
    return !!x && !places(val, x).next().done
  })
}

function owner(line: string, said: Owned[], stamp: string[]): string {
  const val = valueLetters(line)
  if (!val || onStamp(val, stamp)) return line
  // a line that carries the possessive itself copied the word with it: both are the customer's content
  if (wordsAt(line).some((w) => POSSESSIVE.has(key(w.w)))) return line
  const hits = placesIn(val, said)
  if (!hits.length || hits.some((h) => !h.owned.length)) return line
  const h = hits[0]
  const start = h.x[h.q].at
  const gone = (j: number) =>
    h.owned.some(([a, z]) => {
      const p = h.pos(j)
      if (p >= a && p < z) return true
      // the run from the line's start, when its first word lost the tying letter and nothing separates it from the word
      return h.cut > 0 && p >= start && p < a && !SEPARATOR.test(h.s.text.slice(start, a))
    })
  return without(line, val.v, gone)
}

function company(line: string, said: Owned[], stamp: string[]): string {
  const ws = wordsAt(line)
  if (ws.length < 2 || key(ws[0].w) !== key(COMPANY_WORD) || !tokens(line).some((t) => LEGAL.has(t))) return line
  const val = valueLetters(line)
  if (!val || onStamp(val, stamp)) return line
  const hits = placesIn(val, said)
  // typed as the start of the name somewhere: the customer's own name
  if (!hits.length || hits.some((h) => h.cut === 0)) return line
  if (!hits.some((h) => h.x[h.q - 1].c === 'ל')) return line
  return ws
    .slice(1)
    .map((w) => w.w)
    .join(' ')
}

// the guard on copying (C): the lines of station 1 that are made only of words of the new message, but are not, in a
// row, in the message or in any other source - the model composed the line instead of copying it. a line that takes a
// word from the stamp before and one from the message is an edit, and is not one. the turn keeps the line (no real stamp
// is refused) and logs it, so every composed line is seen
export function composed(lines: string[], message: string, sources: string[]): string[] {
  const msg = tokens(message)
  const xs = sources.map(sourceLetters).filter((x): x is Letter[] => !!x)
  return lines.filter((l) => {
    const val = valueLetters(l)
    // in a row by its letters (a first word cut off its tying letter), or by its tokens (ל-3D gives 3D)
    if (!val || xs.some((x) => !places(val, x).next().done) || locate(l, sources)) return false
    return tokens(l).every((t) => msg.some((u) => u === t || behindPrefix(u, t)))
  })
}

// every quote mark and bracket of a text has its pair. a quote mark between two letters is the gershayim of an
// abbreviation (בע"מ, עו"ד) and has none
function paired(s: string) {
  const q = quotes(s).replace(/(?<=\p{L})"(?=\p{L})/gu, '')
  const n = (c: string) => q.split(c).length - 1
  return n('"') % 2 === 0 && n('(') === n(')') && n('[') === n(']')
}

// the values the stamp prints as stored, in the parts the template takes - never the template's own fixed text, and
// never a closed choice (an option is the template's text: ע.מ., עו"ד ונוטריון, a sign phrase)
function storedValues(form: Form): string[] {
  if (!getTemplate(form.tmpl)) return form.written.map((w) => w.text).concat(form.fields)
  const tpl = getTemplate(form.tmpl)!
  const take = (p: string) => (tpl.tail as string[]).includes(p)
  const t = form.tail
  const out = tpl.slots.filter((s) => !s.options).map((s) => form.slots[s.key] ?? '')
  if (take('address')) out.push(t.address)
  if (take('phones')) for (const p of t.phones) out.push(p.label, p.number)
  if (take('email')) out.push(t.email)
  if (take('web')) out.push(t.web)
  if (take('extra')) out.push(...t.top, ...t.mid, ...t.extra)
  out.push(...form.fields)
  return out.filter(Boolean)
}

// the customer's tokens the stamp prints more times than `text` holds them (a number placed in a slot AND in a free
// line, a phone placed twice). a token of the text counts for a printed one when it is that token behind 1-2 prefix
// letters (לפיצוחים holds פיצוחים)
export function overPrinted(text: string[], form: Form): string[] {
  const have = text.flatMap(tokens)
  const count = new Map<string, number>()
  for (const v of storedValues(form)) for (const t of tokens(v)) count.set(t, (count.get(t) ?? 0) + 1)
  const out: string[] = []
  for (const [t, n] of count) if (n > have.filter((u) => u === t || behindPrefix(u, t)).length) out.push(t)
  return out
}

// ---- the customer's message against the stamp (A3) ----

const NUMBER_DIGITS = 4 // a run of fewer digits is a list number, a house number, a size, a quantity: not looked at

const isNumberWord = (w: string) => {
  const t = chunkTokens(w)
  return t.length > 0 && t.every(isDigits)
}
const isLink = (w: string) => /@/.test(w) || /^(https?:\/\/|www\.)/i.test(w) || /[a-z0-9]\.(co|com|org|net|il|info|biz)(\.[a-z]{2})?(\/|$)/i.test(w)
const digitsOf = (s: string) => s.replace(/\D/g, '')

// the content of the customer's MESSAGE that is on no line of the stamp. station 1 reads the message and check B reads
// station 1's lines, so a word station 1 dropped is invisible to check B; this looks at the message itself. it looks
// only at what is content by its shape, so the chat around a stamp can never flood it:
//   - a number of NUMBER_DIGITS digits or more (its digit groups read as one: "052 765 43 21")
//   - an email or a website
//   - a word inside quotation marks ("פרחי הגליל")
// one is not reported when it is on the stamp, when it was on the stamp before this message (a detail the customer
// removed or changed), when it is in station 1's lines (check B named it already), when it only labels a part, or when
// it is in `order`: the names the turn read as words about the order, not about the stamp - the product family named in
// this message and its products' titles, from the catalog (turn.ts). a number of the message that is in none of them is
// still reported. the text of the stamp's QR code is on the stamp: a link (or a number) that became the code is not
// reported, a second one that is on no line still is
export function dropped(message: string, form: Form, said: string[], before: string[], order: string[] = []): string[] {
  before = [...before, ...order, ...(form.qr ? [form.qr] : [])]
  const words = plain(message).split(' ').filter(Boolean)
  const out: string[] = []

  // numbers: the digits of the stamp's lines, of the lines before, of station 1's lines
  const pools = [...sourceLines(form), ...form.fields, ...before, ...said].map(digitsOf).filter(Boolean)
  const inPool = (d: string) => pools.some((p) => p.includes(d))
  let i = 0
  while (i < words.length) {
    if (!isNumberWord(words[i])) {
      // a number glued to letters (ח.פ.514174358) is looked at alone
      for (const p of pieces(written(words[i]))) if (isNumberWord(p) && digitsOf(p).length >= NUMBER_DIGITS && !inPool(digitsOf(p))) out.push(p)
      i++
      continue
    }
    // a run of number words, cut greedily into the longest pieces some line holds; the pieces no line holds are missing
    let j = i
    while (j < words.length && isNumberWord(words[j])) j++
    let missing: string[] = []
    const flush = () => {
      if (digitsOf(missing.join('')).length >= NUMBER_DIGITS) out.push(missing.map(written).join(' '))
      missing = []
    }
    let k = i
    while (k < j) {
      let end = -1
      for (let e = j; e > k; e--) if (inPool(digitsOf(words.slice(k, e).join('')))) {
        end = e
        break
      }
      if (end < 0) {
        missing.push(words[k])
        k++
      } else {
        flush()
        k = end
      }
    }
    flush()
    i = j
  }

  // links and quoted words: by the same word match check B uses
  const ex = excusesOf(getTemplate(form.tmpl))
  const known = [stampWords(form), wordSet(before), wordSet(said)]
  const there = (w: string) => known.some((k) => k.used(w))
  // a link by its Latin letters and digits, so a label glued to it (מייל:info@...) does not matter
  const linkKey = (w: string) => tokens(w).filter((t) => !/\p{Script=Hebrew}/u.test(t)).join('')
  const links = [...sourceLines(form), ...before, ...said].map((l) => tokens(l).join(''))
  let quoted = false
  for (const raw of words) {
    const opens = /^[(\[]*"/.test(raw)
    const closes = /"[)\].,;:!?]*$/.test(raw) && (!opens || raw.replace(/^[(\[]*"/, '').length > 0)
    const w = written(raw)
    if (isLink(w)) {
      const k = linkKey(w)
      if (k && !links.some((l) => l.includes(k))) out.push(w)
    } else if ((quoted || opens) && chunkTokens(w).length && !isNumberWord(w) && !excused(w, ex) && !there(w)) out.push(w)
    if (opens) quoted = true
    if (closes) quoted = false
  }
  return uniq(out)
}

// the words of a text as written: the same normalization as the customer's-word check, edge punctuation trimmed
function wordsOf(s: string) {
  return plain(s)
    .split(' ')
    .map(written)
    .filter((w) => chunkTokens(w).length)
}

// a word cut where digits meet other characters (ח.פ.514174358 -> ח.פ. + 514174358; a dash inside a number stays)
function pieces(w: string) {
  return (w.match(/[0-9][0-9-]*[0-9]|[0-9]|[^0-9]+/g) ?? []).map(written).filter((p) => chunkTokens(p).length)
}

// ---- exact lines ----

// a line's tokens to compare: without the excused words, an official prefix in its standard spelling, digit groups joined
function lineKey(line: string, ex: Set<string>) {
  const toks = chunks(line)
    .filter((c) => !excused(c.raw, ex))
    .flatMap((c) => c.toks)
  const runs = new Map(prefixRuns(toks).map(([i, n, std]) => [i, [n, std] as const]))
  const out: string[] = []
  for (let i = 0; i < toks.length; i++) {
    const r = runs.get(i)
    const t = r ? r[1] : toks[i]
    if (r) i += r[0] - 1
    if (isDigits(t) && out.length && isDigits(out[out.length - 1])) out[out.length - 1] += t
    else out.push(t)
  }
  return out.join(' ')
}

// the printed lines are the customer's lines, one for one and in order
export function sameLines(text: string[], form: Form): boolean {
  const blocks = structure(form)
  if (blocks.length !== text.length || blocks.some((b) => b.ph)) return false // a placeholder is never the customer's line
  const ex = excusesOf(getTemplate(form.tmpl))
  return text.every((l, i) => lineKey(l, ex) === lineKey(blocks[i].text, ex))
}
