import { designerModelForProduct, formatSize } from '@/designer/models';
import { getProduct } from '@/lib/content';
import type { CartItem } from '@/lib/cart-store';
import { lineName } from '@/lib/line-name';
import { ADDONS, type AddonSelection } from '@/lib/pricing';
import { getStore } from '@/server/store';
import { loadArt } from '@/stamp-bot/art-store';
import { botLine } from '@/stamp-bot/order';
import type { Order, OrderItem } from './types';

/** A cart line as the browser adds it (addToCart gives it its id and time). */
export type ReorderLine = Omit<CartItem, 'id' | 'addedAt'>;

/**
 * The answer of POST /api/orders/{id}/reorder/. lines: the order's lines rebuilt for the cart, checked and priced now.
 * notSold: the names of lines whose product is hidden, retired or no longer priced. failed: lines left out for
 * another reason, with the reason in Hebrew. The proof rules of the next order are the checkout's, unchanged.
 */
export interface ReorderResult {
  lines: ReorderLine[];
  notSold: string[];
  failed: { name: string; msg: string }[];
}

/** Only the extras the site still sells, with a positive count. */
function liveAddons(addons: OrderItem['addons']): AddonSelection | undefined {
  const kept = Object.fromEntries(Object.entries(addons ?? {}).filter(([k, v]) => ADDONS.some((a) => a.id === k) && typeof v === 'number' && v > 0));
  return Object.keys(kept).length ? (kept as AddonSelection) : undefined;
}

/** The line's drawing as the order kept it (its master-svg file), without the metadata. '' when it has none yet (unpaid). */
async function masterSvg(it: OrderItem): Promise<string> {
  const master = it.files.find((f) => f.kind === 'master-svg');
  const file = master && (await getStore().getFile(master.path).catch(() => null));
  return file ? new TextDecoder().decode(file.data).replace(/<metadata[\s\S]*?<\/metadata>/, '') : '';
}

/**
 * "Order again": the order's lines as new cart lines. A bot line is rebuilt from its form through botLine (the same
 * check and price as the home page, the same ink and quantity); an editor line keeps its stored design, ink, body
 * colour and quantity at the product's current price, with the drawing the order kept as its picture.
 */
export async function reorderLines(order: Order): Promise<ReorderResult> {
  const out: ReorderResult = { lines: [], notSold: [], failed: [] };
  for (const it of order.items) {
    const name = lineName(it);
    const product = it.productSlug ? getProduct(it.productSlug) : undefined;
    const model = product && designerModelForProduct(product);
    if (!product || !model || product.hidden || product.price == null) {
      out.notSold.push(name);
      continue;
    }
    const addons = liveAddons(it.addons);
    const extras = { ...(it.bodyColor ? { bodyColor: it.bodyColor } : {}), ...(addons ? { addons } : {}) };

    if (it.design.bot) {
      // its attached drawing (a logo) is loaded before botLine draws it, as the checkout does
      await loadArt(it.design.bot.form);
      const l = botLine({ form: it.design.bot.form, slug: product.slug, ink: it.ink, quantity: it.quantity });
      if (typeof l === 'string') out.failed.push({ name, msg: l });
      else out.lines.push({ ...l, ...extras });
      continue;
    }

    const d = it.design;
    if (Math.abs(d.width - model.width) > 0.01 || Math.abs(d.height - model.height) > 0.01 || d.shape !== model.shape) {
      out.failed.push({ name, msg: `מידות העיצוב אינן תואמות למוצר ${product.title}` });
      continue;
    }
    out.lines.push({
      productSlug: product.slug,
      productName: product.title,
      modelId: model.id,
      size: formatSize(model),
      design: d,
      previewSvg: await masterSvg(it),
      ink: it.ink,
      quantity: it.quantity,
      unitPrice: product.price,
      ...extras,
    });
  }
  return out;
}
