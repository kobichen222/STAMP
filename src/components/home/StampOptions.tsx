'use client';

import { useId } from 'react';
import { QuantityStepper } from '@/components/catalog/ProductConfigurator';
import { Icon } from '@/components/ui/Icon';
import { INK_COLORS, type InkColor } from '@/designer/types';
import { formatPrice } from '@/lib/format';
import type { PricingRules } from '@/lib/pricing';
import type { Stamp } from '@/stamp-bot/card-types';
import { discountLine, drawnHere, inkExtra, lineQuote, linePrice, MARK_SIZES } from './stamp-card-logic';

export const MAX_QTY = 500;

const INKS = Object.keys(INK_COLORS) as InkColor[];
const LABEL = 'mb-1.5 block text-xs leading-[18px] text-muted';
const CHIP = 'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] leading-5';
const CHIP_ON = 'border-blue bg-blue/10 font-medium text-blue';
const CHIP_OFF = 'border-line text-muted';

const BONE = 'rounded-full bg-line/40';
// the box of one small drawing in the style row
const STYLE_BOX = 'h-12 w-24';

/**
 * The options' place while the stamp is being made: the same rows at the same heights as one row of model chips,
 * so the card does not jump when the stamp arrives. Pulses while the card's turn runs, still while it waits its turn.
 */
export function StampOptionsSkeleton({ pulse, ladder }: { pulse: boolean; ladder: boolean }) {
  return (
    <div aria-hidden="true" className={`mt-3 sm:mt-0 ${pulse ? 'motion-safe:animate-pulse' : ''}`}>
      {/* the type row, the style row, then the model row: almost every stamp draws in more than one type, and the
          everyday (rect) one in two styles */}
      <div className="mb-1.5 flex h-[18px] items-center">
        <div className={`h-2.5 w-16 ${BONE}`} />
      </div>
      <div className="flex gap-1.5">
        {[72, 64, 80].map((w) => (
          <div key={w} className={`h-[34px] ${BONE}`} style={{ width: w }} />
        ))}
      </div>
      <div className="mt-3.5 mb-1.5 flex h-[18px] items-center">
        <div className={`h-2.5 w-10 ${BONE}`} />
      </div>
      <div className="flex gap-2">
        {[0, 1].map((i) => (
          <div key={i} className="flex flex-col items-center gap-1">
            <div className={`${STYLE_BOX} rounded-lg bg-line/40`} />
            <div className="flex h-[18px] items-center">
              <div className={`h-2 w-10 ${BONE}`} />
            </div>
          </div>
        ))}
      </div>
      <div className="mt-3.5 mb-1.5 flex h-[18px] items-center">
        <div className={`h-2.5 w-8 ${BONE}`} />
      </div>
      <div className="flex gap-1.5">
        {[64, 56, 72].map((w) => (
          <div key={w} className={`h-[34px] ${BONE}`} style={{ width: w }} />
        ))}
      </div>
      <div className="mt-3.5 mb-1.5 flex h-[18px] items-center">
        <div className={`h-2.5 w-14 ${BONE}`} />
      </div>
      <div className="flex items-center">
        <div className="-ms-[7px] flex">
          {INKS.map((k) => (
            <div key={k} className="grid h-10 w-10 place-items-center">
              <div className={`h-[26px] w-[26px] ${BONE}`} />
            </div>
          ))}
        </div>
        <div className={`ms-auto h-[42px] w-[122px] ${BONE}`} />
      </div>
      {ladder && (
        <div className="mt-1.5 flex h-[18px] items-center">
          <div className={`h-2 w-48 ${BONE}`} />
        </div>
      )}
    </div>
  );
}

/** The size on the chip of a model of another size than the stamp is drawn in: "38×14", a round one "30 מ״מ". */
function chipSize(kind: string, size: string) {
  const [w, h] = size.split('x');
  return kind === 'round' ? `${w} מ״מ` : `${w}×${h}`;
}

/** "+₪19" / "−₪19" against the selected model, '' when equal. */
function diffText(d: number) {
  const r = Math.round(d * 100) / 100;
  return r > 0 ? `+${formatPrice(r)}` : r < 0 ? `−${formatPrice(-r)}` : '';
}

/** The chip of a choice in a wrapping row of radios: the model chips and the type chips look the same. */
const RADIO_CHIP = `${CHIP} border-line text-ink transition peer-checked:border-blue peer-checked:bg-blue/10 peer-checked:font-medium peer-checked:text-blue peer-focus-visible:ring-2 peer-focus-visible:ring-blue peer-focus-visible:ring-offset-2 peer-disabled:opacity-60`;

