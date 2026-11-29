// ONE place that says how quote marks are read. form.ts str(), check.ts plain() and glyphs.ts clean() all call it, so
// the three can never disagree on what a customer's quote mark is.
// every double-quote-like mark (״ “ ” „, and two apostrophe-like marks in a row: '' ׳׳) -> "
// every apostrophe-like mark (׳ ‘ ’ ` ´) -> '
export function quotes(s: string): string {
  return s
    .replace(/[״“”„]/g, '"')
    .replace(/['׳‘’`´]{2}/g, '"')
    .replace(/[׳‘’`´]/g, "'")
}
