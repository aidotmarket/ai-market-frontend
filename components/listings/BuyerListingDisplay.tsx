'use client';
import {createContext, useContext, useEffect, useMemo, useState, type ReactNode} from 'react';
import {fetchBuyerSummary, type ListingSummary} from '@/lib/api';
import type {LicenseDisplay} from '@/lib/publicPresentation';
import type {PublicSampleFile} from '@/app/listings/[slug]/SampleFiles';

type Display = Awaited<ReturnType<typeof fetchBuyerSummary>>;
const cleared: Display = {at_a_glance: null, license_display: null};
const Context = createContext<Display | null>(null);

export function useBuyerListingDisplay() {
  return useContext(Context);
}

export default function BuyerListingDisplay({slug, initialSummary, licenseDisplay, sampleFiles, children}: {
  slug: string;
  initialSummary?: ListingSummary | null;
  licenseDisplay?: LicenseDisplay | null;
  sampleFiles?: PublicSampleFile[] | null;
  children: ReactNode;
}) {
  const initial = useMemo<Display>(() => ({
    at_a_glance: initialSummary ?? null, license_display: licenseDisplay ?? null, sample_files: sampleFiles,
  }), [initialSummary, licenseDisplay, sampleFiles]);

  // Fresh loads use no-store. Refresh after visibility resumes or bfcache restores the page.
  const [display, setDisplay] = useState(initial);
  useEffect(() => {
    let disposed = false;
    let current: AbortController | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    setDisplay(initial);
    async function refresh() {
      if (document.visibilityState === 'hidden' || current) return;
      setDisplay(cleared);
      const controller = new AbortController(); current = controller;
      // Clear even if the transport fails to settle when aborted.
      const requestTimeout = setTimeout(() => {
        controller.abort();
        if (!disposed) setDisplay(cleared);
        if (current === controller) current = null;
      }, 5_000);
      timeout = requestTimeout;
      try {
        const value = await fetchBuyerSummary(slug, controller.signal);
        if (!disposed && !controller.signal.aborted) setDisplay(value);
      } catch {
        if (!disposed && !controller.signal.aborted) setDisplay(cleared);
      } finally {
        clearTimeout(requestTimeout);
        if (current === controller) current = null;
      }
    }
    function visibility() {
      if (document.visibilityState === 'hidden') {current?.abort(); current = null; clearTimeout(timeout); setDisplay(cleared);}
      if (document.visibilityState === 'visible') void refresh();
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) void refresh();
    }
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pageshow', restore);
    return () => {
      disposed = true; current?.abort(); clearTimeout(timeout);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pageshow', restore);
    };
  }, [slug, initial]);
  return <Context.Provider value={display}>{children}</Context.Provider>;
}
