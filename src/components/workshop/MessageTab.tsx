'use client';

import { useEffect, useRef, useState } from 'react';
import type { Msg } from '@/stamp-bot/form';
import type { Report, TurnTrace } from '@/stamp-bot/workshop/types';
import { Inspector } from './Inspector';
import { OUTCOME_NAMES } from './labels';
import { parseForm, postJson, type EditorData } from './model';
import { FlagList } from './ReportParts';

// the flags that belong to the turn and not to the stamp (the stamp's own are on its card)
const TURN_CODES = new Set(['left-out', 'refused']);

type Shown = { report: Report; key: number }; // key: a new stamp from the bot starts a fresh editor

/**
 * The second tab: a message as a customer would write it, through the real bot, and everything the bot did with it.
 * A follow-up continues the same conversation the way the home page card does: the bot's message carries the form it
 * made, the customer's carries the form as it is on screen (hand edits included).
 */
export function MessageTab({ data, draft }: { data: EditorData; draft: { text: string; n: number } | null }) {
  const [text, setText] = useState('');
  const [fix, setFix] = useState('');
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [trace, setTrace] = useState<TurnTrace | null>(null);
  const [stamp, setStamp] = useState<Shown | null>(null);
  const [onScreen, setOnScreen] = useState(''); // the form on screen now, as JSON
  const [busy, setBusy] = useState<{ since: number; call: AbortController } | null>(null);
  const [now, setNow] = useState(0);
  const [fail, setFail] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  const keys = useRef(0);

  useEffect(() => {
    if (!draft) return;
    setText(draft.text);
    area.current?.focus();
  }, [draft]);

  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, [busy]);

  async function send(next: Msg[], restore: () => void) {
    if (busy) return;
    const call = new AbortController();
    setBusy({ since: Date.now(), call });
    setNow(Date.now());
    setFail('');
    try {
      const t = await postJson<TurnTrace>('/api/stamp-workshop/turn/', { msgs: next }, call.signal);
      setTrace(t);
      if (t.err) {
        // no answer at all: the conversation stays as it was, so the same message can be sent again
        restore();
        return;
      }
      setMsgs([...next, { role: 'ai', text: t.say, form: t.report?.form }]);
      if (t.report) {
        setStamp({ report: t.report, key: ++keys.current });
        setOnScreen(t.report.form);
      }
    } catch {
      restore();
      setFail(call.signal.aborted ? 'בוטל. ההודעה לא נשלחה לבוט.' : 'לא הגיעה תשובה מהשרת.');
    } finally {
      setBusy(null);
    }
  }

  function start() {
    const t = text.trim();
    if (!t) return;
    // a new message is a new conversation
    setMsgs([]);
    setTrace(null);
    setStamp(null);
    setOnScreen('');
    void send([{ role: 'user', text: t }], () => undefined);
  }

  function followUp() {
    const t = fix.trim();
    if (!t) return;
    setFix('');
    void send([...msgs, { role: 'user', text: t, form: onScreen || undefined }], () => setFix(t));
  }

  const secs = busy ? Math.max(0, Math.floor((now - busy.since) / 1000)) : 0;
  const turnFlags = trace?.flags.filter((f) => TURN_CODES.has(f.code)) ?? [];
  const earlier = msgs.slice(0, -2);
  const form = stamp ? parseForm(stamp.report.form) : null;

  return (
    <div className="space-y-6">
      <div className="card p-5">
        <label htmlFor="ws-message" className="label">
          מה הלקוח כותב
        </label>
        <textarea
          id="ws-message"
          ref={area}
          rows={4}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="input resize-y leading-7"
          placeholder="כותבים כאן הודעה כמו שלקוח היה כותב בתיבה של דף הבית"
        />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" className="btn-primary" disabled={!!busy || !text.trim()} onClick={start}>
            שליחה לבוט
          </button>
          {busy && (
            <>
              <span className="text-sm text-muted tabular-nums">קלוד עובד על זה... {secs} שניות</span>
              <button type="button" className="btn-ghost btn-sm" onClick={() => busy.call.abort()}>
                ביטול
              </button>
            </>
          )}
          {!busy && <span className="text-sm text-muted">הבוט עונה באמת, דרך קלוד. תשובה לוקחת בין 10 ל-60 שניות.</span>}
        </div>
        {fail && <p className="mt-2 text-sm font-medium text-bad">{fail}</p>}
      </div>

      {earlier.length > 0 && (
        <details className="card p-5">
          <summary className="cursor-pointer text-sm font-medium text-ink-2">השיחה עד עכשיו ({earlier.length} הודעות)</summary>
          <ol className="mt-3 space-y-2">
            {earlier.map((m, i) => (
              <li key={i} className={`rounded-lg px-3 py-2 text-sm leading-6 ${m.role === 'user' ? 'bg-surface text-ink' : 'bg-blue-50 text-ink-2'}`}>
                <span className="font-medium">{m.role === 'user' ? 'הלקוח: ' : 'הבוט: '}</span>
                {m.text}
              </li>
            ))}
          </ol>
        </details>
      )}

      {trace && (
        <div className="card space-y-5 p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <p className="text-lg font-semibold text-ink">
              {trace.err ? <span className="text-bad">אין תשובה מהבוט</span> : trace.outcome ? OUTCOME_NAMES[trace.outcome] : 'אין תוצאה'}
            </p>
            <p className="text-sm text-muted tabular-nums">הבוט ענה אחרי {trace.secs.toFixed(1)} שניות</p>
          </div>
          <p className="rounded-lg bg-surface px-3 py-2 text-sm leading-6 text-ink-2">
            <span className="font-medium">ההודעה: </span>
            {trace.message}
          </p>

          {trace.err && <p className="text-sm font-medium text-bad">{trace.err}</p>}

          {!trace.err && (
            <>
              {trace.left.length > 0 ? (
                <div className="rounded-xl border border-warn/40 bg-warn/10 p-4">
                  <p className="mb-2 font-semibold text-[#8a5800]">מילים של הלקוח שלא נכנסו לחותמת</p>
                  <ul className="flex flex-wrap gap-2">
                    {trace.left.map((w, i) => (
                      <li key={i} className="rounded-full border border-warn/40 bg-white px-3 py-1 text-sm text-ink">
                        {w}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                trace.report && <p className="text-sm text-ok">כל המילים של הלקוח נכנסו לחותמת.</p>
              )}

              <div>
                <h4 className="mb-1.5 text-sm font-semibold text-ink">מה הבוט קרא כטקסט של החותמת</h4>
                {trace.text.length ? (
                  <ul className="space-y-1 text-sm text-ink-2">
                    {trace.text.map((l, i) => (
                      <li key={i} className="rounded-lg border border-line px-3 py-1.5">
                        {l}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">הבוט לא קרא שום טקסט לחותמת.</p>
                )}
              </div>

              <div>
                <h4 className="mb-1.5 text-sm font-semibold text-ink">המשפט שהבוט כתב ללקוח</h4>
                <p className="rounded-lg bg-blue-50 px-3 py-2 text-[15px] leading-7 text-ink">{trace.say || '—'}</p>
                {trace.report && <p className="mt-1 text-xs text-muted">בכרטיס שבאתר המשפט הזה מוסתר כשנוצרה חותמת: הלקוח רואה רק את החותמת.</p>}
              </div>

              {trace.why && (
                <p className="text-sm text-ink-2">
                  <span className="font-medium">הסיבה, כמו שהבוט רשם אותה: </span>
                  {trace.why}
                </p>
              )}

              {turnFlags.length > 0 && <FlagList flags={turnFlags} />}
            </>
          )}
        </div>
      )}

      {stamp && form && (
        <div className="space-y-2">
          {trace && !trace.report && <p className="text-sm text-muted">בתור האחרון לא נוצרה חותמת חדשה. זו החותמת מהתור הקודם.</p>}
          <Inspector
            key={stamp.key}
            data={data}
            title="החותמת שהבוט עשה"
            form={form}
            report={stamp.report}
            pin={form.size !== 'auto' ? form.size : stamp.report.size}
            resetLabel="חזרה למה שהבוט עשה"
            onReport={(r) => {
              if (r) setOnScreen(r.form);
            }}
          />
        </div>
      )}

      {msgs.length > 0 && (
        <div className="card p-5">
          <label htmlFor="ws-fix" className="label">
            תיקון
          </label>
          <p className="mb-2 text-sm text-muted">ממשיכים את אותה שיחה, כמו שלקוח כותב תיקון בכרטיס. הבוט מקבל את החותמת כמו שהיא על המסך עכשיו.</p>
          <textarea id="ws-fix" rows={2} value={fix} onChange={(e) => setFix(e.target.value)} className="input resize-y leading-7" />
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="button" className="btn-primary btn-sm" disabled={!!busy || !fix.trim()} onClick={followUp}>
              שליחת התיקון
            </button>
            {busy && (
              <>
                <span className="text-sm text-muted tabular-nums">קלוד עובד על זה... {secs} שניות</span>
                <button type="button" className="btn-ghost btn-sm" onClick={() => busy.call.abort()}>
                  ביטול
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
