'use server';

import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import {
  addStaffNote,
  applyStatus,
  cancelZigZag as cancelZigZagShipment,
  finishJob as finishProductionJob,
  logPrint as logPrintEvent,
  markInProduction as markOrderInProduction,
  markPaid as markOrderPaid,
  refreshZigZag,
  resendOrderEmails,
  runPreflight,
  sendStatusEmail,
  setTracking as setOrderTracking,
  shipZigZag,
  startJob as startProductionJob,
  statusEvent,
  toggleUrgent as toggleOrderUrgent,
} from '@/server/orders/service';
import { ORDER_STATUSES, type Order, type OrderStatus } from '@/server/orders/types';
import { acknowledgeConversion, getOrder, listOrders } from '@/server/store/orders';
import { ShippingApiError } from '@/server/shipping/datalogics';
import { requireStaff } from '@/server/staff';

// Every action checks the role, runs ONE service command (each is atomic in the store) and revalidates the pages
// that show the order. Nothing here mutates an order in memory or saves a whole order.

function refresh(id: string) {
  revalidatePath(`/admin/orders/${id}/`);
  revalidatePath('/admin/production/');
  revalidatePath('/admin/');
}

async function mustGet(id: string): Promise<Order> {
  const o = await getOrder(id);
  if (!o) throw new Error('order not found');
  return o;
}

const workerName = (worker: string) => worker.trim().slice(0, 40) || 'ייצור';

/** `notifyCustomer`: staff approved e-mailing the customer about this step (otherwise only the studio copy). */
export async function setStatus(id: string, to: string, note?: string, notifyCustomer = false) {
  if (!(ORDER_STATUSES as readonly string[]).includes(to)) throw new Error('bad status');
  const role = await requireStaff(['admin']);
  const r = await applyStatus(await mustGet(id), to as OrderStatus, role, note, { force: true, deferNotify: true });
  refresh(id);
  // The e-mails go out after the answer, so the button responds at once.
  const event = r.deferredEvent;
  if (event) after(() => sendStatusEmail(id, event, notifyCustomer).catch((err) => console.error('[status-email]', id, err)));
}

/** Sends the customer the e-mail of the order's current status (in production / ready / shipped), once. */
export async function sendCustomerUpdate(id: string) {
  await requireStaff(['admin']);
  const o = await getOrder(id);
  const event = o && statusEvent(o.status);
  if (!event) return;
  await sendStatusEmail(id, event, true, false);
  revalidatePath(`/admin/orders/${id}/`);
}

export async function addNote(id: string, formData: FormData) {
  const text = String(formData.get('text') ?? '').trim().slice(0, 2000);
  if (!text) return;
  const role = await requireStaff(['admin']);
  await addStaffNote(id, text, role);
  refresh(id);
}

export async function setTracking(id: string, formData: FormData) {
  const role = await requireStaff(['admin']);
  await setOrderTracking(
    id,
    {
      carrier: String(formData.get('carrier') ?? '').slice(0, 60) || undefined,
      trackingNumber: String(formData.get('trackingNumber') ?? '').slice(0, 80) || undefined,
      trackingUrl: String(formData.get('trackingUrl') ?? '').slice(0, 300) || undefined,
    },
    role,
    { ship: formData.get('ship') === '1', notify: formData.get('notify') === '1' },
  );
  refresh(id);
}

export async function markPaid(id: string, formData: FormData) {
  const role = await requireStaff(['admin']);
  await markOrderPaid(id, { ref: String(formData.get('ref') ?? '').slice(0, 80) || undefined, actor: role });
  refresh(id);
}

export async function retryProduction(id: string) {
  const role = await requireStaff(['admin']);
  await runPreflight(await mustGet(id), role, { staffRetry: true });
  refresh(id);
}

export async function toggleUrgent(id: string) {
  const role = await requireStaff(['admin']);
  await toggleOrderUrgent(id, role);
  refresh(id);
}

/** Production station: lock job to a worker and start (spec §141). */
export async function startJob(id: string, worker: string) {
  await requireStaff(['admin', 'production']);
  await startProductionJob(id, workerName(worker));
  refresh(id);
}

