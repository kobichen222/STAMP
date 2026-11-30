// an ATTACHED DRAWING: a logo, a signature or a finished stamp file the customer attached on the card. NOT a 'use server'
// file - server-internal, and pure: nothing here reads the store (art-store.ts does).
// the drawing is filled path data normalised to width 1 (the convention of src/server/logo-trace.ts and of the
// editor's vectorise), with ratio = height / width. it never travels inside the form: the form holds only its key (the
// first 32 hex chars of the sha256 of the path data), and the drawing is kept in the site's store under that key, so the
// same form always draws the same stamp. the drawer is synchronous: it reads the drawing from the cache below, which is
// filled only from the store (art-store.ts ensureArt). a key that is not in the cache draws no mark, and the stamp is
// not orderable (ART_LOST) - never a stamp silently without its logo
import crypto from 'node:crypto'
import { bboxOf, parseSvgPath, pathPoints, type Path } from '@/designer/geometry'

export type Art = { d: string; ratio: number }

// what the customer is told
export const ART_LOST = 'הלוגו לא נמצא: צרפו אותו שוב.'
export const ART_TYPE = 'פורמט לא נתמך. אפשר להעלות PNG, JPG, SVG או PDF' // the editor's own sentence (designer/logo.ts)
export const ART_UNREADABLE = 'לא הצלחנו לקרוא את הקובץ. נסו קובץ אחר.'
export const ART_DENSE = 'הקובץ מורכב מדי. נסו גרסה פשוטה יותר שלו.'

// the stored path data, compact: over it the upload is refused. the card's answer carries the stamp's svg once per
// listed style, so this bounds what one card weighs
export const MAX_ART = 250_000
const MAX_RAW = 4_000_000 // path data as it comes in, before it is made compact
const RATIO: [number, number] = [1 / 30, 30] // the flattest and the tallest drawing taken
const BOX_TOL = 0.01 // how far a sent path may stray out of its 0..1 x 0..ratio box (rounding)
const CACHE = 400 // drawings kept in memory, the least recently drawn dropped first

const KEY = /^[0-9a-f]{32}$/

export function isArtKey(v: unknown): v is string {
  return typeof v === 'string' && KEY.test(v)
}

// the key of a drawing: content addressed, so the same drawing is always the same key
export function artKey(d: string): string {
  return crypto.createHash('sha256').update(d).digest('hex').slice(0, 32)
}

// ---- the cache the drawer reads ----

const cache = new Map<string, Art>()

// the drawing of a key, when it is loaded. a read keeps it among the recent ones
export function artOf(key: string): Art | null {
  const a = cache.get(key)
  if (!a) return null
  cache.delete(key)
  cache.set(key, a)
  return a
}

// for art-store.ts only: a drawing read from the store, or just written to it
export function keepArt(key: string, art: Art) {
  cache.delete(key)
  cache.set(key, art)
  while (cache.size > CACHE) cache.delete(cache.keys().next().value!)
}

// the form names a drawing that is not loaded: it is drawn without it, and must not be ordered
export function lostArt(form: { art: string }): boolean {
  return !!form.art && !artOf(form.art)
}

// a record as the store gave it back -> the drawing, or null when it is not one (or not the drawing of this key)
export function readArt(raw: unknown, key: string): Art | null {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const { d, ratio } = r
  if (typeof d !== 'string' || !d || d.length > MAX_ART || typeof ratio !== 'number' || !(ratio >= RATIO[0] && ratio <= RATIO[1])) return null
  return artKey(d) === key ? { d, ratio } : null
}

// ---- a drawing from the outside ----

// a number with at most k decimals and no leading zero (.1234)
function num(v: number, k: number) {
  const f = 10 ** k
  const r = Math.round(v * f) / f
  return (Object.is(r, -0) ? '0' : String(r)).replace(/^(-?)0\./, '$1.')
}

// the path data written compactly: absolute commands, k decimals. normalised to width 1, 4 decimals is ~0.003 mm on a
// 30 mm logo
function compact(path: Path, k: number) {
  const out: string[] = []
  const pt = (p: [number, number]) => `${num(p[0], k)} ${num(p[1], k)}`
  for (const c of path) {
    if (c.t === 'Z') out.push('Z')
    else if (c.t === 'C') out.push(`C${pt(c.c1)} ${pt(c.c2)} ${pt(c.p)}`)
    else out.push(`${c.t}${pt(c.p)}`)
  }
  return out.join('').replace(/ -/g, '-')
}

// any filled path -> the drawing: moved to its own box, scaled to width 1, written compactly (4 decimals, or 3 when 4
// is over the bound). a string = why it is refused
export function normalised(path: Path): Art | string {
  if (!path.length || path[0].t !== 'M') return ART_UNREADABLE
  const pts = pathPoints(path)
  if (!pts.length || !pts.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return ART_UNREADABLE
  const b = bboxOf(pts)
  const w = b.maxX - b.minX
  const h = b.maxY - b.minY
  if (!(w > 0) || !(h > 0)) return ART_UNREADABLE
  const ratio = h / w
  if (ratio < RATIO[0] || ratio > RATIO[1]) return ART_UNREADABLE
  const k = 1 / w
  const at = (p: [number, number]): [number, number] => [(p[0] - b.minX) * k, (p[1] - b.minY) * k]
  const unit: Path = path.map((c) => (c.t === 'Z' ? c : c.t === 'C' ? { t: 'C', c1: at(c.c1), c2: at(c.c2), p: at(c.p) } : { t: c.t, p: at(c.p) }))
  for (const digits of [4, 3]) {
    const d = compact(unit, digits)
    if (d.length <= MAX_ART) return { d, ratio: Number(ratio.toFixed(6)) }
  }
  return ART_DENSE
}

// path data sent from the browser (a clean, fill-only SVG the editor's pipeline turned into outlines): it must parse,
// hold fill geometry only (commands, numbers), and lie inside its 0..1 x 0..ratio box. a string = why it is refused
export function artFromPath(d: unknown, ratio: unknown): Art | string {
  if (typeof d !== 'string' || !d.trim()) return ART_UNREADABLE
  if (d.length > MAX_RAW) return ART_DENSE
  if (typeof ratio !== 'number' || !(ratio >= RATIO[0] && ratio <= RATIO[1])) return ART_UNREADABLE
  if (!/^[MmLlHhVvCcSsQqTtAaZz0-9eE.,+\-\s]+$/.test(d)) return ART_UNREADABLE
  const path = parseSvgPath(d)
  if (!path.length || path[0].t !== 'M') return ART_UNREADABLE
  const pts = pathPoints(path)
  if (!pts.length || !pts.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return ART_UNREADABLE
  const b = bboxOf(pts)
  if (b.minX < -BOX_TOL || b.minY < -BOX_TOL || b.maxX > 1 + BOX_TOL || b.maxY > ratio + BOX_TOL) return ART_UNREADABLE
  return normalised(path)
}
