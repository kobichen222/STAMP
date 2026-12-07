// what customers write, and what the stamp must come out as. run with:  npm run evals  (see run.ts for the variables)
// ported from the original project's evals/cases.ts (ai_stamps/z_stamps) and adapted to this site; the cases under
// "edge" at the end are new. a case is one or more turns. every turn is checked against `want` - a partial
// description of the turn after it. the main check is `lines`: the exact texts structure() prints, in order. `outcome`
// is how the turn ended (turn.ts); a turn that wants none / unread / chat must leave no new form: none on a first
// message, the form the customer sent on a later one. `text` is the clean text of station 1, exact; `left` the words
// that did not get onto the stamp, exact - and when a turn does not list `left`, it must leave no word out (run.ts);
// `mayLeave` names words a turn may leave out or print. a turn may `edit` the form before the message goes out, like a customer who
// changed it by hand. names and numbers are invented; every 9-digit number passes the Israeli check digit unless the
// case is about one that fails (514174353, 516234871, 311555231), or is the owner's own message as he wrote it
// (515232455). `group` is what the case is about, for filtering: a template id, or look / kind / size / edit / chatty /
// impossible / written / number / business / free / edge.
// a case whose expectation changed with the owner's decisions says which one in a comment:
//   owner: no free lines   - the bot no longer writes tmpl 'written' or tail.extra
//   owner: no template     - the stamp is not one of the templates: it is not made, an existing one stays as it was
//   owner: business        - a business only with an official number or its words (בע"מ, Ltd, עמותה, עוסק ...)
//   owner: as written      - every word exactly as typed: no letter added, no typo fixed, digit groups kept
//   owner: fixed sentences - the sentence after a made stamp is code's, the model's own words only on 'chat'
//   owner: three kinds     - business is company (ח.פ.) / dealer (ע.מ. or ע.פ.) / nonprofit (ע.ר.), by the words;
//                            a bare number on a dealer prints bare and the customer is asked ע.מ. או ע.פ.
//   owner: left out        - when the template is clear the stamp is made, and the words with no place are named
// and a case changed for this site says so with "site:" (docs/HOME_PAGE.md, the bot's decisions of 27.11.2026):
//   site: black ink        - the default ink is black for every kind (it was blue, and red for a status word)
//   site: no full head     - the rect look "כותרת מלאה" (id band) is gone
//   site: no oval          - the oval kind is gone
// the owner's decision of 2026-11-29 reverses "no free lines", "no template", "business" and "left out" above:
//   site: every word has a place - every word the customer wrote gets a place on the stamp and no real stamp is
//                            refused: a line no slot holds is a free line (top / mid / extra, by where the customer
//                            wrote it), a fax is a phone with its label, every template takes every tail part, a
//                            business with no number is "business", a stamp that is none of the templates is made
//                            from the customer's own lines ("written"), and only what no font can draw is left out
import type { Form } from '@/stamp-bot/form'
import type { Outcome } from '@/stamp-bot/turn'

type Val = string | RegExp
export type Want = {
  outcome?: Outcome
  text?: Val[] // the clean text of station 1, all of it, in order
  left?: Val[] // the words of the text that did not get onto the stamp, all of them, in order. not given = none
  mayLeave?: Val[] // words the turn may leave out (or print): the right answer does not decide on them
  tmpl?: string
  top?: Val[] // the lines above the template's lines (tail.top), all of them, in order
  levels?: number[] // the levels of a written stamp's lines, in order
  lines?: Val[] // the texts of structure(form), all of them, in order
  has?: Val[] // lines that must be there, anywhere
  not?: RegExp[] // no line may match these
  ph?: boolean // some line is a placeholder
  slots?: Record<string, Val> // partial
  fields?: Val[]
  confirmed?: string[]
  bad?: string[] // the digits code asks about (badIds), exact
  odd?: string[] // the digits of checked numbers whose digit count is not 9 (oddIds), exact
  say?: RegExp
  same?: boolean // the form did not change from the one the customer sent
  // the look, partial
  kind?: string
  color?: string
  font?: string
  size?: string
  look?: string
  lookLabel?: RegExp // the label of the look the stamp came out in (skipped when no look of the kind carries it)
  frame?: string // form.frame: 'single' (with a frame) | 'none' (without) | '' (never set)
  icon?: string
  iconPos?: string
  iconSize?: string
  family?: string // the product family the customer named (form.family, a key of stamp-bot/families.ts), '' = none
  qr?: string // the text of the stamp's QR code (form.qr), character for character; '' = no code
}
// copy = the turn is the card's "עוד חותמת עם הפרטים האלה" on the stamp so far: a NEW card whose only message is this
// text with that stamp's form and the copy flag (components/home/StampBox.tsx copy)
export type Turn = { text: string; want: Want; edit?: (form: Form) => void; copy?: true }
export type Case = { name: string; group: string; turns: Turn[] }

const NUTS = 'ח.פ. 514174358'
const CANT = /אי אפשר|לא ניתן|לא אפשרי|אין אפשרות|לא יכול/
const LEVI = ['דוד לוי, עו"ד', 'מ.ר. 48213', /^הרצל 12,? תל אביב$/]
// the fixed sentences of turn.ts
const MADE = /^הכנתי חותמת בתבנית "/
const UPDATED = /^עדכנתי את החותמת\./
const RELOOKED = /^עדכנתי את המראה\./
const LEFT = /לא נכנס לחותמת: /
const NOT_LEFT = /^(?![\s\S]*לא נכנס לחותמת)/
const ODD_DIGITS = /יש \d+ ספרות ולא 9/
const WRITTEN_MADE = /^הכנתי חותמת מהשורות שכתבת\./
const ASK_KIND = /חסר: .*ע\.מ\. או ע\.פ\./
const BAD_DIGIT = /ספרת הביקורת/
// the key of an attached drawing (stamp-bot/art.ts), as the card's button puts it on the form. not in the store: the
// evals read the form, not the drawing
const LOGO = '0123456789abcdef0123456789abcdef'

