import Link from 'next/link';
import type { Metadata } from 'next';
import { Blocks } from '@/components/Blocks';
import { PageHero } from '@/components/site/PageHero';
import { Icon } from '@/components/ui/Icon';
import { editorialBlocks } from '@/lib/catalog';
import { getPage } from '@/lib/content';

export const metadata: Metadata = {
  title: 'אודות – כך אנחנו הופכים עיצוב דיגיטלי לחותמת אמיתית',
  description: 'Stamp2Go ברמת גן: מכונת לייזר לייצור חותמות גומי תוך 2 דקות, גופי חותמות מאוסטריה ולמעלה מ־20 שנות ניסיון.',
  alternates: { canonical: '/about/' },
};

const PROCESS = [
  ['קובץ וקטורי', 'העיצוב שלכם נשמר כקובץ וקטורי במידות אמיתיות – טקסט מומר לקווים, שחור 100%.'],
  ['בדיקה מוקדמת', 'בדיקה אוטומטית של גבולות, גופנים ועובי קווים לפני שהקובץ מגיע אלינו.'],
  ['חריטת לייזר', 'מכונת לייזר חורטת את הגומי ישירות מהקובץ – בלי גלופות ובלי המתנה.'],
  ['הרכבה ובדיקה', 'הגומי מורכב על גוף החותמת, נבדק בהחתמה – ומוכן לאיסוף או למשלוח.'],
];

export default function AboutPage() {
  const about = getPage('מי-אנחנו');
  const history = getPage('היסטוריה');
  return (
    <>
      <PageHero title="כך אנחנו הופכים עיצוב דיגיטלי לחותמת אמיתית" lead="חותמות זה הדבר היחיד שאנחנו מייצרים – ואת זה אנחנו עושים הכי טוב, כבר למעלה מ־20 שנה." crumbs={[{ label: 'אודות' }]} />
      <section className="band bg-white">
        <div className="container-x">
          <h2 className="section-title">תהליך העבודה</h2>
          <ol className="mt-8 grid gap-4 md:grid-cols-4">
            {PROCESS.map(([t, d], i) => (
              <li key={t} className="card p-5 shadow-soft">
                <h3 className="text-[19px] leading-6 font-bold">
                  {i + 1}. {t}
                </h3>
                <p className="mt-2 text-base leading-7 text-muted">{d}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>
      <section className="band bg-surface">
        <div className="container-x grid gap-6 md:grid-cols-3">
          {[
            ['2 דקות', 'מאישור ההגהה ועד חותמת מוכנה'],
            ['20+', 'שנות ניסיון בייצור חותמות'],
            ['100%', 'קבצי ייצור וקטוריים במידה אמיתית'],
          ].map(([n, t]) => (
            <div key={t} className="text-center">
              <p className="text-3xl font-extrabold text-ink sm:text-4xl">{n}</p>
              <p className="mt-2 text-muted">{t}</p>
            </div>
          ))}
        </div>
      </section>
      <section className="band bg-white">
        <div className="container-x max-w-3xl">
          {about && <Blocks blocks={editorialBlocks(about.blocks)} />}
          {history && (
            <p className="mt-8">
              <Link href="/היסטוריה/" className="text-link">
                להיסטוריה של החותמת <Icon name="arrowLeft" size={15} />
              </Link>
            </p>
          )}
        </div>
      </section>
    </>
  );
}
