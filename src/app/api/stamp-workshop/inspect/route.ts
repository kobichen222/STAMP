import { NextResponse } from 'next/server';
import { sameOrigin } from '@/app/api/stamp-bot/guard';
import { ensureSettings } from '@/server/settings';
import { loadArt } from '@/stamp-bot/art-store';
import { workshopOn } from '@/stamp-bot/workshop/guard';
import { inspect } from '@/stamp-bot/workshop/inspect';

/**
 * The workshop's redraw: { form } in, the form drawn and inspected out (a Report). No model call, so the page sends it
 * on every pause in typing; no rate limit for the same reason. A 404 wherever the workshop is off.
 */
export async function POST(req: Request) {
  if (!workshopOn()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(req)) return NextResponse.json({ err: 'forbidden' }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { form?: unknown } | null;
  // the admin's hidden products and prices decide which products a size has; a stamp is never lost for them
  await ensureSettings().catch(() => undefined);
  // the attached drawing (stamp-bot/art.ts) is loaded before the form is drawn; one not found draws as lost
  await loadArt(body?.form);
  try {
    return NextResponse.json(inspect(body?.form));
  } catch (e) {
    return NextResponse.json({ err: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