/**
 * The row "סוג החותמת": the kinds and the product families the same text draws in, each with the difference of its
 * cheapest price against `base` (the price of the stamp as it is now). Picking one redraws the stamp in it, no bot call.
 * Not shown when it would hold fewer than two types.
 */
export function StampTypes({
  stamp,
  base,
  rules,
  busy,
  onType,
}: {
  stamp: Stamp;
  base: number | null; // the price the differences are written against; null = none written
  rules: PricingRules;
  busy: boolean;
  onType: (key: string) => void;
}) {
  const id = useId();
  const types = stamp.types ?? [];
  if (types.length < 2) return null;
  const unit = (price: number) => linePrice(price, 1, stamp.ink, rules);
  return (
    <fieldset disabled={busy}>
      <legend className={LABEL}>סוג החותמת</legend>
      <div className="flex flex-wrap gap-1.5">
        {types.map((t) => {
          const diff = !t.on && base != null && t.from > 0 ? diffText(unit(t.from) - unit(base)) : '';
          return (
            <label key={t.key} className="cursor-pointer has-[:disabled]:cursor-default">
              <input
                type="radio"
                name={`${id}-type`}
                value={t.key}
                checked={t.on}
                onChange={() => {
                  if (!t.on) onType(t.key);
                }}
                aria-label={[t.label, diff].filter(Boolean).join(' ')}
                className="peer sr-only"
              />
              <span aria-hidden="true" className={RADIO_CHIP}>
                {t.label}
                {diff && <span className="tabular-nums text-muted">{diff}</span>}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * The row "סגנון": the same text in each style of its kind, as a small drawing on white with the style's name under it;
 * the current one has the site's blue border, as the chosen model chip has. Picking one redraws the stamp in it, no bot
 * call. Not shown when it would hold fewer than two styles.
 */
function StampStyles({ stamp, busy, onStyle }: { stamp: Stamp; busy: boolean; onStyle: (id: string) => void }) {
  const id = useId();
  const styles = stamp.styles ?? [];
  if (styles.length < 2) return null;
  return (
    <fieldset disabled={busy}>
      <legend className={LABEL}>סגנון</legend>
      <div className="flex flex-wrap gap-2">
        {styles.map((s) => (
          <label key={s.id} className="flex cursor-pointer flex-col items-center gap-1 has-[:disabled]:cursor-default">
            <input
              type="radio"
              name={`${id}-style`}
              value={s.id}
              checked={s.on}
              onChange={() => {
                if (!s.on) onStyle(s.id);
              }}
              aria-label={s.label}
              className="peer sr-only"
            />
            {/* Flex, not grid: the drawing has a viewBox but no width or height, and a grid row would size itself from
                the browser's default 300x150 image and let the drawing spill past the frame. */}
            <span
              aria-hidden="true"
              className={`${STYLE_BOX} flex items-center justify-center rounded-lg border border-line bg-white p-1.5 transition peer-checked:border-blue peer-focus-visible:ring-2 peer-focus-visible:ring-blue peer-focus-visible:ring-offset-2 peer-disabled:opacity-60`}
            >
              <img src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s.svg)} alt="" className="h-full w-full object-contain" />
            </span>
            <span aria-hidden="true" className="text-xs leading-[18px] text-muted peer-checked:font-medium peer-checked:text-blue">
              {s.label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The row "לוגו": where the attached logo stands on this kind and how big it is, as chips like the other rows. Picking
 * one redraws the stamp, no bot call. Not shown when the logo is the whole stamp (no text to stand by): then it fills it.
 */
function StampMarkRow({ stamp, busy, onMark }: { stamp: Stamp; busy: boolean; onMark: (pos: string, size: string) => void }) {
  const id = useId();
  const mark = stamp.mark;
  if (!mark?.places.length) return null;
  const pos = mark.places.find((p) => p.on)?.key ?? mark.places[0].key;
  return (
    <fieldset disabled={busy}>
      <legend className={LABEL}>לוגו</legend>
      <div className="flex flex-wrap gap-x-3 gap-y-1.5">
        <div role="radiogroup" aria-label="מיקום הלוגו" className="flex flex-wrap gap-1.5">
          {mark.places.map((p) => (
            <label key={p.key} className="cursor-pointer has-[:disabled]:cursor-default">
              <input
                type="radio"
                name={`${id}-pos`}
                value={p.key}
                checked={p.on}
                onChange={() => {
                  if (!p.on) onMark(p.key, mark.size);
                }}
                aria-label={p.label}
                className="peer sr-only"
              />
              <span aria-hidden="true" className={RADIO_CHIP}>
                {p.label}
              </span>
            </label>
          ))}
        </div>
        <div role="radiogroup" aria-label="גודל הלוגו" className="flex flex-wrap gap-1.5">
          {MARK_SIZES.map((s) => (
            <label key={s.key} className="cursor-pointer has-[:disabled]:cursor-default">
              <input
                type="radio"
                name={`${id}-size`}
                value={s.key}
                checked={s.key === mark.size}
                onChange={() => {
                  if (s.key !== mark.size) onMark(pos, s.key);
                }}
                aria-label={s.label}
                className="peer sr-only"
              />
              <span aria-hidden="true" className={RADIO_CHIP}>
                {s.label}
              </span>
            </label>
          ))}
        </div>
      </div>
    </fieldset>
  );
}

/**
 * The row "קוד QR": where the code stands on this kind (beside the text, over it or under it), as chips like the other
 * rows. Its size is not a choice: the code is always as big as its place lets it be. Picking one redraws the stamp, no
 * bot call. Not shown when the kind has one place for it.
 */
function StampQrRow({ stamp, busy, onMark }: { stamp: Stamp; busy: boolean; onMark: (pos: string, size: string) => void }) {
  const id = useId();
  const places = stamp.qr?.places ?? [];
  if (places.length < 2) return null;
  return (
    <fieldset disabled={busy}>
      <legend className={LABEL}>קוד QR</legend>
      <div className="flex flex-wrap gap-1.5">
        {places.map((p) => (
          <label key={p.key} className="cursor-pointer has-[:disabled]:cursor-default">
            <input
              type="radio"
              name={`${id}-qr`}
              value={p.key}
              checked={p.on}
              onChange={() => {
                if (!p.on) onMark(p.key, '');
              }}
              aria-label={p.label}
              className="peer sr-only"
            />
            <span aria-hidden="true" className={RADIO_CHIP}>
              {p.label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The card's type, style, model, ink, frame and quantity choice, always shown beside a ready, orderable stamp (under it on phones).
 * Low and wide: every model is a chip in one wrapping row, then the ink swatches, the frame toggle and the quantity share one row.
 */
export function StampOptions({
  stamp,
  body,
  qty,
  rules,
  busy,
  inking,
  onBody,
  onQty,
  onInk,
  onFrame,
  onType,
  onStyle,
  onMark,
  fixedQty = false,
}: {
  stamp: Stamp;
  body: string;
  qty: number;
  // the quantity is not chosen here (an order line's box: the line keeps its own): no stepper and no discount ladder
  fixedQty?: boolean;
  rules: PricingRules; // the live rules from the page: every price here is computed with them
  busy: boolean; // a bot turn is waiting or running
  inking: boolean; // an ink or frame redraw is in flight
  onBody: (slug: string) => void;
  onQty: (n: number) => void;
  onInk: (ink: string) => void;
  onFrame: (on: boolean) => void;
  onType: (key: string) => void; // a type of the row "סוג החותמת": the stamp is redrawn in it
  onStyle: (id: string) => void; // a style of the row "סגנון": the stamp is redrawn in it
  onMark: (pos: string, size: string) => void; // a chip of the row "לוגו": the attached logo moved or sized
}) {
  const id = useId(); // names the body radios and labels the ink group
  const { bodies, ink, frame } = stamp;
  const unit = (price: number) => linePrice(price, 1, ink, rules);
  const sel = bodies.find((b) => b.slug === body);
  const inkName = INK_COLORS[ink as InkColor]?.label ?? '';
  const extra = inkExtra(ink, rules);
  // the unit price the card's price line uses, at this quantity
  const discount = sel && !fixedQty ? discountLine(qty, lineQuote(sel.price, qty, ink, rules).unitPrice, rules) : '';
  const typed = (stamp.types?.length ?? 0) >= 2;
  const styled = (stamp.styles?.length ?? 0) >= 2;
  const marked = (stamp.mark?.places.length ?? 0) > 0;
  const placed = (stamp.qr?.places.length ?? 0) >= 2;
  const above = typed || styled || marked || placed; // a row stands over the model row

  return (
    <div className="mt-3 sm:mt-0">
      <StampTypes stamp={stamp} base={sel?.price ?? null} rules={rules} busy={busy || inking} onType={onType} />
      {styled && (
        <div className={typed ? 'mt-3.5' : ''}>
          <StampStyles stamp={stamp} busy={busy || inking} onStyle={onStyle} />
        </div>
      )}
      {marked && (
        <div className={typed || styled ? 'mt-3.5' : ''}>
          <StampMarkRow stamp={stamp} busy={busy || inking} onMark={onMark} />
        </div>
      )}
      {placed && (
        <div className={typed || styled || marked ? 'mt-3.5' : ''}>
          <StampQrRow stamp={stamp} busy={busy || inking} onMark={onMark} />
        </div>
      )}
      {/* One model, of the size drawn: a plain chip. A model of another size is always a choice. */}
      {bodies.length === 1 && drawnHere(stamp, bodies[0]) ? (
        <div className={above ? 'mt-3.5' : ''}>
          <p className={LABEL}>דגם</p>
          <span className={`${CHIP} ${CHIP_ON}`}>
            <span aria-hidden="true">{bodies[0].short}</span>
            <span className="sr-only">{bodies[0].title}</span>
          </span>
        </div>
      ) : (
        bodies.length > 0 && (
          <fieldset disabled={busy} className={above ? 'mt-3.5' : ''}>
            <legend className={LABEL}>דגם</legend>
            <div className="flex flex-wrap gap-1.5">
              {bodies.map((b) => {
                const on = b.slug === body;
                const diff = !on && sel ? diffText(unit(b.price) - unit(sel.price)) : '';
                // a model of another size: picking it redraws the stamp in that size, so the chip says the size
                const other = drawnHere(stamp, b) ? '' : chipSize(b.kind ?? stamp.kind, b.size);
                return (
                  <label key={b.slug} className="cursor-pointer has-[:disabled]:cursor-default">
                    <input
                      type="radio"
                      name={`${id}-body`}
                      value={b.slug}
                      checked={on}
                      onChange={() => onBody(b.slug)}
                      aria-label={[b.title, other, diff].filter(Boolean).join(' ')}
                      className="peer sr-only"
                    />
                    <span aria-hidden="true" className={RADIO_CHIP}>
                      {b.short}
                      {other && <span className="tabular-nums text-muted">{other}</span>}
                      {diff && <span className="tabular-nums text-muted">{diff}</span>}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )
      )}

      <p id={`${id}-ink`} className={`${LABEL} mt-3.5`}>
        צבע דיו
        {inkName && (
          <>
            {' · '}
            <span className="font-medium text-ink">{inkName}</span>
            {extra > 0 && <span className="tabular-nums"> +{formatPrice(extra)}</span>}
          </>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-y-3">
        {/* Each swatch is a 40px touch area around its 26px circle; the group reaches 7px back so the first circle
            stays in line with the label above. */}
        <div role="group" aria-labelledby={`${id}-ink`} className="-ms-[7px] flex">
          {INKS.map((k) => {
            const on = k === ink;
            const more = inkExtra(k, rules);
            const name = more > 0 ? `${INK_COLORS[k].label} (+${formatPrice(more)})` : INK_COLORS[k].label;
            return (
              <button
                key={k}
                type="button"
                aria-pressed={on}
                aria-label={name}
                title={name}
                disabled={busy || inking}
                onClick={() => {
                  if (!on) onInk(k);
                }}
                className="grid h-10 w-10 shrink-0 place-items-center rounded-full disabled:opacity-50"
              >
                <span
                  aria-hidden="true"
                  className={`grid h-[26px] w-[26px] place-items-center rounded-full text-white ${on ? 'ring-2 ring-ink ring-offset-2' : ''}`}
                  style={{ backgroundColor: INK_COLORS[k].hex }}
                >
                  {on && <Icon name="check" size={14} strokeWidth={3} />}
                </span>
              </button>
            );
          })}
        </div>

        {/* Rect stamps only: round, square and status stamps are always framed. The last swatch's touch area
            already leaves 7px, so the chip's own margin is small. */}
        {frame != null && (
          <button
            type="button"
            aria-pressed={frame}
            disabled={busy || inking}
            onClick={() => onFrame(!frame)}
            className={`${CHIP} ms-2 transition disabled:opacity-60 ${frame ? CHIP_ON : CHIP_OFF}`}
          >
            <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true" className="shrink-0">
              <rect x="0.75" y="0.75" width="12.5" height="8.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
            מסגרת
          </button>
        )}

        {bodies.length > 0 && !fixedQty && (
          <div className="ms-auto">
            <QuantityStepper value={qty} onChange={(n) => onQty(Math.min(MAX_QTY, n))} />
          </div>
        )}
      </div>
      {discount && <p className="mt-1.5 text-xs leading-[18px] text-muted">{discount}</p>}
      {/* What the QR code holds, as the customer wrote it: the one thing on the stamp that cannot be checked by looking
          at the drawing. A long link breaks anywhere rather than widen the card. */}
      {stamp.qr && (
        <p className="mt-3.5 text-sm text-muted [overflow-wrap:anywhere]">
          קוד QR: <bdi dir="ltr">{stamp.qr.text}</bdi>
        </p>
      )}
    </div>
  );
}
