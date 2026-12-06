'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { addToCart, cartStore, replaceCartLine } from '@/lib/cart-store';
import { formatPrice } from '@/lib/format';
import { motionReduced } from '@/lib/motion';
import type { PricingRules } from '@/lib/pricing';
import { useUndo } from '@/lib/use-undo';
import { artStamp, confirmStamp, enlargeStamp, frameStamp, inkStamp, lineStamp, markStamp, orderLines, sizeStamp, styleStamp, typeStamp, warmStamps } from '@/stamp-bot/api';
import type { Body, CardResult, LineAsk, OrderAsk, Stamp } from '@/stamp-bot/card-types';
import type { Msg } from '@/stamp-bot/form';
import { enterSends, SLOW_MS, statusLine, takeJobs, withHeld, type Job } from './stamp-box-logic';
import { cartUrl, EDIT_LINE_KEY, lineCard, openedCard, readCards, restoreBox, savedCards, writeCards, type OpenLine, type SavedCard, type Sent } from './stamp-box-store';
import { ART_ACCEPT, ATTACH_LABEL, cardTotal, drawnHere, pickBody } from './stamp-card-logic';
import { StampCard, type Restore, type StampCardData } from './StampCard';

const PLACEHOLDER = 'לדוגמה: ישראל ישראלי, עורך דין, מ.ר. 12345, הרצל 1 תל אביב, 050-1234567';
const PLACEHOLDER_MORE = 'להוסיף עוד חותמת…';
const UNAVAILABLE = 'הבוט לא זמין כרגע';
const TIMED_OUT = 'הבוט לא ענה בזמן';
const INK_FAILED = 'לא הצלחנו להחליף צבע, נסו שוב';
const FRAME_FAILED = 'לא הצלחנו לשנות את המסגרת, נסו שוב';
const REMEDY_FAILED = 'לא הצלחנו לעדכן את החותמת, נסו שוב';
const ORDER_FAILED = 'לא הצלחנו להעביר לסל, נסו שוב';
const SAVE_FAILED = 'השמירה נכשלה, נסו שוב'; // an order line's box (LineEdit)
const ART_UNREADABLE = 'לא הצלחנו לקרוא את הקובץ. נסו קובץ אחר.';
const ATTACH_FAILED = 'לא הצלחנו לצרף את הקובץ, נסו שוב';
const ART_ROUTE = '/api/stamp-bot/art/';
const MAX_RUNNING = 3;
const TURN_MS = 60_000; // one card's turn, from the moment it starts running (not while it waits its turn)
const SPLIT_MS = 30_000; // the split; after it the whole message goes on as one stamp
const EDIT_BOX = 'start'; // the box (by id prefix) that opens a cart line the cart sent back for editing

// The box is rendered twice on the page; the model processes need booting only once per page.
let warmed = false;

// Ids of cards and messages: unique across page loads too, since saved cards come back with theirs.
let seq = 0;
const newId = () => Date.now().toString(36) + (++seq).toString(36);

// Storage access can throw (blocked or private mode): then the box behaves as if nothing was saved.
function localStore() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The cart line the cart asked to edit, read once: the key is removed so a later visit does not reopen it. */
function takeEditLine() {
  try {
    const id = window.sessionStorage.getItem(EDIT_LINE_KEY) ?? '';
    window.sessionStorage.removeItem(EDIT_LINE_KEY);
    return id;
  } catch {
    return '';
  }
}

// The two long bot calls are routes, not server actions: Next runs a page's server actions one after the other.
async function post<T>(path: string, body: unknown, signal: AbortSignal): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

/**
 * A logo, signature or finished stamp file, cleaned in the browser by the editor's own pipeline (loaded only when a file
 * is chosen, so the page's first load does not carry it) and sent to be stored as outlines: a clean SVG as its outlines,
 * anything else as the cleaned picture. The key of the stored drawing, or the sentence saying why not.
 */
async function sendArt(file: File): Promise<{ key: string } | { err: string }> {
  let logo: typeof import('@/designer/logo');
  try {
    logo = await import('@/designer/logo');
  } catch {
    return { err: UNAVAILABLE };
  }
  let body: unknown;
  try {
    const got = await logo.loadLogoFile(file);
    body = got.vector ? { d: got.vector.d, ratio: got.vector.aspect } : { png: logo.processLogo(got.bitmap, logo.DEFAULT_PROCESS).dataUrl };
  } catch (e) {
    // the pipeline's own sentences: a format it does not read, a file too big
    return { err: e instanceof logo.LogoError ? e.message : ART_UNREADABLE };
  }
  try {
    const res = await fetch(ART_ROUTE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const got = (await res.json()) as { key?: unknown; msg?: unknown };
    if (typeof got.key === 'string') return { key: got.key };
    return { err: typeof got.msg === 'string' ? got.msg : ART_UNREADABLE };
  } catch {
    return { err: UNAVAILABLE };
  }
}

/** The customer's own message above its cards: muted, two lines at most, with a toggle when it is longer. */
function SentText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, text]);

  return (
    <div className="text-sm text-muted">
      <p ref={ref} className={`whitespace-pre-line break-words ${open ? '' : 'line-clamp-2'}`}>
        {text}
      </p>
      {(long || open) && (
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="mt-0.5 text-[13px] font-medium text-blue hover:underline">
          {open ? 'הצגה מקוצרת' : 'הצגת הכול'}
        </button>
      )}
    </div>
  );
}

