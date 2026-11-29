'use client';

import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Report } from '@/stamp-bot/workshop/types';
import { Icon } from '@/components/ui/Icon';
import { Inspector } from './Inspector';
import { sizeLabel, svgSrc, type Kind, type WorkshopData } from './model';

// Printing shows only the sheet of imprints (a direct child of body, so everything else of the page can be hidden),
// each imprint in true millimetres.
const PRINT_CSS = `
#ws-print { display: none; }
@media print {
  @page { margin: 12mm; }
  body > *:not(#ws-print) { display: none !important; }
  #ws-print { display: flex !important; flex-wrap: wrap; gap: 10mm 12mm; align-items: flex-end; direction: rtl; }
  #ws-print figure { margin: 0; break-inside: avoid; }
  #ws-print img { display: block; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  #ws-print figcaption { margin-top: 2mm; font-size: 9pt; color: #000; }
}
`;

/** The first tab: one card per size the bot draws, each starting from its sample, and the true-size print of them all. */
export function ModelsTab({ data }: { data: WorkshopData }) {
  const [reports, setReports] = useState<Record<string, Report | null>>(() => Object.fromEntries(data.cards.map((c) => [c.key, c.report])));
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const onReport = useCallback((key: string, r: Report | null) => setReports((m) => (m[key] === r ? m : { ...m, [key]: r })), []);

  const kinds = [...new Set(data.cards.map((c) => c.kind))] as Kind[];

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2">
        <button type="button" className="btn-dark btn-sm" onClick={() => window.print()}>
          <Icon name="file" size={16} />
          הדפסה בגודל אמיתי
        </button>
        <p className="text-sm text-muted">להדפיס ב-100%, בלי &quot;התאמה לעמוד&quot;, כדי שכל חותמת תצא במידה האמיתית שלה.</p>
      </div>

      <div className="space-y-10">
        {kinds.map((kind) => (
          <div key={kind}>
            <h2 className="mb-4 text-xl font-bold text-ink">{kind === 'status' ? 'חותמת מצב' : `חותמת ${data.editor.kindLabels[kind]}`}</h2>
            <div className="space-y-6">
              {data.cards
                .filter((c) => c.kind === kind)
                .map((c) => (
                  <Inspector
                    key={c.key}
                    data={data.editor}
                    title={c.title}
                    form={c.form}
                    report={c.report}
                    pin={c.size}
                    resetLabel="שחזר דוגמה"
                    onReport={(r) => onReport(c.key, r)}
                  />
                ))}
            </div>
          </div>
        ))}
      </div>

      {ready &&
        createPortal(
          <div id="ws-print" aria-hidden="true">
            <style>{PRINT_CSS}</style>
            {data.cards.map((c) => {
              const r = reports[c.key];
              if (!r) return null;
              return (
                <figure key={c.key}>
                  <img src={svgSrc(r.svg)} alt="" style={{ width: `${r.w}mm`, height: `${r.h}mm` }} />
                  <figcaption>
                    {c.kind === 'status' && 'חותמת מצב · '}
                    {r.size === c.size ? c.title : sizeLabel(r.kind, r.size)}
                  </figcaption>
                </figure>
              );
            })}
          </div>,
          document.body,
        )}
    </div>
  );
}
