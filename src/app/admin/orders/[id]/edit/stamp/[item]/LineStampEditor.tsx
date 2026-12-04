'use client';

import { useRouter } from 'next/navigation';
import { StampBox, type LineEdit } from '@/components/home/StampBox';
import type { PricingRules } from '@/lib/pricing';
import type { LineAsk } from '@/stamp-bot/card-types';
import { saveOrderItemBot } from '@/app/admin/order-edit-actions';

/** The bot's box fixed to one order line: one card, saved into the order instead of the cart. */
export function LineStampEditor({
  id,
  itemId,
  rev,
  open,
  on,
  body,
  qty,
  back,
  rules,
}: {
  id: string;
  /** The line's stable id and the rev the page was opened with (a newer line refuses the save). */
  itemId: string;
  rev: number;
  open: LineEdit['open'];
  on: string;
  body: string;
  qty: number;
  back: string;
  rules: PricingRules;
}) {
  const router = useRouter();

  // null = saved, and the page goes back to the order's edit page; otherwise the reason, shown under the bar
  async function save(ask: LineAsk): Promise<string | null> {
    try {
      const r = await saveOrderItemBot(id, itemId, rev, ask);
      if (!r.ok) return r.error;
    } catch {
      return 'השמירה נכשלה';
    }
    router.push(back);
    router.refresh();
    return null;
  }

  return <StampBox idPrefix="order-line" rules={rules} edit={{ open, on, body, qty, label: 'שמירה בהזמנה', busyLabel: 'שומרים…', save }} />;
}
