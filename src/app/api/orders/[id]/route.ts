import { NextResponse } from 'next/server';
import { customerDecision, verifyToken } from '@/server/orders/service';
import { statusLabel } from '@/server/orders/types';
import { getOrder } from '@/server/store/orders';

type Ctx = { params: Promise<{ id: string }> };

const NOT_WAITING = 'ההזמנה אינה ממתינה לאישור';

/** Public order tracking – requires the order token from the confirmation link. */
export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const token = new URL(req.url).searchParams.get('t');
  const o = await getOrder(id);
  if (!verifyToken(o, token)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({
    id: o!.id,
    createdAt: o!.createdAt,
    status: o!.status,
    statusLabel: statusLabel(o!.status, o!.shipping.method),
    total: o!.total,
    shipping: { label: o!.shipping.label, trackingNumber: o!.shipping.trackingNumber, trackingUrl: o!.shipping.trackingUrl },
    items: o!.items.map((i) => ({ productName: i.productName, size: i.size, quantity: i.quantity, ink: i.ink, total: i.total, ready: i.preflight.ready })),
  });
}

/** Customer proof approval / change request (spec §137). */
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as { token?: string; action?: 'approve' | 'change'; note?: string };
  const o = await getOrder(id);
  if (!verifyToken(o, body.token ?? null)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (o!.status !== 'AWAITING_APPROVAL') return NextResponse.json({ error: NOT_WAITING }, { status: 409 });
  if (body.action !== 'approve' && body.action !== 'change') return NextResponse.json({ error: 'bad action' }, { status: 400 });
  // compare-and-set from AWAITING_APPROVAL: null = staff (or another tab) moved the order meanwhile
  const fresh = await customerDecision(o!, body.action, body.action === 'change' ? String(body.note ?? '').slice(0, 1000) : undefined);
  if (!fresh) return NextResponse.json({ error: NOT_WAITING }, { status: 409 });
  return NextResponse.json({ status: fresh.status, statusLabel: statusLabel(fresh.status, fresh.shipping.method) });
}