export async function finishJob(id: string, worker: string) {
  await requireStaff(['admin', 'production']);
  await finishProductionJob(id, workerName(worker));
  refresh(id);
}

// ------------------------------------------------------------------ ZigZag (DataLogics)

export type ShipResult = { ok: true; msg: string } | { ok: false; msg: string };

async function shipAction(id: string, fn: (id: string, role: string) => Promise<string>): Promise<ShipResult> {
  try {
    const role = await requireStaff(['admin']);
    const msg = await fn(id, role);
    refresh(id);
    return { ok: true, msg };
  } catch (e) {
    if (e instanceof ShippingApiError) return { ok: false, msg: e.message };
    console.error('[zigzag]', id, e);
    return { ok: false, msg: 'הפעולה נכשלה' };
  }
}

export async function sendToZigZag(id: string): Promise<ShipResult> {
  return shipAction(id, shipZigZag);
}

export async function cancelZigZag(id: string): Promise<ShipResult> {
  return shipAction(id, cancelZigZagShipment);
}

export async function refreshZigZagStatus(id: string): Promise<ShipResult> {
  return shipAction(id, refreshZigZag);
}

export async function resendEmails(id: string) {
  const role = await requireStaff(['admin']);
  await resendOrderEmails(await mustGet(id), role);
  refresh(id);
}

/** Print log: which printer / computer printed which plate (the browser can't tell us the printer, so staff type it once). */
export async function logPrint(id: string, info: { itemId: string; printer: string; mirror: boolean; size: string; device: string }) {
  const role = await requireStaff(['admin', 'production']);
  await logPrintEvent(id, { itemId: info.itemId, printer: info.printer.trim().slice(0, 80) || 'לא צוין', mirror: info.mirror, size: info.size, device: info.device.slice(0, 160) }, role);
  refresh(id);
}

export async function markInProduction(id: string) {
  const role = await requireStaff(['admin', 'production']);
  await markOrderInProduction(id, role);
  refresh(id);
}

/** Conversion page (R11): staff checked a conversion problem row; it no longer counts on the dashboard. */
export async function acknowledgeConversionRow(orderId: string) {
  const role = await requireStaff(['admin']);
  await acknowledgeConversion(orderId, role);
  revalidatePath('/admin/orders/conversion/');
  revalidatePath('/admin/');
}

export interface PrintJob {
  orderId: string;
  customer: string;
  readyAt: string;
  urgent: boolean;
  /** itemId = the line's stable id (print log, links); position = its place in the order (0-based, labels). */
  items: { itemId: string; position: number; name: string; w: number; h: number; shape: 'rect' | 'round'; mirror: boolean; quantity: number; svg: string }[];
}

/** Print station: orders that are paid, checked and waiting for the laser (oldest first). */
export async function printQueue(): Promise<PrintJob[]> {
  await requireStaff(['admin', 'production']);
  const { exportDesign } = await import('@/server/production-engine');
  const orders = await listOrders({ view: 'full', status: ['READY_FOR_PRODUCTION'], limit: 30 });
  const jobs: PrintJob[] = [];
  for (const o of orders) {
    const readyAt = [...o.audit].reverse().find((a) => a.to === 'READY_FOR_PRODUCTION')?.at ?? o.updatedAt;
    const items = [];
    for (const [position, it] of o.items.entries()) {
      const out = await exportDesign(it.design, 'svg', it.mirror, { orderId: o.id, customer: o.customer.company || o.customer.name, productName: it.productName, ink: it.ink, quantity: it.quantity, index: position });
      items.push({ itemId: it.id, position, name: it.productName, w: it.design.width, h: it.design.height, shape: it.design.shape, mirror: it.mirror, quantity: it.quantity, svg: String(out.data).replace(/<\?xml[^>]*>\s*/, '') });
    }
    jobs.push({ orderId: o.id, customer: o.customer.company || o.customer.name, readyAt, urgent: !!o.urgent, items });
  }
  return jobs.sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.readyAt.localeCompare(b.readyAt));
}