/**
 * The box fixed to one order line instead of the cart (the admin's /admin/orders/[id]/edit/stamp/[index]/): one card
 * only, a message is never split, nothing is kept in or read from the browser's storage (no saved cards, no line handed
 * over by the cart), and the bar's button saves the card through `save` instead of building cart lines.
 */
export type LineEdit = {
  open: Omit<OpenLine, 'body' | 'qty'> | null; // a bot line: its form and ink, opened as the cart's "עריכה" opens one. null = an empty box
  on: string; // the product a new stamp is drawn on, '' = none
  body: string; // the line's product: the card's model when the stamp offers it
  qty: number; // the line's quantity: the card is priced for it and shows no stepper (the save keeps the line's own)
  label: string; // the bar's button
  busyLabel: string; // ...while saving
  save: (ask: LineAsk) => Promise<string | null>; // null = saved (the caller leaves the page); else why not, under the bar
};

/**
 * The home page's single action, styled like a chat input: a growing box and a round send arrow.
 * Every message becomes one or more new stamp cards under it; each card is corrected inside itself.
 * Rendered twice (first screen and closing section), so every id is built from `idPrefix`; each box keeps its own
 * cards in browser storage under its own key, so a refresh or a visit to the cart does not lose them.
 * `rules` are the live pricing rules the page read (publicRules): every price on the cards and the bar uses them.
 * `edit`: the box of one order line (LineEdit) - unset on the home page.
 */
