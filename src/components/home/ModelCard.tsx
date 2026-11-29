import Link from 'next/link';
import { productFacts } from '@/lib/catalog';
import { getProduct } from '@/lib/content';
import { formatPrice } from '@/lib/format';
import type { CatalogRow } from '@/stamp-bot/bodies';
import { sampleVersion } from '@/stamp-bot/sample-svg';
import { imprintSize } from './imprint-size';

/** One stamp model on the home page: its sample imprint, the body photo, name, size, lines and price. */
export function ModelCard({ m, maxW, maxH }: { m: CatalogRow; maxW: number; maxH: number }) {
  const { width, height } = imprintSize(m.w, m.h, maxW, maxH);
  const p = getProduct(m.slug);
  const lines = p ? productFacts(p).maxLines : null; // the same number the product page shows
  return (
    <Link href={`/stamp/${m.slug}/`} className="block w-full rounded-2xl bg-white p-5 transition duration-200 [--imprint-k:1] shadow-soft hover:-translate-y-px hover:shadow-lift sm:w-[378px] sm:[--imprint-k:1.18]">
      <div className="mb-[10px] flex h-[119px] items-center justify-center gap-[26px] sm:mb-3 sm:h-[140px] sm:gap-[31px]">
        {/* Trailing slash: the site's URLs end with "/", so this skips a redirect. ?v= is the drawing's fingerprint:
            the address changes when the drawing does, so a browser never shows an imprint it kept from before. */}
        <img src={`/api/stamp-sample/${m.id}/?v=${sampleVersion(m.id)}`} alt={`דוגמת החתמה של ${m.short}`} loading="lazy" width={width} height={height} style={{ width: `calc(${width}px * var(--imprint-k))`, height: `calc(${height}px * var(--imprint-k))` }} className="shrink-0" />
        <div className="flex size-[96px] shrink-0 items-center justify-center sm:size-[113px]">
          <img src={`/stamp-bodies/${m.id}.jpg`} alt={m.title} loading="lazy" className="max-h-full max-w-full object-contain" />
        </div>
      </div>
      {/* The card is the site's card (rounded-2xl, white) without its border line: white on the section's surface grey
          is what sets it apart. It is flat at rest and only gets the soft shadow on hover: a constant shadow, and a
          hover that lifted the card under the big shadow, were both tried and read as too much.
          From sm up the card has the review card's padding (ReviewRotator's Card: p-5) and is 378px wide:
          three cards and two 20px gaps are 1174, inside the 1240 container's inner width of 1176. The imprint and the
          body photo are 18% bigger than the phone sizes (378 / 320); the imprint's box is scaled by --imprint-k. The
          text is the same size at every width: bigger text (23px and 19px) was tried and read as too big. Line heights
          are fixed in px, so the card is the same height for every model. */}
      <h3 className="truncate text-[19px] font-bold leading-6">{m.short}</h3>
      <div className="flex items-baseline justify-between gap-[10px]">
        <span className="text-base leading-6 text-muted">
          {m.kind === 'round' ? `קוטר ${m.w} מ"מ` : <><span dir="ltr">{`${m.w}×${m.h}`}</span> מ&quot;מ</>}
          {lines ? ` · עד ${lines} שורות` : ''}
        </span>
        <span className="text-[19px] font-bold leading-[25.5px] tabular-nums">{formatPrice(m.price)}</span>
      </div>
    </Link>
  );
}
