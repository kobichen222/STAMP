'use client';

import { Fragment, useId, useState, type ReactNode } from 'react';
import { QuantityStepper } from '@/components/catalog/ProductConfigurator';
import { Icon } from '@/components/ui/Icon';
import { INK_COLORS, type InkColor } from '@/designer/types';
import { formatPrice } from '@/lib/format';
import type { PricingRules } from '@/lib/pricing';
import type { Body, Stamp } from '@/stamp-bot/card-types';
import { discountLine, drawnHere, inkExtra, lineQuote, linePrice, MARK_SIZES } from './stamp-card-logic';

export const MAX_QTY = 500;

const INKS = Object.keys(INK_COLORS) as InkColor[];
const LABEL = 'mb-1.5 block text-xs leading-[18px] text-muted';
const CHIP = 'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] leading-5';
const CHIP_ON = 'border-blue bg-blue/10 font-medium text-blue';
const CHIP_OFF = 'border-line text-muted';

const BONE = 'rounded-full bg-line/40';

// a model tile: the model's outline to scale, its name, its size and its price difference
const TILE =
  'flex h-full flex-col items-center gap-0.5 rounded-xl border border-line px-2 py-2 text-center text-ink transition peer-checked:border-blue peer-checked:bg-blue/10 peer-checked:text-blue peer-focus-visible:ring-2 peer-focus-visible:ring-blue peer-focus-visible:ring-offset-2 peer-disabled:opacity-60';
const TILE_ON = 'flex h-full flex-col items-center gap-0.5 rounded-xl border border-blue bg-blue/10 px-2 py-2 text-center text-blue';
const TILES = 'grid grid-cols-[repeat(auto-fill,minmax(6.75rem,1fr))] gap-1.5';
// the largest outline a tile draws: the biggest model fills it, every other one is drawn to the same scale
const OUTLINE_W = 48;
const OUTLINE_H = 28;

/**
 * The options' place while the stamp is being made: the same rows at about the same heights as the ready options, so
 * the card does not jump when the stamp arrives. Pulses while the card's turn runs, still while it waits its turn.
 */
export function StampOptionsSkeleton({ pulse, ladder }: { pulse: boolean; ladder: boolean }) {
  return (
    <div aria-hidden="true" className={`mt-3 sm:mt-0 sm:flex sm:flex-col ${pulse ? 'motion-safe:animate-pulse' : ''}`}>
      <div className="mb-1.5 flex h-[18px] items-center">
        <div className={`h-2.5 w-24 ${BONE}`} />
      </div>
      <div className={TILES}>
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-[84px] rounded-xl bg-line/40" />
        ))}
      </div>
      <div className="mt-4 mb-1.5 flex h-[18px] items-center">
        <div className={`h-2.5 w-14 ${BONE}`} />
      </div>
      <div className="-ms-[7px] flex">
        {INKS.map((k) => (
          <div key={k} className="grid h-10 w-10 place-items-center">
            <div className={`h-[26px] w-[26px] ${BONE}`} />
          </div>
        ))}
      </div>
      <div className="mt-4 flex items-center justify-between sm:mt-auto sm:pt-4">
        <div className={`h-[42px] w-[122px] ${BONE}`} />
        <div className={`h-5 w-20 ${BONE}`} />
      </div>
      {ladder && (
        <div className="mt-1.5 flex h-[18px] items-center">
          <div className={`h-2 w-48 ${BONE}`} />
        </div>
      )}
    </div>
  );
}

/** The size written on a model tile: "38×14", a round one "30 מ״מ". */
function tileSize(kind: string, size: string) {
  const [w, h] = size.split('x');
  return kind === 'round' ? `${w} מ״מ` : `${w}×${h}`;
}

/** "+₪19" / "−₪19" against the selected model, '' when equal. */
function diffText(d: number) {
  const r = Math.round(d * 100) / 100;
  return r > 0 ? `+${formatPrice(r)}` : r < 0 ? `−${formatPrice(-r)}` : '';
}

/** The chip of a choice in a wrapping row of radios (the type chips). */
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

type Pick = { key: string; label: string; on: boolean };

