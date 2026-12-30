'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useAuthStore } from '@/store/auth';
import { isSponsoredSlotsEnabled } from '@/lib/sponsoredSlots';
import { validateRedirect } from '@/lib/redirect';

export default function SponsoredAccess({ children, returnPath }: { children: ReactNode; returnPath: string }) {
  const { hydrated, isAuthenticated, user } = useAuthStore();
  if (!isSponsoredSlotsEnabled()) return <p>Sponsored listings are unavailable.</p>;
  if (!hydrated) return <p role="status">Loading…</p>;
  if (!isAuthenticated || !user) {
    const redirect = validateRedirect(returnPath, '');
    const href = redirect ? `/login?redirect=${encodeURIComponent(redirect)}` : '/login';
    return <p><Link href={href} className="underline">Sign in</Link> to manage your promotion.</p>;
  }
  return <div key={user.id}>{children}</div>;
}
