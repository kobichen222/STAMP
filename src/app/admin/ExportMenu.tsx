'use client';

import { useEffect, useState } from 'react';
import { EXPORT_FORMATS, type ExportFormat } from '@/lib/export-formats';

const PREF_KEY = 's2g-export-format';

/**
 * Production download in any format: the station picks the format its
 * CorelDRAW / laser software imports (remembered on this computer) and
 * whether to mirror; files are generated on demand from the locked design.
 */
export function ExportMenu({ orderId, itemId, mirror, hasRasterLogo, logo, compact = false }: { orderId: string; /** The line's stable id. */ itemId: string; mirror: boolean; hasRasterLogo?: boolean; /** The design carries a customer logo: 'png' when its picture can be downloaded too. */ logo?: 'vector' | 'png'; compact?: boolean }) {
  const [format, setFormat] = useState<ExportFormat | 'zip'>('pdf');
  const [mir, setMir] = useState(mirror);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(PREF_KEY);
      if (saved && (saved === 'zip' || EXPORT_FORMATS.some((f) => f.id === saved))) setFormat(saved as ExportFormat | 'zip');
    } catch {
      /* ignore */
    }
  }, []);

  const choose = (f: ExportFormat | 'zip') => {
    setFormat(f);
    try {
      localStorage.setItem(PREF_KEY, f);
    } catch {
      /* ignore */
    }
  };

  const href = (f: string) => `/api/admin/export/?order=${encodeURIComponent(orderId)}&item=${encodeURIComponent(itemId)}&format=${f}&mirror=${mir ? 1 : 0}`;
  const current = EXPORT_FORMATS.find((f) => f.id === format);

  return (
    <div className={`rounded-xl border border-line bg-white ${compact ? 'p-2' : 'p-3'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor={`fmt-${orderId}-${itemId}`}>
          פורמט קובץ
        </label>
        <select id={`fmt-${orderId}-${itemId}`} value={format} onChange={(e) => choose(e.target.value as ExportFormat | 'zip')} className="input !h-9 !w-auto min-w-0 flex-1 !py-1 text-sm" dir="ltr">
          {EXPORT_FORMATS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
          <option value="zip">ZIP – כל הפורמטים</option>
        </select>
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={mir} onChange={(e) => setMir(e.target.checked)} className="h-4 w-4 accent-[#2457ff]" />
          מראה
        </label>
        <a href={href(format)} className="btn-primary btn-sm">
          הורדה
        </a>
      </div>
      {!compact && <p className="mt-1.5 text-xs text-muted">{format === 'zip' ? 'כל הפורמטים בקובץ אחד + הוראות ייבוא ל-CorelDRAW' : current?.note}</p>}
      {logo && (
        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2 text-sm">
          <span className="font-semibold">הלוגו שהלקוח העלה:</span>
          <a href={href('logo-ai')} className="btn-outline btn-sm">
            AI לקורל
          </a>
          {logo === 'png' && (
            <a href={href('logo-png')} className="btn-outline btn-sm">
              תמונה PNG
            </a>
          )}
        </div>
      )}
      {hasRasterLogo && !compact && <p className="mt-1 text-xs text-muted">תמונה שהלקוח העלה נכנסת לכל הפורמטים כקווי מתאר.</p>}
    </div>
  );
}
