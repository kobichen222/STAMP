// the evals: every case of cases.ts through the real bot, turn after turn, with what each turn came out as checked
// against its `want`. the result is RUN_FILE (workshop/types.ts), rewritten after every finished case, so a run that is
// stopped still leaves a readable file; the workshop page shows it. a failed case never fails this process.
//   npm run evals                     every case, 3 at a time
//   EVALS_FILTER=edge,lawyer          only the cases whose group is one of the terms or whose name contains one
//   EVALS_JOBS=2                      cases in parallel (the bot keeps a small pool of CLI processes per prompt)
//   EVALS_DRY=1                       no model: a canned trace for every turn, written to run-dry.json beside RUN_FILE
// every turn goes through traceTurn (workshop/trace.ts) - the site's own turn - with the conversation built the way the
// home box builds it (components/home/StampBox.tsx): the customer's message carries the form as the customer sees it,
// the bot's answer carries the form of the stamp it returned
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { it } from 'vitest'
import { SHAPES } from '@/stamp-bot/draw'
import { badIds, cleanForm, oddIds, structure, type Form, type Msg } from '@/stamp-bot/form'
import { closePool } from '@/stamp-bot/proc'
import { readForm, type Outcome } from '@/stamp-bot/turn'
import { RUN_FILE, type CaseResult, type CaseTurn, type FlagCode, type Mismatch, type Report, type Run, type TurnTrace } from '@/stamp-bot/workshop/types'
import { CASES, type Case, type Want } from './cases'

