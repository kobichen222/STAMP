// Fixed forms in every kind, size choice and style, with none of the product fields (on, family) set. Their drawings
// were hashed with the drawer as it was before the form carried a product (2026-11-30): a form with none of the new
// fields must keep drawing the very same svg (tests/stamp-bot-families.test.ts).
const PHONE = { label: '', number: '031234567' };
const MOBILE = { label: '', number: '0501234567' };
const ADDRESS = "רח' הדוגמה 1, תל אביב";

export const FIXED: Record<string, Record<string, unknown>> = {
  // rect: the automatic walk, a pinned size, the frame toggle, an icon
  'rect lawyer auto': { tmpl: 'lawyer', kind: 'rect', slots: { name: 'דוד לוי', license: '48213' }, tail: { address: 'הרצל 12 תל אביב' } },
  'rect classic framed': { tmpl: 'business', kind: 'rect', frame: 'single', slots: { name: 'פרחי העמק', description: 'משלוחי פרחים' }, tail: { address: 'עפולה' } },
  'rect icon left 38x14': { tmpl: 'doctor', kind: 'rect', size: '38x14', icon: 'tooth', iconPos: 'left', slots: { name: 'רון שלו', specialty: 'רופא שיניים' } },
  'rect long 75x36': { tmpl: 'company', kind: 'rect', size: '75x36', slots: { name: 'חברה לדוגמה ישראל בע"מ', signer: 'אבי כהן', position: 'מנכ"ל', number: '512345679' }, tail: { address: ADDRESS, phones: [PHONE, MOBILE], email: 'office@example.co.il' } },
  'rect dense pinned 38x14': { tmpl: 'written', kind: 'rect', size: '38x14', written: [1, 2, 3, 4, 5, 6].map((i) => ({ text: `שורה מספר ${i} של הטקסט`, level: 3 })) },
  // round: the automatic walk, an icon on the ring and in the center, a pinned size
  'round company modern': { tmpl: 'company', kind: 'round', slots: { name: 'חברה לדוגמה בע"מ', number: '512345679' }, tail: { phones: [PHONE] } },
  'round icon sides': { tmpl: 'business', kind: 'round', icon: 'scales', iconPos: 'sides', slots: { name: "משרד עו\"ד כהן ושות'" }, tail: { phones: [PHONE] } },
  'round icon center 30x30': { tmpl: 'business', kind: 'round', size: '30x30', icon: 'tooth', iconPos: 'center', slots: { name: 'מרפאת השקד' } },
  // square: the automatic walk
  'square employee auto': { tmpl: 'employee', kind: 'square', slots: { name: 'דנה לוי', position: 'ממונת בטיחות', org: 'חברה לדוגמה בע"מ' } },
  // status: the word, a field
  'status paid with a date': { tmpl: 'status', slots: { word: 'שולם' }, fields: ['תאריך'] },
};

// the forms of FIXED that asked for a look the styles stage removed (the side bar, two columns, the rule under the
// head, the double frame, the seal's and the square's alternates): their look is cleaned to the default now, and they
// draw what the same form draws with no look (tests/stamp-bot-styles.test.ts)
export const REMOVED: Record<string, Record<string, unknown>> = {
  'rect licensed 58x22 rule': { tmpl: 'licensed', kind: 'rect', size: '58x22', look: 'rule', slots: { name: 'נועה בר', profession: 'אדריכלית' }, tail: { phones: [PHONE] } },
  'rect company split': { tmpl: 'company', kind: 'rect', look: 'split', slots: { name: 'חברה לדוגמה בע"מ', number: '512345679' }, tail: { phones: [PHONE, MOBILE] } },
  'rect written bar': { tmpl: 'written', kind: 'rect', look: 'bar', written: [{ text: 'מהספרים של נועם ברק', level: 1 }, { text: 'נא להחזיר', level: 3 }] },
  'rect frame': { tmpl: 'business', kind: 'rect', look: 'frame', slots: { name: 'פרחי העמק', description: 'משלוחי פרחים' }, tail: { address: 'עפולה' } },
  'rect double serif': { tmpl: 'employee', kind: 'rect', look: 'double', font: 'serif', slots: { name: 'משה לוי', position: 'מנהל רכש', org: 'חברה לדוגמה בע"מ' } },
  'round lawyer 50x50 classic': { tmpl: 'lawyer', kind: 'round', size: '50x50', look: 'classic', slots: { name: 'אבי כהן', license: '12345' }, tail: { address: ADDRESS } },
  'round written clean': { tmpl: 'written', kind: 'round', look: 'clean', written: [{ text: 'עמותת אור לילדים', level: 1 }, { text: 'ירושלים', level: 3 }] },
  'square licensed 40x40 double': { tmpl: 'licensed', kind: 'square', size: '40x40', look: 'double', slots: { name: 'משה לוי', profession: 'יועץ מס', license: '12345' }, tail: { address: ADDRESS, phones: [PHONE] } },
  'status received 58x22 single': { tmpl: 'status', size: '58x22', look: 'single', slots: { word: 'התקבל' } },
};
