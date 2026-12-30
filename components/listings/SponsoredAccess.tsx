'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useAuthStore } from '@/store/auth';
import { isSponsoredSlotsEnabled } from '@/lib/sponsoredSlots';

export default function SponsoredAccess({ children }: { children: ReactNode }) {
  const { hydrated, isAuthenticated, user } = useAuthStore();
  if (!isSponsoredSlotsEnabled()) return <p>Sponsored listings are unavailable.</p>;
  if (!hydrated) return <p role="status">Loading…</p>;
  if (!isAuthenticated || !user) return <p><Link href="/login" className="underline">Sign in</Link> to manage your promotion.</p>;
  return <div key={user.id}>{children}</div>;
}
