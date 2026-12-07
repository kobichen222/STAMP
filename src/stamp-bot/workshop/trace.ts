// NOT a 'use server' file on purpose - server-internal. ONE real turn of the bot, run exactly the way serve.ts stampTurn
// runs it (the same prompts, the same warm pools, the same `ask`, the admin settings read before the stamp is looked
// at, the same single retry when a process died), keeping what stampTurn throws away: the outcome, the full sentence,
// what station 1 read, the words left out and the inner reason. the stamp itself is inspected (inspect.ts).
// it never throws: no answer at all goes into `err`
import type { Msg } from '../form'
import { loadArt } from '../art-store'
import { AskTimeout, ask } from '../proc'
import { storeFacts } from '../prompt'
import { settings, systems, warmAll } from '../serve'
import { runTurn, type Stations, type Turned } from '../turn'
import { inspect, sortFlags } from './inspect'
import type { Flag, TurnTrace } from './types'

function lastMessage(msgs: unknown): string {
  if (!Array.isArray(msgs)) return ''
  const m = (msgs as Msg[]).findLast((x) => x && x.role !== 'ai')
  return typeof m?.text === 'string' ? m.text : ''
}

export async function traceTurn(msgs: Msg[], signal?: AbortSignal): Promise<TurnTrace> {
  const start = Date.now()
  const message = lastMessage(msgs)
  const secs = () => +((Date.now() - start) / 1000).toFixed(1)
  const fail = (err: string): TurnTrace => ({ message, secs: secs(), err, outcome: '', say: '', text: [], left: [], why: '', report: null, flags: [] })

  try {
    if (!Array.isArray(msgs) || !msgs.length) return fail('no message')
    const sys = systems()
    warmAll(sys)
    // as stampTurn: the live settings before the turn, and the shop's facts read from them
    await settings()
    const store = storeFacts()
    const st: Stations = { extract: (req) => ask(sys.extract, req, signal), place: (req) => ask(sys.place, req, signal) }

    // as stampTurn: a second round only when a process died mid-turn - never after a timeout or an abort
    for (let i = 0; i < 2; i++) {
      let t: Turned | { err: string }
      try {
        t = await runTurn(msgs, st, { store })
      } catch (e) {
        if (e instanceof AskTimeout) return fail('timeout')
        if (signal?.aborted) return fail('aborted')
        continue
      }
      if ('err' in t) return fail(message.trim() ? 'unreadable reply' : 'no message')
      const made = secs() // the bot's time, before the stamp is looked at
      await loadArt(t.form) // as stampTurn: the attached drawing before the stamp is drawn
      const report = t.form ? inspect(t.form) : null

      const own: Flag[] = []
      if (t.left.length && t.form && (t.outcome === 'ok' || t.outcome === 'look')) {
        own.push({ code: 'left-out', level: 'error', text: `מילים של הלקוח שלא נכנסו לחותמת: ${t.left.join(', ')}.` })
      }
      if (t.outcome === 'none') own.push({ code: 'refused', level: 'info', text: 'הבוט לא הכין חותמת: אין תבנית לסוג החותמת הזה.' })
      if (t.outcome === 'unread') own.push({ code: 'refused', level: 'info', text: 'הבוט לא הכין חותמת: הוא לא הבין מה צריך להיות כתוב עליה.' })

      return {
        message,
        secs: made,
        err: '',
        outcome: t.outcome,
        say: t.say,
        text: t.text,
        left: t.left,
        why: t.why,
        report,
        flags: sortFlags([...own, ...(report?.flags ?? [])]),
      }
    }
    // the claude cli is missing or logged out on this machine
    return fail('unavailable')
  } catch (e) {
    // inspect or the settings threw: never out of here
    return fail(e instanceof Error ? e.message.slice(0, 200) : 'unavailable')
  }
}
