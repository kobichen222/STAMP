import { logPayment } from '@/server/payment-log';
import { NextResponse } from 'next/server';
import { restartPayment } from '@/server/orders/service';
import type { Order } from '@/server/orders/types';
import { getPaymentProvider } from '@/server/payments';
import { orderFor } from '../fields';

export const dynamic = 'force-dynamic';

/** "Pay now" from the order page – also after a declined card. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  let o = await orderFor({ order_id: url.searchParams.get('id') ?? '', otk: url.searchParams.get('t') ?? '' });
  if (!o) return NextResponse.redirect(new URL('/', url.origin), 303);
  const provider = getPaymentProvider();
  const payable = (x: Order) => x.paymentStatus !== 'paid' && provider.id !== 'manual' && ['PAYMENT_PENDING', 'PAYMENT_FAILED'].includes(x.status);
  const back = (x: Order) => NextResponse.redirect(new URL(`/order/${x.id}/?t=${x.token}`, url.origin), 303);
  if (!payable(o)) return back(o);
  if (o.status === 'PAYMENT_FAILED') {
    // compare-and-set PAYMENT_FAILED -> PAYMENT_PENDING; the fresh order says whether it may still be paid
    o = await restartPayment(o);
    if (!payable(o)) return back(o);
  }
  const start = await provider.start(o, url.origin);
  await logPayment({ orderId: o.id, kind: 'start', sum: o.total, message: 'ניסיון תשלום חוזר מדף ההזמנה' });
  return NextResponse.redirect(start.redirectUrl!, 303);
}
