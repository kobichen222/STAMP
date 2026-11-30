'use server';

import { revalidatePath } from 'next/cache';
import type { Design } from '@/designer/types';
import type { LineAsk } from '@/stamp-bot/card-types';
import { applyOrderEdit, editOrderSchema, loadOrder, replaceItemBot, replaceItemDesign, saveOrder } from '@/server/orders/service';
import { requireStaff } from '@/server/staff';

export type EditResult = { ok: true; changes: string[]; total: number } | { ok: false; error: string };

const refresh = (id: string) => {
  revalidatePath(`/admin/orders/${id}/`);
  revalidatePath('/admin/orders/');
  revalidatePath('/admin/');
};

/** Admin: save a full edit of an existing order (customer, shipping, items, price). */
export async function updateOrder(id: string, input: unknown): Promise<EditResult> {
  const role = await requireStaff(['admin']);
  const parsed = editOrderSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'נא לבדוק את השדות: שם (2 תווים לפחות), טלפון וכמויות' };
  const o = await loadOrder(id);
  if (!o) return { ok: false, error: 'ההזמנה לא נמצאה' };
  try {
    const changes = await applyOrderEdit(o, parsed.data, role);
    await saveOrder(o);
    refresh(id);
    return { ok: true, changes, total: o.total };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'השמירה נכשלה' };
  }
}

/** Admin: save a design edited in the designer back into the order item. */
export async function saveOrderItemDesign(id: string, index: number, productSlug: string, design: Design): Promise<EditResult> {
  const role = await requireStaff(['admin']);
  const o = await loadOrder(id);
  if (!o) return { ok: false, error: 'ההזמנה לא נמצאה' };
  try {
    await replaceItemDesign(o, index, productSlug, design, role);
    await saveOrder(o);
    refresh(id);
    return { ok: true, changes: ['עיצוב'], total: o.total };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'השמירה נכשלה' };
  }
}

/**
 * Admin: replace one item with the stamp on the bot's card (/admin/orders/[id]/edit/stamp/[index]/). Only the card's
 * ask comes from the browser; the product, price, size and drawing are the server's (replaceItemBot).
 */
export async function saveOrderItemBot(id: string, index: number, ask: LineAsk): Promise<EditResult> {
  const role = await requireStaff(['admin']);
  const o = await loadOrder(id);
  if (!o) return { ok: false, error: 'ההזמנה לא נמצאה' };
  try {
    await replaceItemBot(o, index, ask, role);
    await saveOrder(o);
    refresh(id);
    return { ok: true, changes: ['עיצוב'], total: o.total };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'השמירה נכשלה' };
  }
}

/** Admin: move an order to the recycle bin. */
export async function deleteOrder(id: string): Promise<EditResult> {
  const role = await requireStaff(['admin']);
  const { getStore } = await import('@/server/store');
  await getStore().deleteOrder(id, role);
  refresh(id);
  revalidatePath('/admin/orders/trash/');
  return { ok: true, changes: ['נמחקה'], total: 0 };
}

export async function restoreOrder(id: string): Promise<EditResult> {
  await requireStaff(['admin']);
  const { getStore } = await import('@/server/store');
  const o = await getStore().restoreDeleted(id);
  if (!o) return { ok: false, error: 'ההזמנה לא נמצאה בסל המחזור' };
  refresh(id);
  revalidatePath('/admin/orders/trash/');
  return { ok: true, changes: ['שוחזרה'], total: o.total };
}

export async function purgeOrder(id: string): Promise<EditResult> {
  await requireStaff(['admin']);
  const { getStore } = await import('@/server/store');
  await getStore().purgeDeleted(id);
  revalidatePath('/admin/orders/trash/');
  return { ok: true, changes: ['נמחקה לצמיתות'], total: 0 };
}
