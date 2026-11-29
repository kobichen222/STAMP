'use client';

import { useId } from 'react';
import type { Level, WrittenLine } from '@/stamp-bot/form';
import { sizeLabel, type EditorData, type Form } from './model';

const LEVELS: [Level, string][] = [
  [1, 'שורה ראשית'],
  [2, 'שורה שנייה'],
  [3, 'פרט'],
];
const FONTS: [Form['font'], string][] = [
  ['sans', 'מודרני'],
  ['serif', 'קלאסי'],
];

function Field({ label, children }: { label: string; children: (id: string) => React.ReactNode }) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="label">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

/**
 * The text and the look of one form: one input per slot of its template, the tail the template takes, the template,
 * the look, the font, and the automatic size against `pin`. Every change goes up as a whole new form.
 */
export function FormEditor({ form, data, pin, onChange }: { form: Form; data: EditorData; pin: string; onChange: (f: Form) => void }) {
  const tpl = data.templates.find((t) => t.id === form.tmpl);
  const written = form.tmpl === data.written;
  const templates = data.templates.filter((t) => t.id === form.tmpl || (t.kind ? t.kind === form.kind : form.kind !== 'status' || t.id === data.written));
  const looks = data.looks[form.kind] ?? [];
  const locked = new Set(tpl?.locked ?? []);
  const tail = new Set(tpl?.tail ?? []);
  const showFields = tail.has('fields') && (form.kind === 'status' || form.fields.length > 0);

  const set = (p: Partial<Form>) => onChange({ ...form, ...p });
  const setTail = (p: Partial<Form['tail']>) => set({ tail: { ...form.tail, ...p } });
  const setSlot = (key: string, v: string) => set({ slots: { ...form.slots, [key]: v } });
  const setPhone = (i: number, v: string) => {
    // a phone keeps the label the customer gave it (נייד, פקס); only its number is edited here
    const phones = [...form.tail.phones];
    while (phones.length <= i) phones.push({ label: '', number: '' });
    phones[i] = { ...phones[i], number: v };
    setTail({ phones: phones.filter((p, j) => p.number || j < i) });
  };
  const setWritten = (i: number, p: Partial<WrittenLine>) => set({ written: form.written.map((l, j) => (j === i ? { ...l, ...p } : l)) });
  const setFieldLine = (i: number, v: string) => {
    const fields = [...form.fields];
    while (fields.length <= i) fields.push('');
    fields[i] = v;
    set({ fields });
  };
  const fieldRows = Math.min(data.limits.fields, form.fields.length + 1);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3">
        <Field label="תבנית">
          {(id) => (
            <select id={id} className="input" value={form.tmpl} onChange={(e) => set({ tmpl: e.target.value })}>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="מראה">
          {(id) => (
            <select id={id} className="input" disabled={locked.has('look')} value={form.look || looks[0]?.id || ''} onChange={(e) => set({ look: e.target.value })}>
              {looks.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="גופן">
          {(id) => (
            <select id={id} className="input" disabled={locked.has('font')} value={form.font} onChange={(e) => set({ font: e.target.value as Form['font'] })}>
              {FONTS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          )}
        </Field>
        <div className="flex items-end pb-2.5">
          <label className="inline-flex cursor-pointer items-center gap-2.5 text-sm text-ink-2 has-[:disabled]:cursor-default has-[:disabled]:opacity-50">
            <input
              type="checkbox"
              className="h-4 w-4 accent-blue"
              disabled={locked.has('size')}
              checked={form.size === 'auto'}
              onChange={(e) => set({ size: e.target.checked ? 'auto' : pin })}
            />
            <span>
              מידה אוטומטית
              {pin && pin !== 'auto' && <span className="text-muted"> (כבוי: {sizeLabel(form.kind, pin)})</span>}
            </span>
          </label>
        </div>
      </div>

      {(tpl?.slots.length ?? 0) > 0 && (
        <div className="grid grid-cols-2 gap-3">
          {tpl!.slots.map((s) => (
            <Field key={s.key} label={s.label}>
              {(id) =>
                s.options ? (
                  <select id={id} className="input" value={form.slots[s.key] ?? ''} onChange={(e) => setSlot(s.key, e.target.value)}>
                    {s.options.map((o) => (
                      <option key={o} value={o}>
                        {o || 'לא נבחר'}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input id={id} className="input" value={form.slots[s.key] ?? ''} onChange={(e) => setSlot(s.key, e.target.value)} />
                )
              }
            </Field>
          ))}
        </div>
      )}

      {written && (
        <div className="space-y-2">
          <p className="label">השורות, כמו שהלקוח כתב אותן</p>
          {form.written.map((l, i) => (
            <div key={i} className="grid grid-cols-[minmax(0,1fr)_9rem_auto] gap-2">
              <input aria-label={`שורה ${i + 1}`} className="input" value={l.text} onChange={(e) => setWritten(i, { text: e.target.value })} />
              <select aria-label={`סוג שורה ${i + 1}`} className="input" value={l.level} onChange={(e) => setWritten(i, { level: Number(e.target.value) as Level })}>
                {LEVELS.map(([v, lb]) => (
                  <option key={v} value={v}>
                    {lb}
                  </option>
                ))}
              </select>
              <button type="button" className="btn-ghost btn-sm" onClick={() => set({ written: form.written.filter((_, j) => j !== i) })}>
                הסרה
              </button>
            </div>
          ))}
          {form.written.length < data.limits.written && (
            <button type="button" className="btn-outline btn-sm" onClick={() => set({ written: [...form.written, { text: '', level: form.written.length ? 3 : 1 }] })}>
              שורה נוספת
            </button>
          )}
        </div>
      )}

      {(tail.has('address') || tail.has('phones') || tail.has('email') || tail.has('web')) && (
        <div className="grid grid-cols-2 gap-3">
          {tail.has('address') && (
            <div className="col-span-2">
              <Field label="כתובת">{(id) => <input id={id} className="input" value={form.tail.address} onChange={(e) => setTail({ address: e.target.value })} />}</Field>
            </div>
          )}
          {tail.has('phones') &&
            Array.from({ length: Math.min(data.limits.phones, form.tail.phones.length + 1) }, (_, i) => (
              <Field key={i} label={form.tail.phones[i]?.label || `טלפון ${i + 1}`}>
                {(id) => <input id={id} dir="ltr" className="input text-end" value={form.tail.phones[i]?.number ?? ''} onChange={(e) => setPhone(i, e.target.value)} />}
              </Field>
            ))}
          {tail.has('email') && (
            <Field label="מייל">{(id) => <input id={id} dir="ltr" className="input text-end" value={form.tail.email} onChange={(e) => setTail({ email: e.target.value })} />}</Field>
          )}
          {tail.has('web') && (
            <Field label="אתר">{(id) => <input id={id} dir="ltr" className="input text-end" value={form.tail.web} onChange={(e) => setTail({ web: e.target.value })} />}</Field>
          )}
        </div>
      )}

      {showFields && (
        <div className="grid grid-cols-2 gap-3">
          {Array.from({ length: fieldRows }, (_, i) => (
            <Field key={i} label={`שורה למילוי ביד ${i + 1}`}>
              {(id) => <input id={id} className="input" placeholder="תאריך, חתימה..." value={form.fields[i] ?? ''} onChange={(e) => setFieldLine(i, e.target.value)} />}
            </Field>
          ))}
        </div>
      )}
    </div>
  );
}