/** Choices written as words in a line, "a · b · c", the current one in blue: quiet, since the stamp above shows them. */
function Words({ name, label, picks, busy, onPick }: { name: string; label: string; picks: Pick[]; busy: boolean; onPick: (key: string) => void }) {
  return (
    <span role="radiogroup" aria-label={label} className="inline-flex flex-wrap items-center gap-x-1.5">
      {picks.map((p, i) => (
        <Fragment key={p.key}>
          {i > 0 && (
            <span aria-hidden="true" className="text-muted/60">
              ·
            </span>
          )}
          <label className="cursor-pointer has-[:disabled]:cursor-default">
            <input
              type="radio"
              name={name}
              value={p.key}
              checked={p.on}
              disabled={busy}
              onChange={() => {
                if (!p.on) onPick(p.key);
              }}
              className="peer sr-only"
            />
            <span className="inline-flex min-h-10 items-center rounded text-muted hover:underline peer-checked:font-medium peer-checked:text-blue peer-checked:hover:no-underline peer-focus-visible:ring-2 peer-focus-visible:ring-blue peer-disabled:opacity-60 sm:min-h-0">
              {p.label}
            </span>
          </label>
        </Fragment>
      ))}
    </span>
  );
}

function LookRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2">
      <span className="text-muted">{label}:</span>
      {children}
    </div>
  );
}

/**
 * What changes the drawing and not the product, under the stamp: its style, where the attached logo stands and how big
 * it is, where the QR code stands - each a line of words, the current one in blue. Picking one redraws the stamp, no bot
 * call. A line with fewer than two choices is not shown (the logo's line: not when the logo is the whole stamp).
 */
export function StampLooks({
  stamp,
  busy,
  onStyle,
  onMark,
}: {
  stamp: Stamp;
  busy: boolean;
  onStyle: (id: string) => void;
  onMark: (pos: string, size: string) => void;
}) {
  const id = useId();
  const styles = stamp.styles ?? [];
  const mark = stamp.mark;
  const qrPlaces = stamp.qr?.places ?? [];
  const pos = mark?.places.find((p) => p.on)?.key ?? mark?.places[0]?.key ?? '';
  if (styles.length < 2 && !mark?.places.length && qrPlaces.length < 2 && !stamp.qr) return null;
  return (
    <div className="mt-2 flex flex-col text-[13px] leading-5 sm:gap-y-1">
      {styles.length >= 2 && (
        <LookRow label="סגנון">
          <Words name={`${id}-style`} label="סגנון" picks={styles.map((s) => ({ key: s.id, label: s.label, on: s.on }))} busy={busy} onPick={onStyle} />
        </LookRow>
      )}
      {mark && mark.places.length > 0 && (
        <LookRow label="לוגו">
          <Words name={`${id}-pos`} label="מיקום הלוגו" picks={mark.places} busy={busy} onPick={(k) => onMark(k, mark.size)} />
          <Words
            name={`${id}-size`}
            label="גודל הלוגו"
            picks={MARK_SIZES.map((s) => ({ key: s.key, label: s.label, on: s.key === mark.size }))}
            busy={busy}
            onPick={(k) => onMark(pos, k)}
          />
        </LookRow>
      )}
      {qrPlaces.length >= 2 && (
        <LookRow label="מיקום הקוד">
          <Words name={`${id}-qr`} label="מיקום קוד ה-QR" picks={qrPlaces} busy={busy} onPick={(k) => onMark(k, '')} />
        </LookRow>
      )}
      {/* What the QR code holds, as the customer wrote it: the one thing on the stamp that cannot be checked by looking
          at the drawing. A long link breaks anywhere rather than widen the card. */}
      {stamp.qr && (
        <p className="text-muted [overflow-wrap:anywhere]">
          קוד QR: <bdi dir="ltr">{stamp.qr.text}</bdi>
        </p>
      )}
    </div>
  );
}

/** A model's stamp area as an outline, `px` pixels to the millimetre (one scale for all the tiles of a card). */
function Outline({ kind, size, px }: { kind: string; size: string; px: number }) {
  const [w, h] = size.split('x').map(Number);
  const round = kind === 'round';
  return (
    <span
      aria-hidden="true"
      className={`block border-[1.5px] border-current opacity-60 ${round ? 'rounded-full' : 'rounded-[2px]'}`}
      style={{ width: Math.max(6, w * px), height: Math.max(6, (round ? w : h) * px) }}
    />
  );
}

function TileBody({ b, kind, px, diff }: { b: Body; kind: string; px: number; diff: string }) {
  return (
    <>
      <span className="flex h-8 items-center justify-center">
        <Outline kind={kind} size={b.size} px={px} />
      </span>
      <span className="text-[13px] leading-5">{b.short}</span>
      <span className="text-xs leading-[18px] text-muted tabular-nums">
        {tileSize(kind, b.size)}
        {diff && ` · ${diff}`}
      </span>
    </>
  );
}

