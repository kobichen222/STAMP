'use client';

import { useId, type ReactNode } from 'react';
import { QuantityStepper } from '@/components/catalog/ProductConfigurator';
import { Icon } from '@/components/ui/Icon';
import { INK_COLORS, type InkColor } from '@/designer/types';
import { formatPrice } from '@/lib/format';
import type { PricingRules } from '@/lib/pricing';
import type { Body, Stamp, StampType } from '@/stamp-bot/card-types';
import { discountLine, inkExtra, lineQuote, linePrice, MARK_SIZES } from './stamp-card-logic';

export const MAX_QTY = 500;

const INKS = Object.keys(INK_COLORS) as InkColor[];

// the grid every row of chips sits in: two on a phone, four from sm, three beside the stamp at lg, four again at xl
const CHIPS = 'grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-3 xl:grid-cols-4';
// one chip, a radio's or the frame toggle's: phone-size (44px) when tapped, 40px on desktop
const CHIP = 'flex h-11 min-w-0 items-center gap-1.5 rounded-[10px] border px-3 text-sm leading-5 transition lg:h-10';
const CHIP_ON = 'border-blue-50 bg-blue-50 font-medium text-blue-600';
const CHIP_OFF = 'justify-between border-line text-ink hover:border-ink/30';
// the frame toggle sits in the last column of the style row
const LAST_COL = 'sm:col-start-4 lg:col-start-3 xl:col-start-4';

const BONE = 'bg-line/40';

/**
 * One row of the options: its name, then its content. Phones: the name over the content, rows split by a line.
 * Desktop: the name in a narrow column beside it, the first row with no line over it.
 */
function Row({ label, labelId, children }: { label: ReactNode; labelId?: string; children: ReactNode }) {
  return (
    <div className="border-t border-line py-2.5 last:pb-0 lg:grid lg:grid-cols-[64px_minmax(0,1fr)] lg:items-start lg:gap-x-4 lg:first:border-t-0 lg:first:pt-0">
      <p id={labelId} className="mb-1.5 text-sm leading-5 text-muted lg:mb-0 lg:leading-10">
        {label}
      </p>
      {children}
    </div>
  );
}

/** What a chip shows: the chosen one with a check before its name; another with its size and price difference. */
function ChipFace({ on, name, size, diff }: { on: boolean; name: string; size?: string; diff?: string }) {
  return on ? (
    <>
      <Icon name="check" size={14} strokeWidth={2} />
      <span className="truncate">
        {name}
        {size && <span className="tabular-nums"> {size}</span>}
      </span>
    </>
  ) : (
    <>
      <span className="truncate">
        {name}
        {size && <span className="tabular-nums text-muted"> {size}</span>}
      </span>
      {diff && <span className="shrink-0 tabular-nums text-muted">{diff}</span>}
    </>
  );
}

/** One radio as a chip: a hidden input that keeps the keyboard and the screen reader, and the chip drawn from `on`. */
function RadioChip({
  group,
  value,
  on,
  disabled,
  label,
  onPick,
  children,
}: {
  group: string;
  value: string;
  on: boolean;
  disabled: boolean;
  label: string; // the radio's accessible name
  onPick: () => void;
  children: ReactNode;
}) {
  return (
    <label className="min-w-0 cursor-pointer has-[:disabled]:cursor-default">
      <input
        type="radio"
        name={group}
        value={value}
        checked={on}
        disabled={disabled}
        onChange={onPick}
        aria-label={label}
        className="peer sr-only"
      />
      <span
        aria-hidden="true"
        className={`${CHIP} ${on ? CHIP_ON : CHIP_OFF} peer-focus-visible:ring-2 peer-focus-visible:ring-blue peer-focus-visible:ring-offset-2 peer-disabled:opacity-60`}
      >
        {children}
      </span>
    </label>
  );
}

/** "+₪19" / "−₪19" against the selected model, '' when equal. */
function diffText(d: number) {
  const r = Math.round(d * 100) / 100;
  return r > 0 ? `+${formatPrice(r)}` : r < 0 ? `−${formatPrice(-r)}` : '';
}

/** The size on the chip of a model that shares its name with another: "38×14", a round one "30 מ״מ". */
function chipSize(kind: string, size: string) {
  const [w, h] = size.split('x');
  return kind === 'round' ? `${w} מ״מ` : `${w}×${h}`;
}

