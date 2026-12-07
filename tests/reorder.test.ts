import { describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/test-db';
import type { Design } from '@/designer/types';
import { designerModelForProduct, formatSize } from '@/designer/models';
import { getProduct } from '@/lib/content';
import type { Order, OrderItem } from '@/server/orders/types';
import type { ReorderResult } from '@/server/orders/reorder';
import { getStore } from '@/server/store';
import { insertOrder } from '@/server/store/orders';
import { cleanForm } from '@/stamp-bot/form';
import { botLine } from '@/stamp-bot/order';
import { POST as reorder } from '@/app/api/orders/[id]/reorder/route';

useTestDatabase();

const SLUG = 'חותמת-פרינט-20';
const product = getProduct(SLUG)!;
const model = designerModelForProduct(product)!;

function botDesign(): Design {
  const form = JSON.stringify(cleanForm({ tmpl: 'written', kind: 'rect', size: `${model.width}x${model.height}`, written: [{ text: 'יוסי כהן', level: 1 }] }));
  const l = botLine({ form, slug: SLUG, ink: 'blue', quantity: 1 });
  if (typeof l === 'string') throw new Error(l);
  // as the order keeps it: the drawing frozen into it at the checkout
  return { ...l.design, bot: { ...l.design.bot!, svg: l.previewSvg } };
}

const editorDesign: Design = {
  version: 1,
  modelId: model.id,
  shape: model.shape,
  width: model.width,
  height: model.height,
  border: { style: 'rect', thickness: 0.3, inset: 0.5, gap: 0 },
  elements: [{ id: 'e1', type: 'text', text: 'משה לוי' }],
  inkColor: 'red',
} as unknown as Design;

function item(id: string, design: Design, over: Partial<OrderItem> = {}): OrderItem {
  return {
    id,
    rev: 1,
    productSlug: SLUG,
    productName: product.title,
    size: formatSize(model),
    width: model.width,
    height: model.height,
    ink: design.inkColor,
    quantity: 1,
    unitPrice: 1,
    total: 1,
    designVersionId: `DV-${id}`,
    design,
    profileId: 'standard',
    mirror: false,
    preflight: { ready: false, score: 0, errors: [], warnings: [] },
    files: [],
    ...over,
  };
}

let seq = 0;
async function order(items: OrderItem[]): Promise<Order> {
  seq++;
  const at = new Date().toISOString();
  const o: Order = {
    id: `ORD-R-${String(seq).padStart(3, '0')}`,
    token: `reorder-token-${seq}`,
    idempotencyKey: `reorder-key-${seq}`,
    createdAt: at,
    updatedAt: at,
    status: 'DELIVERED',
    paymentStatus: 'paid',
    paymentMethod: 'tranzila',
    customer: { name: 'בדיקה', phone: '0501234567', email: 'c@example.com' },
    shipping: { method: 'courier', label: 'שליח', price: 30, address: { street: 'הרצל 1', city: 'תל אביב' } },
    items,
    subtotal: 0,
    discount: 0,
    shippingPrice: 30,
    total: 30,
    staffNotes: [],
    audit: [],
    notificationsSent: [],
    version: 1,
  };
  expect(await insertOrder(o, {})).toBe('created');
  return o;
}

const ask = (o: Order, token = o.token) =>
  reorder(new Request(`http://localhost/api/orders/${o.id}/reorder/`, { method: 'POST', body: JSON.stringify({ token }) }), { params: Promise.resolve({ id: o.id }) });

describe('order again', () => {
  it('rebuilds a bot line through the bot: fresh drawing, same ink and quantity, current price', async () => {
    const o = await order([item('1', botDesign(), { quantity: 3, unitPrice: 1, addons: { pad: 1, gone: 2 } })]);
    const r = await ask(o);
    expect(r.status).toBe(200);
    const d = (await r.json()) as ReorderResult;
    expect(d.notSold).toEqual([]);
    expect(d.failed).toEqual([]);
    expect(d.lines).toHaveLength(1);
    const l = d.lines[0];
    expect(l.productSlug).toBe(SLUG);
    expect(l.ink).toBe('blue');
    expect(l.quantity).toBe(3);
    expect(l.unitPrice).toBe(product.price);
    expect(l.design.bot?.form).toBe(o.items[0].design.bot!.form);
    expect(l.design.bot?.svg).toBeUndefined(); // the checkout freezes its own drawing again
    expect(l.previewSvg).toContain('<svg');
    expect(l.addons).toEqual({ pad: 1 });
  });

  it('keeps an editor line as ordered, with the drawing the order kept and the current price', async () => {
    const path = `reorder-test/${seq + 1}/1.1/master.svg`;
    await getStore().putFile(path, '<svg xmlns="http://www.w3.org/2000/svg"><metadata>secret</metadata><path fill="#000000" d="M0 0h1v1z"/></svg>', 'image/svg+xml');
    const o = await order([item('1', editorDesign, { quantity: 2, bodyColor: 'blue', files: [{ name: 'master.svg', kind: 'master-svg', size: 1, path }] })]);
    const d = (await (await ask(o)).json()) as ReorderResult;
    expect(d.notSold).toEqual([]);
    expect(d.lines).toHaveLength(1);
    const l = d.lines[0];
    expect(l.design).toEqual(editorDesign);
    expect(l.ink).toBe('red');
    expect(l.quantity).toBe(2);
    expect(l.bodyColor).toBe('blue');
    expect(l.unitPrice).toBe(product.price);
    expect(l.modelId).toBe(model.id);
    expect(l.previewSvg).toContain('<path fill="#000000"');
    expect(l.previewSvg).not.toContain('metadata');
  });

  it('leaves out a retired or hidden product and names it', async () => {
    const o = await order([item('1', editorDesign), item('2', editorDesign, { productSlug: 'no-such-stamp', productName: 'חותמת שהוסרה' })]);
    let d = (await (await ask(o)).json()) as ReorderResult;
    expect(d.lines).toHaveLength(1);
    expect(d.notSold).toEqual(['חותמת שהוסרה']);

    const was = product.hidden;
    product.hidden = true;
    try {
      d = (await (await ask(o)).json()) as ReorderResult;
    } finally {
      product.hidden = was;
    }
    expect(d.lines).toEqual([]);
    expect(d.notSold).toEqual([product.title, 'חותמת שהוסרה']);
  });

  it('refuses a wrong token', async () => {
    const o = await order([item('1', editorDesign)]);
    expect((await ask(o, 'x'.repeat(o.token.length))).status).toBe(404);
  });
});
