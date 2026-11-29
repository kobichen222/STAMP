// the code checks between the model and the stamp (src/stamp-bot/check.ts) and the template lines they rest on, table
// by table. no model. ported from the original project's evals/check.test.ts (ai_stamps/z_stamps), where it ran as a
// plain script; here every row is one vitest case. names and numbers are invented
import { describe, expect, it } from 'vitest'
import { fromCustomer, hasSign, placed, sameLines, sourceLines, tokens, type Check } from '@/stamp-bot/check'
import { asks, cleanForm, emptyForm, getTemplate, LIMITS, TEMPLATES, type Form } from '@/stamp-bot/form'

function form(raw: Record<string, unknown>): Form {
  return cleanForm(raw)
}

function tpl(id: string) {
  const t = getTemplate(id)
  if (!t) throw new Error(`no template ${id}`)
  return t
}

const ok: Check = { ok: true }
const bad = (...words: string[]): Check => ({ ok: false, words })
const KIND = 'ע.מ. או ע.פ.' // the label of the dealer's kind slot

describe('tokens', () => {
  const TOKENS: [string, string[]][] = [
    ['עו"ד', ['עוד']],
    ['עו״ד', ['עוד']],
    ["עו''ד", ['עוד']],
    ['עו“ד', ['עוד']],
    ['עו׳׳ד', ['עוד']],
    ['עוד', ['עוד']],
    ['ח.פ.', ['חפ']],
    ['ח"פ', ['חפ']],
    ["ח'פ", ['חפ']],
    ['ח׳פ', ['חפ']],
    ['ח`פ', ['חפ']],
    ['חפ', ['חפ']],
    ['ח.פ.514174358', ['חפ', '514174358']],
    ['050-1234567', ['0501234567']],
    ['print@printplus.co.il', ['printprintpluscoil']],
    ['Info2@Mail.com', ['info', '2', 'mailcom']],
    ['שָׁלוֹם עוֹלָם', ['שלום', 'עולם']],
    ['TECH-NET Solutions LTD.', ['technet', 'solutions', 'ltd']],
    ['ב-90', ['ב', '90']],
    ['טל.\u0007 03-6789012', ['טל', '036789012']],
    ['a\u0007b', ['a', 'b']],
    ['שם‏חברה', ['שםחברה']],
    [' , - | ', []],
    ['', []],
  ]
  for (const [s, want] of TOKENS) it(`tokens(${JSON.stringify(s)})`, () => expect(tokens(s)).toEqual(want))
})

// the first template is the default, the three business templates print their own label
describe('templates', () => {
  it('the first template is company', () => expect(TEMPLATES[0].id).toBe('company'))
  it('emptyForm starts from the first template', () => expect(emptyForm().tmpl).toBe('company'))
  // 'business' was the unknown id here until it became a template (2026-11-29, every word has a place)
  it('an unknown template falls back to the first one', () => expect(cleanForm({ tmpl: 'no-such-template' }).tmpl).toBe('company'))
})

const DEALER = (number: string, kind = '') => form({ tmpl: 'dealer', slots: { name: 'מסגרות השרון', kind, number } })

describe('lines', () => {
  const LINES: [string, Form, string[]][] = [
    ['company prints ח.פ.', form({ tmpl: 'company', slots: { name: 'פיצוחים בעם בע"מ', number: '514174358' } }), ['פיצוחים בעם בע"מ', 'ח.פ. 514174358']],
    ['company joins a dictated number', form({ tmpl: 'company', slots: { name: 'פיצוחים בעם בע"מ', number: '5141 743 58' } }), ['פיצוחים בעם בע"מ', 'ח.פ. 514174358']],
    ['company with no number', form({ tmpl: 'company', slots: { name: 'פיצוחים בעם בע"מ' } }), ['פיצוחים בעם בע"מ']],
    ['nonprofit prints ע.ר.', form({ tmpl: 'nonprofit', slots: { name: 'יד ביד', number: '580123453' } }), ['יד ביד', 'ע.ר. 580123453']],
    ['dealer with ע.מ.', DEALER('032165490', 'ע.מ.'), ['מסגרות השרון', 'ע.מ. 032165490']],
    ['dealer with ע.פ.', DEALER('300123452', 'ע.פ.'), ['מסגרות השרון', 'ע.פ. 300123452']],
    ['dealer bare number prints bare', DEALER('032165490'), ['מסגרות השרון', '032165490']],
    ['dealer: a kind that is not an option is no choice', DEALER('032165490', 'ח.פ.'), ['מסגרות השרון', '032165490']],
    ['dealer with no number prints no number line', DEALER(''), ['מסגרות השרון']],
  ]
  for (const [name, f, want] of LINES) it(name, () => expect(sourceLines(f)).toEqual(want))
})

