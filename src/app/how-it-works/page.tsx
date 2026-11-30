import Link from 'next/link';
import type { Metadata } from 'next';
import { LaserArt } from '@/components/home/WhyUs';
import { PageHero } from '@/components/site/PageHero';
import { SITE } from '@/lib/config';

export const metadata: Metadata = {
  title: 'איך זה עובד – מהקלדה לחותמת ביד תוך 2 דקות',
  description: 'כותבים מה יופיע על החותמת, רואים אותה לפני שמשלמים ומזמינים. הגומי נחרט בלייזר והחותמת מוכנה תוך 2 דקות. איסוף ברמת גן או משלוח עד הבית.',
  alternates: { canonical: '/how-it-works/' },
};

// The order process as the home-page bot runs it, from typing the text to the stamp in hand.
const STEPS: [string, string][] = [
  ['כותבים מה יופיע על החותמת', 'בשורת ההקלדה בדף הבית כותבים את הפרטים במילים שלכם: שם, עיסוק, טלפון, כתובת. אפשר לכתוב כמה חותמות בהודעה אחת.'],
  ['רואים את החותמת', 'כל חותמת מופיעה בכרטיס משלה, לפני שמשלמים. משהו לא מדויק? כותבים את התיקון בתוך הכרטיס.'],
  ['בוחרים דגם, צבע דיו וכמות', 'בכרטיס כתובים הדגם, המידה והמחיר. אפשר להחליף דגם וצבע דיו, והמחיר מתעדכן.'],
  ['מזמינים, והחותמת נחרטת בלייזר', 'אחרי ההזמנה מכונת הלייזר חורטת את הגומי ישירות מהקובץ, בלי גלופה. החותמת מוכנה תוך 2 דקות.'],
  ['מקבלים', `איסוף עצמי מ${SITE.address}, משלוח בגוש דן תוך שעות ספורות או שליח לכל הארץ תוך 1–2 ימים. גם חותמת אחת בלבד – בשמחה.`],
];

export default function HowItWorksPage() {
  return (
    <>
      <PageHero title="מהקלדה לחותמת ביד" lead="לא צריך תוכנת עיצוב ולא צריך להזמין מראש. כותבים, רואים, מזמינים, והחותמת מוכנה תוך 2 דקות." crumbs={[{ label: 'איך זה עובד' }]} />

      <section className="band bg-surface">
        <div className="container-x">
          <ol className="card-soft mx-auto max-w-3xl divide-y divide-line">
            {STEPS.map(([title, text], i) => (
              <li key={title} className="px-5 py-5">
                <h2 className="text-[19px] leading-6 font-bold">
                  {i + 1}. {title}
                </h2>
                <p className="mt-2 text-base leading-7 text-muted">{text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="band bg-white">
        <div className="container-x grid items-center gap-10 lg:grid-cols-2">
          <div>
            <h2 className="section-title">בלי גלופה. בלי המתנה.</h2>
            <p className="mt-4 text-base leading-7 text-muted sm:text-lg sm:leading-8">
              פעם הכנת חותמת התחילה בגלופה מפולימר נוזלי – שעה ויותר, איחוד הזמנות והגעה חוזרת. היום מכונת הלייזר חורטת את הגומי ישירות מהקובץ תוך 20 שניות, והחותמת עמידה יותר: כמעט בלי שחיקה.
            </p>
          </div>
          <LaserArt />
        </div>
      </section>

      {/* The closing band, as on the home page: the 1px overlap covers the footer's top border. */}
      <section className="relative z-[1] -mb-px bg-blue-50 py-20 sm:py-28">
        <div className="container-x text-center">
          <h2 className="section-title">איזו חותמת להכין לכם?</h2>
          <div className="mt-8">
            <Link href="/" className="btn-primary btn-lg">
              להכנת חותמת
            </Link>
          </div>
          <p className="mt-5 text-sm text-muted">
            מעדיפים שנכין בשבילכם?{' '}
            <a href={SITE.whatsapp} target="_blank" rel="noopener" className="text-link">
              שליחה בוואטסאפ
            </a>
          </p>
        </div>
      </section>
    </>
  );
}
