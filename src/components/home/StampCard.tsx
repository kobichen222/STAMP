'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { formatPrice } from '@/lib/format';
import type { PricingRules } from '@/lib/pricing';
import type { Body, Stamp } from '@/stamp-bot/card-types';
import type { Msg } from '@/stamp-bot/form';
import { enterSends } from './stamp-box-logic';
import { ART_ACCEPT, ATTACH_LABEL, cardTotal, confirmLabel, drawnHere, fixPlaceholder, sampleDate } from './stamp-card-logic';
import { StampOptions, StampOptionsSkeleton, StampTypes } from './StampOptions';

// a remedy button under the reason of a stamp that cannot be ordered: a quiet outlined pill, phone-size when tapped
const REMEDY =
  'inline-flex min-h-10 items-center rounded-full border border-blue px-3 text-[13px] leading-5 font-medium text-blue transition hover:bg-blue/5 disabled:opacity-60 sm:min-h-0 sm:py-1.5';

/** One stamp under the home page box: its own conversation with the bot, its own image, its own order line. */
export type StampCardData = {
  id: string;
  group: string; // id of the message it was made from: the cards of one message sit under that message
  msgs: Msg[];
  stamp: Stamp | null;
  body: string; // slug of the chosen body, '' when the stamp has none
  qty: number;
  reply: string;
  err: string;
  retry: boolean; // err is a failed bot turn: "נסו שוב" sends the same last message again
  orderErr: string; // why this stamp did not go into the order; cleared when the card changes or is ordered again
  busy: boolean; // a bot turn is waiting in the queue or running
  running: boolean; // that turn is running now (not waiting its turn)
  inking: boolean; // an ink or frame redraw is in flight
  panel: 'fix' | null; // the fix form is open; model, ink and quantity are always shown beside a ready stamp
  line?: string; // the id of the cart line this card edits: ordering replaces that line
  restore?: Restore; // the redraw that brings the stamp back (after a refresh, or from a cart line) until it returns
};

/** A stamp to redraw without the model: its form and ink; unpin = a cart line's form (lineStamp loosens it). */
export type Restore = { form: string; ink: string; unpin?: boolean };

/**
 * Today's date in a dater's window, laid over the stamp's picture with the same box and the same fit (the stamp's own
 * size as the viewBox, centred and contained like the picture), so it lands where the window is. On screen only.
 */
