import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ensureSettings } from '@/server/settings';
import { workshopOn } from '@/stamp-bot/workshop/guard';
import { Workshop } from '@/components/workshop/Workshop';
import { workshopData } from './data';

// The stamp workshop: the owner's page for checking the imprints the bot makes. Not linked from anywhere and not in
// the sitemap; a 404 wherever the workshop is off (guard.ts).
export const metadata: Metadata = { title: 'בדיקת החותמות', robots: { index: false, follow: false } };
// the guard reads the environment at request time, and the samples are drawn with the live product list
export const dynamic = 'force-dynamic';

export default async function WorkshopPage() {
  if (!workshopOn()) notFound();
  await ensureSettings().catch(() => undefined);
  return <Workshop data={workshopData()} />;
}