export function StampBox({ idPrefix, focusOnLoad = false, rules, edit }: { idPrefix: string; focusOnLoad?: boolean; rules: PricingRules; edit?: LineEdit }) {
  // The order line's values the effects read, as primitives: the caller may hand a new `edit` object every render.
  const editing = !!edit;
  const fixedOn = edit?.on;
  const openForm = edit?.open?.form ?? '';
  const openInk = edit?.open?.ink ?? '';
  const lineBody = edit?.body ?? '';
  const startQty = edit?.qty ?? 1;
  const [text, setText] = useState('');
  const [cards, setCards] = useState<StampCardData[]>([]);
  const [sent, setSent] = useState<Sent[]>([]);
  const [splitting, setSplitting] = useState(''); // id of the message being split, '' when none
  const [splitErr, setSplitErr] = useState('');
  // A ref as well as state: two quick Enters can land before the re-render that disables the button.
  const splitRunning = useRef(false);
  const splitCall = useRef<AbortController | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const textId = `${idPrefix}-text`;
  const cardDomId = (id: string) => `${idPrefix}-card-${id}`;
  const placeholder = cards.length ? PLACEHOLDER_MORE : PLACEHOLDER;
  const router = useRouter();
  const [ordering, setOrdering] = useState(false);
  const [orderErr, setOrderErr] = useState('');
  const orderRunning = useRef(false);
  const scrollTo = useRef(''); // a card to bring into view once it is on screen (an order error, a cart line opened)
  const undo = useUndo<StampCardData>();
  const [loaded, setLoaded] = useState(false); // the saved cards are back: from now on every change is saved
  const lastSaved = useRef<SavedCard[]>([]);
  // The product the visitor came from (the page opened with ?on=<slug>, a catalog slug): sent with every turn, and the
  // server draws a NEW stamp on it when the bot can draw that product. A stamp that exists carries its own.
  // On an order line it is the line's product, handed in.
  const onSlug = useRef('');
  useEffect(() => {
    if (fixedOn !== undefined) {
      onSlug.current = fixedOn;
      return;
    }
    try {
      onSlug.current = (new URLSearchParams(window.location.search).get('on') ?? '').trim().slice(0, 200);
    } catch {
      onSlug.current = '';
    }
  }, [fixedOn]);

  // The order so far: only orderable cards that have a body and so a price. Exactly these go to the cart.
  const priced = cards.flatMap((c) => {
    const total = cardTotal(c, rules);
    return total == null || !c.stamp ? [] : [{ card: c, stamp: c.stamp, total }];
  });
  const count = priced.reduce((n, p) => n + p.card.qty, 0);
  const sum = Math.round(priced.reduce((s, p) => s + p.total, 0) * 100) / 100;
  // Stamps on screen that will not go with the order (not orderable yet, or no body at this size).
  const left = cards.filter((c) => c.stamp && cardTotal(c, rules) == null).length;
  // A card still changing could send an outdated drawing or price.
  const settling = cards.some((c) => c.busy || c.inking);
  // The box takes a new stamp. An order line's has one card only: the box is there while it has none (not even one
  // waiting for its undo), from the moment its line's stamp would have been opened.
  const boxOpen = !editing || (loaded && !cards.length && !undo.waiting.length && !splitting);

  // The turn queue: at most MAX_RUNNING bot calls at once for this box, the rest wait in order.
  const queue = useRef<Job[]>([]);
  const running = useRef(0);
  const calls = useRef(new Map<string, AbortController>()); // the running turns, by card id
  const alive = useRef(new Set<string>()); // ids of cards still on screen
  const inking = useRef(new Set<string>()); // ids of cards with a redraw in flight (ink, frame, or bringing it back)

  // The run behind the status line: it starts when the box goes from idle to busy and ends when nothing is busy.
  const [run, setRun] = useState<{ start: number; ids: string[] } | null>(null);
  const [slowRun, setSlowRun] = useState(0); // the start of the run that passed SLOW_MS
  const active = !!splitting || cards.some((c) => c.busy);
  const join = useCallback((id?: string) => {
    setRun((r) => {
      const cur = r ?? { start: Date.now(), ids: [] };
      return id && !cur.ids.includes(id) ? { ...cur, ids: [...cur.ids, id] } : cur;
    });
  }, []);
  useEffect(() => {
    if (!active) setRun(null);
  }, [active]);
  const runStart = run?.start;
  useEffect(() => {
    if (runStart == null) return;
    const t = setTimeout(() => setSlowRun(runStart), Math.max(0, runStart + SLOW_MS - Date.now()));
    return () => clearTimeout(t);
  }, [runStart]);
  const runCards = run ? cards.filter((c) => run.ids.includes(c.id)) : [];
  const status =
    run && active
      ? statusLine({ splitting: !!splitting, total: runCards.length, ready: runCards.filter((c) => !c.busy && !c.err).length, slow: slowRun === run.start })
      : '';

  const patch = useCallback((id: string, p: Partial<StampCardData>) => {
    setCards((cs) => cs.map((c) => (c.id === id ? { ...c, ...p } : c)));
  }, []);

  // Take a card off the page (removed or ordered): its queued turn is dropped and its running one stopped on the server.
  const drop = useCallback((id: string) => {
    alive.current.delete(id);
    inking.current.delete(id);
    queue.current = queue.current.filter((j) => j.id !== id);
    calls.current.get(id)?.abort();
    calls.current.delete(id);
    setCards((cs) => cs.filter((c) => c.id !== id));
  }, []);

  const pump = useCallback(() => {
    const { start, rest } = takeJobs(queue.current, running.current, MAX_RUNNING, (id) => alive.current.has(id));
    queue.current = rest;
    for (const job of start) {
      running.current++;
      const call = new AbortController();
      calls.current.set(job.id, call);
      // Still this card's current turn: a card removed and brought back runs a new one, and the old one is ignored.
      const mine = () => alive.current.has(job.id) && calls.current.get(job.id) === call;
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        call.abort();
      }, TURN_MS);
      patch(job.id, { running: true });
      post<CardResult>('/api/stamp-bot/turn/', { msgs: job.msgs, ...(onSlug.current ? { on: onSlug.current } : {}) }, call.signal)
        .then((res) => {
          if (!mine()) return;
          if (res.err) {
            patch(job.id, { busy: false, running: false, err: res.msg === TIMED_OUT ? TIMED_OUT : UNAVAILABLE, retry: true });
            return;
          }
          const { stamp, text: reply } = res;
          // the stamp did not change this turn: the bot answered, asked or could not read the message
          const same = !!stamp && !!res.same;
          setCards((cs) =>
            cs.map((c): StampCardData =>
              c.id !== job.id
                ? c
                : {
                    ...c,
                    busy: false,
                    running: false,
                    err: '',
                    retry: false,
                    msgs: [...job.msgs, { role: 'ai', text: reply, form: stamp?.form }],
                    // Show the bot's text when it returned no stamp, or the stamp it left as it was: then it is a
                    // question, a refusal or an answer the customer reads and may answer. A stamp that changed says it
                    // by its image; the full text stays in `msgs`. A turn that changes the stamp clears it.
                    reply: stamp && !same ? '' : reply,
                    same,
                    // No stamp: keep the previous stamp, body and quantity.
                    stamp: stamp ?? c.stamp,
                    body: stamp ? pickBody(stamp, c.body) : c.body,
                    // No stamp or the same stamp means the bot asked, answered or declined, and a stamp that cannot be
                    // ordered yet carries its remedy in the correction box: open the row (without focus) so the
                    // customer can answer.
                    panel: stamp?.orderable && !same ? null : 'fix',
                  },
            ),
          );
        })
        .catch(() => {
          // Aborted by the timer: the time ran out. Anything else (network, 429): unavailable.
          if (mine()) patch(job.id, { busy: false, running: false, err: late ? TIMED_OUT : UNAVAILABLE, retry: true });
        })
        .finally(() => {
          clearTimeout(timer);
          if (calls.current.get(job.id) === call) calls.current.delete(job.id);
          running.current--;
          pump();
        });
    }
  }, [patch]);

  const enqueue = useCallback(
    (id: string, msgs: Msg[]) => {
      queue.current.push({ id, msgs });
      join(id);
      pump();
    },
    [join, pump],
  );

  // Bring a stamp back from its form (after a refresh, from a cart line, after an undo): the server redraws it without
  // the model. A form the server cannot read drops the card silently; a failed call offers to try again.
  const bringBack = useCallback(
    (id: string, r: Restore) => {
      inking.current.add(id);
      patch(id, { inking: true });
      (r.unpin ? lineStamp(r.form, r.ink) : inkStamp(r.form, r.ink))
        .then(
          (st) => st,
          () => undefined,
        )
        .then((st) => {
          inking.current.delete(id);
          if (!alive.current.has(id)) return;
          if (st === null) {
            drop(id);
            return;
          }
          setCards((cs) =>
            cs.map((c): StampCardData =>
              c.id !== id
                ? c
                : !st
                  ? { ...c, inking: false, err: UNAVAILABLE, retry: true }
                  : {
                      ...c,
                      inking: false,
                      restore: undefined,
                      // a turn that finished meanwhile drew a newer stamp: keep it. one that cannot be ordered yet
                      // comes back with its correction box open, as the turn left it
                      ...(c.stamp ? {} : { stamp: st, body: pickBody(st, c.body), ...(st.orderable ? {} : { panel: 'fix' as const }) }),
                      // an error left when the last message is the bot's was about drawing, and the stamp is back now;
                      // a failed turn (the customer's message last) keeps its error and its retry
                      ...(c.msgs.at(-1)?.role === 'user' ? {} : { err: '', retry: false }),
                    },
            ),
          );
        });
    },
    [patch, drop],
  );

  // A page left mid-turn stops the bot's calls on the server too.
  useEffect(() => {
    const live = calls.current;
    return () => {
      for (const call of live.values()) call.abort();
      splitCall.current?.abort();
    };
  }, []);

  // After mount (so the server and the first client frame match): the saved cards come back in their order, and the
  // top box opens the cart line the cart sent back for editing. In a timeout, so React's development double run of
  // effects starts it once. The box of an order line reads no storage: it opens that line's stamp, or nothing.
  useEffect(() => {
    const t = window.setTimeout(() => {
      const saved = editing ? [] : readCards(localStore(), idPrefix, Date.now());
      lastSaved.current = saved;
      let { cards: back, sent: backSent } = restoreBox(saved);
      let scroll = '';
      if (openForm) {
        const group = `m${newId()}`;
        back = [openedCard({ form: openForm, ink: openInk, body: lineBody, qty: startQty }, newId(), group)];
        backSent = [{ id: group, text: '' }];
      }
      const lineId = !editing && idPrefix === EDIT_BOX ? takeEditLine() : '';
      if (lineId) {
        const open = back.find((c) => c.line === lineId);
        const item = open ? undefined : cartStore.get().find((i) => i.id === lineId);
        const group = `m${newId()}`;
        // A line that is not in the cart, or not the bot's, is ignored.
        const card = item ? lineCard(item, newId(), group) : null;
        if (card) {
          back = [...back, card];
          backSent = [...backSent, { id: group, text: '' }];
        }
        scroll = open?.id ?? card?.id ?? '';
      }
      for (const c of back) alive.current.add(c.id);
      if (scroll) scrollTo.current = `${idPrefix}-card-${scroll}`;
      setSent((ss) => [...backSent, ...ss]);
      setCards((cs) => [...back, ...cs]);
      setLoaded(true);
      for (const c of back) {
        if (c.busy) enqueue(c.id, c.msgs);
        if (c.restore) bringBack(c.id, c.restore);
      }
    }, 0);
    return () => window.clearTimeout(t);
  }, [idPrefix, enqueue, bringBack, editing, openForm, openInk, lineBody, startQty]);

  // Every change of the cards is saved (added, a result, an option, removed, ordered) - not on an order line.
  useEffect(() => {
    if (!loaded || editing) return;
    const recs = savedCards(cards, sent, Date.now(), lastSaved.current);
    lastSaved.current = recs;
    writeCards(localStore(), idPrefix, recs);
  }, [loaded, cards, sent, idPrefix, editing]);

  // Grow with the text (the CSS max height caps it at about five lines, then it scrolls).
  // While empty, size to the placeholder so it is never cut off on narrow screens; rows={2} keeps two lines.
  const grow = useCallback(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    if (el.value) {
      el.style.height = `${el.scrollHeight}px`;
      return;
    }
    el.value = el.placeholder;
    const h = el.scrollHeight;
    el.value = '';
    el.style.height = `${h}px`;
  }, []);

  useEffect(() => {
    grow();
    window.addEventListener('resize', grow);
    return () => window.removeEventListener('resize', grow);
  }, [grow]);
  useEffect(grow, [text, placeholder, grow]);

  // Desktop only (fine pointer + hover), so a phone keyboard never opens by itself; and only when the
  // page was opened at its top without a hash, so a visitor arriving at /#stamps is not pulled away.
  useEffect(() => {
    if (!focusOnLoad || window.location.hash || window.scrollY > 0) return;
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    area.current?.focus({ preventScroll: true });
  }, [focusOnLoad]);

  // Once a card to show is on screen (an order error landed on it, a cart line opened as it), bring it into view.
  useEffect(() => {
    const id = scrollTo.current;
    if (!id) return;
    scrollTo.current = '';
    document.getElementById(id)?.scrollIntoView({ behavior: motionReduced() ? 'auto' : 'smooth', block: 'center' });
  }, [cards]);

  // Everything typed in the main box is a new stamp; it never corrects a card.
  async function send() {
    const t = text.trim();
    if (!t || splitRunning.current || !boxOpen) return;
    splitRunning.current = true;
    const group = `m${newId()}`;
    setText('');
    setSplitErr('');
    setSent((ss) => [...ss, { id: group, text: t }]);
    setSplitting(group);
    join();
    const call = new AbortController();
    splitCall.current = call;
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      call.abort();
    }, SPLIT_MS);
    // null = the split failed; [] = no usable piece, the whole message is one stamp
    let pieces: string[] | null = null;
    try {
      // an order line's box makes one stamp: the message is not split
      const got = editing ? [] : await post<unknown>('/api/stamp-bot/split/', { text: t }, call.signal);
      pieces = (Array.isArray(got) ? got : [])
        .filter((p): p is string => typeof p === 'string')
        .map((p) => p.trim())
        .filter(Boolean);
    } catch {
      // Too slow: go on with the whole message as one stamp, as the server does when it is unsure.
      if (late) pieces = [];
    }
    clearTimeout(timer);
    splitCall.current = null;
    splitRunning.current = false;
    setSplitting('');
    if (!pieces) {
      setSplitErr(UNAVAILABLE);
      setSent((ss) => ss.filter((s) => s.id !== group));
      // Give the customer their text back instead of losing it.
      setText((cur) => cur || t);
      return;
    }
    const jobs = (pieces.length ? pieces : [t]).map((piece): Job => {
      const id = newId();
      alive.current.add(id);
      return { id, msgs: [{ role: 'user', text: piece }] };
    });
    setCards((cs) => [
      ...cs,
      ...jobs.map(
        (j): StampCardData => ({
          id: j.id,
          group,
          msgs: j.msgs,
          stamp: null,
          body: '',
          qty: startQty,
          reply: '',
          err: '',
          retry: false,
          orderErr: '',
          busy: true,
          running: false,
          inking: false,
          panel: null,
        }),
      ),
    ]);
    jobs.forEach((j) => enqueue(j.id, j.msgs));
  }

  function fix(card: StampCardData, t: string) {
    // A correction waits for an ink redraw, so it carries the form in the ink on screen.
    if (inking.current.has(card.id)) return;
    // The customer message carries the form as it is on screen now, so the model continues from it.
    // On an error the customer message stays in the list, as in the reference client.
    // A card of another stamp that has none of its own yet (the bot asked instead of making it) still makes a new stamp
    // from the stamp it came from: the answer goes with that stamp's form and the copy flag.
    const from = !card.stamp && card.msgs[0]?.copy ? card.msgs[0] : null;
    const next: Msg[] = [...card.msgs, { role: 'user', text: t, form: card.stamp?.form ?? from?.form, ...(from ? { copy: true } : {}) }];
    patch(card.id, { msgs: next, busy: true, err: '', retry: false, orderErr: '' });
    enqueue(card.id, next);
  }

  // "עוד חותמת עם הפרטים האלה" sent: a NEW card right after this one (its own message above it), made by the bot from
  // this stamp's form with what the customer said is different - this card stays as it is. Nothing is made before the
  // text is sent, so the same stamp never stands twice untouched.
  function copy(card: StampCardData, t: string) {
    const src = card.stamp;
    if (!src || inking.current.has(card.id)) return;
    const id = newId();
    const group = `m${newId()}`;
    const msgs: Msg[] = [{ role: 'user', text: t, form: src.form, copy: true }];
    const made: StampCardData = {
      id,
      group,
      msgs,
      stamp: null,
      body: card.body,
      qty: startQty,
      reply: '',
      err: '',
      retry: false,
      orderErr: '',
      busy: true,
      running: false,
      inking: false,
      panel: null,
    };
    alive.current.add(id);
    // The cards sit under their messages, in the order of the messages: the new message goes right after the source's.
    setSent((ss) => {
      const at = ss.findIndex((s) => s.id === card.group);
      return at < 0 ? [...ss, { id: group, text: t }] : [...ss.slice(0, at + 1), { id: group, text: t }, ...ss.slice(at + 1)];
    });
    setCards((cs) => {
      const at = cs.findIndex((c) => c.id === card.id);
      return at < 0 ? [...cs, made] : [...cs.slice(0, at + 1), made, ...cs.slice(at + 1)];
    });
    enqueue(id, msgs);
  }

  // The same turn again after an error: the card's last message (its first text, or the failed correction) with
  // the same history. The previous stamp, if any, stays on screen meanwhile. A stamp that could not be brought back
  // is redrawn again instead.
  function retry(card: StampCardData) {
    if (card.busy || inking.current.has(card.id)) return;
    if (!card.stamp && card.restore) {
      patch(card.id, { err: '', retry: false });
      bringBack(card.id, card.restore);
      return;
    }
    if (card.msgs.at(-1)?.role !== 'user') return;
    patch(card.id, { busy: true, err: '', retry: false, orderErr: '' });
    enqueue(card.id, card.msgs);
  }

  // Redraw the same stamp without the model: another ink or frame, or a remedy of a stamp that cannot be ordered yet.
  // A remedy that makes it orderable turns it into a normal card (the correction box closes); one still blocked keeps
  // the box open for its next remedy.
  // `want`: the body to choose once the new stamp is back (a model of another size), instead of keeping the current one.
  async function redraw(card: StampCardData, draw: (form: string) => Promise<Stamp | null>, failed: string, want?: string) {
    const cur = card.stamp;
    if (!cur || card.busy || inking.current.has(card.id)) return;
    inking.current.add(card.id);
    patch(card.id, { inking: true, err: '', retry: false, orderErr: '' });
    const next: Stamp | null = await draw(cur.form).catch(() => null);
    inking.current.delete(card.id);
    if (!alive.current.has(card.id)) return;
    setCards((cs) =>
      cs.map((c): StampCardData =>
        c.id !== card.id
          ? c
          : next
            ? { ...c, inking: false, stamp: next, body: pickBody(next, want ?? c.body), panel: !next.orderable ? 'fix' : cur.orderable ? c.panel : null }
            : { ...c, inking: false, err: failed },
      ),
    );
  }

  // "המספר נכון" / "המספרים נכונים": the numbers the card asks about are confirmed as they are, no bot call.
  function confirmNumbers(card: StampCardData) {
    void redraw(card, confirmStamp, REMEDY_FAILED);
  }

  // "מידה גדולה יותר": the same stamp in the next size up that has a product, no bot call.
  function enlarge(card: StampCardData) {
    void redraw(card, enlargeStamp, REMEDY_FAILED);
  }

  // A model of another size than the one drawn: the same stamp redrawn in that size, no bot call, then that model chosen.
  // Picking a model of the size the card draws by itself lets the size loose again.
  function resize(card: StampCardData, slug: string) {
    const cur = card.stamp;
    const b = cur?.bodies.find((x) => x.slug === slug);
    if (cur && b && !drawnHere(cur, b)) void redraw(card, (form) => sizeStamp(form, b.size, b.kind), REMEDY_FAILED, slug);
  }

  // A chip of another type of the row "חותמת": the same text redrawn in that kind or product family, no bot call.
  // b = the model clicked, when the chip was a model of another kind: drawn in its size, then that model chosen.
  function retype(card: StampCardData, key: string, b?: Body) {
    void redraw(card, (form) => typeStamp(form, key, b?.size), REMEDY_FAILED, b?.slug);
  }

  // A style of the row "סגנון": the same text redrawn in that style of its kind, no bot call.
  function restyle(card: StampCardData, id: string) {
    void redraw(card, (form) => styleStamp(form, id), REMEDY_FAILED);
  }

  // "צירוף לוגו או חתימה": the file stored as a drawing, then put on the stamp with no bot call. On a card: that card's
  // stamp gets it. From the box (card null): a new card of the drawing alone (a signature, a finished stamp file); text
  // waiting in the box becomes that card's first message, so the logo and the words make one stamp.
  async function attach(card: StampCardData | null, f: File) {
    if (card && (card.busy || inking.current.has(card.id) || !card.stamp)) return;
    if (!card && !boxOpen) return;
    const id = card?.id ?? newId();
    const group = `m${newId()}`;
    const words = card ? '' : text.trim();
    if (card) patch(id, { inking: true, err: '', retry: false, orderErr: '' });
    else {
      if (words) setText('');
      alive.current.add(id);
      setSent((ss) => [...ss, { id: group, text: '' }]);
      setCards((cs) => [
        ...cs,
        { id, group, msgs: [], stamp: null, body: '', qty: startQty, reply: '', err: '', retry: false, orderErr: '', busy: false, running: false, inking: true, panel: null },
      ]);
    }
    inking.current.add(id);
    const got = await sendArt(f);
    const st = 'key' in got ? await artStamp(card?.stamp?.form ?? '', got.key, card ? undefined : onSlug.current).catch(() => undefined) : undefined;
    inking.current.delete(id);
    if (!alive.current.has(id)) return;
    if (!st) {
      patch(id, { inking: false, err: 'err' in got ? got.err : ATTACH_FAILED });
      // the words go back to the box instead of being lost
      if (words) setText((cur) => cur || words);
      return;
    }
    setCards((cs) =>
      cs.map((c): StampCardData => (c.id !== id ? c : { ...c, inking: false, stamp: st, body: pickBody(st, c.body), panel: st.orderable ? c.panel : 'fix' })),
    );
    if (words) {
      // the box's words: shown above the card, and sent as its first message with the stamp of the drawing alone
      setSent((ss) => ss.map((s) => (s.id === group ? { ...s, text: words } : s)));
      const next: Msg[] = [{ role: 'user', text: words, form: st.form }];
      patch(id, { msgs: next, busy: true });
      enqueue(id, next);
    }
  }

  // a chip of the logo's row: the attached drawing moved or sized, no bot call
  function remark(card: StampCardData, pos: string, size: string) {
    void redraw(card, (form) => markStamp(form, pos, size), REMEDY_FAILED);
  }

  // "הסרת הלוגו": the attached drawing taken off the stamp, no bot call
  function unattach(card: StampCardData) {
    void redraw(card, (form) => artStamp(form, ''), REMEDY_FAILED);
  }

  function changeInk(card: StampCardData, ink: string) {
    if (ink !== card.stamp?.ink) void redraw(card, (form) => inkStamp(form, ink), INK_FAILED);
  }

  function changeFrame(card: StampCardData, on: boolean) {
    if (card.stamp?.frame != null && on !== card.stamp.frame) void redraw(card, (form) => frameStamp(form, on), FRAME_FAILED);
  }

  // "הסרה": off the page at once (not counted, not ordered, out of storage), with a strip in its place to undo it.
  // A card that edits a cart line is only closed: the cart line stays.
  function remove(card: StampCardData) {
    const at = cards.findIndex((c) => c.id === card.id);
    if (at < 0) return;
    drop(card.id);
    undo.hold(card.id, card, at);
  }

  // "ביטול": the card back in its place with its state; a turn it was waiting for or running goes back into the queue.
  function unremove(key: string) {
    const got = undo.take(key);
    if (!got) return;
    const card: StampCardData = { ...got.item, running: false, inking: false };
    alive.current.add(card.id);
    setCards((cs) => [...cs.slice(0, got.at), card, ...cs.slice(got.at)]);
    if (card.busy) enqueue(card.id, card.msgs);
    if (!card.stamp && card.restore) bringBack(card.id, card.restore);
  }

  // The server builds the cart lines (it redraws each stamp and reads the catalog); the browser only adds them.
  // A card opened from a cart line replaces that line in place.
  async function order() {
    if (orderRunning.current || settling || !priced.length) return;
    orderRunning.current = true;
    setOrdering(true);
    setOrderErr('');
    setCards((cs) => cs.map((c) => (c.orderErr ? { ...c, orderErr: '' } : c)));
    const sentCards = priced.map((p) => p.card);
    const sentIds = sentCards.map((c) => c.id);
    const asks = priced.map(({ card, stamp }): OrderAsk => ({ id: card.id, form: stamp.form, slug: card.body, ink: stamp.ink, quantity: card.qty }));
    try {
      const res = await orderLines(asks);
      if (res.err) {
        setOrderErr(res.msg);
        // Each stamp that did not go through says why on its own card; the first of them is brought into view.
        const bad = new Map((res.cards ?? []).map((m) => [m.id, m]));
        const first = sentIds.find((id) => bad.has(id));
        if (first) {
          scrollTo.current = cardDomId(first);
          setCards((cs) =>
            cs.map((c): StampCardData => {
              const m = bad.get(c.id);
              return m ? { ...c, orderErr: m.msg } : c;
            }),
          );
        }
      } else {
        // The lines come back in the order of the asks, one per card.
        let updated = 0;
        res.lines.forEach((line, i) => {
          const lineId = sentCards[i]?.line;
          if (lineId && replaceCartLine(lineId, line)) updated++;
          else addToCart(line);
        });
        sentIds.forEach(drop);
        // Out of storage now, not only on the next render: the page is about to be left.
        lastSaved.current = lastSaved.current.filter((s) => !sentIds.includes(s.id));
        writeCards(localStore(), idPrefix, lastSaved.current);
        router.push(cartUrl(res.lines.length - updated, updated));
      }
    } catch {
      setOrderErr(ORDER_FAILED);
    }
    orderRunning.current = false;
    setOrdering(false);
  }

  // An order line's box: its one card saved into the order by the caller (the server builds and freezes the line).
  // Saved: the caller leaves the page, and the button stays disabled meanwhile. Refused: the reason under the bar.
  async function saveLine() {
    const p = priced[0];
    if (!edit || !p || orderRunning.current || settling) return;
    orderRunning.current = true;
    setOrdering(true);
    setOrderErr('');
    const why = await edit
      .save({ form: p.stamp.form, slug: p.card.body, ink: p.stamp.ink, quantity: p.card.qty })
      .catch(() => SAVE_FAILED);
    if (!why) return;
    setOrderErr(why);
    orderRunning.current = false;
    setOrdering(false);
  }

  // The messages that still have cards (on screen or waiting for their undo), or are being split now, each with its
  // cards under it; a removed card's strip sits where the card was.
  const shown = withHeld(cards, undo.waiting);
  const groups = sent
    .map((s) => ({ ...s, items: shown.filter((e) => e.item.group === s.id) }))
    .filter((g) => g.items.length || g.id === splitting);

  return (
    <div>
      {/* The box and its status keep the width of a message; the cards under them take the whole width they are given. */}
      <form
        data-stamp-box
        hidden={!boxOpen}
        className="mx-auto max-w-2xl"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <label htmlFor={textId} className="sr-only">
          מה לכתוב בחותמת?
        </label>
        <div className="flex items-end gap-2 rounded-2xl border border-line bg-white p-2 ps-4 shadow-soft transition focus-within:border-blue focus-within:ring-4 focus-within:ring-blue/10">
          <textarea
            ref={area}
            id={textId}
            rows={2}
            value={text}
            onChange={(e) => {
              if (!warmed) {
                warmed = true;
                warmStamps().catch(() => {});
              }
              setText(e.target.value);
            }}
            onKeyDown={(e) => {
              if (enterSends(e)) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder={placeholder}
            className="max-h-40 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-1.5 text-[17px] leading-7 outline-none placeholder:text-muted/70 focus-visible:outline-none"
          />
          {/* On a touch screen an invisible 48px ring around the 40px circle takes the tap; the circle stays as drawn. */}
          <button
            type="submit"
            disabled={!!splitting}
            aria-label="הכינו לי חותמת"
            className="relative grid h-10 w-10 shrink-0 place-items-center rounded-full bg-blue text-white transition after:absolute after:rounded-full hover:bg-blue-600 active:scale-[0.96] disabled:opacity-60 pointer-coarse:after:-inset-1"
          >
            <Icon name="arrowLeft" size={20} strokeWidth={2.25} />
          </button>
        </div>
        {/* A logo, a signature or a finished stamp file: a stamp of its own, or with the words waiting in the box. */}
        <input
          ref={file}
          type="file"
          accept={ART_ACCEPT}
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void attach(null, f);
          }}
        />
        <button type="button" onClick={() => file.current?.click()} className="text-link mt-2 min-h-10 sm:min-h-0">
          <Icon name="image" size={16} />
          {ATTACH_LABEL}
        </button>
      </form>
      <div aria-live="polite" className="mx-auto max-w-2xl">
        {status && <p className="mt-4 text-center text-sm text-muted">{status}</p>}
        {!splitting && splitErr && <p className="mt-4 text-center text-sm font-medium text-ink">{splitErr}</p>}
      </div>
      {groups.length > 0 && (
        <div className="mt-4 grid gap-6">
          {groups.map((g) => (
            <div key={g.id}>
              {/* A cart stamp opened for editing has no message above it. */}
              {g.text && <SentText text={g.text} />}
              {g.items.length > 0 && (
                <ul className={`grid gap-4 ${g.text ? 'mt-2' : ''}`}>
                  {g.items.map(({ item: c, gone }) =>
                    gone ? (
                      <li
                        key={`gone-${gone}`}
                        role="status"
                        className="flex items-center justify-between gap-3 rounded-xl border border-line px-4 py-1.5 text-sm text-muted"
                      >
                        <span>החותמת הוסרה</span>
                        <button type="button" onClick={() => unremove(gone)} className="min-h-10 font-medium text-blue hover:underline sm:min-h-0">
                          ביטול
                        </button>
                      </li>
                    ) : (
                      <StampCard
                        key={c.id}
                        card={c}
                        domId={cardDomId(c.id)}
                        inputId={`${idPrefix}-fix-${c.id}`}
                        rules={rules}
                        onChange={(p) => patch(c.id, 'body' in p || 'qty' in p ? { ...p, orderErr: '' } : p)}
                        fixedQty={editing}
                        onFix={(t) => fix(c, t)}
                        onRetry={() => retry(c)}
                        onInk={(ink) => changeInk(c, ink)}
                        onFrame={(on) => changeFrame(c, on)}
                        onConfirm={() => confirmNumbers(c)}
                        onBigger={() => enlarge(c)}
                        onResize={(slug) => resize(c, slug)}
                        onType={(key, b) => retype(c, key, b)}
                        onStyle={(id) => restyle(c, id)}
                        onAttach={(f) => void attach(c, f)}
                        onMark={(pos, size) => remark(c, pos, size)}
                        onUnattach={() => unattach(c)}
                        onRemove={() => remove(c)}
                        onCopy={editing ? undefined : (t) => copy(c, t)}
                      />
                    ),
                  )}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
      {priced.length > 0 && (
        <div className="mt-4">
          {/* One bar: the count and sum on the right, the order button on the left. */}
          <div className="card flex items-center justify-between gap-3 py-3 ps-5 pe-3 shadow-[0_8px_24px_-12px_rgba(11,20,38,.18)]">
            <p className="text-[15px] text-ink">
              <span className="font-bold">{count === 1 ? 'חותמת אחת' : `${count} חותמות`}</span> ·{' '}
              <span className="tabular-nums">{formatPrice(sum)}</span>
            </p>
            <button type="button" disabled={ordering || settling} onClick={() => void (edit ? saveLine() : order())} className="btn-primary shrink-0">
              {edit ? (ordering ? edit.busyLabel : edit.label) : ordering ? 'מעבירים לסל…' : 'המשך להזמנה'}
            </button>
          </div>
          {left > 0 && <p className="mt-2 text-center text-sm text-muted">{left === 1 ? 'חותמת אחת לא נכנסת להזמנה' : `${left} חותמות לא נכנסות להזמנה`}</p>}
          {orderErr && <p className="mt-2 text-center text-sm font-medium text-bad">{orderErr}</p>}
        </div>
      )}
    </div>
  );
}
