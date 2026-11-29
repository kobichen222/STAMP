'use client';

import { useEffect, useRef, useState } from 'react';
import type { Report } from '@/stamp-bot/workshop/types';
import { FormEditor } from './FormEditor';
import { postJson, type EditorData, type Form } from './model';
import { Facts, FlagList, hasError, Imprint, LinesTable, TriesTable } from './ReportParts';

const WAIT_MS = 300; // a pause in typing before the redraw

/**
 * One imprint under inspection: the stamp, what the engine says about it, and an editor that redraws it through the
 * inspect route (no model). A card with an error flag carries a red edge, so it stands out when scrolling.
 * `form`/`report` are where it starts and what the reset button brings back.
 */
export function Inspector({
  data,
  title,
  form: start,
  report: startReport,
  pin,
  resetLabel,
  onReport,
}: {
  data: EditorData;
  title: React.ReactNode;
  form: Form;
  report: Report | null;
  pin: string; // the size the automatic-size switch goes back to
  resetLabel: string;
  onReport?: (r: Report | null) => void;
}) {
  const [form, setForm] = useState(start);
  const [report, setReport] = useState(startReport);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const first = useRef({ form: start, report: startReport });
  const seq = useRef(0); // the last request sent
  const shown = useRef(0); // the request whose answer is on screen: an older answer never replaces it
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tell = useRef(onReport);
  tell.current = onReport;

  async function run(f: Form) {
    const id = ++seq.current;
    setBusy(true);
    try {
      const r = await postJson<Report>('/api/stamp-workshop/inspect/', { form: f });
      if (id < shown.current) return;
      shown.current = id;
      setReport(r);
      setErr('');
    } catch {
      if (id < shown.current) return;
      shown.current = id;
      setErr('לא הצלחתי לצייר את החותמת מחדש. השינוי האחרון לא מוצג.');
    } finally {
      if (id === seq.current) setBusy(false);
    }
  }

  function edit(f: Form) {
    setForm(f);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void run(f), WAIT_MS);
  }

  function reset() {
    if (timer.current) clearTimeout(timer.current);
    shown.current = ++seq.current; // an answer still on its way is for the edited form: drop it
    setBusy(false);
    setErr('');
    setForm(first.current.form);
    if (first.current.report) setReport(first.current.report);
    else void run(first.current.form);
  }

  useEffect(() => {
    if (!first.current.report) void run(first.current.form);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    tell.current?.(report);
  }, [report]);

  const flags = report?.flags ?? [];
  const bad = hasError(flags);
  const errors = flags.filter((f) => f.level === 'error').length;
  const warns = flags.filter((f) => f.level === 'warn').length;

  return (
    <section className={`card p-5 ${bad ? 'border-s-[6px] border-s-bad' : ''}`}>
      <div className="mb-4 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-lg font-semibold text-ink">{title}</h3>
          {report && (
            <p className="mt-0.5 text-sm text-muted">
              {errors > 0 && <span className="font-medium text-bad">{errors === 1 ? 'תקלה אחת' : `${errors} תקלות`}</span>}
              {errors > 0 && warns > 0 && ' · '}
              {warns > 0 && <span className="font-medium text-[#8a5800]">{warns === 1 ? 'אזהרה אחת' : `${warns} אזהרות`}</span>}
              {!errors && !warns && 'בלי תקלות ובלי אזהרות'}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {busy && <span className="text-sm text-muted">מצייר...</span>}
          <button type="button" className="btn-outline btn-sm" onClick={reset}>
            {resetLabel}
          </button>
        </div>
      </div>

      {err && <p className="mb-3 text-sm font-medium text-bad">{err}</p>}

      <div className="grid gap-6 md:grid-cols-2">
        <div className="min-w-0 space-y-4">
          {report ? (
            <>
              <Imprint report={report} faded={busy} />
              <Facts report={report} />
              <FlagList flags={flags} />
            </>
          ) : (
            <div className="grid min-h-[180px] place-items-center rounded-xl bg-surface text-sm text-muted">{busy ? 'מצייר...' : 'אין עדיין ציור'}</div>
          )}
        </div>
        <div className="min-w-0">
          <FormEditor form={form} data={data} pin={pin} onChange={edit} />
        </div>
      </div>

      {report && (
        <div className="mt-6 grid gap-6 md:grid-cols-2">
          <TriesTable report={report} />
          <LinesTable report={report} />
        </div>
      )}
    </section>
  );
}