/** A chip of a type the stamp is not drawn in: picking it redraws the stamp in that kind or family, no bot call. */
function TypeChip({ t, group, diff, disabled, onType }: { t: StampType; group: string; diff: string; disabled: boolean; onType: (key: string) => void }) {
  return (
    <RadioChip
      group={group}
      value={t.key}
      on={false}
      disabled={disabled}
      label={[t.label, diff].filter(Boolean).join(' ')}
      onPick={() => onType(t.key)}
    >
      <ChipFace on={false} name={t.label} diff={diff} />
    </RadioChip>
  );
}

/**
 * The options' place while the stamp is being made: the same rows at the same heights as a typical card (seven stamp
 * chips, two styles and the frame, the inks, the quantity), so the card does not jump when the stamp arrives. Pulses
 * while the card's turn runs, still while it waits its turn.
 */
export function StampOptionsSkeleton({ pulse, ladder }: { pulse: boolean; ladder: boolean }) {
  const label = (w: string) => <span className={`inline-block h-2.5 ${w} rounded-full align-middle ${BONE}`} />;
  const chip = `h-11 rounded-[10px] lg:h-10 ${BONE}`;
  return (
    <div aria-hidden="true" className={`mt-3 lg:mt-0 ${pulse ? 'motion-safe:animate-pulse' : ''}`}>
      <Row label={label('w-10')}>
        <div className={CHIPS}>
          {Array.from({ length: 7 }, (_, i) => (
            <div key={i} className={chip} />
          ))}
        </div>
      </Row>
      <Row label={label('w-9')}>
        <div className={CHIPS}>
          <div className={chip} />
          <div className={chip} />
          <div className={`${chip} ${LAST_COL}`} />
        </div>
      </Row>
      <Row label={label('w-7')}>
        <div className="-ms-2 flex lg:-ms-1.5">
          {INKS.map((k) => (
            <div key={k} className="grid h-11 w-11 shrink-0 place-items-center lg:h-10 lg:w-10">
              <div className={`h-7 w-7 rounded-full ${BONE}`} />
            </div>
          ))}
        </div>
      </Row>
      <Row label={label('w-8')}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <div className={`h-[42px] w-[122px] rounded-full ${BONE}`} />
          {ladder && (
            <div className="flex h-5 items-center">
              <div className={`h-2.5 w-48 rounded-full ${BONE}`} />
            </div>
          )}
        </div>
      </Row>
    </div>
  );
}

