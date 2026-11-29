// The Hebrew words of the workshop page for the engine's codes: the flag names (counts and filters - the flag's own
// sentence comes from the server in flag.text), the outcomes of a turn, and the fields the evals compare.
import type { Outcome } from '@/stamp-bot/turn';
import type { FlagCode, FlagLevel } from '@/stamp-bot/workshop/types';
import type { TemplateInfo } from './model';

export const FLAG_NAMES: Record<FlagCode, string> = {
  'no-fit': 'אין מידה שמחזיקה',
  dense: 'צפוף מדי למידה',
  glyph: 'תווים שלא יודפסו',
  cut: 'טקסט שנחתך',
  placeholder: 'פרט חסר',
  'bad-number': 'מספר לא תקין',
  'no-product': 'אין מוצר במידה',
  'left-out': 'מילים בחוץ',
  refused: 'לא נוצרה חותמת',
  'small-letter': 'אות קטנה מדי',
  margin: 'קרוב מדי לשוליים',
  'rows-over-catalog': 'יותר שורות מהמובטח',
};

export const LEVEL_NAMES: Record<FlagLevel, string> = { error: 'תקלה', warn: 'אזהרה', info: 'לידיעה' };

export const OUTCOME_NAMES: Record<Outcome, string> = {
  ok: 'נוצרה חותמת',
  look: 'השתנה רק המראה',
  chat: 'הבוט שאל שאלה או ענה במילים',
  none: 'אין תבנית לסוג החותמת הזה',
  unread: 'הבוט לא הצליח לקרוא את ההודעה',
};

const GROUP_NAMES: Record<string, string> = {
  edge: 'מקרי קצה',
  look: 'מראה',
  size: 'מידה',
  written: 'כמו שנכתב',
  status: 'חותמת מצב',
  multi: 'כמה הודעות',
};

export function groupName(group: string, templates: TemplateInfo[]) {
  return GROUP_NAMES[group] ?? templates.find((t) => t.id === group)?.label ?? group;
}

const FIELD_NAMES: Record<string, string> = {
  outcome: 'התוצאה',
  tmpl: 'התבנית',
  template: 'התבנית',
  kind: 'סוג החותמת',
  size: 'המידה',
  look: 'המראה',
  font: 'הגופן',
  color: 'הצבע',
  icon: 'הסמל',
  frame: 'המסגרת',
  text: 'מה שהבוט קרא',
  left: 'המילים שבחוץ',
  lines: 'השורות',
  orderable: 'אפשר להזמין',
  flags: 'הדגלים',
  say: 'המשפט של הבוט',
  err: 'תקלה',
  written: 'השורות כמו שנכתבו',
  fields: 'שורות למילוי ביד',
  'tail.address': 'הכתובת',
  'tail.phones': 'הטלפונים',
  'tail.email': 'המייל',
  'tail.web': 'האתר',
  'tail.extra': 'שורות נוספות',
};

// 'slots.name' -> the slot's label in a template that has it; anything unknown stays as the run wrote it
export function fieldName(field: string, templates: TemplateInfo[]) {
  if (FIELD_NAMES[field]) return FIELD_NAMES[field];
  const m = /^slots?\.(\w+)$/.exec(field);
  if (m) {
    const label = templates.flatMap((t) => t.slots).find((s) => s.key === m[1])?.label;
    if (label) return `השדה "${label}"`;
  }
  return field;
}

// a compared value in words where the field has known words (an outcome, a template), else as written
export function valueText(field: string, value: string, templates: TemplateInfo[]) {
  if (value === '') return 'ריק';
  if (field === 'outcome' && value in OUTCOME_NAMES) return OUTCOME_NAMES[value as Outcome];
  if (field === 'tmpl' || field === 'template') return templates.find((t) => t.id === value)?.label ?? value;
  if (field === 'orderable') return value === 'true' ? 'כן' : value === 'false' ? 'לא' : value;
  return value;
}
