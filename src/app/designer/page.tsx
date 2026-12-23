import type { Metadata } from 'next';
import { Suspense } from 'react';
import { TEMPLATES } from '@/designer/templates';
import { DEFAULT_RECT, DEFAULT_ROUND, designerProducts } from '@/lib/designer-products';
import { DesignerClient } from './DesignerClient';
import { DesignerRouter } from './DesignerRouter';
import { ensureSettings } from '@/server/settings';

export const metadata: Metadata = {
  title: 'מעצב החותמות – עיצוב חותמת אונליין',
  description: 'עצבו חותמת אונליין במידות אמיתיות: טקסט, לוגו, מסגרות ותבניות, תצוגה מקדימה ובדיקת ייצור אוטומטית.',
  alternates: { canonical: '/designer/' },
};

export default async function DesignerPage() {
  await ensureSettings();
  const products = designerProducts();
  const rect = products.find((p) => p.slug === DEFAULT_RECT) ?? products[0];
  const round = products.find((p) => p.slug === DEFAULT_ROUND) ?? rect;
  const roundTemplates = TEMPLATES.filter((t) => t.shape === 'round').map((t) => t.id);
  return (
    <Suspense>
      <h1 className="sr-only">מעצב החותמות – עיצוב חותמת אונליין</h1>
      <DesignerRouter roundTemplates={roundTemplates} rect={<DesignerClient product={rect} products={products} generic />} round={<DesignerClient product={round} products={products} generic />} />
    </Suspense>
  );
}
