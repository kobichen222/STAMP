import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { designerModelForProduct } from '@/designer/models';
import type { Design } from '@/designer/types';
import { getProduct } from '@/lib/content';
import { lineName } from '@/lib/line-name';
import { cleanForm } from '@/stamp-bot/form';
import { botLine } from '@/stamp-bot/order';
import { cardNameOf, lineCardName } from '@/stamp-bot/card-name';
import type { CartLine } from '@/stamp-bot/card-types';
import { checkoutSchema, createOrder, loadOrder } from '@/server/orders/service';
import { cartEmail, withCardNames, type CartSnapshotItem } from '@/server/abandoned';
import { orderCreatedCustomer, whatsappText } from '@/server/notifications';
import type { Order, OrderItem } from '@/server/orders/types';

// A stamp made on the bot card is named by the customer as the card named it ("עגול 40"), then by its catalog title:
// the card name travels with the cart line for show, and the order takes its own from the product slug.

const ROUND = 'print-r-540';
const TITLE = getProduct(ROUND)!.title;

function roundLine(): CartLine {
  const product = getProduct(ROUND)!;
  const model = designerModelForProduct(product)!;
  const form = JSON.stringify(
    cleanForm({ tmpl: 'written', kind: 'round', size: `${model.width}x${model.height}`, written: [{ text: 'עמותת אור לילדים', level: 1 }, { text: 'ירושלים', level: 3 }] }),
  );
  const l = botLine({ form, slug: ROUND, ink: 'black', quantity: 1 });
  if (typeof l === 'string') throw new Error(`botLine refused ${ROUND}: ${l}`);
  return l;
}

describe('lineName', () => {
  it('writes the card name, then the catalog title in parentheses', () => {
    expect(lineName({ productName: 'PRINT R 540', cardName: 'עגול 40' })).toBe('עגול 40 (PRINT R 540)');
  });
  it('the catalog title alone without a card name, with an empty one, or with one equal to the title', () => {
    expect(lineName({ productName: 'PRINT R 540' })).toBe('PRINT R 540');
    expect(lineName({ productName: 'PRINT R 540', cardName: '  ' })).toBe('PRINT R 540');
    expect(lineName({ productName: 'PRINT R 540', cardName: null })).toBe('PRINT R 540');
    expect(lineName({ productName: 'PRINT R 540', cardName: 'PRINT R 540' })).toBe('PRINT R 540');
  });
});

describe('the bot cart line', () => {
  it('carries the card name of its body and keeps the catalog title as productName', () => {
    const l = roundLine();
    expect(l.productName).toBe(TITLE);
    expect(l.cardName).toBe('עגול 40');
    expect(lineName(l)).toBe(`עגול 40 (${TITLE})`);
  });
});

describe('the card name on the server', () => {
  it('of a main body is its short name', () => {
    expect(cardNameOf(ROUND)).toBe('עגול 40');
  });
  it('none for an unknown slug', () => {
    expect(cardNameOf('no-such-product')).toBe('');
    expect(cardNameOf(undefined)).toBe('');
  });
  it('only a line made on the bot card (design.bot) has one', () => {
    const l = roundLine();
    expect(lineCardName(ROUND, l.design)).toBe('עגול 40');
    expect(lineCardName(ROUND, { ...l.design, bot: undefined })).toBe('');
    expect(lineCardName(ROUND, null)).toBe('');
  });
});

