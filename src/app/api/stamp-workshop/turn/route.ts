import { NextResponse } from 'next/server';
import { sameOrigin } from '@/app/api/stamp-bot/guard';
import { workshopOn } from '@/stamp-bot/workshop/guard';
import { traceTurn } from '@/stamp-bot/workshop/trace';
import type { Msg } from '@/stamp-bot/form';

/**
 * One real bot turn for the workshop: { msgs } in, everything the bot did with the last message out (a TurnTrace).
 * When the page cancels, the request's signal ends the bot's call. A 404 wherever the workshop is off.
 */
export async function POST(req: Request) {
  if (!workshopOn()) return new NextResponse(null, { status: 404 });
  if (!sameOrigin(req)) return NextResponse.json({ err: 'forbidden' }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { msgs?: unknown } | null;
  const raw = body?.msgs;
  const msgs = Array.isArray(raw) ? (raw as Msg[]) : [];
  return NextResponse.json(await traceTurn(msgs, req.signal));
}
