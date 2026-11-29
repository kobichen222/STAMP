// the turn (src/stamp-bot/turn.ts) with its two stations stubbed: no model. each case gives what station 1 and station 2
// answer and checks what code makes of it - where every line of the customer prints, the guards that keep free lines
// honest, and which words the customer is told were left out. the owner's decision behind it (2026-11-29): every word
// the customer wrote has a place, and no real stamp is refused. names and numbers are invented
import { describe, expect, it, vi } from 'vitest'

// the fonts are part B's: here a character is unprintable when it is Arabic, which no bundled font draws
vi.mock('@/stamp-bot/glyphs', () => ({ unprintable: (t: string) => [...new Set([...t].filter((c) => /[؀-ۿ]/.test(c)))] }))

import { cleanForm, LIMITS, oddIds, structure, type Form, type Msg } from '@/stamp-bot/form'
import { runTurn, type Turned } from '@/stamp-bot/turn'

type Ex = { text?: string[] | null; fields?: string[] | null; look?: Record<string, string>; exact?: boolean; confirm?: boolean; say?: string }

// one turn: the customer's message (with the form the customer sees), what station 1 and station 2 answer
async function turn(message: string, ex: Ex, place?: Record<string, unknown>, prev?: Form | null, history: Msg[] = []) {
  const requests: string[] = []
  const msgs: Msg[] = [...history, { role: 'user', text: message, form: prev ? JSON.stringify(prev) : undefined }]
  const t = await runTurn(msgs, {
    extract: async () => JSON.stringify({ text: null, fields: null, look: {}, exact: false, confirm: false, say: '', ...ex }),
    place: async (req) => {
      requests.push(req)
      return JSON.stringify(place ?? { tmpl: 'none' })
    },
  })
  if ('err' in t) throw new Error(t.err)
  return { ...t, requests }
}

const lines = (t: Turned) => structure(t.form!).map((b) => b.text)
const ph = (number: string, label = '') => ({ label, number })

