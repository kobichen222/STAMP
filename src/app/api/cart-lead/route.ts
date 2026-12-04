import { NextResponse } from 'next/server';
import { getCart } from '@/server/abandoned';

// The cart reminder row is saved by the server itself (POST /api/me/, src/server/customer.ts); this stays for the
// restore links in reminders already sent.

/** The reminder's link: the saved cart, to put back in the browser. */
export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get('c') ?? '';
  const items = await getCart(id).catch(() => null);
  if (!items) return NextResponse.json({ ok: false }, { status: 404 });
  return NextResponse.json({ ok: true, items }, { headers: { 'Cache-Control': 'private, no-store' } });
}
