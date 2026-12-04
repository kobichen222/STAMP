import { verifyToken } from '@/server/orders/service';
import { getStore } from '@/server/store';
import { getOrder } from '@/server/store/orders';
import { INK_COLORS } from '@/designer/types';

/** Width of the PNG proof (?format=png), sized for e-mail: clients there do not render SVG. */
const PNG_WIDTH = 320;

/**
 * Customer proof image for an order item (?t=token&i=<item id>), shown in the ink colour, never mirrored.
 * `i` is the line's stable id; converted orders keep ids equal to the old position + 1, so links e-mailed
 * before the change (`i=1`, `i=2`) still name the same line. Without `i`, the first line.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const url = new URL(req.url);
  const o = await getOrder(id);
  if (!verifyToken(o, url.searchParams.get('t'))) return new Response('not found', { status: 404 });
  const i = url.searchParams.get('i');
  const item = i ? o!.items.find((it) => it.id === i) : o!.items[0];
  const master = item?.files.find((f) => f.kind === 'master-svg');
  const file = master && (await getStore().getFile(master.path));
  if (!item || !file) return new Response('not found', { status: 404 });
  const svg = new TextDecoder()
    .decode(file.data)
    .replace(/<metadata[\s\S]*?<\/metadata>/, '')
    .replace('fill="#000000"', `fill="${INK_COLORS[item.ink]?.hex ?? '#000'}"`);
  if (url.searchParams.get('format') === 'png') {
    // Loaded only here (native module), so the SVG proof never depends on it.
    const { Resvg } = await import('@resvg/resvg-js');
    const png = new Resvg(svg, { fitTo: { mode: 'width', value: PNG_WIDTH }, background: 'white' }).render().asPng();
    return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=300' } });
  }
  return new Response(svg, { headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'private, max-age=300', 'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'" } });
}