describe('asks', () => {
  const ASKS: [string, Form, string[]][] = [
    ['dealer bare number asks ע.מ. or ע.פ.', DEALER('032165490'), [KIND]],
    ['dealer with a kind asks nothing', DEALER('032165490', 'ע.מ.'), []],
    ['dealer with no number asks nothing (the line does not print)', DEALER(''), []],
    ['dealer with a kind that is not an option asks', DEALER('032165490', 'ח.פ.'), [KIND]],
    ['company asks nothing', form({ tmpl: 'company', slots: { name: 'פיצוחים בעם בע"מ', number: '514174358' } }), []],
    ['written asks nothing', form({ tmpl: 'written', written: ['שורה'] }), []],
  ]
  for (const [name, f, want] of ASKS) it(name, () => expect(asks(f)).toEqual(want))
})

const LAWYER = form({ tmpl: 'lawyer', slots: { name: 'דוד לוי', license: '48213' }, tail: { address: 'הרצל 12 תל אביב', extra: ['מגשר מוסמך'] } })

describe('sourceLines', () => {
  it('null', () => expect(sourceLines(null)).toEqual([]))
  it('lawyer with an extra line', () => expect(sourceLines(LAWYER)).toEqual(['דוד לוי, עו"ד', 'מ.ר. 48213', 'הרצל 12 תל אביב', 'מגשר מוסמך']))
  it('skips the placeholder', () => expect(sourceLines(form({ tmpl: 'lawyer', slots: { license: '48213' } }))).toEqual(['מ.ר. 48213']))
  it('empty template form', () => expect(sourceLines(form({ tmpl: 'status' }))).toEqual([]))
  it('leaves the fields out', () => expect(sourceLines(form({ tmpl: 'status', slots: { word: 'שולם' }, fields: ['תאריך'] }))).toEqual(['שולם']))
})

// a word is the customer's when it is a substring of a source
describe('fromCustomer', () => {
  const CHATTY = 'היי שלום! אני צריכה חותמת בבקשה לעו"ד דנה לוין, מ.ר. 87654, משרד ברחוב הרצל 5 בחולון. תודה רבה!!'
  const FROM: [string, string[], string[], Check][] = [
    ['chatty lawyer message vs clean text', ['עו"ד דנה לוין', 'מ.ר. 87654', 'רחוב הרצל 5 חולון'], [CHATTY], ok],
    ['an invented word', ['עו"ד דנה לוין', 'נוטריון'], [CHATTY], bad('נוטריון')],
    ['an invented word reported as written', ['דנה לוין, עו"ד ונוטריון,'], [CHATTY], bad('ונוטריון')],
    ["a fixed typo is not the customer's", ['עו"ד דנה לווין'], [CHATTY], bad('לווין')],
    ['a prefix letter cut off: עו"ד from לעו"ד', ['עו"ד'], ['חותמת לעו"ד'], ok],
    ['a prefix letter cut off: רחוב from ברחוב', ['רחוב הגפן 3'], ['ברחוב הגפן 3'], ok],
    ['prefix letters cut off: תאריך, חתימה', ['תאריך', 'חתימה'], ['עם מקום לתאריך וחתימה'], ok],
    ['a letter added: המרכז from למרכז', ['המרכז'], ['למרכז'], bad('המרכז')],
    ['a letter added in a line', ['המרכז הישראלי'], ['חותמת למרכז הישראלי'], bad('המרכז')],
    ['a prefix letter added', ['לתאריך'], ['תאריך'], bad('לתאריך')],
    ['quote variants are the same spelling', ['עו״ד', 'ח"פ 514174358'], ["עו''ד ח״פ 514174358"], ok],
    ["another spelling of a prefix is not the customer's", ['ח.פ. 514174358'], ["ח'פ 514174358"], bad('ח.פ.')],
    ['nikud is not a difference', ['שלום'], ['שָׁלוֹם'], ok],
    ['edge punctuation is not a difference', ['"פרחי הגליל",', '(כרמיאל)'], ['פרחי הגליל כרמיאל'], ok],
    ['dictated digit groups copied as typed', ["ח'פ 5141 743 58"], ["איציק, פיצוחים בעם, ח'פ 5141 743 58"], ok],
    ['dictated digit groups joined', ['514174358'], ['5141 743 58'], bad('514174358')],
    ['a phone formatted by the model', ['03-6789012'], ['טלפון 03 678 9012'], bad('03-6789012')],
    ['a digit added', ['5141743589'], ['514174358'], bad('5141743589')],
    ['a part of a number is a substring', ['5141'], ['514174358'], ok],
    ['Latin case is a difference', ['Print@PrintPlus.co.il'], ['print@printplus.co.il'], bad('Print@PrintPlus.co.il')],
    ['the stamp now and its fields are sources', ['דוד לוי, עו"ד', 'מ.ר. 48213', 'חתימה'], ['תוסיף טלפון', 'דוד לוי, עו"ד', 'מ.ר. 48213', 'חתימה'], ok],
    ['a word with no letters or digits is no word', ['דוד - לוי'], ['דוד לוי'], ok],
    ['empty text', [], ['שלום'], ok],
  ]
  for (const [name, text, sources, want] of FROM) it(name, () => expect(fromCustomer(text, sources)).toEqual(want))
})

