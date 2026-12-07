import { NextResponse } from 'next/server';
import { verifyToken } from '@/server/orders/service';
import { reorderLines } from '@/server/orders/reorder';
import { getOrder } from '@/server/store/orders';
import { rateLimit } from '@/server/rate-limit';

/** "Order again": the order's lines rebuilt as cart lines (src/server/orders/reorder.ts). Requires the order token. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  if (!rateLimit(`reorder:${ip}`, 10, 10 * 60_000)) return NextResponse.json({ error: 'יותר מדי ניסיונות' }, { status: 429 });
  const { id } = await params;
  const { token } = (await req.json().catch(() => ({}))) as { token?: string };
  const o = await getOrder(id);
  if (!verifyToken(o, typeof token === 'string' ? token : null)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json(await reorderLines(o!));
}
