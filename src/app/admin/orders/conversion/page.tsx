import Link from 'next/link';
import { formatDate } from '@/lib/format';
import { requireStaff } from '@/server/staff';
import { listConversion } from '@/server/store/orders';
import { acknowledgeConversionRow } from '../../actions';

export const metadata = { title: 'בדיקת המרת הזמנות' };
export const dynamic = 'force-dynamic';

/** A value from the old document or the tables, short enough for one line. */
const show = (v: unknown) => {
  if (v === undefined) return '—';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 300 ? `${s.slice(0, 300)}…` : s;
};

/**
 * Orders whose conversion from the old `data` document does not match (docs/ORDER_MODEL.md section 5, R7-R11): the
 * problem, the differences between the document and the tables, and keys of the document that have no column.
 * Staff check each row and mark it; the dashboard counts the rows not marked yet.
 */
export default async function ConversionPage() {
  await requireStaff(['admin']);
  const rows = await listConversion();
  const open = rows.filter((r) => !r.acknowledgedAt).length;
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div>
        <Link href="/admin/orders/" className="text-sm text-muted hover:text-ink">
          → כל ההזמנות
        </Link>
        <h1 className="mt-1 text-xl font-bold sm:text-2xl">
          הזמנות שההמרה שלהן לא תואמת <span className="text-base font-medium text-muted">({open} לבדיקה)</span>
        </h1>
        <p className="mt-1 text-sm text-muted">כל שורה היא הזמנה שבה מה שנשמר בטבלאות החדשות שונה ממה שהיה בהזמנה הישנה. בודקים את ההזמנה ומסמנים כנבדק.</p>
      </div>
      <ul className="space-y-3">
        {rows.map((r) => (
          <li key={r.orderId} className={`card p-4 ${r.acknowledgedAt ? 'opacity-60' : ''}`}>
            <div className="flex flex-wrap items-center gap-2">
              {r.source === 'orders' ? (
                <Link href={`/admin/orders/${r.orderId}/`} className="font-bold text-blue" dir="ltr">
                  {r.orderId}
                </Link>
              ) : (
                <span className="font-bold" dir="ltr">
                  {r.orderId}
                </span>
              )}
              <span className="rounded-full bg-surface px-2 py-0.5 text-xs">{r.source === 'trash' ? 'מסל המחזור' : 'הזמנה'}</span>
              {r.ok === false && <span className="rounded-full bg-bad/10 px-2 py-0.5 text-xs font-semibold text-bad">לא תואם</span>}
              {r.ok === null && <span className="rounded-full bg-warn/15 px-2 py-0.5 text-xs font-semibold text-warn">לא הושווה</span>}
              {r.dataChanged && <span className="rounded-full bg-warn/15 px-2 py-0.5 text-xs font-semibold text-warn">הקוד הישן כתב אחרי ההמרה</span>}
              <span className="ms-auto">
                {r.acknowledgedAt ? (
                  <span className="text-xs text-muted">
                    נבדק {formatDate(r.acknowledgedAt)}
                    {r.acknowledgedBy ? ` · ${r.acknowledgedBy}` : ''}
                  </span>
                ) : (
                  <form action={acknowledgeConversionRow.bind(null, r.orderId)}>
                    <button className="btn-outline btn-sm">סמן כנבדק</button>
                  </form>
                )}
              </span>
            </div>
            {r.problem && <p className="mt-2 rounded-lg bg-bad/5 px-3 py-2 text-sm text-bad">{r.problem}</p>}
            {r.diffs.length > 0 && (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-xs" dir="ltr">
                  <thead>
                    <tr className="text-left text-muted">
                      <th className="py-1 pe-3 font-medium">path</th>
                      <th className="py-1 pe-3 font-medium">data</th>
                      <th className="py-1 font-medium">tables</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.diffs.map((d, n) => (
                      <tr key={n} className="border-t border-line align-top">
                        <td className="py-1 pe-3 font-semibold">{d.path}</td>
                        <td className="break-all py-1 pe-3">{show(d.data)}</td>
                        <td className="break-all py-1">{show(d.tables)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {r.unmapped.length > 0 && (
              <div className="mt-2 text-xs">
                <p className="font-semibold">שדות שאין להם מקום בטבלאות (יאבדו כשהמסמך הישן יימחק):</p>
                <ul className="mt-1 space-y-0.5" dir="ltr">
                  {r.unmapped.map((u, n) => (
                    <li key={n} className="break-all">
                      <span className="font-semibold">{u.path}</span>: {show(u.value)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </li>
        ))}
        {!rows.length && <li className="card p-8 text-center text-sm text-muted">אין הזמנות לבדיקה – ההמרה תואמת בכולן.</li>}
      </ul>
    </div>
  );
}
