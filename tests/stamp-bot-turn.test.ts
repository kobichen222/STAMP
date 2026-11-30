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

// A: every free-text value prints in the customer's own characters, whatever the model re-joined. B: an address never
// keeps the letter that tied it to the sentence. both are code, so the same message always prints the same way
describe('the customer\'s own characters', () => {
  const FIRM = "חותמת למשרד עורכי הדין לוי, פרץ ושות', תל אביב"

  it('a value re-joined without its comma gets the customer\'s comma back', async () => {
    const t = await turn(FIRM, { text: ["משרד עורכי הדין לוי פרץ ושות'", 'תל אביב'] }, { tmpl: 'business', slots: { name: "משרד עורכי הדין לוי פרץ ושות'" }, tail: { address: 'תל אביב' } })
    expect(t.form!.slots.name).toBe("משרד עורכי הדין לוי, פרץ ושות'")
    expect(lines(t)).toEqual(["משרד עורכי הדין לוי, פרץ ושות'", 'תל אביב']) // the comma after ושות' is an edge mark: out
    expect(t.left).toEqual([])
  })

  it('on the written route and its fallback too', async () => {
    const w = await turn(FIRM, { text: ["משרד עורכי הדין לוי פרץ ושות'", 'תל אביב'] }, { tmpl: 'written', levels: [1, 3] })
    expect(lines(w)).toEqual(["משרד עורכי הדין לוי, פרץ ושות'", 'תל אביב'])
    const f = await turn(FIRM, { text: ["משרד עורכי הדין לוי פרץ ושות'", 'תל אביב'] }, { tmpl: 'none' })
    expect(lines(f)).toEqual(["משרד עורכי הדין לוי, פרץ ושות'", 'תל אביב'])
  })

  it('a dash, a dot and inner quote marks come back', async () => {
    const dash = await turn('טל-אור הנדסה בע"מ, ח"פ 514332108', { text: ['טל אור הנדסה בע"מ', 'ח"פ 514332108'] }, { tmpl: 'company', slots: { name: 'טל אור הנדסה בע"מ', number: '514332108' } })
    expect(dash.form!.slots.name).toBe('טל-אור הנדסה בע"מ')
    const dot = await turn('חותמת לעסק י. ש. גרפיקה, עיצוב גרפי', { text: ['י ש גרפיקה', 'עיצוב גרפי'] }, { tmpl: 'business', slots: { name: 'י ש גרפיקה', description: 'עיצוב גרפי' } })
    expect(dot.form!.slots.name).toBe('י. ש. גרפיקה')
    // the quote opened inside the name takes its closing mark from just outside it
    const quoted = await turn('חותמת לבית הספר "אורות" רמת גן', { text: ['בית הספר אורות', 'רמת גן'] }, { tmpl: 'business', slots: { name: 'בית הספר אורות' }, tail: { address: 'רמת גן' } })
    expect(lines(quoted)).toEqual(['בית הספר "אורות"', 'רמת גן'])
  })

  it('marks at the edges stay out, and a pair of quotation marks the model kept around a whole value goes', async () => {
    const t = await turn('חותמת: "פרחי הגליל", כרמיאל', { text: ['פרחי הגליל', 'כרמיאל'] }, { tmpl: 'business', slots: { name: 'פרחי הגליל' }, tail: { address: 'כרמיאל' } })
    expect(lines(t)).toEqual(['פרחי הגליל', 'כרמיאל'])
    const own = await turn('זהבי הובלות בע"מ, ח.פ. 514722362, "מובילים באמינות"', { text: ['זהבי הובלות בע"מ', 'ח.פ. 514722362', '"מובילים באמינות"'] }, { tmpl: 'company', slots: { name: 'זהבי הובלות בע"מ', number: '514722362' }, tail: { extra: ['"מובילים באמינות"'] } })
    expect(own.form!.tail.mid).toEqual(['מובילים באמינות']) // the pair wraps the whole line: it marks the slogan, it is not printed
  })

  it('a value that is not contiguous in any source is left as written', async () => {
    const t = await turn('חותמת: אורי (גנן) גל', { text: ['אורי גל'] }, { tmpl: 'written', levels: [1] })
    expect(lines(t)).toEqual(['אורי גל'])
  })

  it('a first word cut off its tying letter keeps the cut', async () => {
    const t = await turn('חותמת למרכז הקהילתי נווה-גן, ע.ר. 580412337', { text: ['מרכז הקהילתי נווה גן', 'ע.ר. 580412337'] }, { tmpl: 'nonprofit', slots: { name: 'מרכז הקהילתי נווה גן', number: '580412337' } })
    expect(t.form!.slots.name).toBe('מרכז הקהילתי נווה-גן')
  })

  it('two details joined across a line break the customer typed do not pull the break, or the comma before it, in', async () => {
    for (const msg of ["משרד עורכי הדין לוי\nפרץ ושות'\nתל אביב", "משרד עורכי הדין לוי,\nפרץ ושות'\nתל אביב"]) {
      const t = await turn(msg, { text: ["משרד עורכי הדין לוי פרץ ושות'", 'תל אביב'] }, { tmpl: 'business', slots: { name: "משרד עורכי הדין לוי פרץ ושות'" }, tail: { address: 'תל אביב' } })
      expect(t.form!.slots.name).toBe("משרד עורכי הדין לוי פרץ ושות'")
    }
  })

  it('number slots and phones are not touched', async () => {
    const t = await turn('אורן ייזום בע"מ, ח.פ. 516 - 903 - 119, טל 03 - 9012345', { text: ['אורן ייזום בע"מ', 'ח.פ. 516 903 119', 'טל 03 9012345'] }, { tmpl: 'company', slots: { name: 'אורן ייזום בע"מ', number: '516 903 119' }, tail: { phones: [ph('03 9012345')] } })
    expect(t.form!.slots.number).toBe('516 903 119')
    expect(t.form!.tail.phones).toEqual([ph('03 9012345')])
    expect(lines(t)).toEqual(['אורן ייזום בע"מ', 'ח.פ. 516903119', 'טל. 03-9012345'])
  })

  it('the lines on the stamp come before an older message: a name the customer edited by hand stays as edited', async () => {
    const prev = cleanForm({ tmpl: 'business', slots: { name: "משרד עורכי הדין לוי פרץ ושות'" }, tail: { address: 'תל אביב' } })
    const history: Msg[] = [{ role: 'user', text: FIRM }, { role: 'ai', text: 'הכנתי חותמת בתבנית "עסק".' }]
    const t = await turn('תוסיף טלפון 03-5551234', { text: ["משרד עורכי הדין לוי פרץ ושות'", 'תל אביב', 'טלפון 03-5551234'] }, { tmpl: 'business', slots: { name: "משרד עורכי הדין לוי פרץ ושות'" }, tail: { address: 'תל אביב', phones: [ph('03-5551234')] } }, prev, history)
    expect(t.form!.slots.name).toBe("משרד עורכי הדין לוי פרץ ושות'")
  })

  it('an address opening with a tying letter on a label word loses the letter, however the model cut it', async () => {
    const msg = 'חותמת לועד הבית ברחוב הגפן 12 רמת גן'
    for (const address of ['ברחוב הגפן 12 רמת גן', 'רחוב הגפן 12 רמת גן']) {
      const t = await turn(msg, { text: ['ועד הבית ברחוב הגפן 12 רמת גן'] }, { tmpl: 'vaad', tail: { address } })
      expect(lines(t)).toEqual(['ועד הבית', 'רחוב הגפן 12 רמת גן'])
      expect(t.left).toEqual([])
    }
    const short = await turn("ועד הבית וברח' הגפן 12", { text: ["ועד הבית וברח' הגפן 12"] }, { tmpl: 'vaad', tail: { address: "וברח' הגפן 12" } })
    expect(short.form!.tail.address).toBe("רח' הגפן 12")
  })

  it('a first word that is not a label word keeps its letter: בן יהודה, באר שבע, בית הכרם', async () => {
    for (const address of ['בן יהודה 5 תל אביב', 'באר שבע', 'בית הכרם 3 ירושלים']) {
      const t = await turn(`ועד הבית, ${address}`, { text: ['ועד הבית', address] }, { tmpl: 'vaad', tail: { address } })
      expect(t.form!.tail.address).toBe(address)
    }
  })

  it('only the address: a free line opening with בדרך is a slogan and keeps its letter', async () => {
    const t = await turn('פרחי העמק, בדרך הנכונה', { text: ['פרחי העמק', 'בדרך הנכונה'] }, { tmpl: 'business', slots: { name: 'פרחי העמק' }, tail: { extra: ['בדרך הנכונה'] } })
    expect(lines(t)).toEqual(['פרחי העמק', 'בדרך הנכונה'])
  })

  it('an old form passing through a look-only turn is not rewritten', async () => {
    const old = cleanForm({ tmpl: 'business', slots: { name: "משרד עורכי הדין לוי פרץ ושות'" }, tail: { address: 'ברחוב הגפן 12 רמת גן' } })
    const history: Msg[] = [{ role: 'user', text: "חותמת למשרד עורכי הדין לוי, פרץ ושות', ברחוב הגפן 12 רמת גן" }]
    const t = await turn('תעשה את זה אדום', { look: { color: 'red' } }, undefined, old, history)
    expect(t.outcome).toBe('look')
    expect(t.form!.slots).toEqual(old.slots)
    expect(t.form!.tail).toEqual(old.tail)
  })
})