/**
 * The row "חותמת אחרת" of a stamp that cannot be ordered as it is: the kinds and the product families the same text
 * draws in that it is not drawn in now, each with the difference of its price against `base` (the price of the stamp
 * as it is now). Picking one redraws the stamp in it, no bot call. Nothing when there is no other type.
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
  const others = (stamp.types ?? []).filter((t) => !t.on);
  if (!others.length) return null;
  const unit = (price: number) => linePrice(price, 1, stamp.ink, rules);
  return (
    // its name over its chips at every width: it stands alone under the reason, not in the options' column of names
    <div>
      <p id={`${id}-label`} className="mb-1.5 text-sm leading-5 text-muted">
        חותמת אחרת
      </p>
      <div role="radiogroup" aria-labelledby={`${id}-label`} className={CHIPS}>
        {others.map((t) => (
          <TypeChip
            key={t.key}
            t={t}
            group={`${id}-type`}
            diff={base != null && t.price > 0 ? diffText(unit(t.price) - unit(base)) : ''}
            disabled={busy}
            onType={onType}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * The card's choices, always open beside a ready, orderable stamp (under it on phones), one row each: the stamp (the
 * models of every kind the text draws in and one chip per product family, in one fixed order: choosing one moves the
 * mark only, no chip moves or folds), the style and the frame, the logo, the QR code, the ink and the quantity.
 * Picking a chip redraws the stamp or changes the line, no bot call.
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
  // a chip of another type of the row "חותמת": the stamp is redrawn in it; b = the model clicked, when the chip was one
  onType: (key: string, b?: Body) => void;
  onStyle: (id: string) => void; // a style of the row "סגנון": the stamp is redrawn in it
  onMark: (pos: string, size: string) => void; // a chip of the row "לוגו" or "קוד QR": the logo or the code moved or sized
}) {
  const id = useId(); // names the radio groups and the rows' labels
  const { bodies, ink, frame } = stamp;
  const still = busy || inking;
  const unit = (price: number) => linePrice(price, 1, ink, rules);
  const sel = bodies.find((b) => b.slug === body);
  const inkName = INK_COLORS[ink as InkColor]?.label ?? '';
  const extra = inkExtra(ink, rules);
  // the unit price the card's price line uses, at this quantity
  const discount = sel && !fixedQty ? discountLine(qty, lineQuote(sel.price, qty, ink, rules).unitPrice, rules) : '';
  // the row "חותמת" in its fixed order: every type in its place, the current one as the stamp's own models. With no
  // current type among them (or no types at all) the models come first
  const types = stamp.types ?? [];
  const row: (StampType | null)[] = types.some((t) => t.on) ? types : [null, ...types];
  // one model of the row; `group` = the models of its type (two of one name tell themselves apart by their size)
  const modelChip = (b: Body, group: Body[], disabled: boolean, onPick: () => void) => {
    const on = b.slug === body;
    const diff = !on && sel ? diffText(unit(b.price) - unit(sel.price)) : '';
    const size = group.some((o) => o !== b && o.short === b.short) ? chipSize(b.kind ?? stamp.kind, b.size) : '';
    return (
      <RadioChip
        key={b.slug}
        group={`${id}-stamp-radio`}
        value={b.slug}
        on={on}
        disabled={disabled}
        label={[b.title, size, diff].filter(Boolean).join(' ')}
        onPick={onPick}
      >
        <ChipFace on={on} name={b.short} size={size} diff={diff} />
      </RadioChip>
    );
  };
  const styles = stamp.styles ?? [];
  const styled = styles.length >= 2;
  const mark = stamp.mark;
  const markPos = mark?.places.find((p) => p.on)?.key ?? mark?.places[0]?.key ?? '';
  const qrPlaces = stamp.qr?.places ?? [];

  return (
    <div className="mt-3 lg:mt-0">
      {(bodies.length > 0 || types.some((t) => !t.on)) && (
        <Row label="חותמת" labelId={`${id}-stamp`}>
          <div role="radiogroup" aria-labelledby={`${id}-stamp`} className={CHIPS}>
            {row.map((t) => {
              // the current type: the stamp's own models
              if (!t || t.on) return bodies.map((b) => modelChip(b, bodies, busy, () => onBody(b.slug)));
              // another kind: its models, as they stand once the stamp is of it
              const own = t.bodies;
              if (own?.length) return own.map((b) => modelChip(b, own, still, () => onType(t.key, b)));
              // a product family: one chip until it is chosen
              return (
                <TypeChip
                  key={t.key}
                  t={t}
                  group={`${id}-stamp-radio`}
                  diff={sel && t.price > 0 ? diffText(unit(t.price) - unit(sel.price)) : ''}
                  disabled={still}
                  onType={onType}
                />
              );
            })}
          </div>
        </Row>
      )}

      {/* Rect stamps only have the frame: round, square and status stamps are always framed. */}
      {(styled || frame != null) && (
        <Row label="סגנון" labelId={`${id}-style`}>
          <div role="group" aria-labelledby={`${id}-style`} className={CHIPS}>
            {styled &&
              styles.map((s) => (
                <RadioChip
                  key={s.id}
                  group={`${id}-style-radio`}
                  value={s.id}
                  on={s.on}
                  disabled={still}
                  label={s.label}
                  onPick={() => {
                    if (!s.on) onStyle(s.id);
                  }}
                >
                  <ChipFace on={s.on} name={s.label} />
                </RadioChip>
              ))}
            {frame != null && (
              <button
                type="button"
                aria-pressed={frame}
                disabled={still}
                onClick={() => onFrame(!frame)}
                className={`${CHIP} ${frame ? CHIP_ON : CHIP_OFF} ${styled ? LAST_COL : ''} focus-visible:ring-2 focus-visible:ring-blue focus-visible:ring-offset-2 disabled:opacity-60`}
              >
                <ChipFace on={frame} name="מסגרת" />
              </button>
            )}
          </div>
        </Row>
      )}

      {/* Not shown when the logo is the whole stamp (no text to stand by): then it fills it. */}
      {mark && mark.places.length > 0 && (
        <Row label="לוגו" labelId={`${id}-mark`}>
          <div role="group" aria-labelledby={`${id}-mark`} className="grid gap-2">
            <div role="radiogroup" aria-label="מיקום הלוגו" className={CHIPS}>
              {mark.places.map((p) => (
                <RadioChip
                  key={p.key}
                  group={`${id}-pos`}
                  value={p.key}
                  on={p.on}
                  disabled={still}
                  label={p.label}
                  onPick={() => {
                    if (!p.on) onMark(p.key, mark.size);
                  }}
                >
                  <ChipFace on={p.on} name={p.label} />
                </RadioChip>
              ))}
            </div>
            <div role="radiogroup" aria-label="גודל הלוגו" className={CHIPS}>
              {MARK_SIZES.map((s) => {
                const on = s.key === mark.size;
                return (
                  <RadioChip
                    key={s.key}
                    group={`${id}-size`}
                    value={s.key}
                    on={on}
                    disabled={still}
                    label={s.label}
                    onPick={() => {
                      if (!on) onMark(markPos, s.key);
                    }}
                  >
                    <ChipFace on={on} name={s.label} />
                  </RadioChip>
                );
              })}
            </div>
          </div>
        </Row>
      )}

      {/* Where the code stands (beside the text, over it or under it). Its size is not a choice: the code is always as
          big as its place lets it be. Not shown when the kind has one place for it. */}
      {qrPlaces.length >= 2 && (
        <Row label="קוד QR" labelId={`${id}-qr`}>
          <div role="radiogroup" aria-labelledby={`${id}-qr`} className={CHIPS}>
            {qrPlaces.map((p) => (
              <RadioChip
                key={p.key}
                group={`${id}-qr-radio`}
                value={p.key}
                on={p.on}
                disabled={still}
                label={p.label}
                onPick={() => {
                  if (!p.on) onMark(p.key, '');
                }}
              >
                <ChipFace on={p.on} name={p.label} />
              </RadioChip>
            ))}
          </div>
        </Row>
      )}

      <Row label="דיו" labelId={`${id}-ink`}>
        <div className="flex items-center">
          {/* Each swatch is a touch area around its 28px circle; the group reaches back so the first circle stands in
              line with the chips of the rows above. */}
          <div role="group" aria-labelledby={`${id}-ink`} className="-ms-2 flex lg:-ms-1.5">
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
                  disabled={still}
                  onClick={() => {
                    if (!on) onInk(k);
                  }}
                  className="grid h-11 w-11 shrink-0 place-items-center rounded-full disabled:opacity-50 lg:h-10 lg:w-10"
                >
                  <span
                    aria-hidden="true"
                    className={`grid h-7 w-7 place-items-center rounded-full text-white ${on ? 'ring-2 ring-ink ring-offset-2' : ''}`}
                    style={{ backgroundColor: INK_COLORS[k].hex }}
                  >
                    {on && <Icon name="check" size={14} strokeWidth={3} />}
                  </span>
                </button>
              );
            })}
          </div>
          {inkName && (
            <p className="ms-auto text-sm leading-5 text-ink lg:ms-2.5">
              {inkName}
              {extra > 0 && <span className="tabular-nums text-muted"> +{formatPrice(extra)}</span>}
            </p>
          )}
        </div>
      </Row>

      {bodies.length > 0 && !fixedQty && (
        <Row label="כמות">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <QuantityStepper value={qty} onChange={(n) => onQty(Math.min(MAX_QTY, n))} />
            {discount && <p className="text-sm leading-5 text-muted">{discount}</p>}
          </div>
        </Row>
      )}

      {/* What the QR code holds, as the customer wrote it: the one thing on the stamp that cannot be checked by looking
          at the drawing. A long link breaks anywhere rather than widen the card. */}
      {stamp.qr && (
        <p className="mt-2.5 text-sm text-muted [overflow-wrap:anywhere]">
          קוד QR: <bdi dir="ltr">{stamp.qr.text}</bdi>
        </p>
      )}
    </div>
  );
}
