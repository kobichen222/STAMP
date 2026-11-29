// What the workshop page reads on the server and hands its client components as plain data: the templates, the looks
// of every kind, the sizes the bot draws with their products, and a sample form per size, already inspected.
// Server only: the engine files it imports read the catalog and the fonts.
import { BODY_IDS, bodyById } from '@/stamp-bot/bodies';
import { SHAPES } from '@/stamp-bot/draw';
import { cleanForm, LIMITS, TEMPLATES, WRITTEN, type Form } from '@/stamp-bot/form';
import { KINDS, KIND_NAMES, sizeName, type Kind } from '@/stamp-bot/kinds';
import { SAMPLES } from '@/stamp-bot/samples';
import { inspect } from '@/stamp-bot/workshop/inspect';
import type { Report } from '@/stamp-bot/workshop/types';
import { sizeLabel, type EditorData, type ModelCardData, type WorkshopData } from '@/components/workshop/model';

// the status stamp has no sample of its own (its bodies are the rect ones, sold with a person's details): one word
const STATUS_SAMPLE = { tmpl: 'status', slots: { word: 'שולם' } };

function editorData(): EditorData {
  const templates = TEMPLATES.filter((t) => t.account === null).map((t) => ({
    id: t.id,
    label: t.label,
    slots: t.slots,
    tail: t.tail,
    locked: Object.keys(t.design ?? {}),
    kind: t.design?.kind ?? null,
  }));
  templates.push({ id: WRITTEN, label: 'בדיוק כמו שנכתב', slots: [], tail: ['address', 'phones', 'email', 'web', 'extra', 'fields'], locked: [], kind: null });
  const looks = Object.fromEntries(KIND_NAMES.map((k) => [k, SHAPES[k].looks.map((l) => ({ id: l.id, label: l.label }))])) as EditorData['looks'];
  const kindLabels = Object.fromEntries(KIND_NAMES.map((k) => [k, KINDS[k].label])) as Record<Kind, string>;
  return { templates, looks, kindLabels, limits: { phones: LIMITS.phones, fields: LIMITS.fields, written: LIMITS.written }, written: WRITTEN };
}

function inspected(form: Form): Report | null {
  try {
    return inspect(form);
  } catch {
    return null; // the card asks the route again, and shows the failure there
  }
}

// every size of every kind, in the order of KINDS, small to big
function cards(): ModelCardData[] {
  const bodies = BODY_IDS.map(bodyById).filter((b) => b != null);
  const out: ModelCardData[] = [];
  for (const kind of KIND_NAMES) {
    for (const s of KINDS[kind].sizes) {
      const size = sizeName(s);
      // status is sold on the rect bodies of the same size
      const of = bodies.filter((b) => b.kind === (kind === 'status' ? 'rect' : kind) && b.w === s.w && b.h === s.h);
      const sample = kind === 'status' ? STATUS_SAMPLE : (of.map((b) => SAMPLES[b.id]).find(Boolean) ?? { tmpl: TEMPLATES[0].id, slots: {} });
      const form = cleanForm({ ...sample, kind, size, look: '', font: 'sans', color: 'black' });
      const names = of.map((b) => b.short).join(', ');
      out.push({ key: `${kind}:${size}`, kind, size, title: names ? `${sizeLabel(kind, size)} · ${names}` : sizeLabel(kind, size), form, report: inspected(form) });
    }
  }
  return out;
}

export function workshopData(): WorkshopData {
  return { editor: editorData(), cards: cards() };
}
