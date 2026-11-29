'use client';

import type { Flag, FlagLevel, Report } from '@/stamp-bot/workshop/types';
import { num, sizeLabel, svgSrc } from './model';

const LEVEL_CLASS: Record<FlagLevel, string> = {
  error: 'border-bad/25 bg-bad/5 text-bad',
  warn: 'border-warn/30 bg-warn/10 text-[#8a5800]',
  info: 'border-line bg-surface text-muted',
};
const LEVEL_DOT: Record<FlagLevel, string> = { error: 'bg-bad', warn: 'bg-warn', info: 'bg-muted/50' };

export const hasError = (flags: Flag[]) => flags.some((f) => f.level === 'error');

/** The imprint large, in its true proportions, on the card's paper colour. */
export function Imprint({ report, faded, px = 11 }: { report: Report; faded?: boolean; px?: number }) {
  return (
    <div className="grid min-h-[180px] place-items-center rounded-xl bg-[#fdfcf8] p-5">
      <img
        src={svgSrc(report.svg)}
        alt={`החותמת במידה ${sizeLabel(report.kind, report.size)}`}
        style={{ width: report.w * px, maxWidth: '100%', aspectRatio: `${report.w} / ${report.h}` }}
        className={`h-auto transition-opacity ${faded ? 'opacity-40' : ''}`}
      />
    </div>
  );
}

/** Every flag with its sentence: errors in red, warnings in amber, the rest in grey. */
export function FlagList({ flags, empty = 'אין דגלים: לא נמצא כאן שום דבר לבדוק.' }: { flags: Flag[]; empty?: string }) {
  if (!flags.length) return <p className="text-sm text-ok">{empty}</p>;
  return (
    <ul className="space-y-1.5">
      {flags.map((f, i) => (
        <li key={i} className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm leading-6 ${LEVEL_CLASS[f.level]}`}>
          <span aria-hidden="true" className={`mt-2 h-2 w-2 shrink-0 rounded-full ${LEVEL_DOT[f.level]}`} />
          <span>{f.text}</span>
        </li>
      ))}
    </ul>
  );
}

export function LevelDot({ level }: { level: FlagLevel }) {
  return <span aria-hidden="true" className={`inline-block h-2 w-2 shrink-0 rounded-full ${LEVEL_DOT[level]}`} />;
}

/** The short facts of the finished stamp: where it came out, the smallest letter, the margin, may it be ordered. */
export function Facts({ report }: { report: Report }) {
  const rows: [string, React.ReactNode][] = [
    ['יצאה במידה', sizeLabel(report.kind, report.size)],
    ['מראה', report.lookLabel],
    ['האות הקטנה ביותר', `${num(report.minCapMm)} מ״מ · ${num(report.minPt)} נק׳`],
    ['המרחק הקטן של הדיו מהקצה', report.marginMm == null ? '—' : `${num(report.marginMm)} מ״מ`],
    [
      'אפשר להזמין',
      report.orderable ? (
        <span className="font-medium text-ok">כן</span>
      ) : (
        <span className="font-medium text-bad">לא{report.why ? `: ${report.why}` : ''}</span>
      ),
    ],
  ];
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const TH = 'px-3 py-2 text-start text-xs font-medium text-muted';
const TD = 'px-3 py-2 align-top';

/** "Why this size": every size of the kind, the rows the text takes in it and its smallest letter. */
export function TriesTable({ report }: { report: Report }) {
  const alone = report.pinned && report.autoSize !== report.size;
  return (
    <div>
      <h4 className="mb-2 text-sm font-semibold text-ink">למה המידה הזו</h4>
      <div className="overflow-hidden rounded-xl border border-line">
        <table className="w-full text-sm">
          <thead className="bg-surface">
            <tr>
              <th className={TH}>מידה</th>
              <th className={TH}>מוצרים</th>
              <th className={TH}>שורות</th>
              <th className={TH}>האות הקטנה</th>
              <th className={TH}>נכנס?</th>
            </tr>
          </thead>
          <tbody>
            {report.tries.map((t) => {
              const here = t.size === report.size;
              return (
                <tr key={t.size} className={`border-t border-line ${here ? 'bg-blue-50' : ''}`}>
                  <td className={`${TD} whitespace-nowrap`}>
                    {sizeLabel(report.kind, t.size)}
                    {here && <span className="ms-2 rounded-full bg-blue px-2 py-0.5 text-[11px] font-medium text-white">יצאה בה</span>}
                  </td>
                  <td className={`${TD} ${t.bodies.length ? '' : 'text-muted'}`}>{t.bodies.length ? t.bodies.join(', ') : 'אין מוצר גלוי'}</td>
                  <td className={`${TD} tabular-nums whitespace-nowrap`}>
                    {t.rows} מתוך {t.easy}
                    {t.easy < t.maxRows && <span className="text-muted"> (מותר {t.maxRows})</span>}
                  </td>
                  <td className={`${TD} tabular-nums whitespace-nowrap`}>{num(t.capMm)} מ״מ</td>
                  <td className={TD}>
                    {t.fits ? <span className="text-ok">כן{t.why ? ` - ${t.why}` : ''}</span> : <span className="text-bad">לא{t.why ? ` - ${t.why}` : ''}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {alone && (
        <p className="mt-2 text-sm text-ink-2">
          {report.autoSize
            ? `בלי מידה קבועה, הבוט היה בוחר בעצמו במידה ${sizeLabel(report.kind, report.autoSize)}.`
            : 'בלי מידה קבועה, הבוט לא היה מוצא אף מידה שהטקסט הזה נכנס בה.'}
        </p>
      )}
    </div>
  );
}

/** The lines as they print, each with its letter height and font size. */
export function LinesTable({ report }: { report: Report }) {
  return (
    <div>
      <h4 className="mb-2 text-sm font-semibold text-ink">השורות כמו שהן מודפסות</h4>
      {report.lines.length ? (
        <div className="overflow-hidden rounded-xl border border-line">
          <table className="w-full text-sm">
            <thead className="bg-surface">
              <tr>
                <th className={TH}>שורה</th>
                <th className={TH}>גובה האות</th>
                <th className={TH}>גודל הגופן</th>
              </tr>
            </thead>
            <tbody>
              {report.lines.map((l, i) => (
                <tr key={i} className="border-t border-line">
                  <td className={TD}>
                    <span className={l.ph ? 'text-muted' : 'text-ink'}>{l.text}</span>
                    {l.ph && <span className="ms-2 rounded-full bg-warn/15 px-2 py-0.5 text-[11px] font-medium text-[#8a5800]">חסר - מודפס שם השדה</span>}
                  </td>
                  <td className={`${TD} tabular-nums whitespace-nowrap`}>{l.capMm == null ? '—' : `${num(l.capMm)} מ״מ`}</td>
                  <td className={`${TD} tabular-nums whitespace-nowrap`}>{l.pt == null ? '—' : `${num(l.pt)} נק׳`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-muted">אין שורות על החותמת.</p>
      )}
    </div>
  );
}