describe('free lines are placed by the customer\'s order', () => {
  it('before the first slot line -> top, after the template and before the tail -> mid, else -> extra', async () => {
    const text = ['בס"ד', 'דני אזולאי', 'מפקח בנייה', 'אגף ההנדסה', 'טל 03-1234567', 'קבלה בימים א-ה']
    const t = await turn(text.join(', '), { text }, { tmpl: 'employee', slots: { name: 'דני אזולאי', position: 'מפקח בנייה' }, tail: { phones: [ph('03-1234567')], extra: ['בס"ד', 'אגף ההנדסה', 'קבלה בימים א-ה'] } })
    expect(t.outcome).toBe('ok')
    expect(t.form!.tail).toMatchObject({ top: ['בס"ד'], mid: ['אגף ההנדסה'], extra: ['קבלה בימים א-ה'] })
    expect(lines(t)).toEqual(['בס"ד', 'דני אזולאי', 'מפקח בנייה', 'אגף ההנדסה', 'טל. 03-1234567', 'קבלה בימים א-ה'])
    expect(structure(t.form!)[0].slot).toBe('top')
    expect(t.left).toEqual([])
  })

  it('the unplaced rest of a line: after the slot part -> mid, before it -> top', async () => {
    const a = await turn('חותמת לנגריית העץ בע"מ סניף צפון, ח.פ. 517712303', { text: ['נגריית העץ בע"מ סניף צפון', 'ח.פ. 517712303'] }, { tmpl: 'company', slots: { name: 'נגריית העץ בע"מ', number: '517712303' }, tail: { extra: ['סניף צפון'] } })
    expect(lines(a)).toEqual(['נגריית העץ בע"מ', 'ח.פ. 517712303', 'סניף צפון'])
    expect(a.form!.tail.mid).toEqual(['סניף צפון'])
    const b = await turn('משרד אדריכלות רינה גולן, אדריכלית', { text: ['משרד אדריכלות רינה גולן', 'אדריכלית'] }, { tmpl: 'licensed', slots: { name: 'רינה גולן', profession: 'אדריכלית' }, tail: { extra: ['משרד אדריכלות'] } })
    expect(lines(b)).toEqual(['משרד אדריכלות', 'רינה גולן', 'אדריכלית'])
    expect(b.left).toEqual([])
  })

  it('free lines of the stamp before are carried by code and merged by the same order rule', async () => {
    const prev = cleanForm({ tmpl: 'employee', slots: { name: 'דני אזולאי', position: 'מפקח בנייה' }, tail: { extra: ['מגשר מוסמך'] } })
    const t = await turn('תוסיף מעל הכל בס"ד', { text: ['בס"ד', 'דני אזולאי', 'מפקח בנייה', 'מגשר מוסמך'] }, { tmpl: 'employee', slots: { name: 'דני אזולאי', position: 'מפקח בנייה' }, tail: { extra: ['בס"ד'] } }, prev)
    expect(t.requests[0]).not.toContain('מגשר מוסמך') // station 2 never places a carried line again
    expect(lines(t)).toEqual(['בס"ד', 'דני אזולאי', 'מפקח בנייה', 'מגשר מוסמך'])
    expect(t.form!.tail).toMatchObject({ top: ['בס"ד'], mid: ['מגשר מוסמך'], extra: [] })
  })

  it('a carried line the customer removed is gone', async () => {
    const prev = cleanForm({ tmpl: 'employee', slots: { name: 'דני אזולאי', position: 'מפקח בנייה' }, tail: { extra: ['מגשר מוסמך'] } })
    const t = await turn('תוריד את מגשר מוסמך', { text: ['דני אזולאי', 'מפקח בנייה'] }, { tmpl: 'employee', slots: { name: 'דני אזולאי', position: 'מפקח בנייה' } }, prev)
    expect(lines(t)).toEqual(['דני אזולאי', 'מפקח בנייה'])
    expect(t.left).toEqual([])
  })

  it('more free lines than the form holds: the ones over the limit are reported', async () => {
    const free = ['שורה אחת', 'שורה שתיים', 'שורה שלוש', 'שורה ארבע', 'שורה חמש']
    const text = ['דני אזולאי', 'מפקח בנייה', ...free]
    const t = await turn(text.join(', '), { text }, { tmpl: 'employee', slots: { name: 'דני אזולאי', position: 'מפקח בנייה' }, tail: { extra: free } })
    expect(t.form!.tail.mid).toEqual(free.slice(0, LIMITS.mid))
    expect(t.left).toEqual(['חמש'])
  })
})

