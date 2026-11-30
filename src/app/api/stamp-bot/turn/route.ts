import { NextResponse } from 'next/server';
import { stampTurn } from '@/stamp-bot/serve';
import { refuse } from '../guard';

/**
 * One turn of one stamp card on the home page: { msgs, on? } in, the card's result out. on = the slug of the product
 * the visitor came from (the home page's ?on=): a new stamp is drawn on it when the bot can draw it.
 * A route and not a server action, so the cards the home box runs at once really run together; when the browser
 * stops waiting (the card's time ran out, or it was removed) the request's signal ends the bot's call.
 */
export async function POST(req: Request) {
  const no = refuse(req, 'bot-turn', 60);
  if (no) return no;
  const body = (await req.json().catch(() => null)) as { msgs?: unknown; on?: unknown } | null;
  const on = typeof body?.on === 'string' ? body.on : '';
  return NextResponse.json(await (on ? stampTurn(body?.msgs, req.signal, on) : stampTurn(body?.msgs, req.signal)));
}
