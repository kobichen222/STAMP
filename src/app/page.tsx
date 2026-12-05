import { SITE } from '@/lib/config';
import Link from 'next/link';
import type { Metadata } from 'next';
import { CategoryCard } from '@/components/catalog/CategoryCard';
import { AboutSection } from '@/components/home/AboutSection';
import { HowItWorks } from '@/components/home/HowItWorks';
import { QuickDesign } from '@/components/home/QuickDesign';
import { StampHero } from '@/components/home/StampHero';
import { TemplateStrip } from '@/components/home/TemplateStrip';
import { WhyUs } from '@/components/home/WhyUs';
import { FaqList } from '@/components/site/FaqList';
import { Icon } from '@/components/ui/Icon';
import { CATEGORIES, categoryCard } from '@/lib/catalog';
import { FAQ, faqJsonLd, WHY_FAQ } from '@/lib/faq';
import { site } from '@/lib/content';
import { designerProducts } from '@/lib/designer-products';
import { formatSize } from '@/designer/models';
import { DEFAULT_RULES } from '@/lib/pricing';
import { GoogleReviewsSection } from '@/components/home/GoogleReviewsSection';
import { featuredReviews, GOOGLE_REVIEWS, GOOGLE_REVIEWS_URL, ratingSpread } from '@/lib/google-reviews';
import { ensureSettings } from '@/server/settings';

// Same title and description as the WordPress home page (Yoast), so rankings carry over.
const homeSeo = site.pages.find((p) => p.path === '/')?.seo;
export const metadata: Metadata = {
  ...(homeSeo?.title ? { title: { absolute: homeSeo.title } } : {}),
  ...(homeSeo?.description ? { description: homeSeo.description } : {}),
  alternates: { canonical: '/' },
};

const HOME_CATEGORIES = ['business', 'personal', 'doctors', 'lawyers', 'company', 'round', 'date', 'numbering', 'logo', 'signature', 'large', 'pocket'];

export default async function HomePage() {
  await ensureSettings();
  // The quick order form in the hero: what can be ordered and how it can be received.
  const POPULAR = ['חותמת-פרינט-30', 'חותמת-פרינט-40', 'חותמת-פרינט-20', 'חותמת-פרינט-50', 'print-r-540'];
  const rank = (slug: string) => (POPULAR.includes(slug) ? POPULAR.indexOf(slug) : POPULAR.length);
  const leadProducts = designerProducts()
    .map((p) => ({ slug: p.slug, title: p.title, size: formatSize(p.model), price: p.price, image: p.image, popular: POPULAR.includes(p.slug) }))
    .sort((a, b) => rank(a.slug) - rank(b.slug));
  const leadShipping = DEFAULT_RULES.shipping.map(({ id, label, price, eta, address }) => ({ id, label, price, eta, address }));
  const cats = HOME_CATEGORIES.map((s) => CATEGORIES.find((c) => c.slug === s)!).map(categoryCard);
  const faq = FAQ.filter((f) => f.id !== 'why')
    .flatMap((f) => f.items.slice(0, 1))
    .slice(0, 6);
  return (
    <>
      <StampHero whatsapp={SITE.whatsapp} address={SITE.address} products={leadProducts} shipping={leadShipping} />
      <section className="py-12 sm:py-16">
        <div className="container-x">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="eyebrow">קטגוריות</p>
              <h2 className="mt-2 text-3xl font-extrabold sm:text-4xl">איזו חותמת אתם צריכים?</h2>
            </div>
            <Link href="/stamps/" className="text-sm font-medium text-blue hover:underline">
              לכל החותמות ←
            </Link>
          </div>
          <div className="mt-10 grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
            {cats.map((c) => (
              <CategoryCard key={c.slug} c={c} />
            ))}
          </div>
        </div>
      </section>
      <TemplateStrip />
      <GoogleReviewsSection rating={GOOGLE_REVIEWS.rating} count={GOOGLE_REVIEWS.count} reviews={featuredReviews()} spread={ratingSpread()} url={GOOGLE_REVIEWS_URL} />
      <HowItWorks />
      <QuickDesign />
      <WhyUs />
      <AboutSection />

      <section className="container-x py-12 sm:py-16">
        <div className="grid gap-12 lg:grid-cols-2">
          <div>
            <p className="eyebrow">הבדיקה שלנו, לפני הייצור שלכם</p>
            <h2 className="mt-2 text-3xl font-extrabold sm:text-4xl">אתם מעצבים. המערכת מכינה לייצור. אנחנו מייצרים ושולחים.</h2>
            <p className="mt-5 text-lg leading-8 text-muted">
              כל עיצוב עובר בדיקה אוטומטית: גבולות, גודל גופן מינימלי, עובי קווים ואיכות לוגו. הקובץ שנשלח לייצור הוא וקטורי ומדויק במילימטר – לא צילום מסך.
            </p>
          </div>
          <ul className="grid gap-3 sm:grid-cols-2">
            {[
              ['clock', 'מוכנה תוך 2 דקות', 'מכונת לייזר שמייצרת את הגומי ישירות מהקובץ.'],
              ['check', 'בדיקת ייצור אוטומטית', 'המערכת מתקנת בעיות נפוצות בלחיצה.'],
              ['shield', 'תוצרת אוסטריה', 'גופי חותמות איכותיים, בלי חיקויים.'],
              ['truck', 'משלוחים לכל הארץ', 'שליח עד הבית או איסוף מנקודת מסירה.'],
            ].map(([i, t, d]) => (
              <li key={t} className="card p-5">
                <Icon name={i} className="text-blue" />
                <h3 className="mt-3 font-bold">{t}</h3>
                <p className="mt-1 text-sm leading-6 text-muted">{d}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="border-t border-line bg-surface py-14">
        <div className="container-x grid gap-10 lg:grid-cols-[1fr_1.4fr]">
          <div>
            <p className="eyebrow">שאלות נפוצות</p>
            <h2 className="mt-2 text-3xl font-extrabold">כל מה שרציתם לדעת</h2>
            <Link href="/faq/" className="btn-outline mt-6">
              לכל השאלות
            </Link>
          </div>
          <FaqList items={faq} schema={false} />
        </div>
      </section>

      {/* One FAQPage for the whole home page (why-us + general questions). */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd([...WHY_FAQ, ...faq])) }} />

      <section className="container-x py-16 text-center">
        <h2 className="text-4xl font-extrabold sm:text-5xl">עכשיו תורכם לעצב.</h2>
        <p className="mx-auto mt-4 max-w-xl text-lg text-muted">בחרו תבנית או התחילו מדף ריק. תראו בדיוק מה תקבלו – לפני שאתם משלמים.</p>
        <Link href="/designer/" className="btn-primary btn-lg mt-8">
          יצירת חותמת
        </Link>
      </section>
    </>
  );
}