describe('the two guards', () => {
  it('a free line that is not a line of the customer\'s: the placement is not used, the lines print as written', async () => {
    const text = ['דני אזולאי', 'מפקח בנייה']
    const t = await turn('דני אזולאי, מפקח בנייה', { text }, { tmpl: 'employee', slots: { name: 'דני אזולאי', position: 'מפקח בנייה' }, tail: { extra: ['שירות מעולה'] } })
    expect(t.outcome).toBe('ok')
    expect(t.form!.tmpl).toBe('written')
    expect(lines(t)).toEqual(text)
    expect(t.why).toMatch(/^guard: a free line/)
  })

  it('a token printed more times than the customer wrote it refuses the placement', async () => {
    const text = ['זוהר מערכות בע"מ', 'ח.פ. 513882175']
    const t = await turn('חותמת לזוהר מערכות בע"מ, ח.פ. 513882175', { text }, { tmpl: 'company', slots: { name: 'זוהר מערכות בע"מ', number: '513882175' }, tail: { extra: ['ח.פ. 513882175'] } })
    expect(t.form!.tmpl).toBe('written')
    expect(lines(t)).toEqual(text)
    expect(t.why).toMatch(/printed twice 513882175/)
  })

  it('the same phone placed twice is printed twice: refused', async () => {
    const text = ['אורי גל', 'גנן', '050-1112233']
    const t = await turn(text.join(', '), { text }, { tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' }, tail: { phones: [ph('050-1112233'), ph('050-1112233')] } })
    expect(t.form!.tmpl).toBe('written')
  })

  it('a word written twice may print twice', async () => {
    const text = ['לוי שיווק בע"מ', 'דוד לוי', 'ח.פ. 514722362']
    const t = await turn(text.join(', '), { text }, { tmpl: 'company', slots: { name: 'לוי שיווק בע"מ', signer: 'דוד לוי', number: '514722362' } })
    expect(t.form!.tmpl).toBe('company')
  })

  it('a word station 2 invented: the placement is not used, the lines print as written', async () => {
    const t = await turn('דני אזולאי, מפקח בנייה', { text: ['דני אזולאי', 'מפקח בנייה'] }, { tmpl: 'employee', slots: { name: 'דני אזולאי', position: 'מפקח בנייה ראשי' } })
    expect(t.form!.tmpl).toBe('written')
    expect(t.why).toMatch(/invented ראשי/)
  })

  it('"none" from station 2 for lines that exist is no refusal: the lines print as written', async () => {
    const t = await turn('חותמת: מהספרים של נועם ברק', { text: ['מהספרים של נועם ברק'] }, { tmpl: 'none' })
    expect(t.outcome).toBe('ok')
    expect(lines(t)).toEqual(['מהספרים של נועם ברק'])
    expect(t.say).toMatch(/^הכנתי חותמת מהשורות שכתבת\./)
  })
})

describe('limits', () => {
  it('a value over the text limit is cut at a word boundary and the words cut off are reported', async () => {
    const words = Array.from({ length: 40 }, (_, i) => `מילה${i}`)
    const name = `${words.join(' ')} בע"מ`
    const t = await turn(`חותמת ל${name}, ח.פ. 514722362`, { text: [name, 'ח.פ. 514722362'] }, { tmpl: 'company', slots: { name, number: '514722362' } })
    const kept = t.form!.slots.name
    expect(kept.length).toBeLessThanOrEqual(LIMITS.text)
    expect(name.startsWith(kept + ' ')).toBe(true) // never cut inside a word
    const lost = name.slice(kept.length + 1).split(' ')
    expect(t.left).toEqual(lost)
    expect(lost).toContain('בע"מ')
    expect(t.say).toContain('לא נכנס לחותמת: ')
  })
})

describe('phones', () => {
  it('labels print as the customer typed them; טל and no label print the shared "טל."', async () => {
    const text = ['אורי גל', 'גנן', 'נייד 050-1112233', 'טל 03-6667788', 'פקס 03-6667789']
    const t = await turn(text.join(', '), { text }, { tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' }, tail: { phones: [ph('050-1112233', 'נייד'), ph('03-6667788', 'טל'), ph('03-6667789', 'פקס')] } })
    expect(t.form!.tail.phones).toEqual([ph('050-1112233', 'נייד'), ph('03-6667788'), ph('03-6667789', 'פקס')])
    const row = structure(t.form!).at(-1)!
    expect(row.parts).toEqual(['נייד 050-1112233', 'טל. 03-6667788', 'פקס 03-6667789'])
    expect(row.text).toBe('נייד 050-1112233 | טל. 03-6667788 | פקס 03-6667789')
    expect(t.left).toEqual([])
  })

  it('a fax is a phone with its label', async () => {
    const text = ['מוסך הדרך ע.מ. 312445679', 'טל 04-6123456 פקס 04-6123457']
    const t = await turn(text.join(' '), { text }, { tmpl: 'dealer', slots: { name: 'מוסך הדרך', kind: 'ע.מ.', number: '312445679' }, tail: { phones: [ph('04-6123456'), ph('04-6123457', 'פקס')] } })
    expect(lines(t)).toEqual(['מוסך הדרך', 'ע.מ. 312445679', 'טל. 04-6123456 | פקס 04-6123457'])
    expect(t.left).toEqual([])
  })

  it('a label word not in the closed list is no label: the number prints with "טל." and the word is reported', async () => {
    const text = ['אורי גל', 'גנן', 'משרד 03-6667788']
    const t = await turn(text.join(', '), { text }, { tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' }, tail: { phones: [ph('03-6667788', 'משרד')] } })
    expect(lines(t)).toEqual(['אורי גל', 'גנן', 'טל. 03-6667788'])
    expect(t.left).toEqual(['משרד'])
  })

  it('six phones print, the seventh is reported', async () => {
    const nums = ['050-1111111', '050-2222222', '050-3333333', '050-4444444', '050-5555555', '050-6666666', '050-7777777']
    const text = ['אורי גל', 'גנן', ...nums]
    const t = await turn(text.join(', '), { text }, { tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' }, tail: { phones: nums.map((n) => ph(n)) } })
    expect(t.form!.tail.phones.length).toBe(LIMITS.phones)
    expect(structure(t.form!).at(-1)!.parts).toEqual(['טל. 050-1111111', '050-2222222', '050-3333333', '050-4444444', '050-5555555', '050-6666666'])
    expect(t.left).toEqual(['050-7777777'])
  })

  it('an old form with string phones reads and prints as before', async () => {
    const old = cleanForm({ tmpl: 'lawyer', slots: { name: 'דוד לוי', license: '48213' }, tail: { phones: ['0501234567', '035551234'] } })
    expect(old.tail.phones).toEqual([ph('0501234567'), ph('035551234')])
    expect(structure(old).map((b) => b.text)).toEqual(['דוד לוי, עו"ד', 'מ.ר. 48213', 'טל. 050-1234567 | 03-5551234'])
    expect(old.tail).toMatchObject({ top: [], mid: [] })
    // a look turn on it keeps every line
    const t = await turn('תעשה את זה אדום', { look: { color: 'red' } }, undefined, old)
    expect(t.outcome).toBe('look')
    expect(lines(t)).toEqual(['דוד לוי, עו"ד', 'מ.ר. 48213', 'טל. 050-1234567 | 03-5551234'])
  })

  it('a reply with phones as plain strings is still read', async () => {
    const text = ['אורי גל', 'גנן', '050-1112233']
    const t = await turn(text.join(', '), { text }, { tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' }, tail: { phones: ['050-1112233'] } })
    expect(lines(t)).toEqual(['אורי גל', 'גנן', 'טל. 050-1112233'])
  })
})

describe('templates', () => {
  it('a business with no number is made in "business"', async () => {
    const text = ['תלתלים', 'עיצוב שיער', 'רחוב הנשיא 8 עפולה', '04-6591122']
    const t = await turn('חותמת למספרה שלי "תלתלים", עיצוב שיער, רחוב הנשיא 8 עפולה, 04-6591122', { text }, { tmpl: 'business', slots: { name: 'תלתלים', description: 'עיצוב שיער' }, tail: { address: 'רחוב הנשיא 8 עפולה', phones: [ph('04-6591122')] } })
    expect(t.outcome).toBe('ok')
    expect(t.form!.tmpl).toBe('business')
    expect(lines(t)).toEqual(['תלתלים', 'עיצוב שיער', 'רחוב הנשיא 8 עפולה', 'טל. 04-6591122'])
    expect(t.say).toMatch(/^הכנתי חותמת בתבנית "עסק"\./)
    expect(t.left).toEqual([])
  })

  it('the vaad head follows the customer\'s phrase, whatever station 2 put in it', async () => {
    const t = await turn('ועד בית מגדלי הים, שדרות ירושלים 5 בת ים', { text: ['ועד בית מגדלי הים', 'שדרות ירושלים 5 בת ים'] }, { tmpl: 'vaad', slots: { title: 'ועד הבית', building: 'מגדלי הים' }, tail: { address: 'שדרות ירושלים 5 בת ים' } })
    expect(lines(t)).toEqual(['ועד בית', 'מגדלי הים', 'שדרות ירושלים 5 בת ים'])
    const n = await turn('חותמת לנציגות הבית, רחוב הדקל 4 חדרה', { text: ['נציגות הבית', 'רחוב הדקל 4 חדרה'] }, { tmpl: 'vaad', tail: { address: 'רחוב הדקל 4 חדרה' } })
    expect(lines(n)).toEqual(['נציגות הבית', 'רחוב הדקל 4 חדרה'])
    const l = await turn('חותמת לועד הבית ברחוב הגפן 12 רמת גן', { text: ['ועד הבית', 'רחוב הגפן 12 רמת גן'] }, { tmpl: 'vaad', tail: { address: 'רחוב הגפן 12 רמת גן' } })
    expect(lines(l)[0]).toBe('ועד הבית')
  })

  it('an old vaad form (no title) prints "ועד הבית", and takes an email now', () => {
    const old = cleanForm({ tmpl: 'vaad', slots: { building: 'מגדלי הים' }, tail: { address: 'שדרות ירושלים 5 בת ים', email: 'vaad@gmail.com' } })
    expect(structure(old).map((b) => b.text)).toEqual(['ועד הבית', 'מגדלי הים', 'שדרות ירושלים 5 בת ים', 'vaad@gmail.com'])
  })

  it('a sign typed with spaces is the sign', async () => {
    const t = await turn('חותמת לאורן ייזום, ח. פ. 516903119', { text: ['אורן ייזום', 'ח. פ. 516903119'] }, { tmpl: 'company', slots: { name: 'אורן ייזום', number: '516903119' } })
    expect(t.form!.tmpl).toBe('company')
    expect(lines(t)).toEqual(['אורן ייזום', 'ח.פ. 516903119'])
    expect(t.left).toEqual([])
  })

  it('a template with no sign in the lines is not used: the lines print as written', async () => {
    const t = await turn('פרחי הגליל, כרמיאל', { text: ['פרחי הגליל', 'כרמיאל'] }, { tmpl: 'company', slots: { name: 'פרחי הגליל' }, tail: { address: 'כרמיאל' } })
    expect(t.form!.tmpl).toBe('written')
    expect(t.why).toMatch(/^sign: none of the signs of "company"/)
  })
})

describe('written', () => {
  it('station 2 answers written: the texts are station 1\'s lines, the levels the model\'s', async () => {
    const text = ['מהספרים של נועם ברק', 'נא להחזיר']
    const t = await turn('חותמת לספרים: מהספרים של נועם ברק, נא להחזיר', { text }, { tmpl: 'written', levels: [1, 3] })
    expect(t.form!.written).toEqual([{ text: text[0], level: 1 }, { text: text[1], level: 3 }])
    expect(structure(t.form!).map((b) => b.slot)).toEqual(['head', 'contact'])
    expect(t.say).toMatch(/^הכנתי חותמת מהשורות שכתבת\./)
  })

  it('a bad or missing level list: the first line 1, the rest 3', async () => {
    const text = ['לעילוי נשמת', 'רחל בת שרה ז"ל', 'תשפ"ו']
    for (const levels of [[1, 5, 3], [1, 2], undefined]) {
      const t = await turn(text.join(', '), { text }, { tmpl: 'written', ...(levels ? { levels } : {}) })
      expect(t.form!.written.map((w) => w.level)).toEqual([1, 3, 3])
    }
  })

  it('exact lines a template would print otherwise are made through written', async () => {
    const text = ['מ.ר. 48213', 'דוד לוי, עו"ד']
    const t = await turn('תכתוב בדיוק ככה, שורה שורה:\nמ.ר. 48213\nדוד לוי, עו"ד', { text, exact: true }, { tmpl: 'lawyer', slots: { name: 'דוד לוי', license: '48213' } })
    expect(t.outcome).toBe('ok')
    expect(t.form!.tmpl).toBe('written')
    expect(lines(t)).toEqual(text)
    expect(t.why).toMatch(/exact lines/)
  })

  it('exact lines a template prints one for one stay in the template', async () => {
    const text = ['דוד לוי, עו"ד', 'מ.ר. 48213']
    const t = await turn('בדיוק ככה:\nדוד לוי, עו"ד\nמ.ר. 48213', { text, exact: true }, { tmpl: 'lawyer', slots: { name: 'דוד לוי', license: '48213' } })
    expect(t.form!.tmpl).toBe('lawyer')
  })

  it('a first message of hand-fill fields only is a stamp of those fields, no model call to place', async () => {
    const t = await turn('חותמת עם שורות למילוי: שם הלקוח, מספר הזמנה, תאריך, חתימה', { fields: ['שם הלקוח', 'מספר הזמנה', 'תאריך', 'חתימה'] })
    expect(t.outcome).toBe('ok')
    expect(t.requests).toEqual([])
    expect(t.form!.tmpl).toBe('written')
    expect(t.form!.written).toEqual([])
    expect(t.form!.fields).toEqual(['שם הלקוח', 'מספר הזמנה', 'תאריך', 'חתימה'])
    expect(t.left).toEqual([]) // four fields are under LIMITS.fields: none is lost
  })
})

describe('checked numbers', () => {
  it('a checked number of 8 digits is asked about, and confirmed the same way as a failing check digit', async () => {
    const msg = 'חותמת לגלבוע טכנולוגיות בע"מ, ח.פ. 51904436'
    const text = ['גלבוע טכנולוגיות בע"מ', 'ח.פ. 51904436']
    const first = await turn(msg, { text }, { tmpl: 'company', slots: { name: 'גלבוע טכנולוגיות בע"מ', number: '51904436' } })
    expect(oddIds(first.form!)).toEqual(['51904436'])
    expect(first.say).toContain('במספר 51904436 יש 8 ספרות ולא 9 — הוא נכון?')
    const history: Msg[] = [
      { role: 'user', text: msg },
      { role: 'ai', text: first.say, form: JSON.stringify(first.form) },
    ]
    const second = await turn('כן, זה המספר', { confirm: true }, undefined, first.form, history)
    expect(second.form!.confirmed).toEqual(['51904436'])
    expect(oddIds(second.form!)).toEqual([])
    expect(second.say).toContain('המספר 51904436 נשאר כמו שהוא.')
    expect(second.say).not.toContain('ספרות ולא 9')
  })

  it('a number behind a prefix in a written line is checked in any spelling', () => {
    const f = cleanForm({ tmpl: 'written', written: [{ text: 'מאפיית השכונה', level: 1 }, { text: 'ח"פ 5153 826 4', level: 3 }] })
    expect(oddIds(f)).toEqual(['51538264'])
  })
})

describe('what cannot print is taken off and reported', () => {
  it('a value with a character no font draws is never placed', async () => {
    const text = ['הנור סחר בע"מ', 'شركة النور للتجارة', 'ח.פ. 513882191']
    const t = await turn('חותמת לחברה: הנור סחר בע"מ, شركة النور للتجارة, ח.פ. 513882191', { text }, { tmpl: 'company', slots: { name: 'הנור סחר בע"מ', english: 'شركة النور للتجارة', number: '513882191' } })
    expect(t.form!.slots.english).toBe('')
    expect(lines(t)).toEqual(['הנור סחר בע"מ', 'ח.פ. 513882191'])
    expect(t.left).toEqual(['شركة', 'النور', 'للتجارة'])
  })

  it('a free line with such a character too', async () => {
    const text = ['הנור סחר בע"מ', 'ח.פ. 513882191', 'شركة النور']
    const t = await turn(text.join(', '), { text }, { tmpl: 'company', slots: { name: 'הנור סחר בע"מ', number: '513882191' }, tail: { extra: ['شركة النور'] } })
    expect(lines(t)).toEqual(['הנור סחר בע"מ', 'ח.פ. 513882191'])
    expect(t.left).toEqual(['شركة', 'النور'])
  })

  it('a new stamp of placeholders only is made: the customer is asked for what is missing', async () => {
    const t = await turn('תעשה לי חותמת עורך דין', { text: ['עורך דין'] }, { tmpl: 'lawyer', slots: { name: '' } })
    expect(t.outcome).toBe('ok')
    expect(lines(t)).toEqual(['שם, עו"ד'])
    expect(t.say).toContain('חסר: שם.')
  })

  it('a new stamp with nothing printable on it is not made', async () => {
    const t = await turn('شركة النور', { text: ['شركة النور'] }, { tmpl: 'written', levels: [1] })
    expect(t.outcome).toBe('none')
    expect(t.form).toBeNull()
    expect(t.left).toEqual(['شركة', 'النور'])
  })
})

describe('the message against the stamp', () => {
  it('a content word of the message that station 1 dropped is reported', async () => {
    const msg = 'חותמת לאורי גל, גנן, 050-1112233, "הגן הקסום", orly@gan.co.il'
    const t = await turn(msg, { text: ['אורי גל', 'גנן'] }, { tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' } })
    expect(t.left).toEqual(['050-1112233', 'הגן', 'הקסום', 'orly@gan.co.il'])
    expect(t.say).toContain('לא נכנס לחותמת: 050-1112233, הגן, הקסום, orly@gan.co.il.')
  })

  it('a dictated number station 1 dropped is reported as one', async () => {
    const t = await turn('רינת שלו, אדריכלית, 054 712 34 56', { text: ['רינת שלו', 'אדריכלית'] }, { tmpl: 'licensed', slots: { name: 'רינת שלו', profession: 'אדריכלית' } })
    expect(t.left).toEqual(['054 712 34 56'])
  })

  it('a dropped number is reported on a look turn too', async () => {
    const prev = cleanForm({ tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' } })
    const t = await turn('בירוק, ותוסיף 050-1112233', { look: { color: 'green' } }, undefined, prev)
    expect(t.outcome).toBe('look')
    expect(t.left).toEqual(['050-1112233'])
  })

  it('chat words are not reported', async () => {
    const msg = 'היי שלום! מה שלומך? אני צריך חותמת בבקשה, פתחתי משרד חדש. השם שלי אורי גל, אני גנן. אם אפשר עד מחר, תודה רבה!!'
    const t = await turn(msg, { text: ['אורי גל', 'גנן'] }, { tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' } })
    expect(t.left).toEqual([])
    expect(t.say).not.toContain('לא נכנס')
  })

  it('a list number, a size and a short number are not reported', async () => {
    const msg = '1. חותמת מלבנית 58x22 תוך 3 ימים, ב-90 מעלות לא צריך: אורי גל, גנן'
    const t = await turn(msg, { text: ['אורי גל', 'גנן'], look: { size: '58x22' } }, { tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' } })
    expect(t.left).toEqual([])
  })

  it('a detail the customer removed is not reported', async () => {
    const prev = cleanForm({ tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' }, tail: { phones: ['050-1112233'] } })
    const t = await turn('תוריד את הטלפון 050-1112233', { text: ['אורי גל', 'גנן'] }, { tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' } }, prev)
    expect(lines(t)).toEqual(['אורי גל', 'גנן'])
    expect(t.left).toEqual([])
  })

  it('a word station 1 kept and station 2 left out is named once, by check B', async () => {
    const t = await turn('חותמת לאורי גל, גנן, 050-1112233', { text: ['אורי גל', 'גנן', '050-1112233'] }, { tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' } })
    expect(t.left).toEqual(['050-1112233'])
  })
})
