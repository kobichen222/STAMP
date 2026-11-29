// THE STAMP WORKSHOP - the owner's local page for checking the quality of the imprints the bot makes, and the evals
// that run customer messages through the real bot. no customer reaches any of it: the page and its routes answer only
// where workshopOn() holds (guard.ts). this file is the contract between the three parts, and the only file they share:
//   workshop/inspect.ts, workshop/trace.ts   what the engine did with a form or with a message, and every flag on it
//   app/workshop, app/api/stamp-workshop     the page
//   evals/                                   the run: customer messages through the real bot, written to RUN_FILE
// the workshop only LOOKS at the engine. it never changes what a form draws, and the bot never reads anything from it
import type { Msg, Slot } from '../form'
import type { Kind } from '../kinds'
import type { Outcome } from '../turn'

// ---- flags: everything about one imprint a person checking quality should see ----

export type FlagCode =
  | 'no-fit' // size 'auto': no size of the kind holds the text (the drawer's ok = false)
  | 'dense' // a pinned size cannot hold the text readably (the drawer's ok = false)
  | 'glyph' // characters on the stamp that no bundled font prints (glyphs.ts unprintable): they would print as nothing
  | 'cut' // a value longer than the form's length limit was cut (form.ts LIMITS)
  | 'placeholder' // a needed detail is missing: its label prints in its place, or the bot still asks for it
  | 'bad-number' // a number whose check digit fails and was not confirmed
  | 'no-product' // the size it came out in has no visible product to order it on
  | 'left-out' // a turn only: words the customer wrote that are not on the stamp
  | 'refused' // a turn only: the bot made no stamp (outcome none / unread)
  | 'small-letter' // a line set under the minimum font size of the site's production profile for this size
  | 'margin' // ink closer to the edge of the imprint than the safe margin of the site's production profile
  | 'rows-over-catalog' // more rows of text than the product page of this size promises (StampSize.easy): a size the customer chose, not the default

// error = the imprint is wrong, or cannot be ordered. warn = it can be ordered, but it breaks a rule the site itself
// states (the production profile, the product page). info = worth seeing, not a fault
export type FlagLevel = 'error' | 'warn' | 'info'
// text: one short Hebrew sentence for the owner, with the numbers in it (which line, how many mm, which characters)
export type Flag = { code: FlagCode; level: FlagLevel; text: string }

// ---- a form, inspected ----

// one size of the kind, laid in the look the stamp came out in - the walk the engine makes to choose a size
export type SizeTry = {
  size: string // '47x18'
  w: number // mm
  h: number // mm
  maxRows: number // the most rows this size may hold (kinds.ts StampSize.lines): the allowed
  easy: number // the rows its product pages promise (StampSize.easy): size 'auto' takes a size only when the text fits in these
  rows: number // the rows this text takes in it
  capMm: number // the height of the smallest letter, mm
  fits: boolean // rows <= maxRows and every letter readable (the smallest letter and the size's minimum font) - the engine's own hard test
  why: string // one short Hebrew sentence: why it does not fit (too many rows, letters too small), or why 'auto' passes over it although it fits (more rows than its product page promises). '' = nothing to say
  bodies: string[] // the short names of the visible products of this size, [] = none
}

// one line of the finished stamp, as it prints
export type LineInfo = {
  text: string
  slot: Slot
  ph: boolean // a placeholder the customer still has to replace
  capMm: number | null // the letter height of this line in the size it came out in. null = could not be measured
  pt: number | null // the font size of this line in points. null = could not be measured
  narrow: number | null // the width factor the letters were squeezed by: 1 = not squeezed. null = could not be measured
}

export type Report = {
  form: string // the clean form as JSON (cleanForm) - what the page sends back after an edit
  svg: string
  kind: Kind
  size: string // the size it came out in
  w: number // mm
  h: number // mm
  look: string // the look id it came out in
  lookLabel: string
  pinned: boolean // the form asks for one size: only that size was tried for the drawing
  autoSize: string // the size the engine picks when the size is 'auto', '' = none fits. differs from `size` only when pinned
  ok: boolean // the drawer's own verdict
  orderable: boolean // card.ts: may this be ordered
  why: string // card.ts: the sentence the customer sees when it may not
  tries: SizeTry[] // EVERY size of the kind, small to big, whether or not the form pins one
  lines: LineInfo[]
  minCapMm: number // the smallest letter height on the stamp, mm
  minPt: number | null // the smallest font size on the stamp, points
  marginMm: number | null // the smallest distance between ink and the edge of the imprint, mm. null = not measured
  flags: Flag[] // errors first, then warns, then infos
}

// ---- a customer message, through the real bot ----

export type TurnTrace = {
  message: string // the last customer message
  secs: number // how long the bot took
  err: string // '' or why there is no answer at all (the cli is missing, a timeout, an unreadable reply)
  outcome: Outcome | '' // turn.ts; '' when err
  say: string // the full sentence the bot composed, including the part the card hides when a stamp was made
  text: string[] // what station 1 read as the text of the stamp
  left: string[] // the customer's words that have no place on the stamp
  why: string // turn.ts: the inner reason of a refusal
  report: Report | null // the stamp, inspected. null = no stamp was made
  flags: Flag[] // the report's flags, and the turn's own (left-out, refused). errors first
}

// ---- the evals run ----

// one thing a turn was expected to come out as, and did not
export type Mismatch = { field: string; want: string; got: string }
export type CaseTurn = { trace: TurnTrace; mismatches: Mismatch[] }
export type CaseResult = {
  name: string
  group: string // what the case is about, for filtering on the page: a template id, 'edge', 'look', 'size' ...
  turns: CaseTurn[]
  pass: boolean // no turn has a mismatch and no turn has an err
}
export type Run = {
  at: string // ISO time the run ended
  secs: number
  total: number
  passed: number
  cases: CaseResult[]
}

// relative to the project root. .data/ is not in git
export const RUN_FILE = '.data/stamp-workshop/run.json'
