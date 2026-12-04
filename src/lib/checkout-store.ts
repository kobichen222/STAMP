'use client';

import { createLocalStore } from './local-store';
import type { CheckoutDraft } from './me-types';

/** The checkout's details between visits (same key as before, so drafts already saved keep working). Synced by server-sync. */
export const checkoutStore = createLocalStore<CheckoutDraft>('s2g-checkout', {});