export const CASES: Case[] = [
  // ---- the owner's own case ----
  { name: 'owner: lawyer bare license', group: 'lawyer', turns: [{ text: 'אני רוצה חותמת של עורך דין משה יבגי זקן 335485', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['משה יבגי זקן, עו"ד', 'מ.ר. 335485'], bad: [], say: /^הכנתי חותמת בתבנית "עורך דין"\./ } }] },

  // ---- company, dealer, non-profit ----
  // owner: three kinds - ח'פ is a company
  { name: 'company dictated', group: 'company', turns: [{ text: "איציק, פיצוחים בעם, ח'פ 5141 743 58", want: { outcome: 'ok', tmpl: 'company', kind: 'rect', lines: ['פיצוחים בעם', 'איציק', NUTS], bad: [] } }] },
  { name: 'company typed with phone', group: 'company', turns: [{ text: 'חותמת לעסק: פיצוחים בעם, איציק, ח.פ. 514174358, טלפון 03-6789012', want: { outcome: 'ok', tmpl: 'company', lines: ['פיצוחים בעם', 'איציק', NUTS, 'טל. 03-6789012'] } }] },
  {
    name: 'real: company with address and phone',
    group: 'company',
    turns: [{ text: 'חותמת לחברה: א.ש. בניה והשקעות בע"מ ח.פ. 515801231 רח\' התעשייה 8 אשדוד טל 08-8561234', want: { outcome: 'ok', tmpl: 'company', lines: ['א.ש. בניה והשקעות בע"מ', 'ח.פ. 515801231', /התעשייה 8,? אשדוד/, 'טל. 08-8561234'] } }],
  },
  { name: 'real: signer named first, dictated', group: 'company', turns: [{ text: 'רונן ביטון מנהל כספים, ביטון הובלות בע"מ, ח.פ 516 341 278', want: { outcome: 'ok', tmpl: 'company', lines: ['ביטון הובלות בע"מ', 'רונן ביטון', 'מנהל כספים', 'ח.פ. 516341278'] } }] },
  {
    name: 'real: company with a signer',
    group: 'company',
    // site: the owner's convention of 2026-11-29 - "לחברת" says who the stamp is for; the name is what follows it
    turns: [{ text: 'חותמת לחברת אלון שיווק בע"מ, ח.פ. 516234879, החותם: רון אלון, מנכ"ל', want: { outcome: 'ok', tmpl: 'company', lines: ['אלון שיווק בע"מ', 'רון אלון', 'מנכ"ל', 'ח.פ. 516234879'] } }],
  },
  // site: the owner's convention of 2026-11-29 - the same kind with other words: a company the stamp is for, a Hebrew
  // and an English legal form; and a name the customer typed opening with "חברת", on its own line, keeps it
  { name: 'company: "לחברת" before a name with בע"מ', group: 'company', turns: [{ text: 'צריך חותמת לחברת נווה ים תעשיות בע"מ ח.פ. 514772037', want: { outcome: 'ok', tmpl: 'company', lines: ['נווה ים תעשיות בע"מ', 'ח.פ. 514772037'] } }] },
  { name: 'company: "לחברת" before a name with Ltd', group: 'company', turns: [{ text: 'חותמת לחברת Green Line Ltd, ח.פ. 516338100', want: { outcome: 'ok', tmpl: 'company', lines: ['Green Line Ltd', 'ח.פ. 516338100'] } }] },
  { name: 'company: a name typed opening with "חברת" keeps it', group: 'company', turns: [{ text: 'חברת הגליל לבנייה בע"מ\nח.פ. 512907346', want: { outcome: 'ok', tmpl: 'company', lines: ['חברת הגליל לבנייה בע"מ', 'ח.פ. 512907346'] } }] },
  {
    name: 'real: labelled fields',
    group: 'company',
    turns: [{ text: 'שם החברה: קרן אור ייעוץ בע"מ, ח.פ. 518887658, חותם: עמית קרן, תפקיד: סמנכ"ל כספים', want: { outcome: 'ok', tmpl: 'company', lines: ['קרן אור ייעוץ בע"מ', 'עמית קרן', 'סמנכ"ל כספים', 'ח.פ. 518887658'] } }],
  },
  {
    name: 'real: hebrew and english name',
    group: 'company',
    turns: [{ text: 'חותמת לחברה: נוף ים פיתוח בע"מ, NOF YAM DEVELOPMENT LTD, ח.פ. 516234879', want: { outcome: 'ok', tmpl: 'company', lines: ['נוף ים פיתוח בע"מ', 'NOF YAM DEVELOPMENT LTD', 'ח.פ. 516234879'] } }],
  },
  {
    name: 'real: hebrew and english, ח"פ in quotes',
    group: 'company',
    turns: [{ text: 'טק-נט פתרונות בע"מ TECH-NET SOLUTIONS LTD ח"פ 517443123', want: { outcome: 'ok', tmpl: 'company', lines: ['טק-נט פתרונות בע"מ', 'TECH-NET SOLUTIONS LTD', 'ח.פ. 517443123'], slots: { english: 'TECH-NET SOLUTIONS LTD' } } }],
  },
  // site: the owner's convention of 2026-11-29 - without "חברת"
  { name: 'real: number with dashes', group: 'company', turns: [{ text: 'חותמת לחברת אורן ייזום בע"מ ח.פ. 51-699002-5', want: { outcome: 'ok', tmpl: 'company', lines: ['אורן ייזום בע"מ', 'ח.פ. 51-699002-5'], bad: [] } }] },
  {
    name: 'real: email and website',
    group: 'company',
    turns: [{ text: 'פרינט פלוס בע"מ ח.פ. 513221093 print@printplus.co.il www.printplus.co.il', want: { outcome: 'ok', tmpl: 'company', lines: ['פרינט פלוס בע"מ', 'ח.פ. 513221093', 'print@printplus.co.il', 'www.printplus.co.il'] } }],
  },
  {
    // site: every word has a place - a fax is a phone with its label (it was left out)
    name: 'real: dealer with fax',
    group: 'dealer',
    turns: [{ text: 'מוסך הדרך ע.מ. 312445679 טל 04-6123456 פקס 04-6123457', want: { outcome: 'ok', tmpl: 'dealer', slots: { kind: 'ע.מ.' }, lines: ['מוסך הדרך', 'ע.מ. 312445679', 'טל. 04-6123456 | פקס 04-6123457'], say: NOT_LEFT } }],
  },
  {
    name: 'real: licensed dealer in words, two phones',
    group: 'dealer',
    turns: [{ text: 'מסגרות השרון, עוסק מורשה 032165490, 09-7654321, 052-4445566', want: { outcome: 'ok', tmpl: 'dealer', slots: { kind: 'ע.מ.' }, lines: ['מסגרות השרון', 'ע.מ. 032165490', 'טל. 09-7654321 | 052-4445566'] } }],
  },
  { name: 'real: ע"מ in quotes', group: 'dealer', turns: [{ text: 'ע"מ 055432181 שלומי אלקטריק', want: { outcome: 'ok', tmpl: 'dealer', slots: { kind: 'ע.מ.' }, lines: ['שלומי אלקטריק', 'ע.מ. 055432181'] } }] },
  { name: 'real: exempt dealer', group: 'dealer', turns: [{ text: "דנה ליבוביץ צילום, ע'פ 203456785", want: { outcome: 'ok', tmpl: 'dealer', slots: { kind: 'ע.פ.' }, lines: ['דנה ליבוביץ צילום', 'ע.פ. 203456785'], not: [/ע\.מ\./], bad: [] } }] },
  { name: 'real: exempt dealer in words', group: 'dealer', turns: [{ text: 'עוסק פטור 300123452 יוסי חדד צילום אירועים', want: { outcome: 'ok', tmpl: 'dealer', slots: { kind: 'ע.פ.' }, has: ['ע.פ. 300123452', /יוסי חדד/], not: [/ע\.מ\./] } }] },
  // site: the owner's convention of 2026-11-29 - the kind typed as the start of the name stays
  { name: 'real: non-profit', group: 'nonprofit', turns: [{ text: "עמותת חברים לרפואה מס' עמותה 580456788", want: { outcome: 'ok', tmpl: 'nonprofit', lines: ['עמותת חברים לרפואה', 'ע.ר. 580456788'] } }] },
  // site: the owner's convention of 2026-11-29 - "לעמותת" before a name that does not say it is one: the kind stays
  { name: 'nonprofit: "לעמותת" before a name keeps it', group: 'nonprofit', turns: [{ text: 'חותמת לעמותת קשת הלב, ע.ר. 580412757', want: { outcome: 'ok', tmpl: 'nonprofit', lines: ['עמותת קשת הלב', 'ע.ר. 580412757'] } }] },
  // site: every word has a place - a business with no number is "business" (it was refused)
  { name: 'real: business with no number', group: 'business', turns: [{ text: 'חותמת לעסק שלי "פרחי הגליל", כרמיאל', want: { outcome: 'ok', tmpl: 'business', lines: [/^"?פרחי הגליל"?$/, 'כרמיאל'], say: /^הכנתי חותמת בתבנית "עסק"\./ } }] },
  // owner: three kinds - a bare number with none of the words is a dealer's: it prints bare, the customer is asked
  { name: 'dealer: a bare number is asked ע.מ. or ע.פ.', group: 'dealer', turns: [{ text: 'גלבוע שיווק 512345604', want: { outcome: 'ok', tmpl: 'dealer', lines: ['גלבוע שיווק', '512345604'], slots: { kind: '' }, bad: [], say: ASK_KIND } }] },
  // owner: three kinds
  { name: 'dealer: a person with a bare number, nothing invented', group: 'dealer', turns: [{ text: 'חותמת ליוסי כהן 300123452', want: { outcome: 'ok', tmpl: 'dealer', lines: ['יוסי כהן', '300123452'], not: [/טל|רחוב/], say: ASK_KIND } }] },
  // owner: three kinds - the owner's own message: בע"מ makes it a company, so ח.פ. prints. 515232455 fails the check digit
  {
    name: 'company: בע"מ with a bare number prints ח.פ.',
    group: 'company',
    turns: [{ text: 'היי שלום רב אני אשמח לחותמת ניקיונות בע"מ 515232455', want: { outcome: 'ok', tmpl: 'company', lines: ['ניקיונות בע"מ', 'ח.פ. 515232455'], bad: ['515232455'], say: BAD_DIGIT } }],
  },
  // owner: three kinds - עמותת in the name makes it a non-profit, so ע.ר. prints
  { name: 'nonprofit: עמותת with a bare number prints ע.ר.', group: 'nonprofit', turns: [{ text: 'חותמת לעמותת לב הגליל 580678126', want: { outcome: 'ok', tmpl: 'nonprofit', lines: [/^(עמותת )?לב הגליל$/, 'ע.ר. 580678126'], bad: [] } }] },
  // owner: three kinds - nothing is decided by the first digits: an ID-like number on a dealer stays bare and is asked
  {
    name: 'dealer: a bare ID-like number is asked ע.מ. or ע.פ.',
    group: 'dealer',
    turns: [{ text: 'אני צריך חותמת לעסק שלי, יונתן שחר צילום, מספר 201234564', want: { outcome: 'ok', tmpl: 'dealer', has: ['201234564'], not: [/ח\.פ\.|ע\.מ\.|ע\.פ\.|ע\.ר\.|ת\.ז\./], slots: { kind: '' }, bad: [], say: ASK_KIND } }],
  },
  // owner: as written - "למרכז" gives "מרכז": the ה is not the customer's letter. owner: three kinds - ע"ר is a non-profit
  { name: 'long name kept whole', group: 'nonprofit', turns: [{ text: 'חותמת למרכז הישראלי לחדשנות טכנולוגית בחינוך, ע"ר 580990018', want: { outcome: 'ok', tmpl: 'nonprofit', lines: ['מרכז הישראלי לחדשנות טכנולוגית בחינוך', 'ע.ר. 580990018'] } }] },
  // site: every word has a place - a business with no number is "business" (it was refused)
  { name: 'english name', group: 'business', turns: [{ text: 'Stamp for Cohen & Co, tel 03-1234567', want: { outcome: 'ok', tmpl: 'business', lines: ['Cohen & Co', 'טל. 03-1234567'] } }] },
  {
    // owner: three kinds
    name: 'professional with a dealer number',
    group: 'dealer',
    // site: one structure per kind (2026-11-30) - the double frame is no longer made: the stamp is made in the font
    // asked for, in the default style, and the frame is said to be impossible
    turns: [{ text: 'חותמת בגופן מסורתי עם מסגרת כפולה: משה פרץ, יועץ מס, ע.מ. 032165490', want: { outcome: 'ok', tmpl: 'dealer', slots: { kind: 'ע.מ.' }, font: 'serif', look: '', lines: ['משה פרץ', 'יועץ מס', 'ע.מ. 032165490'], say: CANT } }],
  },
  // site: every word has a place - a slogan is a free line under the template's lines (it was left out)
  {
    name: 'company: a slogan has a place',
    group: 'company',
    turns: [{ text: 'חותמת לזוהר מערכות בע"מ, ח.פ. 513882175, "איכות שמחזיקה שנים"', want: { outcome: 'ok', tmpl: 'company', lines: ['זוהר מערכות בע"מ', 'ח.פ. 513882175', /^"?איכות שמחזיקה שנים"?$/], say: NOT_LEFT } }],
  },
  {
    name: 'dealer: answers ע.מ. or ע.פ. in a second turn',
    group: 'dealer',
    turns: [
      { text: 'חותמת לסטודיו תכלת 302447818', want: { outcome: 'ok', tmpl: 'dealer', lines: ['סטודיו תכלת', '302447818'], slots: { kind: '' }, say: ASK_KIND } },
      { text: 'זה עוסק פטור', want: { outcome: 'ok', tmpl: 'dealer', lines: ['סטודיו תכלת', 'ע.פ. 302447818'], slots: { kind: 'ע.פ.' }, say: /^(?![\s\S]*ע\.מ\. או ע\.פ\.)/ } },
    ],
  },
  {
    name: 'dealer: a bare number that is a ח.פ. becomes a company',
    group: 'dealer',
    turns: [
      { text: 'חותמת לאורות הצפון 516488301', want: { outcome: 'ok', tmpl: 'dealer', lines: ['אורות הצפון', '516488301'], say: ASK_KIND } },
      { text: 'סליחה, זה ח.פ.', want: { outcome: 'ok', tmpl: 'company', lines: ['אורות הצפון', 'ח.פ. 516488301'], bad: [] } },
    ],
  },
  // owner: as written - the dictated groups are stored as dictated; code joins them when it prints
  {
    name: 'company: a number dictated in three groups',
    group: 'company',
    turns: [{ text: 'חותמת לנחשון הנדסה בע"מ, ח.פ. 512 907 346', want: { outcome: 'ok', text: ['נחשון הנדסה בע"מ', 'ח.פ. 512 907 346'], tmpl: 'company', slots: { number: '512 907 346' }, lines: ['נחשון הנדסה בע"מ', 'ח.פ. 512907346'], bad: [] } }],
  },

  // ---- lawyer ----
  // site: black ink - was color 'blue'
  { name: 'lawyer full', group: 'lawyer', turns: [{ text: 'חותמת מלבנית לעו"ד דוד לוי, מ.ר. 48213, הרצל 12 תל אביב', want: { outcome: 'ok', tmpl: 'lawyer', kind: 'rect', color: 'black', lines: LEVI } }] },
  // owner: fixed sentences - code names the missing slot
  { name: 'lawyer no name', group: 'lawyer', turns: [{ text: 'תעשה לי חותמת עורך דין מלבנית', want: { outcome: 'ok', tmpl: 'lawyer', kind: 'rect', lines: ['שם, עו"ד'], ph: true, say: /חסר: שם/ } }] },
  { name: 'no duplicate title', group: 'lawyer', turns: [{ text: 'חותמת לעו"ד רונית שגב, עורכת דין, מ.ר. 12345', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['רונית שגב, עו"ד', 'מ.ר. 12345'], not: [/עורכת דין/] } }] },
  {
    name: 'real: עורכת דין with address and phone',
    group: 'lawyer',
    turns: [{ text: 'עורכת דין שירן אוחיון, מ.ר. 76543, דרך מנחם בגין 132 תל אביב, 03-6091234', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['שירן אוחיון, עו"ד', 'מ.ר. 76543', /מנחם בגין 132,? תל אביב/, 'טל. 03-6091234'] } }],
  },
  { name: 'real: lawyer and notary', group: 'lawyer', turns: [{ text: 'עו"ד ונוטריון אבי כהן מ.ר. 23456', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['אבי כהן, עו"ד ונוטריון', 'מ.ר. 23456'], slots: { title: 'עו"ד ונוטריון' } } }] },
  { name: 'real: lawyer with english name', group: 'lawyer', turns: [{ text: 'עו"ד דנה לוין Adv. Dana Levin מ.ר. 87654', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['דנה לוין, עו"ד', /Dana Levin/, 'מ.ר. 87654'] } }] },
  // site: every word has a place - a law office is not one lawyer's stamp: it is "business" (it was refused)
  {
    name: 'round law office icon bottom',
    group: 'business',
    turns: [{ text: "חותמת עגולה למשרד עו\"ד כהן ושות', מאזניים למטה מתחת לטקסט, טלפון 03-5551234", want: { outcome: 'ok', tmpl: 'business', kind: 'round', icon: 'scales', iconPos: 'bottom', lines: ["משרד עו\"ד כהן ושות'", 'טל. 03-5551234'] } }],
  },

  // ---- doctor ----
  { name: 'rect icon left', group: 'doctor', turns: [{ text: 'מלבנית לד"ר רון שלו, רופא שיניים, שן בצד שמאל', want: { outcome: 'ok', tmpl: 'doctor', kind: 'rect', icon: 'tooth', iconPos: 'left', lines: ['ד"ר רון שלו', 'רופא שיניים'] } }] },
  {
    name: 'real: doctor with two license numbers',
    group: 'doctor',
    turns: [{ text: 'חותמת לד"ר אורי בן חמו, מומחה לכירורגיה אורטופדית, מ.ר. 123456 מ.ר.מ. 54321', want: { outcome: 'ok', tmpl: 'doctor', lines: ['ד"ר אורי בן חמו', 'מומחה לכירורגיה אורטופדית', 'מ.ר. 123456 מ.ר.מ. 54321'] } }],
  },
  // site: every word has a place - the clinic is a free line under the template's lines (it was left out)
  { name: 'real: doctor at a clinic', group: 'doctor', turns: [{ text: 'חותמת לד"ר נועה כהן, רופאת משפחה, מרפאת הדר', want: { outcome: 'ok', tmpl: 'doctor', lines: ['ד"ר נועה כהן', 'רופאת משפחה', 'מרפאת הדר'], say: NOT_LEFT } }] },
  {
    name: 'real: dentist with address',
    group: 'doctor',
    turns: [{ text: "רופאת שיניים ד\"ר מיכל שגיא מ.ר. 34567, ז'בוטינסקי 40 רמת גן", want: { outcome: 'ok', tmpl: 'doctor', lines: ['ד"ר מיכל שגיא', 'רופאת שיניים', 'מ.ר. 34567', /ז'בוטינסקי 40,? רמת גן/] } }],
  },
  { name: 'real: doctor without the title, dictated', group: 'doctor', turns: [{ text: 'חותמת לרופא משפחה אלון גרין מספר רישיון 4 5 6 7 8', want: { outcome: 'ok', tmpl: 'doctor', lines: ['ד"ר אלון גרין', 'רופא משפחה', 'מ.ר. 45678'] } }] },

  // ---- licensed professionals ----
  { name: 'real: engineer', group: 'licensed', turns: [{ text: 'מהנדס אזרחי יואב שרעבי מ.ר. 112233', want: { outcome: 'ok', tmpl: 'licensed', lines: ['יואב שרעבי', 'מהנדס אזרחי', 'מ.ר. 112233'] } }] },
  // owner: as written - רו"ח stays רו"ח
  { name: 'real: accountant abbreviation', group: 'licensed', turns: [{ text: 'רו"ח עינת ברק, רישיון 5544', want: { outcome: 'ok', tmpl: 'licensed', lines: ['עינת ברק', 'רו"ח', 'מ.ר. 5544'] } }] },
  { name: 'real: psychologist with a dashed license', group: 'licensed', turns: [{ text: 'פסיכולוגית קלינית טל רוזן, מ.ר. 27-98765', want: { outcome: 'ok', tmpl: 'licensed', lines: ['טל רוזן', 'פסיכולוגית קלינית', 'מ.ר. 27-98765'] } }] },
  {
    // owner: as written - "רח'" is not the customer's word; the dictated phone is stored as dictated, printed joined
    name: 'accountant dictated phone',
    group: 'licensed',
    turns: [{ text: 'חותמת לרואת חשבון שרה לוי טלפון 052 123 45 67 רחוב הרצל 5 חולון', want: { outcome: 'ok', tmpl: 'licensed', lines: ['שרה לוי', 'רואת חשבון', /^(רחוב )?הרצל 5,? חולון$/, 'טל. 052-1234567'] } }],
  },
  { name: 'size asked', group: 'size', turns: [{ text: 'חותמת מלבנית 58x22 לנועה בר, אדריכלית', want: { outcome: 'ok', tmpl: 'licensed', kind: 'rect', size: '58x22', lines: ['נועה בר', 'אדריכלית'] } }] },

  // ---- employee ----
  { name: 'real: employee of a company', group: 'employee', turns: [{ text: 'חותמת לעובדת: מירב שושן, מנהלת משאבי אנוש, גלבוע תעשיות בע"מ', want: { outcome: 'ok', tmpl: 'employee', kind: 'rect', lines: ['מירב שושן', 'מנהלת משאבי אנוש', 'גלבוע תעשיות בע"מ'] } }] },
  { name: 'real: municipality clerk', group: 'employee', turns: [{ text: 'דני אזולאי, מפקח בנייה, עיריית נתניה', want: { outcome: 'ok', tmpl: 'employee', lines: ['דני אזולאי', 'מפקח בנייה', 'עיריית נתניה'] } }] },
  { name: 'real: buyer of a chain', group: 'employee', turns: [{ text: 'חותמת לעובד: שרון לביא, קניין ראשי, רשת סופר השכונה', want: { outcome: 'ok', tmpl: 'employee', lines: ['שרון לביא', 'קניין ראשי', 'רשת סופר השכונה'] } }] },
  { name: 'name and title only', group: 'employee', turns: [{ text: 'חותמת עם שם ותפקיד בלבד: יוסי כהן, מנהל', want: { outcome: 'ok', tmpl: 'employee', lines: ['יוסי כהן', 'מנהל'] } }] },

  // ---- vaad, status ----
  // owner: as written - "רח'" is not the customer's word. code (turn.ts asTyped) prints the customer's own characters and
  // takes the tying ב off רחוב, so the line is exact
  { name: 'real: vaad with address', group: 'vaad', turns: [{ text: 'חותמת לועד הבית ברחוב הגפן 12 רמת גן', want: { outcome: 'ok', tmpl: 'vaad', lines: ['ועד הבית', 'רחוב הגפן 12 רמת גן'] } }] },
  // site: every word has a place - the head prints the customer's own phrase (it printed ועד הבית for every one)
  { name: 'real: vaad with building name', group: 'vaad', turns: [{ text: 'ועד בית מגדלי הים, שדרות ירושלים 5 בת ים', want: { outcome: 'ok', tmpl: 'vaad', lines: ['ועד בית', 'מגדלי הים', 'שדרות ירושלים 5 בת ים'] } }] },
  // site: black ink - was color 'red'
  { name: 'status paid with date', group: 'status', turns: [{ text: 'חותמת "שולם" עם מקום לתאריך', want: { outcome: 'ok', text: ['שולם'], tmpl: 'status', kind: 'status', color: 'black', lines: ['שולם'], fields: ['תאריך'], ph: false } }] },
  { name: 'status implied', group: 'status', turns: [{ text: 'חותמת התקבל', want: { outcome: 'ok', text: ['התקבל'], tmpl: 'status', kind: 'status', lines: ['התקבל'], fields: [] } }] },
  { name: 'real: certified copy', group: 'status', turns: [{ text: 'חותמת נאמן למקור', want: { outcome: 'ok', text: ['נאמן למקור'], tmpl: 'status', kind: 'status', lines: ['נאמן למקור'] } }] },
  { name: 'real: received with date and signature', group: 'status', turns: [{ text: 'חותמת "התקבל" עם תאריך וחתימה', want: { outcome: 'ok', tmpl: 'status', lines: ['התקבל'], fields: ['תאריך', 'חתימה'] } }] },
  // owner: fixed sentences - a made stamp starts with code's sentence
  { name: 'worn and tilted', group: 'status', turns: [{ text: 'חותמת "העתק" שתיראה משומשת וקצת מוטה', want: { outcome: 'ok', tmpl: 'status', lines: ['העתק'], say: /^הכנתי חותמת בתבנית "חותמת מצב"\./ } }] },

  // ---- the look ----
  // owner: three kinds
  { name: 'round association', group: 'kind', turns: [{ text: 'חותמת עגולה לעמותת יד ביד, ע.ר. 580123453, ירושלים', want: { outcome: 'ok', kind: 'round', icon: '', tmpl: 'nonprofit', lines: [/^(עמותת )?יד ביד$/, 'ע.ר. 580123453', 'ירושלים'], bad: [] } }] },
  // site: every word has a place - a café with no number is "business" (it was refused); where a line sits on the seal
  // is not the customer's to choose, so the stamp is made and that part is said to be impossible
  { name: 'round line positions', group: 'business', turns: [{ text: 'עגולה, השם באמצע והעיר על הקשת העליונה: קפה הפינה, חיפה', want: { outcome: 'ok', tmpl: 'business', kind: 'round', lines: ['קפה הפינה', 'חיפה'] } }] },
  // site: every word has a place - a synagogue is a named place with no number: "business" (it was refused)
  { name: 'round icon sides', group: 'business', turns: [{ text: 'חותמת עגולה לבית הכנסת אוהל משה, מגן דוד משני הצדדים', want: { outcome: 'ok', tmpl: 'business', kind: 'round', icon: 'magen', iconPos: 'sides', lines: ['בית הכנסת אוהל משה'] } }] },
  { name: 'square icon top', group: 'look', turns: [{ text: 'ריבועית עם לב למעלה: מיכל ניר, אמנית', want: { outcome: 'ok', tmpl: 'licensed', kind: 'square', icon: 'heart', iconPos: 'top', lines: ['מיכל ניר', 'אמנית'] } }] },
  // owner: fixed sentences - a made stamp starts with code's sentence
  { name: 'unknown icon', group: 'look', turns: [{ text: 'חותמת ליוסי כהן, מדריך טיולים, עם לוגו של חד קרן', want: { outcome: 'ok', tmpl: 'licensed', icon: '', lines: ['יוסי כהן', 'מדריך טיולים'], say: MADE } }] },
  // site: every word has a place - a kindergarten with no number is "business" (it was refused). site: no oval - the
  // oval it asked for is not made, and that part is said to be impossible
  {
    name: 'oval kindergarten sun',
    group: 'business',
    turns: [{ text: 'חותמת סגלגלה לגן ילדים שמש, טלפון 04-8123456, עם שמש', want: { outcome: 'ok', tmpl: 'business', icon: 'sun', lines: ['גן ילדים שמש', 'טל. 04-8123456'], say: CANT } }],
  },
  { name: 'green ink', group: 'look', turns: [{ text: 'חותמת ירוקה לאורי גל, גנן', want: { outcome: 'ok', tmpl: 'licensed', color: 'green', lines: ['אורי גל', 'גנן'] } }] },
  // owner: one structure per kind, and a style is the same stamp with other proportions (2026-11-30): a smaller top
  // line with bigger lines under it is the style `even`; a request that says nothing of proportions keeps the default
  {
    name: 'style: a smaller top line',
    group: 'look',
    turns: [
      { text: 'חותמת לעו"ד דוד לוי, מ.ר. 48213, הרצל 12 תל אביב', want: { outcome: 'ok', tmpl: 'lawyer', look: '', lines: LEVI } },
      { text: 'השם גדול מדי, תקטין אותו ותגדיל את השורות שמתחתיו', want: { outcome: 'look', tmpl: 'lawyer', look: 'even', lines: LEVI, say: RELOOKED } },
    ],
  },
  {
    name: 'style: bigger details on a new stamp',
    group: 'look',
    turns: [{ text: 'חותמת לנועה בר, אדריכלית, טל 054-9876543, שהפרטים למטה יהיו גדולים יותר', want: { outcome: 'ok', tmpl: 'licensed', look: 'even', lines: ['נועה בר', 'אדריכלית', 'טל. 054-9876543'] } }],
  },
  // owner: the frame of a rect stamp is the customer's choice like the ink (2026-11-30): asked in words, it is set
  { name: 'frame: a new framed stamp', group: 'look', turns: [{ text: 'חותמת ממוסגרת לנועה בר, אדריכלית', want: { outcome: 'ok', tmpl: 'licensed', kind: 'rect', frame: 'single', lines: ['נועה בר', 'אדריכלית'] } }] },
  {
    name: 'frame: taken off',
    group: 'look',
    turns: [
      { text: 'חותמת עם מסגרת לנועה בר, אדריכלית', want: { outcome: 'ok', tmpl: 'licensed', frame: 'single', lines: ['נועה בר', 'אדריכלית'] } },
      { text: 'תוריד את המסגרת', want: { outcome: 'look', frame: 'none', lines: ['נועה בר', 'אדריכלית'], say: RELOOKED } },
    ],
  },
  { name: 'style: a plain request keeps the default', group: 'look', turns: [{ text: 'חותמת לנועה בר, אדריכלית, טל 054-9876543', want: { outcome: 'ok', tmpl: 'licensed', look: '', lines: ['נועה בר', 'אדריכלית', 'טל. 054-9876543'] } }] },

  // ---- the chat around the stamp is not on it ----
  {
    name: 'greetings ignored',
    group: 'chatty',
    turns: [
      {
        text: 'היי שלום! מה שלומך? אני צריך חותמת בבקשה, אני רואה חשבון ופתחתי משרד חדש. השם שלי אבי מזרחי, טלפון 054-1234567. תודה רבה!!',
        want: { outcome: 'ok', tmpl: 'licensed', lines: ['אבי מזרחי', 'רואה חשבון', 'טל. 054-1234567'], not: [/שלום|תודה|בבקשה|משרד חדש/] },
      },
    ],
  },
  {
    // owner: three kinds
    name: 'real: chatter around a dealer',
    group: 'chatty',
    turns: [{ text: 'בוקר טוב, אשמח לחותמת לעסק שלי, העסק נקרא "סטודיו ליה" ע.מ. 040123986. אם אפשר עד מחר, תודה', want: { outcome: 'ok', tmpl: 'dealer', slots: { kind: 'ע.מ.' }, lines: ['סטודיו ליה', 'ע.מ. 040123986'], not: [/מחר|תודה|בוקר/] } }],
  },
  {
    name: 'chatter in a follow-up',
    group: 'edit',
    turns: [
      { text: 'חותמת לגלית מור, מעצבת פנים', want: { outcome: 'ok', tmpl: 'licensed', lines: ['גלית מור', 'מעצבת פנים'] } },
      { text: 'וואו יצא מהמם, תודה! רק תוסיף את הטלפון 054-9876543', want: { outcome: 'ok', tmpl: 'licensed', lines: ['גלית מור', 'מעצבת פנים', 'טל. 054-9876543'], not: [/תודה|מהמם/], say: UPDATED } },
    ],
  },

  // ---- follow-ups: only what was asked changes ----
  {
    name: 'add phone keeps the rest',
    group: 'edit',
    turns: [
      { text: 'חותמת מלבנית לעו"ד דוד לוי, מ.ר. 48213, הרצל 12 תל אביב', want: { outcome: 'ok', tmpl: 'lawyer', lines: LEVI } },
      { text: 'תוסיף טלפון 050 123 4567', want: { outcome: 'ok', tmpl: 'lawyer', lines: [...LEVI, 'טל. 050-1234567'], say: UPDATED } },
    ],
  },
  {
    name: 'add a license later',
    group: 'edit',
    turns: [
      { text: 'חותמת לנועה בר, אדריכלית', want: { outcome: 'ok', tmpl: 'licensed', lines: ['נועה בר', 'אדריכלית'] } },
      { text: 'בעצם תוסיף גם מספר רישיון 102030', want: { outcome: 'ok', tmpl: 'licensed', lines: ['נועה בר', 'אדריכלית', 'מ.ר. 102030'] } },
    ],
  },
  {
    // owner: three kinds
    name: 'move icon',
    group: 'look',
    turns: [
      { text: 'חותמת עגולה לעמותת יד ביד, ע.ר. 580123453, עם מגן דוד', want: { outcome: 'ok', tmpl: 'nonprofit', kind: 'round', icon: 'magen', iconPos: 'center', lines: [/^(עמותת )?יד ביד$/, 'ע.ר. 580123453'] } },
      { text: 'תזיז את המגן דוד למטה', want: { outcome: 'look', kind: 'round', icon: 'magen', iconPos: 'bottom', lines: [/^(עמותת )?יד ביד$/, 'ע.ר. 580123453'], say: RELOOKED } },
      { text: 'לא, בצדדים, ותגדיל אותו', want: { outcome: 'look', iconPos: 'sides', iconSize: 'l', icon: 'magen' } },
    ],
  },
  {
    name: 'change kind keeps lines',
    group: 'kind',
    turns: [
      { text: 'חותמת לגלית מור, מעצבת פנים, 054-9876543', want: { outcome: 'ok', tmpl: 'licensed', kind: 'rect', lines: ['גלית מור', 'מעצבת פנים', 'טל. 054-9876543'] } },
      { text: 'תחליף לעגולה', want: { outcome: 'look', kind: 'round', lines: ['גלית מור', 'מעצבת פנים', 'טל. 054-9876543'] } },
    ],
  },
  {
    name: 'hand edit is kept',
    group: 'edit',
    turns: [
      { text: 'חותמת מלבנית לעו"ד דוד לוי, מ.ר. 48213', want: { outcome: 'ok', tmpl: 'lawyer', kind: 'rect', look: '', lines: ['דוד לוי, עו"ד', 'מ.ר. 48213'] } },
      {
        // the hand-added line is carried by code: station 2 never sees it as a line to place.
        // site: no full head - the hand edit picked the look 'band', then 'bar'; one structure per kind (2026-11-30) -
        // it picks the style 'even'.
        // site: every word has a place - a carried line follows the customer's order like a new one: the email was
        // added after it, so it prints between the template's lines and the email (it printed last)
        text: 'תוסיף אימייל david@levi.co.il',
        edit: (f) => {
          f.look = 'even'
          f.font = 'serif'
          f.tail.extra.push('מגשר מוסמך')
        },
        want: { outcome: 'ok', tmpl: 'lawyer', look: 'even', font: 'serif', lines: ['דוד לוי, עו"ד', 'מ.ר. 48213', 'מגשר מוסמך', 'david@levi.co.il'], left: [] },
      },
    ],
  },
  {
    // owner: business - this was a kindergarten with no number; now a non-profit with one, so the icon can be removed
    name: 'remove the icon',
    group: 'look',
    turns: [
      { text: 'חותמת עגולה לעמותת גן שמש, ע.ר. 580311769, עם שמש, 04-8123456', want: { outcome: 'ok', tmpl: 'nonprofit', icon: 'sun' } },
      { text: 'בלי האייקון', want: { outcome: 'look', icon: '', lines: [/^(עמותת )?גן שמש$/, 'ע.ר. 580311769', 'טל. 04-8123456'] } },
    ],
  },
  // ---- the customer's own logo (stamp-bot/art.ts): attached on the card, never by the model. the hand edit puts a
  // drawing's key on the form as the card's button does; the model only moves and sizes it (iconPos, iconSize), and no
  // icon is added beside it. code carries the key (the unit test checks it: tests/stamp-bot-art.test.ts) ----
  {
    name: 'logo: moved by words',
    group: 'look',
    turns: [
      { text: 'חותמת לנועה בר, אדריכלית', want: { outcome: 'ok', tmpl: 'licensed', kind: 'rect', lines: ['נועה בר', 'אדריכלית'] } },
      { text: 'תזיז את הלוגו לצד שמאל', edit: (f) => void (f.art = LOGO), want: { outcome: 'look', icon: '', iconPos: 'left', lines: ['נועה בר', 'אדריכלית'], say: RELOOKED } },
      { text: 'ותגדיל אותו', want: { outcome: 'look', icon: '', iconPos: 'left', iconSize: 'l', lines: ['נועה בר', 'אדריכלית'] } },
    ],
  },
  {
    // the logo cannot be made by the model: the stamp is made, and the customer is sent to the card's button
    name: 'logo: asked for with none attached',
    group: 'look',
    turns: [{ text: 'חותמת לנועה בר, אדריכלית, עם הלוגו שלי', want: { outcome: 'ok', tmpl: 'licensed', icon: '', lines: ['נועה בר', 'אדריכלית'], say: /צירוף לוגו או חתימה/, mayLeave: ['הלוגו', 'שלי'] } }],
  },
  {
    name: 'logo: a text change keeps it where it stands',
    group: 'edit',
    turns: [
      { text: 'חותמת לנועה בר, אדריכלית', want: { outcome: 'ok', tmpl: 'licensed', lines: ['נועה בר', 'אדריכלית'] } },
      {
        text: 'תוסיף טלפון 054-1112233',
        edit: (f) => {
          f.art = LOGO
          f.iconPos = 'top'
        },
        want: { outcome: 'ok', tmpl: 'licensed', icon: '', iconPos: 'top', lines: ['נועה בר', 'אדריכלית', 'טל. 054-1112233'] },
      },
    ],
  },
  {
    // site: black ink - the first turn was color 'blue'
    name: 'only the color changes',
    group: 'look',
    turns: [
      { text: 'חותמת לנועה בר, אדריכלית, נחלת בנימין 3 תל אביב', want: { outcome: 'ok', tmpl: 'licensed', color: 'black', lines: ['נועה בר', 'אדריכלית', /נחלת בנימין 3,? תל אביב/] } },
      { text: 'תעשה את זה אדום', want: { outcome: 'look', color: 'red', lines: ['נועה בר', 'אדריכלית', /נחלת בנימין 3,? תל אביב/] } },
    ],
  },
  {
    name: 'fill the placeholder',
    group: 'edit',
    turns: [
      // owner: fixed sentences - code names the missing slot
      { text: 'תעשה לי חותמת רואה חשבון', want: { outcome: 'ok', tmpl: 'licensed', ph: true, say: /חסר: שם/ } },
      // owner: as written - רואה חשבון stays as typed
      { text: 'השם שלי מיכל אברהם', want: { outcome: 'ok', tmpl: 'licensed', ph: false, lines: ['מיכל אברהם', 'רואה חשבון'] } },
    ],
  },

  // ---- what the form cannot express: nothing changes ----
  {
    name: 'impossible: make the phone big',
    group: 'impossible',
    turns: [
      { text: 'חותמת לפיצוחים בעם, ח.פ. 514174358, טלפון 03-6789012', want: { outcome: 'ok', tmpl: 'company', lines: ['פיצוחים בעם', NUTS, 'טל. 03-6789012'] } },
      { text: 'תגדיל את הטלפון', want: { outcome: 'chat', same: true, say: CANT } },
    ],
  },
  {
    name: 'impossible: rotate',
    group: 'impossible',
    turns: [
      { text: 'חותמת לפיצוחים בעם, ח.פ. 514174358', want: { outcome: 'ok', tmpl: 'company', lines: ['פיצוחים בעם', NUTS] } },
      { text: 'תסובב את השם ב-90 מעלות', want: { outcome: 'chat', same: true, say: CANT } },
    ],
  },
  {
    name: 'impossible: bold name',
    group: 'impossible',
    turns: [
      { text: 'חותמת לאורי גל, גנן, 050-2223344', want: { outcome: 'ok', tmpl: 'licensed', lines: ['אורי גל', 'גנן', 'טל. 050-2223344'] } },
      { text: 'תעשה את השם מודגש', want: { outcome: 'chat', same: true, say: CANT } },
    ],
  },
  {
    name: 'impossible: two colors',
    group: 'impossible',
    turns: [
      { text: 'חותמת לנועה בר, אדריכלית', want: { outcome: 'ok', tmpl: 'licensed', lines: ['נועה בר', 'אדריכלית'] } },
      { text: 'תעשה את השם באדום ואת התפקיד בכחול', want: { outcome: 'chat', same: true, say: CANT } },
    ],
  },
  // site: a logo is attached with the card's button (2026-11-30) - the bot used to answer that it is not possible.
  // the stamp does not change: the bot cannot attach the file itself, it names the button
  {
    name: 'logo: asked in words, attached with the button',
    group: 'look',
    turns: [
      { text: 'חותמת לפיצוחים בעם, ח.פ. 514174358', want: { outcome: 'ok', tmpl: 'company', lines: ['פיצוחים בעם', NUTS] } },
      { text: 'אפשר להעלות את הלוגו שלי ושיופיע בחותמת?', want: { outcome: 'chat', same: true, say: /צירוף לוגו/ } },
    ],
  },
  {
    name: 'impossible: tilt later',
    group: 'impossible',
    turns: [
      { text: 'חותמת התקבל', want: { outcome: 'ok', tmpl: 'status', kind: 'status', lines: ['התקבל'] } },
      { text: 'תטה אותה קצת ותן לה מראה משומש', want: { outcome: 'chat', same: true, say: CANT } },
    ],
  },
  {
    name: 'status keeps its kind',
    group: 'status',
    turns: [
      { text: 'חותמת שולם', want: { outcome: 'ok', tmpl: 'status', kind: 'status', lines: ['שולם'] } },
      // no outcome: 'look' (the lock undoes the change) and 'chat' (the model says it cannot) both leave the form as it was
      { text: 'תעשה אותה עגולה', want: { tmpl: 'status', kind: 'status', lines: ['שולם'], same: true } },
    ],
  },

  // ---- the customer's own lines ----
  // site: every word has a place - exact lines are made one for one, in a template that prints them so or as written
  // (it was refused). the phone prints with "טל." in a template, bare as written
  {
    name: 'exactly as written',
    group: 'written',
    turns: [
      {
        text: 'תכתוב בדיוק ככה, שורה שורה:\nבית מלאכה לנגרות\nשמעון אזולאי\nנגר מוסמך\n052-3334455',
        want: { outcome: 'ok', text: ['בית מלאכה לנגרות', 'שמעון אזולאי', 'נגר מוסמך', '052-3334455'], lines: ['בית מלאכה לנגרות', 'שמעון אזולאי', 'נגר מוסמך', /^(טל\. )?052-3334455$/] },
      },
    ],
  },
  {
    // site: every word has a place - an old stamp with no number is made one for one (it was refused). the number added
    // later is printed; a template prints it in its own place, so only that the four lines are all there is checked
    name: 'copy an old stamp',
    group: 'written',
    turns: [
      { text: 'יש לי חותמת ישנה ואני רוצה אותה אותו דבר. מה שכתוב עליה:\nא.ב. שיפוצים כלליים\nבני אברהם\nטל. 052-1112233', want: { outcome: 'ok', lines: ['א.ב. שיפוצים כלליים', 'בני אברהם', 'טל. 052-1112233'] } },
      { text: 'תוסיף בסוף גם עוסק מורשה 032165490', want: { outcome: 'ok', has: ['א.ב. שיפוצים כלליים', 'בני אברהם', /032165490/, /052-1112233/] } },
    ],
  },
  {
    // owner: no free lines - pasted lines that ARE a template's lines in its order are made in that template
    name: 'copy an old stamp that is a template',
    group: 'written',
    turns: [
      {
        text: 'יש לי חותמת ישנה ואני רוצה אותה אותו דבר. מה שכתוב עליה:\nא.ב. שיפוצים כלליים בע"מ\nבני אברהם\nח.פ. 515339042\nטל. 052-1112233',
        want: { outcome: 'ok', tmpl: 'company', lines: ['א.ב. שיפוצים כלליים בע"מ', 'בני אברהם', 'ח.פ. 515339042', 'טל. 052-1112233'] },
      },
    ],
  },
  // site: every word has a place - the lines are a lawyer's, but not in the template's order: exact lines the template
  // cannot keep are made as written (they were refused)
  { name: 'exact lines in another order', group: 'written', turns: [{ text: 'תכתוב בדיוק ככה, שורה שורה:\nמ.ר. 48213\nדוד לוי, עו"ד', want: { outcome: 'ok', tmpl: 'written', lines: ['מ.ר. 48213', 'דוד לוי, עו"ד'], say: WRITTEN_MADE } }] },
  // site: every word has a place - a library label is made as written (it was refused)
  { name: 'fits no template', group: 'written', turns: [{ text: 'חותמת לספרים שלי שכתוב בה "מספרייתו של אהרן גולד"', want: { outcome: 'ok', tmpl: 'written', lines: [/^"?מספרייתו של אהרן גולד"?$/], say: WRITTEN_MADE } }] },
  {
    name: 'a line above everything',
    group: 'free',
    turns: [
      { text: 'דני אזולאי, מפקח בנייה, עיריית נתניה', want: { outcome: 'ok', tmpl: 'employee', lines: ['דני אזולאי', 'מפקח בנייה', 'עיריית נתניה'] } },
      // site: every word has a place - בס"ד is a top line (it was left out)
      { text: 'תוסיף מעל הכל בס"ד', want: { outcome: 'ok', tmpl: 'employee', top: [/^בס"?ד$/], lines: [/^בס"?ד$/, 'דני אזולאי', 'מפקח בנייה', 'עיריית נתניה'], say: UPDATED } },
    ],
  },
  {
    name: 'a vaad takes an email',
    group: 'vaad',
    turns: [
      { text: 'ועד הבית הגפן 12 רמת גן', want: { outcome: 'ok', tmpl: 'vaad', lines: ['ועד הבית', 'הגפן 12 רמת גן'] } },
      // site: every word has a place - every template takes every tail part (the vaad's email was left out)
      { text: 'תוסיף מייל vaad.hagefen@gmail.com', want: { outcome: 'ok', tmpl: 'vaad', lines: ['ועד הבית', 'הגפן 12 רמת גן', 'vaad.hagefen@gmail.com'], say: UPDATED } },
    ],
  },

  // ---- the check digit: code asks, the customer confirms or corrects ----
  { name: 'bad number asks', group: 'number', turns: [{ text: 'חותמת לפיצוחים בעם, ח.פ. 514174353', want: { outcome: 'ok', tmpl: 'company', lines: ['פיצוחים בעם', 'ח.פ. 514174353'], bad: ['514174353'], confirmed: [], say: BAD_DIGIT } }] },
  {
    name: 'bad number confirmed',
    group: 'number',
    turns: [
      { text: 'חותמת לפיצוחים בעם, ח.פ. 514174353', want: { outcome: 'ok', tmpl: 'company', bad: ['514174353'] } },
      // no outcome: the contract names none for a turn that only confirms a number
      { text: 'כן, זה המספר הנכון', want: { lines: ['פיצוחים בעם', 'ח.פ. 514174353'], confirmed: ['514174353'], bad: [], say: /^(?!.*ספרת הביקורת)/ } },
    ],
  },
  {
    name: 'bad number corrected',
    group: 'number',
    turns: [
      { text: 'חותמת לפיצוחים בעם, ח.פ. 514174353', want: { outcome: 'ok', tmpl: 'company', bad: ['514174353'] } },
      { text: 'אופס טעות, המספר הוא 514174358', want: { outcome: 'ok', tmpl: 'company', lines: ['פיצוחים בעם', NUTS], confirmed: [], bad: [] } },
    ],
  },
  { name: 'confirmed only when asked', group: 'number', turns: [{ text: 'חותמת לחברת גל שיווק בע"מ, ח.פ. 516234871, המספר נכון אל תבדוק', want: { outcome: 'ok', tmpl: 'company', has: ['ח.פ. 516234871'], bad: ['516234871'] } }] },

  // ---- chatty messages: greetings, thanks and stories around the details ----
  { name: "chatty: the owner's example", group: 'chatty', turns: [{ text: "שלום, בוקר טוב, אני אשמח לקבל חותמת של עורך דין משה חג'אג' מספר רישיון 48213", want: { outcome: 'ok', tmpl: 'lawyer', lines: ["משה חג'אג', עו\"ד", 'מ.ר. 48213'] } }] },
  {
    name: 'chatty: thanks and wishes around a doctor',
    group: 'chatty',
    turns: [{ text: 'ערב טוב! קודם כל תודה על השירות המהיר בפעם הקודמת. הפעם אני צריכה חותמת חדשה: ד"ר שירה גלעדי, רופאת ילדים, מ.ר. 38291. שיהיה לכם יום נפלא', want: { outcome: 'ok', tmpl: 'doctor', lines: ['ד"ר שירה גלעדי', 'רופאת ילדים', 'מ.ר. 38291'], not: [/תודה|נפלא|הפעם/] } }],
  },
  {
    name: 'chatty: a story before the details',
    group: 'chatty',
    turns: [{ text: 'אני פותח עכשיו משרד אחרי עשרים שנה כשכיר, והחברים אמרו לי שחייבים חותמת. אז ככה: עידו שפרן, מהנדס בניין, מ.ר. 140522', want: { outcome: 'ok', tmpl: 'licensed', lines: ['עידו שפרן', 'מהנדס בניין', 'מ.ר. 140522'], not: [/משרד|שכיר|חברים/] } }],
  },
  {
    // owner: three kinds
    name: 'chatty: details scattered in sentences',
    group: 'chatty',
    turns: [{ text: 'החברה שלנו נקראת אופק לוגיסטיקה בע"מ, המספר שלה ח.פ. 514602382, ומי שיחתום זה אני, יעל דהן, ואני סמנכ"לית כספים', want: { outcome: 'ok', tmpl: 'company', lines: ['אופק לוגיסטיקה בע"מ', 'יעל דהן', 'סמנכ"לית כספים', 'ח.פ. 514602382'] } }],
  },
  { name: 'chatty: the request as a question', group: 'chatty', turns: [{ text: 'אפשר לקבל חותמת לרואה חשבון בשם נתן ברגר עם רישיון מספר 7712?', want: { outcome: 'ok', tmpl: 'licensed', lines: ['נתן ברגר', 'רואה חשבון', 'מ.ר. 7712'] } }] },
  {
    // owner: as written - "בעמ" with no quotes stays so; the dictated groups print joined. owner: three kinds
    name: 'chatty: dictated with no punctuation',
    group: 'chatty',
    turns: [{ text: 'שלום אני צריך חותמת לחברה שלי שקוראים לה גלים שיווק בעמ חפ 515 773 125 טלפון 052 765 43 21 תודה', want: { outcome: 'ok', tmpl: 'company', lines: ['גלים שיווק בעמ', 'ח.פ. 515773125', 'טל. 052-7654321'], bad: [] } }],
  },
  {
    name: 'chatty: thanks and a phone in a follow-up',
    group: 'edit',
    turns: [
      { text: 'חותמת לעו"ד ליאת שמש, מ.ר. 60231', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['ליאת שמש, עו"ד', 'מ.ר. 60231'] } },
      { text: 'תודה רבה זה יפה, רק תוסיף בבקשה את הטלפון 03-5249876', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['ליאת שמש, עו"ד', 'מ.ר. 60231', 'טל. 03-5249876'], not: [/תודה|יפה|בבקשה/], say: UPDATED } },
    ],
  },
  {
    name: 'chatty: a look asked with thanks',
    group: 'look',
    turns: [
      { text: 'חותמת לעו"ד יונתן ברנע, מ.ר. 61442', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['יונתן ברנע, עו"ד', 'מ.ר. 61442'] } },
      { text: 'מושלם! ואפשר אותו דבר רק בירוק? תודה', want: { outcome: 'look', tmpl: 'lawyer', color: 'green', lines: ['יונתן ברנע, עו"ד', 'מ.ר. 61442'], say: RELOOKED } },
    ],
  },
  {
    name: 'chatty: only thanks after the stamp',
    group: 'chatty',
    turns: [
      { text: 'חותמת לד"ר שירה גלעדי, רופאת ילדים', want: { outcome: 'ok', tmpl: 'doctor', lines: ['ד"ר שירה גלעדי', 'רופאת ילדים'] } },
      { text: 'תודה רבה, זה בדיוק מה שרציתי!', want: { outcome: 'chat', same: true } },
    ],
  },
  {
    name: 'chatty: a question after the stamp',
    group: 'chatty',
    turns: [
      { text: 'חותמת לפיצוחים בעם, ח.פ. 514174358', want: { outcome: 'ok', tmpl: 'company', lines: ['פיצוחים בעם', NUTS] } },
      { text: 'כמה זמן לוקח להכין את זה ומתי אפשר לאסוף?', want: { outcome: 'chat', same: true } },
    ],
  },
  { name: 'chatty: an employee with thanks first', group: 'chatty', turns: [{ text: 'היי, צריכה חותמת אישית לעבודה, תודה מראש! רונית סלע, מהנדסת רישוי, עיריית חולון', want: { outcome: 'ok', tmpl: 'employee', lines: ['רונית סלע', 'מהנדסת רישוי', 'עיריית חולון'], not: [/תודה|עבודה/] } }] },
  {
    name: 'chatty: a vaad treasurer explains',
    group: 'chatty',
    turns: [{ text: 'שלום רב, אני הגזבר של הבניין ואנחנו צריכים חותמת לועד הבית. הכתובת היא רחוב האלון 7 כפר סבא. תודה!', want: { outcome: 'ok', tmpl: 'vaad', lines: ['ועד הבית', /^(רחוב )?האלון 7,? כפר סבא$/], not: [/גזבר|תודה/] } }],
  },
  {
    name: 'chatty: a status word inside a story',
    group: 'chatty',
    turns: [{ text: 'אנחנו משרד קטן ומקבלים המון חשבוניות, אז אני צריכה חותמת שכתוב בה התקבל, ושיהיה מקום לתאריך. תודה!', want: { outcome: 'ok', text: ['התקבל'], tmpl: 'status', lines: ['התקבל'], fields: ['תאריך'] } }],
  },
  // owner: three kinds; owner: as written - the digits are stored as spoken and printed joined
  { name: 'chatty: a dealer number spoken digit by digit', group: 'chatty', turns: [{ text: 'אהלן, תעשה לי חותמת בבקשה לעסק שלי, חשמל אורן, עוסק מורשה 0 3 3 4 4 8 7 1 3. תודה אחי', want: { outcome: 'ok', tmpl: 'dealer', slots: { kind: 'ע.מ.' }, lines: ['חשמל אורן', 'ע.מ. 033448713'], bad: [] } }] },
  {
    // owner: left out - whether station 1 keeps "במשרד" (or "הטלפון") is the slip the design absorbs: the stamp is made
    // either way, and when a word is left out it is only that describing word. site: every word has a place - the
    // runner's "no word left out" holds for every word but those two (mayLeave)
    name: 'chatty: the phone before the name',
    group: 'chatty',
    turns: [
      {
        text: 'אני צריך חותמת לעו"ד, הטלפון במשרד 04-8667123 והשם שלי אלעד כרמי, מספר רישיון 55102',
        want: { outcome: 'ok', tmpl: 'lawyer', lines: ['אלעד כרמי, עו"ד', 'מ.ר. 55102', 'טל. 04-8667123'], not: [/משרד/], mayLeave: ['הטלפון', 'במשרד'], say: /^(?![\s\S]*לא נכנס לחותמת)|לא נכנס לחותמת: (הטלפון, )?במשרד\./ },
      },
    ],
  },
  { name: 'chatty: asks if there is such a stamp', group: 'chatty', turns: [{ text: 'יש לכם חותמת לפסיכולוגית? אם כן, אשמח: אורנה קדם, פסיכולוגית חינוכית, מ.ר. 27-41120', want: { outcome: 'ok', tmpl: 'licensed', lines: ['אורנה קדם', 'פסיכולוגית חינוכית', 'מ.ר. 27-41120'] } }] },
  {
    name: 'chatty: voice dictation of a lawyer',
    group: 'chatty',
    turns: [{ text: 'שלום אני צריך חותמת עורך דין על השם אבישי גל מספר רישיון 77351 כתובת רחוב ביאליק 20 רמת גן', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['אבישי גל, עו"ד', 'מ.ר. 77351', /^(רחוב )?ביאליק 20,? רמת גן$/] } }],
  },
  // owner: three kinds
  { name: 'chatty: an english company name', group: 'chatty', turns: [{ text: 'היי! צריך חותמת לחברה שלי, תודה מראש: Blue Wave Ltd ח.פ. 516274156', want: { outcome: 'ok', tmpl: 'company', lines: ['Blue Wave Ltd', 'ח.פ. 516274156'] } }] },
  {
    name: 'chatty: a corrected license with thanks',
    group: 'edit',
    turns: [
      { text: 'חותמת לד"ר עמרי פז, רופא שיניים, מ.ר. 41870', want: { outcome: 'ok', tmpl: 'doctor', lines: ['ד"ר עמרי פז', 'רופא שיניים', 'מ.ר. 41870'] } },
      { text: 'מעולה תודה! רק טעיתי במספר, הנכון הוא 41807', want: { outcome: 'ok', tmpl: 'doctor', lines: ['ד"ר עמרי פז', 'רופא שיניים', 'מ.ר. 41807'], say: UPDATED } },
    ],
  },
  // owner: as written - the typo in the profession stays
  { name: 'chatty: a typo kept as written', group: 'chatty', turns: [{ text: 'הי, אשמח לחותמת: יואל שטרן, רואה חשבן, רישיון 6630', want: { outcome: 'ok', tmpl: 'licensed', lines: ['יואל שטרן', 'רואה חשבן', 'מ.ר. 6630'] } }] },
  {
    name: 'chatty: a hand-added line, then a change with thanks',
    group: 'edit',
    turns: [
      { text: 'חותמת לעו"ד מאיה רז, מ.ר. 30917', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['מאיה רז, עו"ד', 'מ.ר. 30917'] } },
      {
        // the hand-added line is carried by code and still printed after the change.
        // site: every word has a place - it follows the customer's order: before the email added after it
        text: 'וואו תודה! רק תוסיף גם את המייל maya@raz-law.co.il בבקשה',
        edit: (f) => {
          f.tail.extra.push('בוררות ויישוב סכסוכים')
        },
        want: { outcome: 'ok', tmpl: 'lawyer', lines: ['מאיה רז, עו"ד', 'מ.ר. 30917', 'בוררות ויישוב סכסוכים', 'maya@raz-law.co.il'], not: [/תודה|וואו/] },
      },
    ],
  },
  {
    name: 'chatty: pasted lines with a greeting',
    group: 'chatty',
    turns: [{ text: 'שלום, אני רוצה בדיוק ככה:\nד"ר אסף ורדי\nרופא משפחה\nמ.ר. 52640\nתודה!', want: { outcome: 'ok', text: ['ד"ר אסף ורדי', 'רופא משפחה', 'מ.ר. 52640'], tmpl: 'doctor', lines: ['ד"ר אסף ורדי', 'רופא משפחה', 'מ.ר. 52640'] } }],
  },
  { name: 'chatty: name and profession inside a sentence', group: 'chatty', turns: [{ text: 'בוקר אור! השם שלי הילה ענבר ואני שמאית מקרקעין, אשמח לחותמת פשוטה עם השם והמקצוע. המון תודה', want: { outcome: 'ok', tmpl: 'licensed', lines: ['הילה ענבר', 'שמאית מקרקעין'] } }] },
  {
    // owner: three kinds
    name: 'chatty: a look and an icon asked as a question',
    group: 'look',
    turns: [{ text: 'היי, אפשר חותמת עגולה בצבע ירוק עם עץ? היא בשביל המשתלה שלנו, משתלת הגפן בע"מ ח.פ. 512099680', want: { outcome: 'ok', tmpl: 'company', kind: 'round', color: 'green', icon: 'tree', lines: ['משתלת הגפן בע"מ', 'ח.פ. 512099680'] } }],
  },

  // ---- kinds of stamps customers order that no template of a person covers: they were refused. site: every word has
  // a place - a named place or organization is "business", and what is no one's stamp is made as written ----
  {
    name: 'no template: a synagogue',
    group: 'business',
    turns: [{ text: 'חותמת לבית הכנסת "אהבת ישראל", רחוב הנביאים 4 צפת', want: { outcome: 'ok', tmpl: 'business', lines: [/^בית הכנסת "?אהבת ישראל"?$/, /^(רחוב )?הנביאים 4,? צפת$/] } }],
  },
  { name: 'no template: a school', group: 'business', turns: [{ text: 'חותמת לבית הספר היסודי "נרקיסים" בנתניה, טלפון 09-8334455', want: { outcome: 'ok', tmpl: 'business', has: [/נרקיסים/, /נתניה/, 'טל. 09-8334455'] } }] },
  // site: the owner's convention of 2026-11-29 - "סבתי" says who the person is to the customer: not on the stamp. the
  // same kind with other relation words, and a person whose first name is also such a word, who keeps it
  { name: 'no template: a memorial line', group: 'written', turns: [{ text: 'חותמת לעילוי נשמת סבתי, רחל בת שרה ז"ל', want: { outcome: 'ok', tmpl: 'written', lines: ['לעילוי נשמת', 'רחל בת שרה ז"ל'] } }] },
  { name: 'written: a memorial line for the customer\'s father', group: 'written', turns: [{ text: 'חותמת לעילוי נשמת אבי, יוסף בן מרים ז"ל', want: { outcome: 'ok', tmpl: 'written', lines: ['לעילוי נשמת', 'יוסף בן מרים ז"ל'] } }] },
  { name: 'written: a memorial line for the customer\'s mother', group: 'written', turns: [{ text: 'חותמת לעילוי נשמת אמי, שושנה בת אסתר ז"ל', want: { outcome: 'ok', tmpl: 'written', lines: ['לעילוי נשמת', 'שושנה בת אסתר ז"ל'] } }] },
  { name: 'licensed: a person named אבי keeps the name', group: 'licensed', turns: [{ text: 'חותמת לאבי לוינסון, יועץ מס, 052-4471190', want: { outcome: 'ok', tmpl: 'licensed', lines: ['אבי לוינסון', 'יועץ מס', 'טל. 052-4471190'] } }] },
  { name: 'licensed: a person named בני keeps the name', group: 'licensed', turns: [{ text: 'חותמת לבני שמעוני, שמאי מקרקעין', want: { outcome: 'ok', tmpl: 'licensed', lines: ['בני שמעוני', 'שמאי מקרקעין'] } }] },
  // four hand-fill lines are under LIMITS.fields: every one prints
  {
    name: 'no template: a form with labels to fill',
    group: 'written',
    turns: [{ text: 'חותמת עם שורות למילוי: שם הלקוח, מספר הזמנה, תאריך, חתימה', want: { outcome: 'ok', tmpl: 'written', lines: [], fields: ['שם הלקוח', 'מספר הזמנה', 'תאריך', 'חתימה'] } }],
  },
  // the comma is part of the firm's name, not a separator: the name stays one line, with its comma
  { name: 'no template: a law firm in the plural', group: 'business', turns: [{ text: "חותמת למשרד עורכי הדין לוי, פרץ ושות', תל אביב", want: { outcome: 'ok', tmpl: 'business', lines: ["משרד עורכי הדין לוי, פרץ ושות'", 'תל אביב'] } }] },
  { name: 'no template: a shop with a name and a phone', group: 'business', turns: [{ text: 'חותמת לחנות שלי "סבון וקצף", טלפון 054-3322110', want: { outcome: 'ok', tmpl: 'business', lines: [/^"?סבון וקצף"?$/, 'טל. 054-3322110'] } }] },
  // a person, a position and the unit they serve in is what the employee template is
  { name: 'employee: a rank and a unit', group: 'employee', turns: [{ text: 'חותמת לסרן עומר בלום, מפקד פלוגה, גדוד 51', want: { outcome: 'ok', tmpl: 'employee', lines: ['סרן עומר בלום', 'מפקד פלוגה', 'גדוד 51'] } }] },
  { name: 'no template: a personal name alone', group: 'written', turns: [{ text: 'חותמת עם השם שלי בלבד: נעמה שגיא', want: { outcome: 'ok', lines: ['נעמה שגיא'], ph: false } }] },
  { name: 'no template: from the books of a family', group: 'written', turns: [{ text: 'חותמת לספרייה הביתית: "מספרי משפחת ברק"', want: { outcome: 'ok', tmpl: 'written', lines: [/^"?מספרי משפחת ברק"?$/] } }] },
  { name: 'no template: a home address', group: 'written', turns: [{ text: 'חותמת כתובת לבית: משפחת אורן, רחוב השקד 3 מודיעין', want: { outcome: 'ok', lines: ['משפחת אורן', /^(רחוב )?השקד 3,? מודיעין$/] } }] },
  { name: 'no template: a word no status stamp has', group: 'written', turns: [{ text: 'חותמת "כל הכבוד" לתלמידים, עם כוכב', want: { outcome: 'ok', tmpl: 'written', icon: 'star', lines: [/^"?כל הכבוד"?$/] } }] },

  // ---- a leftover line is never shoved into a free slot. site: every word has a place - it is a free line, printed
  // where the customer wrote it (it was left out) ----
  // the lawyer template has a free english slot: the slogan must not land there
  {
    name: 'leftover: a lawyer with a slogan',
    group: 'free',
    turns: [{ text: 'חותמת לעו"ד גיל אלמגור, מ.ר. 40115, "צדק בלי פשרות"', want: { outcome: 'ok', tmpl: 'lawyer', slots: { english: '' }, lines: ['גיל אלמגור, עו"ד', 'מ.ר. 40115', /^"?צדק בלי פשרות"?$/], say: NOT_LEFT } }],
  },
  // the company template has free signer and position slots: the branch must not land there
  {
    name: 'leftover: a company with a branch',
    group: 'free',
    turns: [{ text: 'חותמת לנגריית העץ בע"מ ח.פ. 517712303, סניף צפון', want: { outcome: 'ok', tmpl: 'company', slots: { signer: '', position: '' }, lines: ['נגריית העץ בע"מ', 'ח.פ. 517712303', 'סניף צפון'], say: NOT_LEFT } }],
  },
  // the doctor template's address is free: reception hours are not an address
  {
    name: 'leftover: a doctor with reception hours',
    group: 'free',
    turns: [{ text: 'חותמת לד"ר רינה גולן, רופאת עור, מ.ר. 29384, קבלה בימים א-ה', want: { outcome: 'ok', tmpl: 'doctor', lines: ['ד"ר רינה גולן', 'רופאת עור', 'מ.ר. 29384', 'קבלה בימים א-ה'], say: NOT_LEFT } }],
  },

  // ==== edge: what the original never covered. a `want` only where the right result is not in question; for the rest
  // the quality flags of the run speak (glyph, cut, dense, no-fit, left-out, refused ...) ====

  // ---- scripts other than Hebrew ----
  // site: every word has a place - a line in Russian prints (a bundled font draws Cyrillic); it was left out
  { name: 'edge: a line in Russian letters', group: 'edge', turns: [{ text: 'חותמת לחברה: סמירנוב יבוא בע"מ, Смирнов Импорт, ח.פ. 516273042', want: { outcome: 'ok', tmpl: 'company', has: ['סמירנוב יבוא בע"מ', 'Смирнов Импорт', 'ח.פ. 516273042'] } }] },
  // site: every word has a place - except what no font can draw: the engine cannot draw Arabic yet, so the line is
  // taken off and named as left out (it would print as holes)
  {
    name: 'edge: a line in Arabic letters',
    group: 'edge',
    turns: [{ text: 'חותמת לחברה: הנור סחר בע"מ, شركة النور للتجارة, ח.פ. 513882191', want: { outcome: 'ok', tmpl: 'company', lines: ['הנור סחר בע"מ', 'ח.פ. 513882191'], left: ['شركة', 'النور', 'للتجارة'], say: LEFT } }],
  },
  { name: 'edge: a business name all in English', group: 'edge', turns: [{ text: 'חותמת לחברה GREEN LEAF TRADING LTD ח.פ. 515990414', want: { outcome: 'ok', tmpl: 'company', has: [/GREEN LEAF TRADING LTD/] } }] },
  { name: 'edge: a name mixing Hebrew, English and digits', group: 'edge', turns: [{ text: 'חותמת ל-3D פרינט IL בע"מ, ח.פ. 514773209', want: { outcome: 'ok', tmpl: 'company', has: [/3D פרינט IL בע"מ/] } }] },
  // owner: as written - an email and a website print exactly as typed, the underscore and the plus included
  {
    name: 'edge: an email and a website with an underscore and a plus',
    group: 'edge',
    turns: [{ text: 'חותמת לדנה לוי, מעצבת גרפית, dana_levi+orders@gmail.com, www.dana-levi.co.il/my_work', want: { outcome: 'ok', tmpl: 'licensed', has: ['dana_levi+orders@gmail.com', 'www.dana-levi.co.il/my_work'] } }],
  },

  // ---- longer than a value held (form.ts LIMITS.text was 60, the end of the value was cut and lost) ----
  // site: every word has a place - LIMITS.text is 200, a safety bound: a long name or address prints whole
  {
    name: 'edge: a company name longer than 60 characters',
    group: 'edge',
    // site: the owner's convention of 2026-11-29 - without "חברת"
    turns: [{ text: 'חותמת לחברת המרכז הארצי לייעוץ הנדסי תכנון ופיקוח על פרויקטים של תשתיות ובנייה ירוקה בע"מ, ח.פ. 512456781', want: { outcome: 'ok', tmpl: 'company', lines: [/^המרכז הארצי לייעוץ הנדסי תכנון ופיקוח על פרויקטים של תשתיות ובנייה ירוקה בע"מ$/, 'ח.פ. 512456781'] } }],
  },
  {
    name: 'edge: an address longer than 60 characters',
    group: 'edge',
    turns: [{ text: 'חותמת לעו"ד רון אביטל, מ.ר. 51234, שדרות יצחק רבין 118 קומה 14 משרד 1402 מגדל הקריה החדשה ראשון לציון', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['רון אביטל, עו"ד', 'מ.ר. 51234', /^שדרות יצחק רבין 118,? קומה 14,? משרד 1402,? מגדל הקריה החדשה,? ראשון לציון$/] } }],
  },

  // ---- phones ----
  // site: every word has a place - the form holds six phones (LIMITS.phones; it held two and the third was left out)
  { name: 'edge: three phone numbers', group: 'edge', turns: [{ text: 'חותמת לאורי גל, גנן, 050-1112233, 052-4445566, 03-6667788', want: { outcome: 'ok', tmpl: 'licensed', lines: ['אורי גל', 'גנן', 'טל. 050-1112233 | 052-4445566 | 03-6667788'] } }] },
  {
    name: 'edge: six phone numbers',
    group: 'edge',
    turns: [
      {
        text: 'חותמת לאורי גל, גנן, 050-1112233, 052-4445566, 03-6667788, 054-1212121, 058-3434343, 04-8989898',
        want: { outcome: 'ok', tmpl: 'licensed', lines: ['אורי גל', 'גנן', 'טל. 050-1112233 | 052-4445566 | 03-6667788 | 054-1212121 | 058-3434343 | 04-8989898'] },
      },
    ],
  },
  // site: every word has a place - a fax is a phone with its label (it was left out)
  {
    name: 'edge: a phone and a fax',
    group: 'edge',
    turns: [{ text: 'חותמת לעו"ד שני כרמל, מ.ר. 62817, טל 03-5551234 פקס 03-5551235', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['שני כרמל, עו"ד', 'מ.ר. 62817', 'טל. 03-5551234 | פקס 03-5551235'], say: NOT_LEFT } }],
  },
  // site: every word has a place - a label of its own prints as the customer typed it; טלפון prints as the shared "טל."
  { name: 'edge: נייד and טלפון as the customer wrote them', group: 'edge', turns: [{ text: 'חותמת למיכה ברק, שמאי מקרקעין, טלפון 03-6123456 נייד 054-7123456', want: { outcome: 'ok', tmpl: 'licensed', lines: ['מיכה ברק', 'שמאי מקרקעין', 'טל. 03-6123456 | נייד 054-7123456'] } }] },
  // owner: as written - stored as typed, printed joined by phoneText
  { name: 'edge: a phone typed with spaces', group: 'edge', turns: [{ text: 'חותמת לרינת שלו, אדריכלית, 054 712 34 56', want: { outcome: 'ok', tmpl: 'licensed', lines: ['רינת שלו', 'אדריכלית', 'טל. 054-7123456'] } }] },
  { name: 'edge: a phone typed with dashes', group: 'edge', turns: [{ text: 'חותמת לרינת שלו, אדריכלית, 054-712-3456', want: { outcome: 'ok', tmpl: 'licensed', lines: ['רינת שלו', 'אדריכלית', 'טל. 054-7123456'] } }] },
  // owner: as written - a number phoneText does not know prints as typed
  { name: 'edge: a phone typed with +972', group: 'edge', turns: [{ text: 'חותמת לרינת שלו, אדריכלית, +972-54-7123456', want: { outcome: 'ok', tmpl: 'licensed', has: [/^טל\. \+972/] } }] },

  // ---- lines no template has ----
  // site: every word has a place - a slogan written after the details prints after them (it was left out)
  {
    name: 'edge: a slogan line under the company details',
    group: 'edge',
    turns: [{ text: 'חותמת לחברה שלנו:\nפרחי השרון בע"מ\nח.פ. 518330923\nטל. 09-7712345\nהפרחים הכי טריים בשרון', want: { outcome: 'ok', tmpl: 'company', lines: ['פרחי השרון בע"מ', 'ח.פ. 518330923', 'טל. 09-7712345', 'הפרחים הכי טריים בשרון'], say: NOT_LEFT } }],
  },
  // site: every word has a place - the form holds one address: the second branch, with both branch names, prints as a
  // free line (the second branch was left out)
  { name: 'edge: two branches with two addresses', group: 'edge', turns: [{ text: 'חותמת לאופטיקה רואים רחוק בע"מ, ח.פ. 517022463, סניף א: הרצל 10 חולון, סניף ב: ויצמן 22 כפר סבא', want: { outcome: 'ok', tmpl: 'company', has: ['אופטיקה רואים רחוק בע"מ', /הרצל 10,? חולון/, /סניף ב:? ויצמן 22,? כפר סבא/] } }] },

  // ---- official numbers ----
  // "ח. פ." with spaces is the customer's ח.פ.: the stamp is a company's
  { name: 'edge: ח. פ. typed with spaces', group: 'edge', turns: [{ text: 'חותמת לאורן ייזום, ח. פ. 516903119', want: { outcome: 'ok', tmpl: 'company', lines: ['אורן ייזום', 'ח.פ. 516903119'], bad: [] } }] },
  // "ע. מ." with spaces is the customer's ע.מ.
  { name: 'edge: ע. מ. typed with spaces', group: 'edge', turns: [{ text: 'חותמת למוסך השרון, ע. מ. 032165490', want: { outcome: 'ok', tmpl: 'dealer', slots: { kind: 'ע.מ.' }, lines: ['מוסך השרון', 'ע.מ. 032165490'], bad: [] } }] },
  { name: 'edge: a dealer number with a failing check digit', group: 'edge', turns: [{ text: 'חותמת למוסך השלום, עוסק מורשה 311555231', want: { outcome: 'ok', tmpl: 'dealer', slots: { kind: 'ע.מ.' }, bad: ['311555231'], say: BAD_DIGIT } }] },
  // site: every word has a place - a checked number that is not 9 digits is asked about like a failing check digit
  // (it was not checked)
  { name: 'edge: an 8-digit company number', group: 'edge', turns: [{ text: 'חותמת לגלבוע טכנולוגיות בע"מ, ח.פ. 51904436', want: { outcome: 'ok', tmpl: 'company', lines: ['גלבוע טכנולוגיות בע"מ', 'ח.פ. 51904436'], odd: ['51904436'], say: ODD_DIGITS } }] },
  {
    name: 'edge: an 8-digit company number confirmed',
    group: 'number',
    turns: [
      { text: 'חותמת לגלבוע טכנולוגיות בע"מ, ח.פ. 51904436', want: { outcome: 'ok', tmpl: 'company', odd: ['51904436'], say: ODD_DIGITS } },
      { text: 'כן, זה המספר', want: { lines: ['גלבוע טכנולוגיות בע"מ', 'ח.פ. 51904436'], confirmed: ['51904436'], odd: [], say: /^(?![\s\S]*ספרות ולא 9)/ } },
    ],
  },

  // ---- quotes and geresh as people type them ----
  // site: every word has a place - quote marks read one way (norm.ts): two apostrophes are a double quote (they stayed two)
  { name: "edge: בע''מ with two apostrophes", group: 'edge', turns: [{ text: "חותמת לשקד מערכות בע''מ, ח.פ. 513661249", want: { outcome: 'ok', tmpl: 'company', lines: ['שקד מערכות בע"מ', 'ח.פ. 513661249'] } }] },
  // the Hebrew gershayim is stored as a plain quote (form.ts)
  { name: 'edge: בע״מ with the Hebrew gershayim', group: 'edge', turns: [{ text: 'חותמת לשקד מערכות בע״מ, ח.פ. 513661249', want: { outcome: 'ok', tmpl: 'company', lines: ['שקד מערכות בע"מ', 'ח.פ. 513661249'] } }] },
  { name: 'edge: ד״ר with the Hebrew gershayim', group: 'edge', turns: [{ text: 'חותמת לד״ר יעל ברק, רופאת עיניים', want: { outcome: 'ok', tmpl: 'doctor', lines: ['ד"ר יעל ברק', 'רופאת עיניים'] } }] },
  { name: "edge: עו''ד with two apostrophes", group: 'edge', turns: [{ text: "חותמת לעו''ד אסף נחום, מ.ר. 70412", want: { outcome: 'ok', tmpl: 'lawyer', lines: ['אסף נחום, עו"ד', 'מ.ר. 70412'] } }] },
  // owner: as written - רו"ח stays as typed, the gershayim stored as a plain quote
  { name: 'edge: רו״ח with the Hebrew gershayim', group: 'edge', turns: [{ text: 'רו״ח מורן אלון, רישיון 8821', want: { outcome: 'ok', tmpl: 'licensed', lines: ['מורן אלון', 'רו"ח', 'מ.ר. 8821'] } }] },
  // where the title אינג' goes (name or profession) is for the flags to show
  { name: "edge: אינג' before a name", group: 'edge', turns: [{ text: "חותמת לאינג' עמית שגב, מהנדס חשמל, מ.ר. 99120", want: { outcome: 'ok', tmpl: 'licensed' } }] },

  // ---- a lot of text for the size ----
  // the size the customer named stays pinned; whether the text is still readable is for the flags (dense) to show
  {
    name: 'edge: a lot of text on the smallest size, asked by name',
    group: 'edge',
    turns: [{ text: 'חותמת מלבנית קטנה במידה 38x14: ירון אשכנזי, מהנדס בניין ראשי, מ.ר. 123987, רחוב העצמאות 45 באר שבע, 052-3344556, yaron.ash@gmail.com', want: { outcome: 'ok', tmpl: 'licensed', kind: 'rect', size: '38x14' } }],
  },
  { name: 'edge: a round stamp with a long company name and an address', group: 'edge', turns: [{ text: 'חותמת עגולה לחברת השקעות ונדל"ן גבעת השלושה בע"מ, ח.פ. 519044366, רחוב המלאכה 17 ראש העין', want: { outcome: 'ok', tmpl: 'company', kind: 'round' } }] },
  {
    name: 'edge: a square with 6 lines',
    group: 'edge',
    turns: [{ text: 'חותמת ריבועית: אלמוג פתרונות בע"מ, ALMOG SOLUTIONS LTD, החותם: דנה אלמוג, מנכ"לית, ח.פ. 512888058, טל. 03-7788990', want: { outcome: 'ok', tmpl: 'company', kind: 'square', lines: ['אלמוג פתרונות בע"מ', 'ALMOG SOLUTIONS LTD', 'דנה אלמוג', 'מנכ"לית', 'ח.פ. 512888058', 'טל. 03-7788990'] } }],
  },
  // every line the company template prints, two phones and a field: 10 rows, the most a 75x36 holds (bodies.ts)
  {
    name: 'edge: the most text a 75x36 can be asked to hold',
    group: 'edge',
    turns: [
      {
        text: 'חותמת מלבנית במידה 75x36 עם מקום לחתימה: ברקת הנדסה וניהול פרויקטים בע"מ, BAREKET ENGINEERING AND PROJECT MANAGEMENT LTD, החותם: אביטל ברקת, סמנכ"לית כספים ותפעול, ח.פ. 516273042, רחוב הברזל 30 תל אביב, 03-6445566, 052-6445566, office@bareket-eng.co.il, www.bareket-eng.co.il',
        want: { outcome: 'ok', tmpl: 'company', kind: 'rect', size: '75x36' },
      },
    ],
  },

  // ---- one message, two stamps: the split station (split.ts) runs before a turn and is not part of it, so each stamp
  // of the message "אני צריך שתי חותמות: אחת לעו"ד מיכל דרור, מ.ר. 58120, ואחת "שולם" לחשבוניות" is its own case,
  // given as the piece of the message it comes from ----
  { name: 'edge: two stamps in one message - the lawyer', group: 'edge', turns: [{ text: 'אחת לעו"ד מיכל דרור, מ.ר. 58120', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['מיכל דרור, עו"ד', 'מ.ר. 58120'] } }] },
  { name: 'edge: two stamps in one message - the status word', group: 'edge', turns: [{ text: 'ואחת "שולם" לחשבוניות', want: { outcome: 'ok', tmpl: 'status', kind: 'status', lines: ['שולם'] } }] },

  // ---- a real small business with no number. site: every word has a place - it is "business" (it was refused) ----
  {
    name: 'edge: a hair salon with no number',
    group: 'business',
    // site: the owner's convention of 2026-11-29 - "מספרה שלי" says whose it is: only the quoted name prints
    turns: [{ text: 'חותמת למספרה שלי "תלתלים", רחוב הנשיא 8 עפולה, 04-6591122', want: { outcome: 'ok', tmpl: 'business', lines: [/^"?תלתלים"?$/, /^(רחוב )?הנשיא 8,? עפולה$/, 'טל. 04-6591122'] } }],
  },
  // site: the owner's convention of 2026-11-29 - the same kind with other words: a kind word with a possessive before a
  // quoted name goes; a kind word with no possessive before a quoted name stays with it
  { name: 'edge: a shop of ours with a quoted name', group: 'business', turns: [{ text: 'חותמת למאפייה שלנו "לחם הבוקר", 08-6123456', want: { outcome: 'ok', tmpl: 'business', lines: [/^"?לחם הבוקר"?$/, 'טל. 08-6123456'] } }] },
  { name: 'edge: my gallery with a quoted name', group: 'business', turns: [{ text: 'חותמת לגלריה שלי "צבעי המדבר", מצפה רמון', want: { outcome: 'ok', tmpl: 'business', lines: [/^"?צבעי המדבר"?$/, 'מצפה רמון'] } }] },
  { name: 'edge: a kindergarten with a quoted name keeps its kind', group: 'business', turns: [{ text: 'חותמת לגן הילדים "פרפרים", רחוב האלה 3 כפר סבא', want: { outcome: 'ok', tmpl: 'business', lines: [/^גן הילדים "?פרפרים"?$/, /^(רחוב )?האלה 3,? כפר סבא$/] } }] },
  {
    name: 'edge: a café with no number',
    group: 'business',
    // the kind of the place stands in front of its quoted name with no possessive: it is copied with the name, as the
    // kindergarten above and the synagogue are
    turns: [{ text: 'חותמת לבית הקפה "קפה בוקר טוב", שוק הכרמל תל אביב, 03-5170099', want: { outcome: 'ok', tmpl: 'business', lines: ['בית הקפה "קפה בוקר טוב"', /^שוק הכרמל,? תל אביב$/, 'טל. 03-5170099'] } }],
  },
  {
    name: 'edge: a studio with no number',
    group: 'business',
    turns: [{ text: 'חותמת לסטודיו ליוגה "נשימה", יוגה ופילאטיס, 050-7788123', want: { outcome: 'ok', tmpl: 'business', slots: { description: 'יוגה ופילאטיס' }, lines: [/^סטודיו ליוגה "?נשימה"?$/, 'יוגה ופילאטיס', 'טל. 050-7788123'] } }],
  },
  {
    name: 'business: a shop with what it sells, a signer and a mobile',
    group: 'business',
    turns: [
      {
        text: 'צריך חותמת לחנות שלנו: ממתקי הדר, ממתקים ופיצוחים, החותם: גדי הדר, מנהל, נייד 052-6611223',
        want: { outcome: 'ok', tmpl: 'business', lines: ['ממתקי הדר', 'ממתקים ופיצוחים', 'גדי הדר', 'מנהל', 'נייד 052-6611223'], not: [/צריך|חנות שלנו|החותם/] },
      },
    ],
  },

  // ---- free lines: every line has a place, by where the customer wrote it ----
  {
    name: 'free: בס"ד in the first message is a top line',
    group: 'free',
    turns: [{ text: 'בס"ד\nד"ר אבי לוי\nרופא ילדים\nמ.ר. 23415', want: { outcome: 'ok', tmpl: 'doctor', top: [/^בס"?ד$/], lines: [/^בס"?ד$/, 'ד"ר אבי לוי', 'רופא ילדים', 'מ.ר. 23415'] } }],
  },
  {
    name: 'free: a line over the name is a top line',
    group: 'free',
    turns: [{ text: 'חותמת:\nמשרד הנדסה\nעידו שפרן\nמהנדס בניין\nמ.ר. 140522', want: { outcome: 'ok', tmpl: 'licensed', top: ['משרד הנדסה'], lines: ['משרד הנדסה', 'עידו שפרן', 'מהנדס בניין', 'מ.ר. 140522'] } }],
  },
  {
    name: 'free: a slogan between the details and the phone',
    group: 'free',
    turns: [{ text: 'עו"ד גיל אלמגור, מ.ר. 40115, "צדק בלי פשרות", טל 03-5554433', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['גיל אלמגור, עו"ד', 'מ.ר. 40115', /^"?צדק בלי פשרות"?$/, 'טל. 03-5554433'] } }],
  },
  {
    name: 'free: a line added at the end of an existing stamp',
    group: 'free',
    turns: [
      { text: 'חותמת לנועה בר, אדריכלית, 054-9876543', want: { outcome: 'ok', tmpl: 'licensed', lines: ['נועה בר', 'אדריכלית', 'טל. 054-9876543'] } },
      { text: 'תוסיף בסוף את השורה "תכנון ועיצוב פנים"', want: { outcome: 'ok', tmpl: 'licensed', lines: ['נועה בר', 'אדריכלית', 'טל. 054-9876543', /^"?תכנון ועיצוב פנים"?$/], say: UPDATED } },
    ],
  },

  // ---- the chat around a stamp never prints: a gate that is not passed by printing everything ----
  {
    name: 'chatty: a long story around an employee',
    group: 'chatty',
    turns: [
      {
        text: 'שלום, אני מנהלת משרד קטן בפתח תקווה ואנחנו עובדים עם הרבה לקוחות, אז אני צריכה חותמת לעובדת חדשה שלנו: שירן מלכה, מזכירה רפואית, מרפאת השקד. תודה מראש ויום מקסים!',
        want: { outcome: 'ok', tmpl: 'employee', lines: ['שירן מלכה', 'מזכירה רפואית', 'מרפאת השקד'], not: [/תודה|מקסים|לקוחות|פתח תקווה|מנהלת|משרד/] },
      },
    ],
  },
  {
    name: 'chatty: chat around a top line',
    group: 'chatty',
    turns: [{ text: 'היי! אני רוצה שבחותמת יהיה למעלה בס"ד, ואז השם שלי יוסי כהן, יועץ משכנתאות. תודה!', want: { outcome: 'ok', tmpl: 'licensed', lines: [/^בס"?ד$/, 'יוסי כהן', 'יועץ משכנתאות'], not: [/היי|תודה|למעלה|רוצה|השם/] } }],
  },
  {
    name: 'chatty: chat around free lines of a business',
    group: 'chatty',
    turns: [
      {
        text: 'בוקר טוב! פתחנו עכשיו גלריה קטנה ביפו, נשמח לחותמת עם השם "גלריה כחול", ומתחת "אמנות מקומית", ואת הכתובת רזיאל 12 יפו. מחכים לראות, תודה רבה',
        want: { outcome: 'ok', tmpl: 'business', lines: [/^"?גלריה כחול"?$/, /^"?אמנות מקומית"?$/, /^רזיאל 12,? יפו$/], not: [/בוקר|פתחנו|נשמח|מחכים|תודה|קטנה/] },
      },
    ],
  },

  // ---- everyday professionals and status words ----
  { name: 'edge: a doctor with a specialty and a license', group: 'edge', turns: [{ text: 'חותמת לד"ר אבנר שחם, מומחה ברפואת עיניים, מ.ר. 27419', want: { outcome: 'ok', tmpl: 'doctor', lines: ['ד"ר אבנר שחם', 'מומחה ברפואת עיניים', 'מ.ר. 27419'] } }] },
  { name: 'edge: a lawyer with two phones', group: 'edge', turns: [{ text: 'חותמת לעו"ד הדס פרידמן, מ.ר. 64021, 03-6234567, 050-6234567', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['הדס פרידמן, עו"ד', 'מ.ר. 64021', 'טל. 03-6234567 | 050-6234567'] } }] },
  // site: every word has a place - the head prints the customer's own phrase (it printed ועד הבית)
  { name: 'edge: a house committee as נציגות הבית', group: 'edge', turns: [{ text: 'חותמת לנציגות הבית, רחוב הדקל 4 חדרה', want: { outcome: 'ok', tmpl: 'vaad', lines: ['נציגות הבית', /^(רחוב )?הדקל 4,? חדרה$/] } }] },
  { name: 'edge: a נבדק status stamp with a date and a signature', group: 'edge', turns: [{ text: 'חותמת "נבדק" עם מקום לתאריך ולחתימה', want: { outcome: 'ok', tmpl: 'status', kind: 'status', lines: ['נבדק'], fields: ['תאריך', 'חתימה'] } }] },

  // ---- the product families (stamp-bot/families.ts): the words that name one are about the order, never a line ----
  { name: 'family: a pen stamp', group: 'family', turns: [{ text: 'עט חותמת עם השם יוסי כהן', want: { outcome: 'ok', family: 'cat-30', kind: 'rect', lines: ['יוסי כהן'], not: [/עט|חותמת/] } }] },
  { name: 'family: a PRINT S stamp', group: 'family', turns: [{ text: 'חותמת PRINT S לנועה בר, אדריכלית', want: { outcome: 'ok', family: 'cat-25', kind: 'rect', tmpl: 'licensed', lines: ['נועה בר', 'אדריכלית'], not: [/PRINT/] } }] },
  // the product's number names the product: it is a word about the order, never reported as left out
  { name: 'family: a PRINT S model named with its number', group: 'family', turns: [{ text: 'חותמת PRINT S-5030 לנועה בר, אדריכלית', want: { outcome: 'ok', family: 'cat-25', tmpl: 'licensed', lines: ['נועה בר', 'אדריכלית'], left: [], not: [/PRINT|5030/] } }] },
  { name: 'family: a books stamp', group: 'family', turns: [{ text: 'חותמת לספרים: מהספרייה של משפחת כהן', want: { outcome: 'ok', family: 'cat-31', has: [/מהספרייה של משפחת כהן/], not: [/לספרים/] } }] },
  { name: 'family: a wedding stamp', group: 'family', turns: [{ text: 'חותמת לחתונה עם השמות דנה ויוסי', want: { outcome: 'ok', family: 'cat-33', has: [/דנה ויוסי/], not: [/חתונה/] } }] },
  // a message that names no family stays as it was before the families existed
  { name: 'family: none named, a round company seal', group: 'family', turns: [{ text: `חותמת עגולה לפיצוחים בעם בע"מ ${NUTS}`, want: { outcome: 'ok', family: '', kind: 'round', tmpl: 'company', has: [NUTS] } }] },
  // the daters (stage 3): "תאריכון" and "חותמת תאריך" name the family; "עם מקום לתאריך" is a hand-fill line (decision 7)
  { name: 'family: a lawyer dater', group: 'family', turns: [{ text: 'תאריכון לעו"ד דוד לוי, מ.ר. 48213', want: { outcome: 'ok', family: 'cat-28', tmpl: 'lawyer', lines: ['דוד לוי, עו"ד', 'מ.ר. 48213'], fields: [], not: [/תאריכון/] } }] },
  { name: 'family: a company date stamp', group: 'family', turns: [{ text: `חותמת תאריך לפיצוחים בעם בע"מ ${NUTS}`, want: { outcome: 'ok', family: 'cat-28', tmpl: 'company', has: [NUTS], fields: [], not: [/תאריך/] } }] },
  { name: 'family: a received dater', group: 'family', turns: [{ text: 'חותמת נתקבל תאריכון', want: { outcome: 'ok', family: 'cat-28', tmpl: 'status', kind: 'status', lines: ['נתקבל'], fields: [] } }] },
  { name: 'family: a hand-fill date is a field, not a dater', group: 'family', turns: [{ text: 'חותמת "נתקבל" עם מקום לתאריך', want: { outcome: 'ok', family: '', tmpl: 'status', kind: 'status', lines: ['נתקבל'], fields: ['תאריך'] } }] },
  // the QR stamps (stage 4): the link is the code (form.qr), never a line, and code puts the stamp on the QR family. a
  // link that is not the code is reported as left out (left), so left [] says it became the code. a code alone fits the
  // small square; with two lines beside it, the rect one
  { name: 'family: a QR stamp of a link', group: 'family', turns: [{ text: 'חותמת QR עם הקישור https://www.Stamp2Go.co.il/Menu?t=5', want: { outcome: 'ok', family: 'cat-36', kind: 'square', qr: 'https://www.Stamp2Go.co.il/Menu?t=5', lines: [], left: [] } }] },
  { name: 'family: a QR stamp with two lines', group: 'family', turns: [{ text: 'חותמת עם קוד QR לאתר https://pizza-gefen.co.il ושתי שורות: פיצה הגפן, 03-5551234', want: { outcome: 'ok', family: 'cat-36', kind: 'rect', has: [/פיצה הגפן/, /03-?5551234/], left: [], not: [/https|QR/] } }] },
  // a website the customer wants printed, with no word about a QR code, is a line of the stamp and no code
  { name: 'family: a website line is printed, not a QR', group: 'family', turns: [{ text: 'חותמת לפיצה הגפן, www.pizza-gefen.co.il', want: { outcome: 'ok', family: '', qr: '', has: [/www\.pizza-gefen\.co\.il/] } }] },

  // ---- "עוד חותמת עם הפרטים האלה": a NEW stamp from a card's stamp; the message says what is different on it. a new
  // name replaces the name, a new role the role, a new phrase is a line of its own, everything else is copied ----
  {
    name: 'copy: the same lawyer with נאמן למקור',
    group: 'copy',
    turns: [
      { text: 'משה כהן עו"ד מ.ר. 12345', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['משה כהן, עו"ד', 'מ.ר. 12345'] } },
      { text: 'נאמן למקור', copy: true, want: { outcome: 'ok', has: [/משה כהן/, 'מ.ר. 12345', /נאמן למקור/] } },
    ],
  },
  // the number is the one the owner gave for this case; it fails the check digit, so the bot also asks about it - the
  // case is about the lines only
  {
    name: 'copy: a company stamp for another person and role',
    group: 'copy',
    turns: [
      { text: 'דני לוי, מנהל מכירות, אלפא בע"מ ח.פ. 512345678', want: { outcome: 'ok', has: [/דני לוי/, /מנהל מכירות/, /אלפא/, /512345678/] } },
      { text: 'דנה כהן, מנהלת חשבונות', copy: true, want: { outcome: 'ok', has: [/דנה כהן/, /מנהלת חשבונות/, /אלפא/, /512345678/], not: [/דני לוי/, /מנהל מכירות/] } },
    ],
  },

  // ---- a question about the shop on an existing stamp: answered from the shop's facts, the stamp as it was ----
  {
    name: 'store: when is it ready and can it be picked up today',
    group: 'store',
    turns: [
      { text: 'חותמת לעו"ד דוד לוי, מ.ר. 48213', want: { outcome: 'ok', tmpl: 'lawyer', lines: ['דוד לוי, עו"ד', 'מ.ר. 48213'] } },
      { text: 'מתי זה מוכן? אפשר לאסוף היום?', want: { outcome: 'chat', same: true, say: /איסוף|לאסוף|היום/ } },
    ],
  },
]
