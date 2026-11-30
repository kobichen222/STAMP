import { ReviewAvatar } from '@/components/ReviewAvatar';
import { GoogleG, Stars } from '@/components/reviews/parts';
import type { GoogleReview } from '@/lib/google-reviews';

/** One review: who, how many stars, when, and what they wrote in their own words (line breaks kept). */
export function ReviewCard({ r, className = '' }: { r: GoogleReview; className?: string }) {
  return (
    <article className={`card flex h-full flex-col p-5 shadow-soft ${className}`}>
      <header className="flex items-center gap-3">
        <ReviewAvatar name={r.name} src={r.avatar} size={40} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold">
            <bdi>{r.name}</bdi>
          </p>
          <p className="flex items-center gap-2 text-xs text-muted">
            <Stars value={r.rating} className="h-3.5 w-3.5" />
            ביקורת בגוגל · {r.year}
          </p>
        </div>
        <GoogleG className="h-5 w-5 shrink-0" />
      </header>
      {/* No label when there is no text: a 1-3 star review may have text on Google, a rating-only one has none. */}
      {r.text ? <p className="mt-4 flex-1 text-base leading-relaxed break-words whitespace-pre-line text-ink-2">{r.text}</p> : <div className="flex-1" />}
      <a href={r.profile} target="_blank" rel="noopener nofollow" className="text-link mt-3 self-start">
        לביקורות של הכותב/ת בגוגל ←
      </a>
    </article>
  );
}
