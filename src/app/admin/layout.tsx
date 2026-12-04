import type { Metadata } from 'next';
import { currentRole } from '@/server/staff';
import { adminCounts } from '@/server/store/orders';
import { AdminShell, type AdminBadges } from './AdminShell';

export const metadata: Metadata = { title: { default: 'ניהול', template: '%s | ניהול Stamp2Go' }, robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/** Small counters for the menu – never block the page if they fail. */
async function badges(role: string): Promise<AdminBadges> {
  try {
    const c = await adminCounts();
    return role === 'admin' ? { production: c.production, errors: c.errors, leads: c.leads } : { production: c.production, errors: c.errors };
  } catch {
    return {};
  }
}

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const role = await currentRole();
  if (!role) return <>{children}</>;
  return (
    <AdminShell role={role} badges={await badges(role)}>
      {children}
    </AdminShell>
  );
}
