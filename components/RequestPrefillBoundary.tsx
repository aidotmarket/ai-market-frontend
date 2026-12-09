'use client';

import { useLayoutEffect } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { abandonRequestPrefillOutsideFlow, clearRequestPrefill, leaveRequestPrefillDocument } from '@/lib/request-prefill';

export default function RequestPrefillBoundary() {
  const pathname = usePathname();
  const search = useSearchParams();

  useLayoutEffect(() => {
    abandonRequestPrefillOutsideFlow();
  }, [pathname, search]);

  useLayoutEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      // Returning to the document we left is different from landing on the callback.
      if (event.persisted) clearRequestPrefill();
      else abandonRequestPrefillOutsideFlow();
    };
    window.addEventListener('pagehide', leaveRequestPrefillDocument);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('pagehide', leaveRequestPrefillDocument);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, []);

  return null;
}
