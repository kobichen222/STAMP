// what every known form draws, saved and compared: the guard against an engine change that silently redraws stamps
// that already exist (a stored cart line, a paid order, the samples on the home page). no model call.
//   DRIFT=save     EVALS_FILE=evals/drift.ts npx vitest run -c evals/vitest.config.mts   - writes the snapshot
//   DRIFT=compare  (same command)                                                         - lists what draws otherwise now
// the forms are the ones the last evals run ended with (RUN_FILE) and the 12 samples of the home catalog
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { it } from 'vitest';
import { BODY_IDS } from '@/stamp-bot/bodies';
import { drawForm } from '@/stamp-bot/draw';
import { cleanForm, structure } from '@/stamp-bot/form';
import { sampleSvg } from '@/stamp-bot/sample-svg';
import { RUN_FILE, type Run } from '@/stamp-bot/workshop/types';

type Shot = { size: string; look: string; ok: boolean; lines: string[]; hash: string };
const SNAP = path.resolve('.data/stamp-workshop/drift.json');
const hash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 12);

function shots(): Record<string, Shot> {
  const out: Record<string, Shot> = {};
  for (const id of BODY_IDS) {
    const svg = sampleSvg(id) ?? '';
    out[`sample ${id}`] = { size: '', look: '', ok: !!svg, lines: [], hash: hash(svg) };
  }
  const file = path.resolve(RUN_FILE);
  if (!existsSync(file)) return out;
  const run = JSON.parse(readFileSync(file, 'utf8')) as Run;
  for (const c of run.cases) {
    c.turns.forEach((t, i) => {
      const json = t.trace.report?.form;
      if (!json) return;
      // the stored form exactly as an order holds it: read again through cleanForm, then pinned as order.ts pins it
      const loose = cleanForm(JSON.parse(json));
      const d0 = drawForm(loose);
      const pinned = cleanForm({ ...loose, size: d0.size, look: d0.look });
      const d = drawForm(pinned);
      out[`${c.name} #${i + 1}`] = { size: d.size, look: d.look, ok: d.ok, lines: structure(pinned).map((b) => b.text), hash: hash(d.svg) };
    });
  }
  return out;
}

it('drift', () => {
  const now = shots();
  if (process.env.DRIFT === 'save') {
    mkdirSync(path.dirname(SNAP), { recursive: true });
    // the pinned form of each shot is not stored: compare re-derives it from the same run file, so save and compare
    // must read the same RUN_FILE (compare before the next evals run overwrites it)
    writeFileSync(SNAP, JSON.stringify(now, null, 1));
    console.log(`drift: saved ${Object.keys(now).length} shots to ${SNAP}`);
    return;
  }
  if (!existsSync(SNAP)) {
    console.log('drift: no snapshot yet - run with DRIFT=save first');
    return;
  }
  const was = JSON.parse(readFileSync(SNAP, 'utf8')) as Record<string, Shot>;
  let changed = 0;
  for (const [key, a] of Object.entries(was)) {
    const b = now[key];
    if (!b) {
      console.log(`GONE     ${key}`);
      changed++;
      continue;
    }
    if (a.hash === b.hash && a.ok === b.ok) continue;
    changed++;
    const what = [a.size !== b.size ? `size ${a.size} -> ${b.size}` : '', a.look !== b.look ? `look ${a.look} -> ${b.look}` : '', a.ok !== b.ok ? `ok ${a.ok} -> ${b.ok}` : '', a.lines.join(' / ') !== b.lines.join(' / ') ? `lines "${a.lines.join(' / ')}" -> "${b.lines.join(' / ')}"` : ''].filter(Boolean);
    console.log(`CHANGED  ${key}: ${what.length ? what.join('; ') : 'same size, look and lines - the drawing itself differs'}`);
  }
  console.log(`drift: ${changed} of ${Object.keys(was).length} shots draw otherwise now`);
});