// C: the words that only say whose or what the stamp is for are taken off station 1's lines by code, so the same
// message prints the same way in every run (the owner's conventions of 2026-11-29, check.ts forWhom). every rule both
// ways: the word goes where it is chat, the same word stays where it is part of the name
describe('who the stamp is for', () => {
  it('a word right before שלי / שלנו that station 1 glued to the name goes', async () => {
    const salon = await turn('חותמת למספרה שלי "תלתלים", רחוב הנשיא 8 עפולה, 04-6591122', { text: ['מספרה תלתלים', 'רחוב הנשיא 8 עפולה', '04-6591122'] }, { tmpl: 'business', slots: { name: 'תלתלים' }, tail: { address: 'רחוב הנשיא 8 עפולה', phones: [ph('04-6591122')] } })
    expect(salon.text).toEqual(['תלתלים', 'רחוב הנשיא 8 עפולה', '04-6591122'])
    expect(salon.requests[0]).not.toContain('מספרה') // station 2 never sees the word
    expect(lines(salon)).toEqual(['תלתלים', 'רחוב הנשיא 8 עפולה', 'טל. 04-6591122'])
    expect(salon.left).toEqual([])
    const shop = await turn('צריך חותמת לחנות שלנו: ממתקי הדר, 052-6611223', { text: ['חנות ממתקי הדר', '052-6611223'] }, { tmpl: 'business', slots: { name: 'ממתקי הדר' }, tail: { phones: [ph('052-6611223')] } })
    expect(shop.text).toEqual(['ממתקי הדר', '052-6611223'])
    const name = await turn('השם שלי אבי מזרחי, רואה חשבון', { text: ['השם אבי מזרחי', 'רואה חשבון'] }, { tmpl: 'licensed', slots: { name: 'אבי מזרחי', profession: 'רואה חשבון' } })
    expect(name.text).toEqual(['אבי מזרחי', 'רואה חשבון']) // אבי is the name here, and stays
  })

  it('a line of only the owned word goes', async () => {
    const t = await turn('חותמת לחנות שלי "סבון וקצף", טלפון 054-3322110', { text: ['חנות', 'סבון וקצף', 'טלפון 054-3322110'] }, { tmpl: 'business', slots: { name: 'סבון וקצף' }, tail: { phones: [ph('054-3322110')] } })
    expect(t.text).toEqual(['סבון וקצף', 'טלפון 054-3322110'])
    expect(lines(t)).toEqual(['סבון וקצף', 'טל. 054-3322110'])
  })

  it('the whole run the stamp is for goes when its first word lost the tying letter', async () => {
    const t = await turn('חותמת לבית הקפה שלי "בוקר טוב", 03-5170099', { text: ['בית הקפה בוקר טוב', '03-5170099'] }, { tmpl: 'business', slots: { name: 'בוקר טוב' }, tail: { phones: [ph('03-5170099')] } })
    expect(t.text).toEqual(['בוקר טוב', '03-5170099'])
  })

  it('only the owned word, when the line copies its first word as typed', async () => {
    const glued = await turn('חותמת: לעילוי נשמת סבתא שלי רחל בת שרה ז"ל', { text: ['לעילוי נשמת סבתא רחל בת שרה ז"ל'] }, { tmpl: 'written', levels: [1] })
    expect(glued.text).toEqual(['לעילוי נשמת רחל בת שרה ז"ל'])
    const split = await turn('חותמת: לעילוי נשמת סבתא שלי, רחל בת שרה ז"ל', { text: ['לעילוי נשמת סבתא', 'רחל בת שרה ז"ל'] }, { tmpl: 'written', levels: [1, 2] })
    expect(lines(split)).toEqual(['לעילוי נשמת', 'רחל בת שרה ז"ל'])
  })

  it('stays: the same word inside the quoted name', async () => {
    const t = await turn('חותמת למספרה שלי "מספרה תלתלים", עפולה', { text: ['מספרה תלתלים', 'עפולה'] }, { tmpl: 'business', slots: { name: 'מספרה תלתלים' }, tail: { address: 'עפולה' } })
    expect(t.text).toEqual(['מספרה תלתלים', 'עפולה'])
  })

  it('stays: a possessive inside quotation marks, or copied with its word, is the name\'s', async () => {
    for (const text of [['חנות הפינה שלי', 'חיפה'], ['הפינה', 'חיפה']]) {
      const t = await turn('חותמת לחנות "הפינה שלי", חיפה', { text }, { tmpl: 'written', levels: [1, 3] })
      expect(t.text).toEqual(text)
    }
    const own = await turn('חותמת לדלת: הבית שלנו, משפחת כהן', { text: ['הבית שלנו', 'משפחת כהן'] }, { tmpl: 'written', levels: [1, 2] })
    expect(own.text).toEqual(['הבית שלנו', 'משפחת כהן'])
  })

  it('stays: שלו is a surname too, never read as a possessive', async () => {
    const t = await turn('חותמת לרינת שלו אדריכלית', { text: ['רינת אדריכלית'] }, { tmpl: 'licensed', slots: { name: 'רינת', profession: 'אדריכלית' } })
    expect(t.text).toEqual(['רינת אדריכלית'])
  })

  it('stays: a line that is on the stamp before', async () => {
    const prev = cleanForm({ tmpl: 'business', slots: { name: 'מספרה תלתלים' } })
    const t = await turn('תוסיף טלפון 04-6591122 למספרה שלי', { text: ['מספרה תלתלים', 'טלפון 04-6591122'] }, { tmpl: 'business', slots: { name: 'מספרה תלתלים' }, tail: { phones: [ph('04-6591122')] } }, prev)
    expect(t.text).toEqual(['מספרה תלתלים', 'טלפון 04-6591122'])
  })

  it('a company the stamp is for ("לחברת") loses the company word when its own name carries the legal form', async () => {
    const a = await turn('חותמת לחברת אלון שיווק בע"מ, ח.פ. 516234879', { text: ['חברת אלון שיווק בע"מ', 'ח.פ. 516234879'] }, { tmpl: 'company', slots: { name: 'אלון שיווק בע"מ', number: '516234879' } })
    expect(a.text).toEqual(['אלון שיווק בע"מ', 'ח.פ. 516234879'])
    expect(lines(a)).toEqual(['אלון שיווק בע"מ', 'ח.פ. 516234879'])
    expect(a.left).toEqual([])
    const b = await turn('צריך חותמת לחברת Blue Wave Ltd ח.פ. 516274156', { text: ['חברת Blue Wave Ltd', 'ח.פ. 516274156'] }, { tmpl: 'company', slots: { name: 'Blue Wave Ltd', number: '516274156' } })
    expect(b.text).toEqual(['Blue Wave Ltd', 'ח.פ. 516274156'])
  })

  it('stays: the company word typed as the start of the name, a name with no legal form, another kind word', async () => {
    for (const [msg, text] of [
      ['חברת הנמל הצפוני בע"מ\nח.פ. 514772037', ['חברת הנמל הצפוני בע"מ', 'ח.פ. 514772037']],
      ['חותמת: חברת הנמל הצפוני בע"מ, ח.פ. 514772037', ['חברת הנמל הצפוני בע"מ', 'ח.פ. 514772037']],
      ['חותמת לחברת השקעות גבעה, ח.פ. 514772037', ['חברת השקעות גבעה', 'ח.פ. 514772037']],
      ['חותמת לעמותת קשת הלב, ע.ר. 580412757', ['עמותת קשת הלב', 'ע.ר. 580412757']],
    ] as const) {
      const t = await turn(msg, { text: [...text] }, { tmpl: 'written', levels: [1, 3] })
      expect(t.text).toEqual(text)
    }
  })

  it('the guard on copying: a line glued from words apart in the message is kept as it is, and logged', async () => {
    const t = await turn('חותמת לאורי גל בבקשה, גנן', { text: ['אורי גל גנן'] }, { tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' } })
    expect(t.outcome).toBe('ok')
    expect(t.text).toEqual(['אורי גל גנן'])
    expect(t.why).toMatch(/extract: not copied in a row: אורי גל גנן/)
    // a line copied in a row, or an edit made of a word on the stamp and a word of the message, is not
    const copied = await turn('חותמת לאורי גל, גנן', { text: ['אורי גל', 'גנן'] }, { tmpl: 'licensed', slots: { name: 'אורי גל', profession: 'גנן' } })
    expect(copied.why).toBe('')
    const prev = cleanForm({ tmpl: 'licensed', slots: { name: 'דוד לוי', profession: 'גנן' } })
    const edit = await turn('תחליף את דוד לדני', { text: ['דני לוי', 'גנן'] }, { tmpl: 'licensed', slots: { name: 'דני לוי', profession: 'גנן' } }, prev)
    expect(edit.why).not.toMatch(/not copied/)
  })
})

describe('quotation marks around a whole value', () => {
  it('a pair that wraps the whole value goes, whichever way the model wrote it', async () => {
    const msg = 'חותמת למאפייה שלנו "לחם הבוקר", 08-6123456'
    for (const name of ['"לחם הבוקר"', 'לחם הבוקר']) {
      const t = await turn(msg, { text: [name, '08-6123456'] }, { tmpl: 'business', slots: { name }, tail: { phones: [ph('08-6123456')] } })
      expect(lines(t)).toEqual(['לחם הבוקר', 'טל. 08-6123456'])
    }
  })

  it('marks inside a value stay', async () => {
    const t = await turn('חותמת לבית הספר "אורות", חיפה', { text: ['בית הספר "אורות"', 'חיפה'] }, { tmpl: 'business', slots: { name: 'בית הספר "אורות"' }, tail: { address: 'חיפה' } })
    expect(lines(t)).toEqual(['בית הספר "אורות"', 'חיפה'])
    const two = await turn('חותמת: "אור" ו"צל"', { text: ['"אור" ו"צל"'] }, { tmpl: 'business', slots: { name: '"אור" ו"צל"' } })
    expect(lines(two)).toEqual(['"אור" ו"צל"'])
  })
})

describe('the frame asked in words', () => {
  const NOA = { tmpl: 'licensed', slots: { name: 'נועה בר', profession: 'אדריכלית' } }
  const placed = { tmpl: 'licensed', slots: NOA.slots }

  it('a new rect stamp with a frame', async () => {
    const t = await turn('חותמת ממוסגרת לנועה בר, אדריכלית', { text: ['נועה בר', 'אדריכלית'], look: { frame: 'single' } }, placed)
    expect(t.outcome).toBe('ok')
    expect([t.form!.kind, t.form!.frame]).toEqual(['rect', 'single'])
  })

  it('a stamp with a frame loses it, and only the look changed', async () => {
    const prev = cleanForm({ ...NOA, frame: 'single' })
    const t = await turn('תוריד את המסגרת', { look: { frame: 'none' } }, undefined, prev)
    expect(t.outcome).toBe('look')
    expect(t.form!.frame).toBe('none')
    expect(lines(t)).toEqual(['נועה בר', 'אדריכלית'])
  })

  it('a kind whose frame is its own ignores the key', async () => {
    const prev = cleanForm({ ...NOA, kind: 'round' })
    const t = await turn('עם מסגרת', { look: { frame: 'single' } }, undefined, prev)
    expect(t.form!.frame).toBe('')
    expect(t.outcome).not.toBe('look')
  })

  it('a change of text keeps the frame the stamp has', async () => {
    const prev = cleanForm({ ...NOA, frame: 'single' })
    const t = await turn('תוסיף טלפון 054-9876543', { text: ['נועה בר', 'אדריכלית', 'טל 054-9876543'] }, { ...placed, tail: { phones: [ph('054-9876543')] } }, prev)
    expect(t.outcome).toBe('ok')
    expect(t.form!.frame).toBe('single')
  })
})
