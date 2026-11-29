// compares several evals runs of the same cases and lists every case that came out differently between them, or
// failed in any of them. a single run that passes proves little: the model reads some messages differently each time.
//   npm run evals            (then copy .data/stamp-workshop/run.json aside, and run again - two or three times)
//   node evals/stability.mjs run-1.json run-2.json run-3.json
// what is compared per turn: the outcome, the template, the size, the look, the printed lines, the hand-fill fields,
// the words left out, the kind, the colour, the font and the icon
import { readFileSync } from 'node:fs';

const files = process.argv.slice(2);
if (files.length < 2) {
  console.log('usage: node evals/stability.mjs <run.json> <run.json> [...]');
  process.exit(1);
}
const runs = files.map((f) => JSON.parse(readFileSync(f, 'utf8')));
runs.forEach((r, i) => console.log(`run ${i + 1}: ${r.passed} / ${r.total} passed, ${r.secs}s  (${files[i]})`));

function shot(turn) {
  const rep = turn.trace.report;
  const f = rep ? JSON.parse(rep.form) : null;
  return {
    outcome: turn.trace.outcome,
    tmpl: f ? f.tmpl : '',
    size: rep ? rep.size : '',
    look: rep ? rep.look : '',
    lines: rep ? rep.lines.map((l) => l.text) : [],
    fields: f ? f.fields : [],
    left: turn.trace.left,
    kind: f ? f.kind : '',
    color: f ? f.color : '',
    font: f ? f.font : '',
    icon: f && f.icon ? `${f.icon}:${f.iconPos}:${f.iconSize}` : '',
  };
}

const by = runs.map((r) => new Map(r.cases.map((c) => [c.name, c])));
let unstable = 0;
let failing = 0;
for (const name of by[0].keys()) {
  const cs = by.map((b) => b.get(name));
  if (cs.some((c) => !c)) {
    console.log(`\n# ${name}: not in every run`);
    continue;
  }
  const turns = Math.max(...cs.map((c) => c.turns.length));
  const pass = cs.map((c) => (c.pass ? 'P' : 'F')).join('');
  const diff = [];
  for (let i = 0; i < turns; i++) {
    const keys = cs.map((c) => (c.turns[i] ? JSON.stringify(shot(c.turns[i])) : '-'));
    if (new Set(keys).size > 1) diff.push(i);
  }
  if (!diff.length && !pass.includes('F')) continue;
  if (diff.length) unstable++;
  if (pass.includes('F')) failing++;
  console.log(`\n# ${cs[0].group} | ${name} | ${pass}${diff.length ? ` | differs in turn ${diff.map((d) => d + 1).join(', ')}` : ' | the same in every run'}`);
  const show = diff.length ? diff : cs[0].turns.map((_, i) => i).filter((i) => cs.some((c) => c.turns[i]?.mismatches.length));
  for (const i of show) {
    console.log(`  message: ${cs[0].turns[i].trace.message.replace(/\n/g, ' / ').slice(0, 160)}`);
    cs.forEach((c, r) => {
      const t = c.turns[i];
      if (!t) return;
      const s = shot(t);
      const bits = [`${s.outcome} ${s.tmpl} ${s.kind} ${s.size} ${s.look}`, s.lines.join(' / ')];
      if (s.fields.length) bits.push(`fields: ${s.fields.join(', ')}`);
      if (s.left.length) bits.push(`left out: ${s.left.join(', ')}`);
      if (s.icon) bits.push(`icon: ${s.icon}`);
      if (t.mismatches.length) bits.push(`not as expected: ${t.mismatches.map((m) => m.field).join(', ')}`);
      console.log(`   run ${r + 1}: ${bits.join(' | ')}`);
    });
  }
}
console.log(`\n${unstable} cases differ between the runs, ${failing} fail in at least one run, of ${by[0].size}`);
