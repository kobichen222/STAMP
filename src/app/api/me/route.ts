import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ME_LIMITS, type MeState, type MeWrite } from '@/lib/me-types';
import { currentCustomer, ensureCustomer, forgetDevice, getState, MeWriteError, write } from '@/server/customer';
import { rateLimit } from '@/server/rate-limit';

/**
 * The device's customer (src/lib/me-types.ts): GET reads, POST writes (the first write makes the customer and the
 * cookie), DELETE forgets this device ("this is not me"). Never cached: the answer is one person's.
 */
const NO_STORE = { 'Cache-Control': 'private, no-store' };

const text = z.string().max(300).optional();

/** The shape only, loosely: cart lines and designs are the browser's own objects; write() checks each design. */
const schema = z.object({
  cart: z.array(z.looseObject({})).max(ME_LIMITS.cartLines).optional(),
  draft: z
    .object({ name: text, phone: text, email: text, company: text, companyId: text, street: text, city: text, zip: text, b2b: z.boolean().optional() })
    .optional(),
  designs: z
    .object({
      put: z.array(z.looseObject({})).max(500).optional(),
      delete: z.array(z.string().max(200)).max(1000).optional(),
    })
    .optional(),
  orders: z.array(z.object({ id: z.string().max(80), token: z.string().max(200) })).max(500).optional(),
  checkout: z.literal(true).optional(),
});

export async function GET() {
  try {
    const id = await currentCustomer();
    const state: MeState = id ? await getState(id) : { known: false };
    return NextResponse.json(state, { headers: NO_STORE });
  } catch (e) {
    console.error('[me] read', e);
    return NextResponse.json({ ok: false }, { status: 500, headers: NO_STORE });
  }
}

export async function POST(req: Request) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  if (!rateLimit(`me:${ip}`, 120, 60_000)) return NextResponse.json({ ok: false }, { status: 429, headers: NO_STORE });
  const body = await req.text();
  if (body.length > ME_LIMITS.bodyChars) return NextResponse.json({ ok: false }, { status: 413, headers: NO_STORE });
  let json: unknown;
  try {
    json = JSON.parse(body || 'null');
  } catch {
    return NextResponse.json({ ok: false }, { status: 400, headers: NO_STORE });
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) return NextResponse.json({ ok: false }, { status: 400, headers: NO_STORE });
  try {
    const customerId = await ensureCustomer();
    return NextResponse.json(await write(customerId, parsed.data as unknown as MeWrite), { headers: NO_STORE });
  } catch (e) {
    if (e instanceof MeWriteError) return NextResponse.json({ ok: false }, { status: e.status, headers: NO_STORE });
    console.error('[me] write', e);
    return NextResponse.json({ ok: false }, { status: 500, headers: NO_STORE });
  }
}

export async function DELETE() {
  try {
    await forgetDevice();
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  } catch (e) {
    console.error('[me] forget', e);
    return NextResponse.json({ ok: false }, { status: 500, headers: NO_STORE });
  }
}
