import { NextResponse } from 'next/server';
import { ART_DENSE, ART_UNREADABLE } from '@/stamp-bot/art';
import { uploadArt } from '@/stamp-bot/art-store';
import { refuse } from '../guard';

// the cleaned PNG of a 1600 px logo is far under this; a body over it is not read at all
const MAX_BODY = 4 * 1024 * 1024;

/** The body as text, read no further than `max` bytes. null = over it, or no body. */
async function readCapped(req: Request, max: number): Promise<string | null> {
  const reader = req.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * A logo, a signature or a finished stamp file attached on a stamp card: { png } (the file cleaned in the browser by the
 * editor's own pipeline) or { d, ratio } (the outlines of a clean SVG) in; { key, ratio } of the stored drawing out, or
 * { err, msg } with the Hebrew sentence. The same guard as the bot's other routes, with a limit of its own: tracing is
 * the heaviest thing the bot does.
 */
export async function POST(req: Request) {
  const no = refuse(req, 'bot-art', 10);
  if (no) return no;
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return NextResponse.json({ err: true, msg: ART_DENSE }, { status: 413 });
  const text = await readCapped(req, MAX_BODY).catch(() => null);
  if (text === null) return NextResponse.json({ err: true, msg: ART_DENSE }, { status: 413 });
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ err: true, msg: ART_UNREADABLE }, { status: 400 });
  }
  const got = await uploadArt(body);
  return 'err' in got ? NextResponse.json({ err: true, msg: got.err }) : NextResponse.json(got);
}
