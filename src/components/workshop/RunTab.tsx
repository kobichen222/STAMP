'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CaseResult, CaseTurn, FlagCode, FlagLevel, Run } from '@/stamp-bot/workshop/types';
import { fieldName, FLAG_NAMES, groupName, OUTCOME_NAMES, valueText } from './labels';
import { svgSrc, type EditorData } from './model';
import { FlagList, LevelDot } from './ReportParts';

type Mode = 'all' | 'failed' | 'red';
const MODES: [Mode, string][] = [
  ['all', 'הכול'],
  ['failed', 'נכשלו'],
  ['red', 'עם דגל אדום'],
];
const RANK: Record<FlagLevel, number> = { error: 0, warn: 1, info: 2 };

const turnsOf = (c: CaseResult) => c.turns.map((t) => t.trace);
const hasRed = (c: CaseResult) => turnsOf(c).some((t) => t.flags.some((f) => f.level === 'error'));
const hasCode = (c: CaseResult, code: FlagCode) => turnsOf(c).some((t) => t.flags.some((f) => f.code === code));

/** The third tab: the last evals run - how many cases came out as expected, the flags across all turns, and every case. */
export function RunTab({ data, active, onOpen }: { data: EditorData; active: boolean; onOpen: (text: string) => void }) {
  const [run, setRun] = useState<Run | 'none' | null>(null);
  const [loading, setLoading] = useState(false);
  const [fail, setFail] = useState(false);
  const [mode, setMode] = useState<Mode>('all');
  const [group, setGroup] = useState('');
  const [code, setCode] = useState<FlagCode | ''>('');

  const load = useCallback(async () => {
    setLoading(true);
    setFail(false);
    try {
      const res = await fetch('/api/stamp-workshop/run/', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = (await res.json()) as Run | { none: true };
      setRun('none' in j ? 'none' : j);
    } catch {
      setFail(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active && run == null && !loading && !fail) void load();
  }, [active, run, loading, fail, load]);

  // how many turns carry each flag code, and the worst level it came in
  const counts = useMemo(() => {
    const m = new Map<FlagCode, { n: number; level: FlagLevel }>();
    if (!run || run === 'none') return [];
    for (const c of run.cases)
      for (const { trace } of c.turns) {
        const seen = new Map<FlagCode, FlagLevel>();
        for (const f of trace.flags) {
          const was = seen.get(f.code);
          if (!was || RANK[f.level] < RANK[was]) seen.set(f.code, f.level);
        }
        for (const [k, level] of seen) {
          const cur = m.get(k);
          m.set(k, { n: (cur?.n ?? 0) + 1, level: cur && RANK[cur.level] <= RANK[level] ? cur.level : level });
        }
      }
    return [...m.entries()].sort((a, b) => RANK[a[1].level] - RANK[b[1].level] || b[1].n - a[1].n);
  }, [run]);

  if (run == null)
    return (
      <div className="card p-6 text-sm text-muted">
        {fail ? (
          <span className="text-bad">
            לא הצלחתי לקרוא את ריצת הבדיקה.{' '}
            <button type="button" className="font-medium text-blue hover:underline" onClick={() => void load()}>
              לנסות שוב
            </button>
          </span>
        ) : (
          'קורא את ריצת הבדיקה...'
        )}
      </div>
    );
  if (run === 'none') return <div className="card p-6 text-[15px] text-ink-2">עוד לא נעשתה ריצת בדיקה.</div>;

  const groups = [...new Set(run.cases.map((c) => c.group))];
  const list = run.cases.filter(
    (c) => (mode === 'all' || (mode === 'failed' ? !c.pass : hasRed(c))) && (!group || c.group === group) && (!code || hasCode(c, code)),
  );
  const at = new Date(run.at);

  return (
    <div className="space-y-6">
      <div className="card flex flex-wrap items-end justify-between gap-4 p-6">
        <div>
          <p className="text-sm text-muted">
            הריצה מ-{Number.isNaN(at.getTime()) ? run.at : at.toLocaleString('he-IL', { dateStyle: 'full', timeStyle: 'short' })}, לקחה{' '}
            {run.secs >= 90 ? `${Math.round(run.secs / 60)} דקות` : `${Math.round(run.secs)} שניות`}
          </p>
          <p className="mt-1 text-4xl font-bold tracking-tight text-ink">
            <span className={run.passed === run.total ? 'text-ok' : ''}>{run.passed}</span> מתוך {run.total} יצאו כמו שציפינו
          </p>
        </div>
        <button type="button" className="btn-outline btn-sm" disabled={loading} onClick={() => void load()}>
          {loading ? 'קורא...' : 'לקרוא שוב'}
        </button>
      </div>

      {counts.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold text-ink">הדגלים בכל ההודעות</h3>
          <div className="flex flex-wrap gap-2">
            {counts.map(([k, { n, level }]) => (
              <button key={k} type="button" aria-pressed={code === k} className={`chip ${code === k ? 'chip-on' : ''}`} onClick={() => setCode(code === k ? '' : k)}>
                <LevelDot level={level} />
                {FLAG_NAMES[k] ?? k}
                <span className="tabular-nums opacity-70">{n}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {MODES.map(([m, label]) => (
          <button key={m} type="button" aria-pressed={mode === m} className={`chip ${mode === m ? 'chip-on' : ''}`} onClick={() => setMode(m)}>
            {label}
          </button>
        ))}
        {groups.length > 1 && (
          <div className="ms-2 w-56">
            <select aria-label="נושא" className="input" value={group} onChange={(e) => setGroup(e.target.value)}>
              <option value="">כל הנושאים</option>
              {groups.map((g) => (
                <option key={g} value={g}>
                  {groupName(g, data.templates)}
                </option>
              ))}
            </select>
          </div>
        )}
        <span className="ms-auto text-sm text-muted">
          {list.length} מתוך {run.cases.length} מקרים
        </span>
      </div>

      <ul className="space-y-3">
        {list.map((c, i) => (
          <CaseCard key={`${c.name}-${i}`} c={c} data={data} onOpen={onOpen} />
        ))}
      </ul>
      {!list.length && <p className="text-sm text-muted">אין מקרים שמתאימים לסינון.</p>}
    </div>
  );
}

function CaseCard({ c, data, onOpen }: { c: CaseResult; data: EditorData; onOpen: (text: string) => void }) {
  const red = hasRed(c);
  return (
    <li>
      <details open={!c.pass} className={`card group ${red ? 'border-s-[6px] border-s-bad' : ''}`}>
        <summary className="flex cursor-pointer list-none items-center gap-3 p-4">
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${c.pass ? 'bg-ok/10 text-ok' : 'bg-bad/10 text-bad'}`}>{c.pass ? 'עבר' : 'נכשל'}</span>
          <span className="min-w-0 flex-1 font-medium text-ink">{c.name}</span>
          <span className="text-xs text-muted">{groupName(c.group, data.templates)}</span>
          <span aria-hidden="true" className="text-muted transition group-open:rotate-180">
            ▾
          </span>
        </summary>
        <ol className="space-y-3 border-t border-line p-4">
          {c.turns.map((t, i) => (
            <TurnRow key={i} t={t} n={c.turns.length > 1 ? i + 1 : 0} data={data} onOpen={onOpen} />
          ))}
        </ol>
      </details>
    </li>
  );
}

function TurnRow({ t, n, data, onOpen }: { t: CaseTurn; n: number; data: EditorData; onOpen: (text: string) => void }) {
  const { trace, mismatches } = t;
  const r = trace.report;
  return (
    <li className="grid gap-4 rounded-xl bg-surface/60 p-4 md:grid-cols-[minmax(0,1fr)_240px]">
      <div className="min-w-0 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <p className="text-[15px] leading-7 text-ink">
            {n > 0 && <span className="font-medium text-muted">הודעה {n}: </span>}
            {trace.message}
          </p>
          <button type="button" className="btn-outline btn-sm shrink-0" onClick={() => onOpen(trace.message)}>
            לפתוח בהודעה חופשית
          </button>
        </div>
        <p className="text-sm text-ink-2">
          {trace.err ? <span className="font-medium text-bad">אין תשובה: {trace.err}</span> : trace.outcome ? OUTCOME_NAMES[trace.outcome] : '—'}
          <span className="text-muted tabular-nums"> · {trace.secs.toFixed(1)} שניות</span>
        </p>
        {mismatches.length > 0 && (
          <ul className="space-y-1">
            {mismatches.map((m, i) => (
              <li key={i} className="rounded-lg border border-bad/25 bg-bad/5 px-3 py-2 text-sm leading-6 text-ink">
                <span className="font-medium">{fieldName(m.field, data.templates)}: </span>
                ציפינו ל&quot;{valueText(m.field, m.want, data.templates)}&quot;, יצא &quot;{valueText(m.field, m.got, data.templates)}&quot;
              </li>
            ))}
          </ul>
        )}
        {trace.left.length > 0 && (
          <p className="text-sm text-[#8a5800]">
            <span className="font-medium">מילים שלא נכנסו לחותמת: </span>
            {trace.left.join(' · ')}
          </p>
        )}
        {trace.flags.length > 0 && <FlagList flags={trace.flags} />}
      </div>
      <div className="grid min-h-[100px] place-items-center rounded-lg bg-[#fdfcf8] p-3">
        {r ? (
          <img src={svgSrc(r.svg)} alt="החותמת שיצאה" style={{ aspectRatio: `${r.w} / ${r.h}` }} className="h-auto max-h-[160px] w-full object-contain" />
        ) : (
          <span className="text-xs text-muted">לא נוצרה חותמת</span>
        )}
      </div>
    </li>
  );
}
