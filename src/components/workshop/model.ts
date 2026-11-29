// What the server page hands the workshop's client components, and the small helpers they share.
// Types only from the engine: anything imported at runtime from src/stamp-bot would pull the drawer (it reads fonts
// from disk) into the browser bundle.
import type { Form, Kind, SlotDef, TailPart } from '@/stamp-bot/form';
import type { Report } from '@/stamp-bot/workshop/types';

export type { Form, Kind } from '@/stamp-bot/form';

// one template as the editor needs it. design.kind etc.: what the template fixes about the look
export type TemplateInfo = {
  id: string;
  label: string;
  slots: SlotDef[];
  tail: TailPart[];
  locked: string[]; // the look fields the template fixes (keys of its design)
  kind: Kind | null; // the kind the template fixes, null = any kind but status
};

export type LookInfo = { id: string; label: string };

// everything the editor needs that lives in server-only engine files
export type EditorData = {
  templates: TemplateInfo[]; // the written template ("as I wrote it") included, last
  looks: Record<Kind, LookInfo[]>; // the first one is the kind's default
  kindLabels: Record<Kind, string>;
  limits: { phones: number; fields: number; written: number };
  written: string; // the template id of "exactly as I wrote it"
};

// one card of the first tab: one size of one kind
export type ModelCardData = {
  key: string; // 'rect:38x14'
  kind: Kind;
  size: string; // '38x14'
  title: string; // the size and the short names of its products
  form: Form; // the sample, pinned to the size
  report: Report | null; // the sample inspected on the server, null = inspect failed there (the card asks again)
};

export type WorkshopData = { editor: EditorData; cards: ModelCardData[] };

export async function postJson<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

// '38x14' -> '38×14 מ״מ', a round stamp by its diameter
export function sizeLabel(kind: string, size: string) {
  const [w, h] = size.split('x');
  if (!h) return size;
  return kind === 'round' ? `קוטר ${w} מ״מ` : `${w}×${h} מ״מ`;
}

// a measure for the page: one decimal, a dash when it could not be measured
export function num(n: number | null | undefined, digits = 1) {
  return n == null || !Number.isFinite(n) ? '—' : n.toFixed(digits);
}

export function svgSrc(svg: string) {
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

export function parseForm(json: string): Form | null {
  try {
    const f = JSON.parse(json) as Form;
    return f && typeof f === 'object' ? f : null;
  } catch {
    return null;
  }
}