function DateSample({ stamp, className }: { stamp: Stamp; className: string }) {
  const band = stamp.band;
  const [w, h] = stamp.size.split('x').map(Number);
  if (!band || !(w > 0) || !(h > 0)) return null;
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${w} ${h}`} className={`pointer-events-none text-muted ${className}`}>
      <text
        x={(band.x + band.w / 2) * w}
        y={(band.y + band.h / 2) * h}
        fontSize={band.h * h * 0.55}
        textAnchor="middle"
        dominantBaseline="central"
        fill="currentColor"
      >
        {sampleDate()}
      </text>
    </svg>
  );
}

function sizeLabel(s: Stamp) {
  const [w, h] = s.size.split('x');
  return s.kind === 'round' ? `קוטר ${w} מ״מ` : `${w}×${h} מ״מ`;
}

export function StampCard({
  card,
  domId,
  inputId,
  rules,
  onChange,
  onFix,
  onRetry,
  onInk,
  onFrame,
  onConfirm,
  onBigger,
  onResize,
  onType,
  onStyle,
  onAttach,
  onMark,
  onUnattach,
  onRemove,
  fixedQty = false,
}: {
  card: StampCardData;
  fixedQty?: boolean; // the quantity is the order line's own (StampBox's edit mode): the options show no stepper
  domId: string;
  inputId: string;
  rules: PricingRules; // the page's live rules: the card's prices are computed with them
  onChange: (p: Partial<StampCardData>) => void;
  onFix: (text: string) => void;
  onRetry: () => void;
  onInk: (ink: string) => void;
  onFrame: (on: boolean) => void;
  onConfirm: () => void; // the number(s) the reason asks about are right as they are
  onBigger: () => void; // the same stamp in the next size up that has a product
  onResize: (slug: string) => void; // a body of another size than the one drawn: the stamp is redrawn in its size
  // a chip of another type of the row "חותמת" (or "חותמת אחרת"): the stamp is redrawn in that kind or family; b = the
  // model clicked, when the chip was a model of another kind
  onType: (key: string, b?: Body) => void;
  onStyle: (id: string) => void; // a style of the row "סגנון": the stamp is redrawn in that style
  onAttach: (file: File) => void; // "צירוף לוגו או חתימה": the file is put on this stamp
  onMark: (pos: string, size: string) => void; // the logo's row: the attached logo moved or sized
  onUnattach: () => void; // "הסרת הלוגו"
  onRemove: () => void;
}) {
  const [text, setText] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  // Focus only when the customer opened the row, not when it opened by itself after a question.
  const wantFocus = useRef(false);
  const fixOpen = card.panel === 'fix';
  const { stamp } = card;
  const body = stamp?.bodies.find((b) => b.slug === card.body);
  const total = cardTotal(card, rules);
  const blocked = stamp != null && !stamp.orderable;
  // The bot often says the same thing as `why`; print it once.
  const reply = blocked && card.reply.trim() === stamp?.why.trim() ? '' : card.reply;
  const remedy = blocked ? stamp?.remedy : undefined;
  const placeholder = fixPlaceholder(!!reply && !card.err, remedy);
  const still = card.busy || card.inking;

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    // While empty, size to the placeholder (the missing details can take two lines on a phone), as the main box does.
    if (!el.value && el.placeholder) {
      el.value = el.placeholder;
      el.style.height = `${el.scrollHeight}px`;
      el.value = '';
    } else el.style.height = `${el.scrollHeight}px`;
    if (wantFocus.current) {
      wantFocus.current = false;
      el.focus();
    }
  }, [text, fixOpen, placeholder]);

  function send() {
    const t = text.trim();
    if (!t || card.busy || card.inking) return;
    setText('');
    onFix(t);
  }

  // Three states share one DOM. Phones and tablets: always one column - the stamp column dissolves (display:
  // contents) so `order` puts a ready stamp's options under its messages, and the fix form and actions after them.
  // Desktop (lg), two columns from the top, the 300px stamp column on the right (first in RTL):
  // - ready (`wide`): title, stamp, messages and actions in the stamp column; the options fill the rest.
  // - being made (`skeleton`): the ready card's shape in grey, so nothing jumps when the stamp arrives.
  // - cannot be ordered yet (`blocked`): the stamp and its actions in the stamp column, and what the customer reads and
  //   does to fix it (reason, remedies, another type, errors, fix form) fills the rest - not the picture stretched over
  //   the whole card. The stamp column dissolves on lg too, so the stamp, the messages and the actions are grid items:
  //   the messages span both rows, and row 2 is 1fr so their height grows that row only and the actions stay right
  //   under the stamp.
  // A card with no stamp (only a reply or an error) is one column at every width.
  const wide = stamp != null && !blocked;
  // a stamp being brought back (inking with no stamp yet) has the same static skeleton
  const skeleton = stamp == null && (card.busy || card.inking);
  const grid = wide || skeleton;
  const pulse = card.running ? 'motion-safe:animate-pulse' : '';
  return (
    <li
      id={domId}
      aria-busy={card.busy || skeleton}
      className={`card flex flex-col p-4 lg:p-5 ${grid || blocked ? 'lg:grid lg:grid-cols-[300px_minmax(0,1fr)] lg:items-start lg:gap-x-8' : ''} ${blocked ? 'lg:grid-rows-[auto_1fr]' : ''}`}
    >
      <div className={blocked ? 'contents' : 'contents lg:flex lg:min-w-0 lg:flex-col'}>
        {wide &&
          (body ? (
            <div className="mb-3 flex items-baseline gap-3">
              <h3 className="min-w-0 text-[19px] leading-6 font-bold text-ink">
                {body.short} <span className="text-lg leading-6 font-normal">· {sizeLabel(stamp)}</span>
              </h3>
              <p className="ms-auto shrink-0 text-[19px] leading-6 font-bold tabular-nums text-ink">
                {card.qty > 1 && <span className="text-sm font-normal text-muted">{card.qty} יח׳ · </span>}
                {formatPrice(total)}
              </p>
            </div>
          ) : (
            <p className="mb-3 text-sm leading-6 text-muted">המידה הזו לא זמינה כרגע</p>
          ))}
        {skeleton && (
          <div aria-hidden="true" className={`mb-3 flex h-6 items-center ${pulse}`}>
            <div className="h-3 w-40 rounded-full bg-line/40" />
          </div>
        )}

        {(stamp || skeleton) && (
          // The image sits absolutely so it never sets the box's height: the box is one fixed height in every state.
          <div className={`relative h-[150px] rounded-xl bg-[#fdfcf8] lg:h-[200px] ${blocked ? 'lg:col-start-1 lg:row-start-1' : ''}`}>
            {stamp ? (
              <>
                <img
                  src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(stamp.svg)}
                  alt="החותמת שלכם"
                  className={`absolute inset-0 h-full w-full object-contain p-4 transition ${card.busy || card.inking ? 'opacity-40' : ''}`}
                />
                {stamp.band && (
                  <DateSample
                    stamp={stamp}
                    className={`absolute inset-0 h-full w-full p-4 transition ${card.busy || card.inking ? 'opacity-40' : ''}`}
                  />
                )}
              </>
            ) : (
              <div aria-hidden="true" className={`absolute inset-4 rounded-lg bg-line/40 ${pulse}`} />
            )}
          </div>
        )}

        {/* The messages: inside the stamp column (contents) everywhere but a blocked card on lg, where they are the
            second column. */}
        <div className={blocked ? 'contents lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:flex lg:min-w-0 lg:flex-col' : 'contents'}>
          {/* on lg the reason heads its own column, level with the top of the stamp */}
          {stamp && blocked && <p className="mt-1.5 text-sm text-ink lg:mt-0">{stamp.why}</p>}
          {/* The remedy that needs no writing (not status text): confirm the number(s), or the next size up. */}
          {(remedy?.kind === 'confirm' || (remedy?.kind === 'dense' && remedy.bigger)) && (
            <div className="mt-1.5 flex flex-wrap gap-2">
              {remedy.kind === 'confirm' ? (
                <button type="button" disabled={still} onClick={onConfirm} className={REMEDY}>
                  {confirmLabel(remedy.numbers)}
                </button>
              ) : (
                <button type="button" disabled={still} onClick={onBigger} className={REMEDY}>
                  מידה גדולה יותר
                </button>
              )}
            </div>
          )}
          {/* Too much text for this stamp: another type that holds it is the way out (a product chosen in advance has
              one size, so it offers no bigger one). */}
          {stamp && (remedy?.kind === 'dense' || remedy?.kind === 'other') && stamp.types?.some((t) => !t.on) && (
            <div className="mt-3">
              <StampTypes stamp={stamp} base={stamp.types?.find((t) => t.on)?.price ?? null} rules={rules} busy={still} onType={onType} />
            </div>
          )}
          {card.orderErr && <p className="mt-1.5 text-sm font-medium text-bad">{card.orderErr}</p>}

          {/* While a turn runs the faded image or the grey skeleton says the stamp is being made. */}
          {!card.busy &&
            (card.err ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3">
                <p className="text-sm font-medium text-bad">{card.err}</p>
                {card.retry && (
                  <button type="button" onClick={onRetry} className="min-h-10 text-sm font-medium text-blue hover:underline sm:min-h-0">
                    נסו שוב
                  </button>
                )}
              </div>
            ) : (
              // the bot's question (or refusal) is what the customer answers next: content, not a muted note
              reply && <p className="mt-1.5 text-[16px] leading-6 text-ink">{reply}</p>
            ))}

          {fixOpen && (
            <form
              className="order-2 mt-3"
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
            >
              <label htmlFor={inputId} className="mb-1.5 block text-sm font-medium text-ink">
                מה לשנות בחותמת הזו?
              </label>
              <div className="flex items-end gap-2 rounded-xl border border-line bg-white p-1.5 ps-3 transition focus-within:border-blue focus-within:ring-4 focus-within:ring-blue/10">
                <textarea
                  ref={area}
                  id={inputId}
                  rows={1}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (enterSends(e)) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                  placeholder={placeholder}
                  className="max-h-28 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-1 text-[15px] leading-6 outline-none placeholder:text-muted/70 focus-visible:outline-none"
                />
                {/* On a touch screen an invisible 44px ring around the 32px circle takes the tap; the circle stays as drawn. */}
                <button
                  type="submit"
                  disabled={card.busy || card.inking}
                  aria-label="שליחת התיקון"
                  className="relative grid h-8 w-8 shrink-0 place-items-center rounded-full bg-blue text-white transition after:absolute after:rounded-full hover:bg-blue-600 active:scale-[0.96] disabled:opacity-60 pointer-coarse:after:-inset-1.5"
                >
                  <Icon name="arrowLeft" size={16} strokeWidth={2.25} />
                </button>
              </div>
            </form>
          )}
        </div>

        {/* On phones a ready stamp's actions come after its options, a line between them. A blocked stamp's actions sit
            under the stamp on lg, as a ready one's do. */}
        <div
          className={`order-2 mt-3 flex flex-wrap items-center gap-x-5 text-sm leading-5 ${wide ? 'border-t border-line pt-1 lg:border-0 lg:pt-0' : ''} ${blocked ? 'lg:col-start-1 lg:row-start-2' : ''}`}
        >
          <button
            type="button"
            aria-expanded={fixOpen}
            aria-controls={fixOpen ? inputId : undefined}
            onClick={() => {
              wantFocus.current = !fixOpen;
              onChange({ panel: fixOpen ? null : 'fix' });
            }}
            className="min-h-11 text-blue hover:underline lg:min-h-0"
          >
            תיקון
          </button>
          {/* the stamp's logo: attached here, or taken off (it is moved and sized in the options). a stamp with a QR
              code has its one mark already: no logo is offered beside it */}
          {stamp &&
            !stamp.qr &&
            (stamp.mark ? (
              <button type="button" disabled={still} onClick={onUnattach} className="min-h-11 text-blue hover:underline disabled:opacity-60 lg:min-h-0">
                הסרת הלוגו
              </button>
            ) : (
              <>
                <input
                  ref={file}
                  type="file"
                  accept={ART_ACCEPT}
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) onAttach(f);
                  }}
                />
                <button
                  type="button"
                  disabled={still}
                  onClick={() => file.current?.click()}
                  className="min-h-11 text-blue hover:underline disabled:opacity-60 lg:min-h-0"
                >
                  {ATTACH_LABEL}
                </button>
              </>
            ))}
          <button type="button" onClick={onRemove} className={`min-h-11 text-muted hover:text-ink hover:underline lg:min-h-0 ${grid ? 'ms-auto' : blocked ? 'lg:ms-auto' : ''}`}>
            הסרה
          </button>
        </div>
      </div>

      {wide && (
        <StampOptions
          stamp={stamp}
          body={card.body}
          qty={card.qty}
          busy={card.busy}
          inking={card.inking}
          rules={rules}
          onBody={(slug) => {
            const b = stamp.bodies.find((x) => x.slug === slug);
            if (b && drawnHere(stamp, b)) onChange({ body: slug });
            else onResize(slug);
          }}
          onQty={(qty) => onChange({ qty })}
          onInk={onInk}
          onFrame={onFrame}
          onType={onType}
          onStyle={onStyle}
          onMark={onMark}
          fixedQty={fixedQty}
        />
      )}
      {skeleton && <StampOptionsSkeleton pulse={card.running} ladder={rules.quantityTiers.length > 0} />}
    </li>
  );
}
