// the attached drawings (art.ts) in the site's store, and the upload. NOT a 'use server' file - server-internal.
// a drawing is kept as a small JSON file of the store (putFile / getFile, on every back end) under its key, never
// deleted for now. the drawer reads drawings from the in-memory cache only, so EVERY async entry point that may draw
// calls loadArt with the raw form first: the server actions (api.ts), a turn (serve.ts), "continue to order"
// (api.ts orderLines), the checkout (orders/service.ts createOrder) and the workshop (workshop/trace.ts)
import zlib from 'node:zlib'
import { parseSvgPath } from '@/designer/geometry'
import { traceBitmap } from '@/server/logo-trace'
import { getStore } from '@/server/store'
import { ART_DENSE, ART_TYPE, ART_UNREADABLE, artFromPath, artKey, artOf, isArtKey, keepArt, normalised, readArt, type Art } from './art'

const MAX_FORM = 8000 // as card.ts reads a form
const MAX_SIDE = 2000 // px: the browser sends its cleaned PNG at 1600 at most (designer/logo.ts processLogo)
const MAX_TRACE = 4_000_000 // the traced path data, before it is made compact

const fileOf = (key: string) => `stamp-bot/art/${key}.json`

// a drawing stored, and kept in the cache. returns its key
export async function saveArt(art: Art): Promise<string> {
  const key = artKey(art.d)
  await getStore().putFile(fileOf(key), JSON.stringify(art), 'application/json')
  keepArt(key, art)
  return key
}

// the drawing of a key loaded into the cache from the store. false = no such key, or no such drawing
export async function ensureArt(key: unknown): Promise<boolean> {
  if (!isArtKey(key)) return false
  if (artOf(key)) return true
  try {
    const f = await getStore().getFile(fileOf(key))
    const art = f ? readArt(JSON.parse(Buffer.from(f.data).toString('utf8')), key) : null
    if (!art) return false
    keepArt(key, art)
    return true
  } catch {
    return false
  }
}

// THE helper every async entry point calls before it draws: the raw form (an object, or its JSON as the browser and a
// stored line carry it) -> its attached drawing loaded, when it names one. never throws; a drawing that cannot be
// loaded leaves the form not orderable (art.ts ART_LOST)
export async function loadArt(form: unknown): Promise<void> {
  let raw: unknown = form
  if (typeof form === 'string') {
    if (form.length > MAX_FORM) return
    try {
      raw = JSON.parse(form)
    } catch {
      return
    }
  }
  const key = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).art : undefined
  if (key) await ensureArt(key)
}

// ---- the upload ----

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }

// a PNG within the tracer's limits (server/logo-trace.ts decodePng: 8 bit, not interlaced), its pixels no larger than
// MAX_SIDE and its data inflating to exactly what they need - checked before the tracer inflates it. a string = why not
function pngCheck(buf: Buffer): true | string {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(SIGNATURE)) return ART_TYPE
  if (buf.readUInt32BE(8) !== 13 || buf.toString('ascii', 12, 16) !== 'IHDR') return ART_UNREADABLE
  const w = buf.readUInt32BE(16)
  const h = buf.readUInt32BE(20)
  const depth = buf[24]
  const channels = CHANNELS[buf[25]]
  if (!w || !h || w > MAX_SIDE || h > MAX_SIDE || depth !== 8 || !channels || buf[28] !== 0) return ART_UNREADABLE
  const idat: Buffer[] = []
  for (let off = 8; off + 8 <= buf.length; ) {
    const len = buf.readUInt32BE(off)
    const kind = buf.toString('ascii', off + 4, off + 8)
    if (off + 12 + len > buf.length) return ART_UNREADABLE
    if (kind === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len))
    if (kind === 'IEND') break
    off += 12 + len
  }
  const need = (w * channels + 1) * h
  try {
    const raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: need })
    return raw.length === need ? true : ART_UNREADABLE
  } catch {
    return ART_UNREADABLE
  }
}

// the cleaned PNG traced to outlines by the site's own tracer, then made a drawing
async function artFromPng(dataUrl: string): Promise<Art | string> {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
  if (!m) return ART_TYPE
  const buf = Buffer.from(m[1], 'base64')
  const ok = pngCheck(buf)
  if (ok !== true) return ok
  let d: string | null = null
  try {
    d = await traceBitmap(buf)
  } catch {
    d = null
  }
  if (!d) return ART_UNREADABLE
  if (d.length > MAX_TRACE) return ART_DENSE
  return normalised(parseSvgPath(d))
}

// what the art route receives (already cleaned in the browser by designer/logo.ts): { png } = the cleaned PNG as a data
// url, { d, ratio } = the outlines of a clean fill-only SVG. -> the stored drawing's key and ratio, or the Hebrew
// sentence why it was refused
export async function uploadArt(body: unknown): Promise<{ key: string; ratio: number } | { err: string }> {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const art = typeof b.png === 'string' ? await artFromPng(b.png) : typeof b.d === 'string' ? artFromPath(b.d, b.ratio) : ART_TYPE
  if (typeof art === 'string') return { err: art }
  try {
    return { key: await saveArt(art), ratio: art.ratio }
  } catch {
    return { err: ART_UNREADABLE }
  }
}
