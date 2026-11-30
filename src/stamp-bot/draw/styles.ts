// the STYLES of every kind: one structure per kind (the stamp as it is drawn: the same rows, no ornament), and a style
// is a record of the proportion numbers it is drawn with - never a layout of its own. the first style of a kind is its
// default: '' and its id draw the same stamp. pure data with no runtime import, so form.ts can clean a look id with it
// and the shapes read their numbers from it
import type { Kind } from '../kinds'

// [tight, full]: a design drawn at k = 1 is full, at k = 0 tight (rect.ts)
export type Pair = [number, number]

// a rect style. start = how full the design is laid first (1 = full, eased toward tight only as far as it takes to
// keep the details readable; 0 = laid at its tight end). head = the head's place in the hierarchy, in heights of a
// detail line. over = how much bigger than the lines of each class under it the head stays. lead = the gap between
// two lines, in font sizes. grow = a detail row (slots id, contact, extra) is broken into one more row while that makes
// the smallest detail letter clearly taller (rect.ts grown)
export type RectStyle = {
  id: string
  label: string
  hint: string // what the style is, for the model (prompt.ts)
  start: number
  head: Pair
  over: { sub: Pair; role: Pair; detail: Pair; top: Pair }
  lead: number
  grow: boolean
}

export const RECT_STYLES: RectStyle[] = [
  {
    id: 'classic',
    label: 'רגיל',
    hint: 'the default: the top line big, the lines under it smaller',
    start: 1,
    head: [1.25, 1.5],
    over: { sub: [1.05, 1.18], role: [1.03, 1.14], detail: [1.05, 1.25], top: [1.1, 1.3] },
    lead: 0.46,
    grow: false,
  },
  {
    // measured on a scratch copy of rect.ts and chosen by the owner (2026-11-30)
    id: 'even',
    label: 'מאוזן',
    hint: 'the top line smaller and the lines under it bigger, a long detail line broken in two',
    start: 0,
    head: [1.15, 1.5],
    over: { sub: [1.03, 1.18], role: [1.02, 1.14], detail: [1.05, 1.25], top: [1.1, 1.3] },
    lead: 0.42,
    grow: true,
  },
]

export type StyleInfo = { id: string; label: string; hint: string }

const only = (id: string): StyleInfo[] => [{ id, label: 'רגיל', hint: 'the only style of the kind' }]

// the ids are the default looks of before the styles (a cart line is pinned to the look it came out in)
export const STYLES: Record<Kind, StyleInfo[]> = {
  rect: RECT_STYLES.map(({ id, label, hint }) => ({ id, label, hint })),
  round: only('modern'),
  square: only('single'),
  status: only('double'),
}

// a look id as a form keeps it: a style of the kind, or '' (the default) for anything else - a look that no longer
// exists among them
export function styleOf(kind: Kind, look: string): string {
  return STYLES[kind].some((s) => s.id === look) ? look : ''
}
