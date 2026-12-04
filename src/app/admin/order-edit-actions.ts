'use server';

import { revalidatePath } from 'next/cache';
import type { Design } from '@/designer/types';
import type { LineAsk } from '@/stamp-bot/card-types';
import {
  applyOrderEdit,
  deleteOrder as softDeleteOrder,
  editOrderSchema,
  purgeOrder as purgeDeletedOrder,
  replaceItemBot,
  replaceItemDesign,
  restoreOrder as restoreDeletedOrder,
} from '@/server/orders/service';
import { OrderConflictError } from '@/server/store/orders';
import { requireStaff } from '@/server/staff';

export type EditResult = { ok: true; changes: string[]; total: number } | { ok: false; error: string };

/** Shown when the order changed (another staff member, a payment, a status move) after the form or designer opened. */
const CONFLICT = 'ההזמנה השתנתה מאז שנפתח הטופס. טענו מחדש';

const refresh = (id: string) => {
  revalidatePath(`/admin/orders/${id}/`);
  revalidatePath('/admin/orders/');
  revalidatePath('/admin/');
};

const failure = (e: unknown): EditResult => ({ ok: false, error: e instanceof OrderConflictError ? CONFLICT : e instanceof Error ? e.message : 'השמירה נכשלה' });

/**
 * Admin: save a full edit of an existing order (customer, shipping, items, price). `version` is the order version the
 * form was opened with: a newer order refuses the edit (CONFLICT) instead of overwriting it.
 */
export async function updateOrder(id: string, version: number, input: unknown): Promise<EditResult> {
  const role = await requireStaff(['admin']);
  const parsed = editOrderSchema.safeParse(input);
  if (!parsed.success || !Number.isInteger(version)) return { ok: false, error: 'נא לבדוק את השדות: שם (2 תווים לפחות), טלפון וכמויות' };
  try {
    const { changes, order } = await applyOrderEdit(id, version, parsed.data, role);
    refresh(id);
    return { ok: true, changes, total: order.total };
  } catch (e) {
    return failure(e);
  }
}

/** Admin: save a design edited in the designer back into the order line `itemId`, as it was at `rev`. */
export async function saveOrderItemDesign(id: string, itemId: string, rev: number, productSlug: string, design: Design): Promise<EditResult> {
  const role = await requireStaff(['admin']);
  try {
    const order = await replaceItemDesign(id, itemId, rev, productSlug, design, role);
    refresh(id);
    return { ok: true, changes: ['עיצוב'], total: order.total };
  } catch (e) {
    return failure(e);
  }
}

/**
 * Admin: replace one item with the stamp on the bot's card (/admin/orders/[id]/edit/stamp/[item]/). Only the card's
 * ask comes from the browser; the product, price, size and drawing are the server's (replaceItemBot).
 */
export async function saveOrderItemBot(id: string, itemId: string, rev: number, ask: LineAsk): Promise<EditResult> {
  const role = await requireStaff(['admin']);
  try {
    const order = await replaceItemBot(id, itemId, rev, ask, role);
    refresh(id);
    return { ok: true, changes: ['עיצוב'], total: order.total };
  } catch (e) {
    return failure(e);
  }
}

/** Admin: move an order to the recycle bin. */
export async function deleteOrder(id: string): Promise<EditResult> {
  const role = await requireStaff(['admin']);
  await softDeleteOrder(id, role);
  refresh(id);
  revalidatePath('/admin/orders/trash/');
  return { ok: true, changes: ['נמחקה'], total: 0 };
}

export async function restoreOrder(id: string): Promise<EditResult> {
  const role = await requireStaff(['admin']);
  const o = await restoreDeletedOrder(id, role);
  if (!o) return { ok: false, error: 'ההזמנה לא נמצאה בסל המחזור' };
  refresh(id);
  revalidatePath('/admin/orders/trash/');
  return { ok: true, changes: ['שוחזרה'], total: o.total };
}

export async function purgeOrder(id: string): Promise<EditResult> {
  await requireStaff(['admin']);
  await purgeDeletedOrder(id);
  revalidatePath('/admin/orders/trash/');
  return { ok: true, changes: ['נמחקה לצמיתות'], total: 0 };
}