describe('hasSign', () => {
  const CO = form({ tmpl: 'company', slots: { name: 'פיצוחים בעם', number: '515801231' } })
  const NP = form({ tmpl: 'nonprofit', slots: { name: 'יד ביד' } })
  const SIGN: [string, string, string[], Form, boolean][] = [
    ['company with בע"מ', 'company', ['פיצוחים בעם בע"מ'], CO, true],
    ['company with בע״מ', 'company', ['פיצוחים בעם בע״מ'], CO, true],
    ['company with ח.פ.', 'company', ['פיצוחים בעם', 'ח.פ. 515801231'], CO, true],
    ["company with ח'פ", 'company', ["ח'פ 515801231"], CO, true],
    ['company with חברה פרטית', 'company', ['פיצוחים בעם', 'חברה פרטית 515801231'], CO, true],
    ['company with Ltd.', 'company', ['Pitzuchim Trading Ltd.'], CO, true],
    ['company without בע"מ or ח.פ. (a number is no company sign)', 'company', ['פיצוחים בעם 515801231'], CO, false],
    ['dealer with עוסק מורשה', 'dealer', ['מסגרות השרון', 'עוסק מורשה 032165490'], DEALER(''), true],
    ['dealer with ע"מ', 'dealer', ['ע"מ 055432181 שלומי אלקטריק'], DEALER(''), true],
    ['dealer with עוסק פטור', 'dealer', ['עוסק פטור 300123452'], DEALER(''), true],
    ['dealer by its number slot', 'dealer', ['מסגרות השרון 032165490'], DEALER('032165490'), true],
    ['dealer with no number and no word', 'dealer', ['מסגרות השרון'], DEALER(''), false],
    ['nonprofit with עמותת', 'nonprofit', ['עמותת יד ביד'], NP, true],
    ['nonprofit with לעמותת', 'nonprofit', ['חותמת לעמותת יד ביד'], NP, true],
    ['nonprofit with ע"ר', 'nonprofit', ['יד ביד ע"ר 580123453'], NP, true],
    ['nonprofit with a name only', 'nonprofit', ['יד ביד', '580123453'], NP, false],
    ['lawyer with עורכת דין', 'lawyer', ['עורכת דין שירן אוחיון'], LAWYER, true],
    ['lawyer with לעו"ד', 'lawyer', ['חותמת לעו"ד דוד לוי'], LAWYER, true],
    ['lawyer with Adv.', 'lawyer', ['Adv. Dana Levin'], LAWYER, true],
    ['lawyer: a 3+ letter sign takes a prefix, לעורך דין', 'lawyer', ['חותמת לעורך דין דוד לוי'], LAWYER, true],
    ['lawyer words split over two lines', 'lawyer', ['שירן אוחיון עורכת', 'דין'], LAWYER, false],
    ['lawyer with no sign', 'lawyer', ['שירן אוחיון', 'מ.ר. 76543'], LAWYER, false],
    ['lawyer: notary alone is not a sign', 'lawyer', ['נוטריון שירן אוחיון'], LAWYER, false],
    ['doctor chosen for a nurse', 'doctor', ['רינה כץ', 'אחות מוסמכת', 'מ.ר. 24680'], form({ tmpl: 'doctor', slots: { name: 'רינה כץ' } }), false],
    ['doctor: a 2-letter sign takes no prefix, so לד"ר alone is no sign', 'doctor', ['לד"ר רון שלו'], form({ tmpl: 'doctor' }), false],
    ['doctor: the name הדר is not ה + ד"ר', 'doctor', ['הדר כהן'], form({ tmpl: 'doctor' }), false],
    ['doctor: מרפאת הדר is no sign', 'doctor', ['מרפאת הדר'], form({ tmpl: 'doctor' }), false],
    ['doctor: ד"ר before the name הדר', 'doctor', ['ד"ר הדר כהן'], form({ tmpl: 'doctor' }), true],
    ['doctor with רופאת משפחה', 'doctor', ['נועה כהן', 'רופאת משפחה'], form({ tmpl: 'doctor' }), true],
    ['doctor with Dr.', 'doctor', ['Dr. Ron Shalev'], form({ tmpl: 'doctor' }), true],
    ['vaad with לועד הבית', 'vaad', ['לועד הבית', 'הגפן 12 רמת גן'], form({ tmpl: 'vaad' }), true],
    ['vaad with ועד בית', 'vaad', ['ועד בית מגדלי הים'], form({ tmpl: 'vaad' }), true],
    ['vaad with a building name only', 'vaad', ['מגדלי הים'], form({ tmpl: 'vaad' }), false],
    ['company with ח. פ. typed with spaces', 'company', ['אורן ייזום', 'ח. פ. 516903119'], CO, true],
    ['dealer with ע. מ. typed with spaces', 'dealer', ['מסגרות השרון', 'ע. מ. 032165490'], DEALER(''), true],
    ['nonprofit with ע. ר. typed with spaces', 'nonprofit', ['יד ביד', 'ע. ר. 580123453'], NP, true],
    ['nonprofit with לעמותה (a prefix on a sign that is also a prefix spelling)', 'nonprofit', ['חותמת לעמותה יד ביד'], NP, true],
    ['vaad: ועד alone is not a sign', 'vaad', ['ועד ההורים'], form({ tmpl: 'vaad' }), false],
    ['status שולם', 'status', ['שולם'], form({ tmpl: 'status' }), true],
    ['status PAID', 'status', ['PAID'], form({ tmpl: 'status' }), true],
    ['status נאמן למקור', 'status', ['נאמן למקור'], form({ tmpl: 'status' }), true],
    ['status with a name only', 'status', ['פיצוחים בעם'], form({ tmpl: 'status' }), false],
    ['licensed has no signs', 'licensed', ['יואב שרעבי', 'מהנדס אזרחי'], form({ tmpl: 'licensed' }), true],
    ['employee has no signs', 'employee', ['דני אזולאי', 'מפקח בנייה'], form({ tmpl: 'employee' }), true],
  ]
  for (const [name, id, text, f, want] of SIGN) it(name, () => expect(hasSign(tpl(id), text, f)).toBe(want))
})

