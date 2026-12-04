import Link from 'next/link';
import { notFound } from 'next/navigation';
import { publicRules } from '@/lib/public-rules';
import { pricingRulesFor } from '@/server/orders/service';
import { getOrder } from '@/server/store/orders';
import { requireStaff } from '@/server/staff';
import { drawable } from '@/stamp-bot/families';
import { LineStampEditor } from './LineStampEditor';

export const metadata = { title: 'עריכת חותמת בהזמנה' };
export const dynamic = 'force-dynamic';

/**
 * Staff fix one stamp of an order through the bot's card. A bot line opens with its own form and ink (as the cart's
 * "עריכה" opens a line); a line designed in the old editor opens an empty box, drawn on the line's product when the
 * bot can draw it. Saving replaces the line on the server (saveOrderItemBot) and returns to the order's edit page.
 */
export default async function EditOrderStampPage({ params }: { params: Promise<{ id: string; item: string }> }) {
  await requireStaff(['admin']);
  const { id, item } = await params;
  const o = await getOrder(id);
  if (!o) notFound();
  // the line by its stable id (never by its place in the list)
  const i = o.items.findIndex((x) => x.id === item);
  const it = o.items[i];
  if (!it) notFound();
  // the live catalog (hidden products, prices) before drawable() and the card's prices read it
  const rules = publicRules(await pricingRulesFor());
  const bot = it.design.bot?.form;
  const on = it.productSlug && drawable(it.productSlug) ? it.productSlug : '';
  const back = `/admin/orders/${o.id}/edit/`;
  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-24 sm:space-y-5 lg:pb-10">
      <div>
        <Link href={back} className="text-sm text-muted hover:text-ink">
          → חזרה לעריכת ההזמנה, בלי לשמור
        </Link>
        <h1 className="mt-1 text-xl font-bold sm:text-2xl">
          עריכת חותמת · פריט {i + 1} · <span dir="ltr">{o.id}</span>
        </h1>
        <p className="mt-1 text-sm text-muted">
          {it.productName} · {it.size} · כמות {it.quantity}. הכמות והתוספות נשארות כמו בהזמנה, והמחיר מחושב מחדש בשמירה.
        </p>
        {!bot && <p className="mt-2 rounded-xl bg-warn/10 px-3 py-2 text-sm text-warn">החותמת עוצבה בעורך. שמירה תחליף את העיצוב שלה בחותמת מהצ׳אט.</p>}
        {o.paymentStatus === 'paid' && <p className="mt-2 rounded-xl bg-warn/10 px-3 py-2 text-sm text-warn">ההזמנה כבר שולמה (₪{o.total}). שינוי במחיר לא מחייב או מזכה את הלקוח אוטומטית.</p>}
      </div>
      <LineStampEditor
        id={o.id}
        itemId={it.id}
        rev={it.rev}
        open={bot ? { form: bot, ink: it.design.inkColor ?? it.ink } : null}
        on={on}
        body={it.productSlug ?? ''}
        qty={it.quantity}
        back={back}
        rules={rules}
      />
    </div>
  );
}
