'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';
import { startServerSync } from '@/lib/server-sync';

/** Starts this device's sync with the server once (src/lib/server-sync.ts). Staff screens never send to /api/me/: the admin and the designer opened to edit an order. */
export function ServerSync() {
  const pathname = usePathname();
  const orderEdit = useSearchParams().has('orderEdit');
  const staff = pathname.startsWith('/admin') || orderEdit;
  useEffect(() => {
    if (!staff) startServerSync();
  }, [staff]);
  return null;
}