type Trace = (msgs: Msg[], signal?: AbortSignal) => Promise<TurnTrace>
type Val = string | RegExp

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DRY = process.env.EVALS_DRY === '1'
const JOBS = Math.max(1, Math.floor(Number(process.env.EVALS_JOBS)) || 3)
const TERMS = (process.env.EVALS_FILTER ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
// a dry run never overwrites the file of a real one
const OUT = path.join(ROOT, DRY ? RUN_FILE.replace(/\.json$/, '-dry.json') : RUN_FILE)
const TIMEOUT = 4 * 60 * 60_000 // the whole run
const SHORT = 300 // the longest `want` / `got` string a mismatch keeps

// the outcomes that make nothing: the form stays the one the customer sent (none on a first message)
const KEEP: Outcome[] = ['none', 'unread', 'chat']

// ---- the checks ----

const show = (v: unknown) => JSON.stringify(v, (_, x) => (x instanceof RegExp ? String(x) : x)) ?? String(v)
const short = (s: string) => (s.length > SHORT ? `${s.slice(0, SHORT - 3)}...` : s)
const eq = (got: string, w: Val) => (typeof w === 'string' ? got === w : w.test(got))

function miss(out: Mismatch[], field: string, want: unknown, got: unknown) {
  out.push({ field, want: short(typeof want === 'string' ? want : show(want)), got: short(typeof got === 'string' ? got : show(got)) })
}

function list(out: Mismatch[], field: string, got: string[], want: Val[] | undefined) {
  if (!want) return
  if (got.length !== want.length || got.some((g, i) => !eq(g, want[i]))) miss(out, field, want, got)
}

function diff(a: Form, b: Form) {
  return (Object.keys(b) as (keyof Form)[])
    .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    .map((k) => `${k}: ${show(a[k])} -> ${show(b[k])}`)
    .join(', ')
}

// every way the turn falls short of what was wanted, the original runner's checks one for one.
// form = the stamp the turn returned, sent = the form the customer sent with the message
function check(t: TurnTrace, form: Form | null, sent: Form | null, want: Want): Mismatch[] {
  const out: Mismatch[] = []
  if (want.outcome && t.outcome !== want.outcome) miss(out, 'outcome', want.outcome, t.outcome)
  if (want.say && !want.say.test(t.say)) miss(out, 'say', String(want.say), t.say)
  list(out, 'text', t.text, want.text)
  // every word the customer wrote has a place (2026-11-29): a turn that leaves words out is a mismatch unless the case
  // says which words it must leave out
  // says which words it must leave out. a word in `mayLeave` may be left out or not
  const may = want.mayLeave ?? []
  list(out, 'left', t.left.filter((w) => !may.some((m) => eq(w, m))), want.left ?? [])

  // a turn that makes nothing must leave nothing new behind
  const keep = !!want.outcome && KEEP.includes(want.outcome)
  if (keep && !sent && form) miss(out, 'form', 'no stamp', structure(form).map((b) => b.text))
  if (keep && sent && (!form || JSON.stringify(form) !== JSON.stringify(sent))) miss(out, 'form', 'the form sent, unchanged', form ? diff(sent, form) : 'no stamp')
  if (!form) {
    if (!keep) miss(out, 'form', 'a stamp', 'no stamp')
    return out
  }

  for (const k of ['tmpl', 'kind', 'color', 'font', 'size', 'look', 'icon', 'iconPos', 'iconSize', 'family', 'frame', 'qr'] as const) {
    const w = want[k]
    if (w !== undefined && form[k] !== w) miss(out, k, w, form[k])
  }
  // the look the stamp came out in. no look of this kind carries the label: the check is about looks that do not exist
  if (want.lookLabel && t.report) {
    const label = want.lookLabel
    const looks = SHAPES[form.kind]?.looks ?? []
    if (looks.some((l) => label.test(l.label)) && !label.test(t.report.lookLabel)) miss(out, 'lookLabel', String(label), `${t.report.look} (${t.report.lookLabel})`)
  }
  for (const [k, w] of Object.entries(want.slots ?? {})) if (!eq(form.slots[k] ?? '', w)) miss(out, `slot ${k}`, w, form.slots[k] ?? '')
  list(out, 'fields', form.fields, want.fields)
  list(out, 'confirmed', form.confirmed, want.confirmed)
  list(out, 'top', form.tail.top, want.top)
  if (want.levels && JSON.stringify(form.written.map((w) => w.level)) !== JSON.stringify(want.levels)) miss(out, 'levels', want.levels, form.written.map((w) => w.level))

  const blocks = structure(form)
  const texts = blocks.map((b) => b.text)
  list(out, 'lines', texts, want.lines)
  for (const w of want.has ?? []) if (!texts.some((x) => eq(x, w))) miss(out, 'has', w, texts)
  for (const re of want.not ?? []) for (const x of texts) if (re.test(x)) miss(out, 'not', `no line matching ${re}`, x)
  if (want.ph !== undefined && blocks.some((b) => b.ph) !== want.ph) miss(out, 'ph', want.ph ? 'a placeholder' : 'no placeholder', texts)
  if (want.same && sent && JSON.stringify(form) !== JSON.stringify(sent)) miss(out, 'same', 'the form sent, unchanged', diff(sent, form))
  list(out, 'bad', badIds(form), want.bad)
  list(out, 'odd', oddIds(form), want.odd)
  return out
}

// ---- one case ----

function failed(message: string, e: unknown): TurnTrace {
  return { message, secs: 0, err: short(e instanceof Error ? e.message : String(e)), outcome: '', say: '', text: [], left: [], why: '', report: null, flags: [] }
}

async function runCase(c: Case, trace: Trace): Promise<CaseResult> {
  const msgs: Msg[] = []
  const turns: CaseTurn[] = []
  let form: Form | null = null // the stamp on the customer's card now
  for (const turn of c.turns) {
    // a customer who changed the form by hand before writing: what the server gets from the browser
    if (turn.edit && form) {
      const f = structuredClone(form)
      turn.edit(f)
      form = readForm(JSON.stringify(f))
    }
    const sent = form
    // "עוד חותמת עם הפרטים האלה": a new card, its conversation only this message, from the stamp so far
    if (turn.copy) msgs.length = 0
    msgs.push({ role: 'user', text: turn.text, form: sent ? JSON.stringify(sent) : undefined, ...(turn.copy ? { copy: true } : {}) })
    let t: TurnTrace
    try {
      t = await trace(msgs.map((m) => ({ ...m })))
    } catch (e) {
      t = failed(turn.text, e) // traceTurn never throws; a stub or a broken import might
    }
    if (t.err) {
      turns.push({ trace: t, mismatches: [] })
      break // no answer at all: the rest of the conversation cannot follow
    }
    const got = t.report ? readForm(t.report.form) : null
    turns.push({ trace: t, mismatches: check(t, got, sent, turn.want) })
    // no stamp: the card keeps the stamp it had (StampBox: stamp ?? c.stamp)
    if (got) form = got
    msgs.push({ role: 'ai', text: t.say, form: t.report?.form })
  }
  const pass = turns.length === c.turns.length && turns.every((x) => !x.trace.err && !x.mismatches.length)
  return { name: c.name, group: c.group, turns, pass }
}

// ---- the dry mode: the runner checked without the model ----

const DRY_FORM = cleanForm({ tmpl: 'lawyer', slots: { name: 'דוד לוי', license: '48213' } })

function dryReport(): Report {
  const json = JSON.stringify(DRY_FORM)
  return {
    form: json,
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 47 18"><rect x="0.5" y="0.5" width="46" height="17" fill="none" stroke="black" stroke-width="0.2"/></svg>',
    kind: 'rect',
    size: '47x18',
    w: 47,
    h: 18,
    look: 'classic',
    lookLabel: 'קלאסי',
    pinned: false,
    autoSize: '47x18',
    ok: true,
    orderable: true,
    why: '',
    tries: [{ size: '47x18', w: 47, h: 18, rows: 2, capMm: 2.4, fits: true, ideal: true, why: '', bodies: ['מלבן 30'] }],
    lines: structure(DRY_FORM).map((b) => ({ text: b.text, slot: b.slot, ph: !!b.ph, capMm: 2.4, pt: 10, narrow: 1 })),
    minCapMm: 2.4,
    minPt: 10,
    marginMm: 0.8,
    flags: [{ code: 'margin', level: 'warn', text: 'דיו במרחק 0.8 מ"מ מהקצה (dry run)' }],
  }
}

const dryTrace: Trace = async (msgs) => {
  await new Promise((r) => setTimeout(r, 5))
  const report = dryReport()
  return {
    message: msgs.at(-1)?.text ?? '',
    secs: 0.1,
    err: '',
    outcome: 'ok',
    say: 'הכנתי חותמת בתבנית "עורך דין". (dry run)',
    text: ['דוד לוי, עו"ד', 'מ.ר. 48213'],
    left: [],
    why: '',
    report,
    flags: report.flags,
  }
}

// ---- the run ----

function inFilter(c: Case) {
  return !TERMS.length || TERMS.some((t) => c.group === t || c.name.includes(t))
}

function writeRun(results: CaseResult[], t0: number) {
  const order = new Map(CASES.map((c, i) => [c.name, i]))
  const cases = [...results].sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0))
  const run: Run = { at: new Date().toISOString(), secs: Math.round((Date.now() - t0) / 1000), total: cases.length, passed: cases.filter((c) => c.pass).length, cases }
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  // whole or not at all: the page may read the file while a case finishes
  const tmp = `${OUT}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(run, null, 1))
  fs.renameSync(tmp, OUT)
}

function summary(results: CaseResult[], planned: number, t0: number) {
  const lines: string[] = []
  const passed = results.filter((r) => r.pass).length
  lines.push('', `${passed}/${results.length} passed${results.length < planned ? ` (${planned} planned)` : ''}`)
  const failedCases = results.filter((r) => !r.pass)
  if (failedCases.length) lines.push('', 'failed:')
  for (const r of failedCases) {
    lines.push(`  ${r.name} [${r.group}]`)
    r.turns.forEach((t, i) => {
      if (t.trace.err) lines.push(`    turn ${i + 1}: error: ${t.trace.err}`)
      for (const m of t.mismatches) lines.push(`    turn ${i + 1}: ${m.field}: want ${m.want}, got ${m.got}`)
    })
  }
  const counts = new Map<FlagCode, number>()
  for (const r of results) for (const t of r.turns) for (const f of t.trace.flags) counts.set(f.code, (counts.get(f.code) ?? 0) + 1)
  const flags = [...counts].sort((a, b) => b[1] - a[1]).map(([code, n]) => `${code} ${n}`)
  lines.push('', `flags: ${flags.length ? flags.join(', ') : 'none'}`)
  lines.push(`${Math.round((Date.now() - t0) / 1000)}s, written to ${path.relative(ROOT, OUT)}`)
  return lines.join('\n')
}

it(
  'evals',
  async () => {
    const t0 = Date.now()
    const trace: Trace = DRY ? dryTrace : (await import('@/stamp-bot/workshop/trace')).traceTurn
    const cases = CASES.filter(inFilter)
    console.log(`${cases.length} cases, ${JOBS} at a time${DRY ? ', DRY (no model)' : ''}${TERMS.length ? `, filter: ${TERMS.join(', ')}` : ''}`)
    const results: CaseResult[] = []
    let next = 0
    const worker = async () => {
      while (next < cases.length) {
        const c = cases[next++]
        const c0 = Date.now()
        const r = await runCase(c, trace)
        results.push(r)
        try {
          writeRun(results, t0)
        } catch (e) {
          console.log(`could not write ${OUT}: ${(e as Error).message}`)
        }
        console.log(`${r.pass ? 'PASS' : 'FAIL'} ${c.name} (${Math.round((Date.now() - c0) / 1000)}s)`)
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(JOBS, cases.length) }, worker))
    } finally {
      await closePool() // no warm CLI process and no temp dir outlives the run
    }
    console.log(summary(results, cases.length, t0))
  },
  TIMEOUT,
)