describe('placed', () => {
  // longer than LIMITS.text (200 since 2026-11-29; it was 60)
  const LONG = 'המרכז הישראלי לחדשנות טכנולוגית בחינוך ובמדע ובתרבות ובאמנות ובספורט ובמוזיקה ובמחול ובתיאטרון ובקולנוע ובצילום ובעיצוב ובאדריכלות ובספרות ובשירה ובהיסטוריה ובגאוגרפיה ובפילוסופיה ובמתמטיקה ובפיזיקה ובכימיה'
  // the words cleanForm cuts at LIMITS.text: a word that does not end inside the limit is lost
  const LOST = (() => {
    const out: string[] = []
    let at = 0
    for (const w of LONG.split(' ')) {
      if (at + w.length > LIMITS.text) out.push(w)
      at += w.length + 1
    }
    return out
  })()

  type Placed = { invented: string[]; unused: string[] }
  const none: Placed = { invented: [], unused: [] }
  const PLACED: [string, string[], Record<string, unknown>, Placed][] = [
    ['lawyer full, typed', ['עו"ד דוד לוי', 'מ.ר. 48213', 'הרצל 12 תל אביב'], { tmpl: 'lawyer', slots: { name: 'דוד לוי', license: '48213' }, tail: { address: 'הרצל 12 תל אביב' } }, none],
    [
      'עורכת דין with labels around the parts',
      ['עורכת דין שירן אוחיון', 'מספר רישיון 76543', 'כתובת: דרך מנחם בגין 132 תל אביב', 'טלפון 03-6091234', 'מייל shiran@law.co.il'],
      { tmpl: 'lawyer', slots: { name: 'שירן אוחיון', license: '76543' }, tail: { address: 'דרך מנחם בגין 132 תל אביב', phones: ['03-6091234'], email: 'shiran@law.co.il' } },
      none,
    ],
    ['company: a dictated number stored as dictated, printed joined', ['פיצוחים בעם בע"מ', 'ח.פ. 5141 743 58'], { tmpl: 'company', slots: { name: 'פיצוחים בעם בע"מ', number: '5141 743 58' } }, none],
    [
      'company: a dictated number joined by the model is invented (and its groups are matched only through a copied value)',
      ['פיצוחים בעם בע"מ', 'ח.פ. 5141 743 58'],
      { tmpl: 'company', slots: { name: 'פיצוחים בעם בע"מ', number: '514174358' } },
      { invented: ['514174358'], unused: ['5141', '743', '58'] },
    ],
    ["company: חברה פרטית is the customer's spelling of the printed ח.פ.", ['ניקיונות בע"מ', 'חברה פרטית 515801231'], { tmpl: 'company', slots: { name: 'ניקיונות בע"מ', number: '515801231' } }, none],
    ['dealer: עוסק מורשה with kind ע.מ.', ['מסגרות השרון', 'עוסק מורשה 032165490'], { tmpl: 'dealer', slots: { name: 'מסגרות השרון', kind: 'ע.מ.', number: '032165490' } }, none],
    ['dealer: ע"מ backs ע.מ.', ['ע"מ 055432181 שלומי אלקטריק'], { tmpl: 'dealer', slots: { name: 'שלומי אלקטריק', kind: 'ע.מ.', number: '055432181' } }, none],
    [
      'dealer: kind ע.מ. with no such word in the text is invented',
      ['מסגרות השרון 032165490'],
      { tmpl: 'dealer', slots: { name: 'מסגרות השרון', kind: 'ע.מ.', number: '032165490' } },
      { invented: ['ע.מ.'], unused: [] },
    ],
    ['dealer: a bare number left bare is clean', ['מסגרות השרון 032165490'], { tmpl: 'dealer', slots: { name: 'מסגרות השרון', number: '032165490' } }, none],
    [
      'dealer: עוסק מורשה with no kind chosen is left out',
      ['מסגרות השרון', 'עוסק מורשה 032165490'],
      { tmpl: 'dealer', slots: { name: 'מסגרות השרון', number: '032165490' } },
      { invented: [], unused: ['עוסק', 'מורשה'] },
    ],
    [
      'dealer: a prefix stored in the number slot does not print, so it is left out',
      ['מסגרות השרון', 'ח.פ. 312445679'],
      { tmpl: 'dealer', slots: { name: 'מסגרות השרון', number: 'ח.פ. 312445679' } },
      { invented: [], unused: ['ח.פ.'] },
    ],
    ["nonprofit: מס' עמותה is the customer's spelling of the printed ע.ר.", ['עמותת יד ביד', "מס' עמותה 580123453"], { tmpl: 'nonprofit', slots: { name: 'עמותת יד ביד', number: '580123453' } }, none],
    [
      'two dictated phones',
      ['מסגרות השרון', 'ע.מ. 032165490', '09 765 4321, 052 444 5566'],
      { tmpl: 'dealer', slots: { name: 'מסגרות השרון', kind: 'ע.מ.', number: '032165490' }, tail: { phones: ['09 765 4321', '052 444 5566'] } },
      none,
    ],
    ['dictated phone printed with its label', ['דוד לוי, עו"ד', 'טלפון 050 123 4567'], { tmpl: 'lawyer', slots: { name: 'דוד לוי' }, tail: { phones: ['050 123 4567'] } }, none],
    [
      'a lone number is not used by a phone that contains it',
      ['אורי גל', 'גנן', '12', '050-1212121'],
      { tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' }, tail: { phones: ['050-1212121'] } },
      { invented: [], unused: ['12'] },
    ],
    ['a leftover word is reported as written', ['עו"ד דוד לוי', 'טלפון במשרד: 03-5551234'], { tmpl: 'lawyer', slots: { name: 'דוד לוי' }, tail: { phones: ['03-5551234'] } }, { invented: [], unused: ['במשרד'] }],
    [
      'fax is not a label to drop',
      ['מוסך הדרך ע.מ. 312445679', 'טל 04-6123456 פקס 04-6123457'],
      { tmpl: 'dealer', slots: { name: 'מוסך הדרך', kind: 'ע.מ.', number: '312445679' }, tail: { phones: ['04-6123456'] } },
      { invented: [], unused: ['פקס', '04-6123457'] },
    ],
    ['מס without its geresh is not a label (יועץ מס)', ['משה פרץ', 'יועץ מס'], { tmpl: 'licensed', slots: { name: 'משה פרץ', profession: 'יועץ' } }, { invented: [], unused: ['מס'] }],
    ['notary in the text, title left at the default', ['עו"ד ונוטריון אבי כהן', 'מ.ר. 23456'], { tmpl: 'lawyer', slots: { name: 'אבי כהן', license: '23456' } }, { invented: [], unused: ['ונוטריון'] }],
    ['notary option with the notary in the text', ['עו"ד ונוטריון אבי כהן', 'מ.ר. 23456'], { tmpl: 'lawyer', slots: { name: 'אבי כהן', title: 'עו"ד ונוטריון', license: '23456' } }, none],
    ['notary option, the text has נוטריון without ו', ['עורך דין, נוטריון', 'אבי כהן'], { tmpl: 'lawyer', slots: { name: 'אבי כהן', title: 'עו"ד ונוטריון' } }, none],
    ['notary option set when the text has no notary', ['עו"ד אבי כהן', 'מ.ר. 23456'], { tmpl: 'lawyer', slots: { name: 'אבי כהן', title: 'עו"ד ונוטריון', license: '23456' } }, { invented: ['ונוטריון'], unused: [] }],
    // every template takes every tail part since 2026-11-29 (every word has a place): the vaad prints its email
    ['a vaad prints the email', ['ועד הבית', 'הגפן 12 רמת גן', 'vaad.hagefen@gmail.com'], { tmpl: 'vaad', tail: { address: 'הגפן 12 רמת גן', email: 'vaad.hagefen@gmail.com' } }, none],
    ['a fax placed with its label prints', ['מוסך הדרך ע.מ. 312445679', 'טל 04-6123456 פקס 04-6123457'], { tmpl: 'dealer', slots: { name: 'מוסך הדרך', kind: 'ע.מ.', number: '312445679' }, tail: { phones: [{ label: '', number: '04-6123456' }, { label: 'פקס', number: '04-6123457' }] } }, none],
    ['free lines print, top, mid and extra', ['בס"ד', 'דני אזולאי', 'מפקח בנייה', 'אגף ההנדסה', 'טל 03-1234567', 'קבלה בימים א-ה'], { tmpl: 'employee', slots: { name: 'דני אזולאי', position: 'מפקח בנייה' }, tail: { top: ['בס"ד'], mid: ['אגף ההנדסה'], phones: ['03-1234567'], extra: ['קבלה בימים א-ה'] } }, none],
    ['a free line the customer did not write is invented', ['דני אזולאי', 'מפקח בנייה'], { tmpl: 'employee', slots: { name: 'דני אזולאי', position: 'מפקח בנייה' }, tail: { extra: ['בס"ד'] } }, { invented: ['בס"ד'], unused: [] }],
    ['a phone label the customer did not write is invented', ['דני אזולאי', 'מפקח בנייה', '050-1234567'], { tmpl: 'employee', slots: { name: 'דני אזולאי', position: 'מפקח בנייה' }, tail: { phones: [{ label: 'פקס', number: '050-1234567' }] } }, { invented: ['פקס'], unused: [] }],
    ['vaad: the head prints the customer\'s phrase', ['נציגות הבית', 'הדקל 4 חדרה'], { tmpl: 'vaad', slots: { title: 'נציגות הבית' }, tail: { address: 'הדקל 4 חדרה' } }, none],
    ['vaad: a phrase the customer did not write is invented', ['ועד הבית', 'הדקל 4 חדרה'], { tmpl: 'vaad', slots: { title: 'נציגות הבית' }, tail: { address: 'הדקל 4 חדרה' } }, { invented: ['נציגות'], unused: [] }],
    ['vaad בית is excused by the template sign, the template prints הבית', ['ועד בית מגדלי הים', 'שדרות ירושלים 5 בת ים'], { tmpl: 'vaad', slots: { building: 'מגדלי הים' }, tail: { address: 'שדרות ירושלים 5 בת ים' } }, none],
    ['a value cut at the text limit, at a word boundary', [LONG], { tmpl: 'nonprofit', slots: { name: LONG } }, { invented: [], unused: LOST }],
    ['invented address', ['דוד לוי, עו"ד'], { tmpl: 'lawyer', slots: { name: 'דוד לוי' }, tail: { address: 'הרצל 12' } }, { invented: ['הרצל', '12'], unused: [] }],
    ["a reworded word is invented and the customer's word unused", ['גלית מור', 'מעצבת פנים'], { tmpl: 'employee', slots: { name: 'גלית מור', position: 'מעצבת פנימית' } }, { invented: ['פנימית'], unused: ['פנים'] }],
    [
      "a letter added by the model: invented, and the customer's word unused",
      ['למרכז הישראלי לחדשנות', 'ע.ר. 580990018'],
      { tmpl: 'nonprofit', slots: { name: 'המרכז הישראלי לחדשנות', number: '580990018' } },
      { invented: ['המרכז'], unused: ['למרכז'] },
    ],
    ["a prefix letter cut off by the model: the customer's word is printed", ['למרכז הישראלי לחדשנות', 'ע.ר. 580990018'], { tmpl: 'nonprofit', slots: { name: 'מרכז הישראלי לחדשנות', number: '580990018' } }, none],
    ['status with fields', ['שולם', 'תאריך', 'חתימה'], { tmpl: 'status', slots: { word: 'שולם' }, fields: ['תאריך', 'חתימה'] }, none],
    ['a field not in the text is invented', ['שולם'], { tmpl: 'status', slots: { word: 'שולם' }, fields: ['תאריך'] }, { invented: ['תאריך'], unused: [] }],
    ['company: a lost בע"מ is unused (company signs are content, not excused)', ['פיצוחים בעם בע"מ', 'ח.פ. 514174358'], { tmpl: 'company', slots: { name: 'פיצוחים בעם', number: '514174358' } }, { invented: [], unused: ['בע"מ'] }],
    [
      'company: a lost Ltd is unused',
      ['נוף ים פיתוח בע"מ', 'Nof Yam Development Ltd', 'ח.פ. 515801231'],
      { tmpl: 'company', slots: { name: 'נוף ים פיתוח בע"מ', english: 'Nof Yam Development', number: '515801231' } },
      { invented: [], unused: ['Ltd'] },
    ],
    ['status: a second status word not printed is unused', ['שולם', 'נבדק'], { tmpl: 'status', slots: { word: 'שולם' } }, { invented: [], unused: ['נבדק'] }],
    ['doctor: רופאה is excused, the template prints ד"ר itself', ['רופאה נועה כהן'], { tmpl: 'doctor', slots: { name: 'נועה כהן' } }, none],
    [
      'doctor: הדר is not ה + the printed ד"ר, both words of מרפאת הדר are left out',
      ['ד"ר נועה כהן', 'רופאת משפחה', 'מרפאת הדר'],
      { tmpl: 'doctor', slots: { name: 'נועה כהן', specialty: 'רופאת משפחה' } },
      { invented: [], unused: ['מרפאת', 'הדר'] },
    ],
    ['לפיצוחים counts as printed by פיצוחים', ['לפיצוחים בעם בע"מ', 'ח.פ. 514174358'], { tmpl: 'company', slots: { name: 'פיצוחים בעם בע"מ', number: '514174358' } }, none],
    ['לד"ר counts as printed by ד"ר (a template that does not excuse its sign)', ['רון שלו', 'לד"ר לכימיה'], { tmpl: 'employee', slots: { name: 'רון שלו', position: 'ד"ר לכימיה' } }, none],
    [
      'הדר does not count as printed by ד"ר (a template that does not excuse its sign)',
      ['רון שלו', 'ד"ר לכימיה', 'הדר'],
      { tmpl: 'employee', slots: { name: 'רון שלו', position: 'ד"ר לכימיה' } },
      { invented: [], unused: ['הדר'] },
    ],
    ['עו״ד with the Hebrew gershayim counts as printed by עו"ד', ['רון שלו', 'עו״ד'], { tmpl: 'employee', slots: { name: 'רון שלו', position: 'עו"ד' } }, none],
    ['עוד without its quote mark does not count as printed by עו"ד', ['רון שלו', 'עו"ד', 'עוד'], { tmpl: 'employee', slots: { name: 'רון שלו', position: 'עו"ד' } }, { invented: [], unused: ['עוד'] }],
    ['a prefix glued to its number counts as printed', ['פיצוחים בעם בע"מ', 'ח.פ.514174358'], { tmpl: 'company', slots: { name: 'פיצוחים בעם בע"מ', number: '514174358' } }, none],
    ['hand-added extra lines are printed, never invented', ['דוד לוי, עו"ד', 'מגשר מוסמך'], { tmpl: 'lawyer', slots: { name: 'דוד לוי' }, tail: { extra: ['מגשר מוסמך'] } }, none],
    ['an empty name leaves a placeholder, the name is unused', ['עו"ד דוד לוי'], { tmpl: 'lawyer', slots: {} }, { invented: [], unused: ['דוד', 'לוי'] }],
  ]
  it('the long value is over the text limit', () => expect(LONG.length).toBeGreaterThan(LIMITS.text))
  for (const [name, text, raw, want] of PLACED) it(name, () => expect(placed(text, form(raw))).toEqual(want))
})

describe('sameLines', () => {
  const NUTS = form({ tmpl: 'company', slots: { name: 'פיצוחים בעם בע"מ', signer: 'איציק', number: '514174358' }, tail: { phones: ['03-6789012'] } })
  const SHARON = form({ tmpl: 'dealer', slots: { name: 'מסגרות השרון', kind: 'ע.מ.', number: '032165490' }, tail: { phones: ['09-7654321', '052-4445566'] } })
  const SAME: [string, string[], Form, boolean][] = [
    ['company, the same lines', ['פיצוחים בעם בע"מ', 'איציק', 'ח.פ. 514174358', 'טל. 03-6789012'], NUTS, true],
    ['company, quote, prefix and label variants, dictated digits', ['פיצוחים בעם בע״מ', 'איציק', "ח'פ 5141 743 58", 'טלפון 03 678 9012'], NUTS, true],
    ['company, חברה פרטית for ח.פ.', ['פיצוחים בעם בע"מ', 'איציק', 'חברה פרטית 514174358', 'טל. 03-6789012'], NUTS, true],
    ['company, order differs', ['איציק', 'פיצוחים בעם בע"מ', 'ח.פ. 514174358', 'טל. 03-6789012'], NUTS, false],
    ['company, a line missing', ['פיצוחים בעם בע"מ', 'איציק', 'ח.פ. 514174358'], NUTS, false],
    ['company, a word changed', ['פיצוחים בעם בע"מ', 'יצחק', 'ח.פ. 514174358', 'טל. 03-6789012'], NUTS, false],
    ['company, two lines on one', ['פיצוחים בעם בע"מ איציק', 'ח.פ. 514174358', 'טל. 03-6789012', ''], NUTS, false],
    ['dealer, עוסק מורשה and two phones', ['מסגרות השרון', 'עוסק מורשה 032165490', '09-7654321, 052-4445566'], SHARON, true],
    ['dealer, a bare number', ['מסגרות השרון', '032165490'], DEALER('032165490'), true],
    ['dealer, ע.מ. in the text while the stamp prints the number bare', ['מסגרות השרון', 'ע.מ. 032165490'], DEALER('032165490'), false],
    ['lawyer, the template prints the title', ['דוד לוי, עורך דין', 'מ.ר. 48213', 'הרצל 12 תל אביב', 'מגשר מוסמך'], LAWYER, true],
    ['lawyer, a digit differs', ['דוד לוי, עו"ד', 'מ.ר. 48214', 'הרצל 12 תל אביב', 'מגשר מוסמך'], LAWYER, false],
    ["a placeholder line is not the customer's", ['עו"ד'], form({ tmpl: 'lawyer' }), false],
  ]
  for (const [name, text, f, want] of SAME) it(name, () => expect(sameLines(text, f)).toBe(want))
})