describe('creating an order with a bot line', () => {
  const saved: Record<string, string | undefined> = {};
  let dir = '';
  const CLEAR = ['DATABASE_URL', 'POSTGRES_URL', 'NEON_DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'RESEND_API_KEY', 'SMTP_HOST', 'GREEN_API_INSTANCE', 'VERCEL'];

  beforeAll(() => {
    // Local files in a temp dir, manual payment without the production run, nothing sent anywhere.
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'line-name-'));
    const keys = [...CLEAR, 'DATA_DIR', 'PAYMENT_PROVIDER', 'MANUAL_PAYMENT_AUTO_PRODUCTION', ...Object.keys(process.env).filter((k) => /_(DATABASE_URL|POSTGRES_URL)/.test(k))];
    for (const k of keys) saved[k] = process.env[k];
    for (const k of keys) delete process.env[k];
    process.env.DATA_DIR = dir;
    process.env.PAYMENT_PROVIDER = 'manual';
    process.env.MANUAL_PAYMENT_AUTO_PRODUCTION = 'false';
  });

  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const input = (design: Design) =>
    checkoutSchema.parse({
      idempotencyKey: `test-${crypto.randomBytes(6).toString('hex')}`,
      customer: { name: 'בדיקה בדיקה', phone: '0501234567' },
      shipping: { method: 'pickup' },
      items: [{ productSlug: ROUND, design, ink: 'black', quantity: 1 }],
    });

  it('derives the card name itself and ignores one sent by the browser; productName stays the catalog title', async () => {
    const l = roundLine();
    const parsed = input(l.design);
    // past the schema too: a name the browser made up is never the one stored
    const raw = { ...parsed, items: [{ ...parsed.items[0], productName: 'זיוף', cardName: 'זיוף' }] } as unknown as Parameters<typeof createOrder>[0];
    const order = await createOrder(raw);
    expect(order.items[0].productName).toBe(TITLE);
    expect(order.items[0].cardName).toBe('עגול 40');
  }, 60_000);

  it('the card name is stored with the order item (JSON) and read back with it', async () => {
    const order = await createOrder(input(roundLine().design));
    const back = await loadOrder(order.id);
    expect(back?.items[0].cardName).toBe('עגול 40');
    expect(back?.items[0].productName).toBe(TITLE);
  }, 60_000);
});

describe('the customer reads the card name, the studio does not', () => {
  const item = (extra: Partial<OrderItem> = {}): OrderItem =>
    ({
      id: '1',
      productSlug: ROUND,
      productName: TITLE,
      cardName: 'עגול 40',
      size: '40 מ"מ',
      width: 40,
      height: 40,
      ink: 'black',
      quantity: 1,
      unitPrice: 89,
      total: 89,
      designVersionId: 'v',
      design: {},
      profileId: 'p',
      mirror: false,
      preflight: { ready: true, score: 100, errors: [], warnings: [] },
      files: [],
      ...extra,
    }) as OrderItem;
  const order = { id: 'ORD-261130-AB12', token: 't', customer: { name: 'דנה לוי', phone: '0501234567', email: 'd@example.com' }, shipping: { method: 'pickup', label: 'איסוף', price: 0 }, items: [item()], subtotal: 89, discount: 0, shippingPrice: 0, total: 89, paymentStatus: 'paid', notificationsSent: [] } as unknown as Order;

  it('the "order received" e-mail and its text name the line by lineName', () => {
    const { parts, text } = orderCreatedCustomer(order);
    expect(parts.body).toContain(`עגול 40 (${TITLE})`);
    expect(text).toContain(`עגול 40 (${TITLE})`);
  });

  it('the customer WhatsApp names it by lineName, the studio WhatsApp by the catalog title only', () => {
    const wa = whatsappText('order.created', order);
    expect(wa.customer).toContain(`עגול 40 (${TITLE})`);
    expect(wa.staff).toContain(TITLE);
    expect(wa.staff).not.toContain('עגול 40');
  });
});

describe('the abandoned cart', () => {
  const snap = (design: unknown, cardName?: string): CartSnapshotItem => ({ productSlug: ROUND, productName: TITLE, cardName, modelId: ROUND, size: '40', design, ink: 'black', quantity: 1, unitPrice: 89 });

  it('derives the card name of a bot line from its slug, and drops a name the browser sent on another line', () => {
    const l = roundLine();
    const [bot, editor] = withCardNames([snap(l.design, 'זיוף'), snap({ version: 1 }, 'זיוף')]);
    expect(bot.cardName).toBe('עגול 40');
    expect(editor.cardName).toBeUndefined();
  });

  it('the reminder e-mail names a bot line by lineName', () => {
    const html = cartEmail({ id: 'x'.repeat(16), items: [snap(roundLine().design)] });
    expect(html).toContain(`עגול 40 (${TITLE})`);
  });
});