/**
 * The product side of the card, beside a ready, orderable stamp (under it on phones): the type as a title with "סוג
 * אחר" opening the other types, the models as tiles with their outlines to one scale, the ink, and at the bottom the
 * quantity and the price. What changes only the drawing (style, logo, QR place) is under the stamp: StampLooks.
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
}) {
  const id = useId(); // names the body radios and labels the ink group
  const [typesOpen, setTypesOpen] = useState(false);
  const { bodies, ink, frame } = stamp;
  const unit = (price: number) => linePrice(price, 1, ink, rules);
  const sel = bodies.find((b) => b.slug === body);
  const inkName = INK_COLORS[ink as InkColor]?.label ?? '';
  const extra = inkExtra(ink, rules);
  const total = sel ? linePrice(sel.price, qty, ink, rules) : null;
  // the unit price the card's price line uses, at this quantity
  const discount = sel && !fixedQty ? discountLine(qty, lineQuote(sel.price, qty, ink, rules).unitPrice, rules) : '';
  const typed = (stamp.types?.length ?? 0) >= 2;
  const current = stamp.types?.find((t) => t.on);
  // a body's layout: a dater's body draws as a rectangle, a status stamp too
  const kindOf = (b: Body) => {
    const k = b.kind ?? stamp.kind;
    return k === 'round' ? 'round' : 'rect';
  };
  const dims = bodies.map((b) => b.size.split('x').map(Number));
  const px = Math.min(OUTLINE_W / Math.max(1, ...dims.map(([w]) => w || 0)), OUTLINE_H / Math.max(1, ...dims.map(([w, h]) => h || w || 0)));

  return (
    <div className="mt-3 sm:mt-0 sm:flex sm:flex-col">
      <p className="mb-1.5 flex flex-wrap items-center gap-x-1.5 text-[13px] leading-5">
        <span className="font-medium text-ink">{current?.label ?? 'דגם'}</span>
        {typed && (
          <>
            <span aria-hidden="true" className="text-muted/60">
              ·
            </span>
            <button
              type="button"
              aria-expanded={typesOpen}
              disabled={busy || inking}
              onClick={() => setTypesOpen(!typesOpen)}
              className="min-h-10 font-medium text-blue hover:underline disabled:opacity-60 sm:min-h-0"
            >
              {typesOpen ? 'סגירה' : 'סוג אחר'}
            </button>
          </>
        )}
      </p>
      {typed && typesOpen && (
        <div className="mb-3">
          <StampTypes
            stamp={stamp}
            base={sel?.price ?? null}
            rules={rules}
            busy={busy || inking}
            onType={(k) => {
              setTypesOpen(false);
              onType(k);
            }}
          />
        </div>
      )}

      {/* One model, of the size drawn: a plain tile. A model of another size is always a choice. */}
      {bodies.length === 1 && drawnHere(stamp, bodies[0]) ? (
        <div className={TILES}>
          <span className={TILE_ON}>
            <span className="sr-only">{bodies[0].title}</span>
            <span aria-hidden="true" className="contents">
              <TileBody b={bodies[0]} kind={kindOf(bodies[0])} px={px} diff="" />
            </span>
          </span>
        </div>
      ) : (
        bodies.length > 0 && (
          <fieldset disabled={busy}>
            <legend className="sr-only">דגם</legend>
            <div className={TILES}>
              {bodies.map((b) => {
                const on = b.slug === body;
                const diff = !on && sel ? diffText(unit(b.price) - unit(sel.price)) : '';
                const kind = kindOf(b);
                return (
                  <label key={b.slug} className="cursor-pointer has-[:disabled]:cursor-default">
                    <input
                      type="radio"
                      name={`${id}-body`}
                      value={b.slug}
                      checked={on}
                      onChange={() => onBody(b.slug)}
                      aria-label={[b.title, tileSize(kind, b.size), diff].filter(Boolean).join(' ')}
                      className="peer sr-only"
                    />
                    <span aria-hidden="true" className={TILE}>
                      <TileBody b={b} kind={kind} px={px} diff={diff} />
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )
      )}

      <p id={`${id}-ink`} className={`${LABEL} mt-4`}>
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
      </div>

      {/* Pinned to the column's bottom on desktop: the quantity and the price of the line, then the quantity ladder. */}
      <div className="mt-4 flex items-center justify-between gap-3 sm:mt-auto sm:pt-4">
        {bodies.length > 0 && !fixedQty ? <QuantityStepper value={qty} onChange={(n) => onQty(Math.min(MAX_QTY, n))} /> : <span />}
        {total != null ? (
          <p className="text-[19px] leading-7 font-bold text-ink tabular-nums">{formatPrice(total)}</p>
        ) : (
          <p className="text-sm text-muted">המידה הזו לא זמינה כרגע</p>
        )}
      </div>
      {discount && <p className="mt-1.5 text-xs leading-[18px] text-muted">{discount}</p>}
    </div>
  );
}
