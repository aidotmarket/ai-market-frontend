'use client';
import {createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject} from 'react';
import {useAllAILocale} from '@/components/allai/AllAIContext';
import {anonymousAllAIResources} from '@/lib/i18n/anonymous-allai';
import {fetchBuyerSummary, type ListingSummary} from '@/lib/api';
import type {LicenseDisplay} from '@/lib/publicPresentation';
import type {PublicSampleFile} from '@/app/listings/[slug]/SampleFiles';

type Display = Awaited<ReturnType<typeof fetchBuyerSummary>>;
const cleared: Display = {at_a_glance: null, license_display: null};
const keepSampleFiles = (previous: Display): Display => ({...cleared, sample_files: previous.sample_files});
const Context = createContext<{
  display: Display;
  hideSampleAvailability: boolean;
  evaluation: ReturnType<typeof anonymousAllAIResources>['evaluation'] | null;
  setPreviewMissing?: (missing: boolean) => void;
  ask: RefObject<(() => void) | null>;
} | null>(null);

export function useBuyerListingDisplay() {
  return useContext(Context);
}

export function useEvaluationQuestion(
  field: RefObject<HTMLTextAreaElement | null>, edit: (text: string) => void, canOpenDraft = false,
) {
  const context = useBuyerListingDisplay();
  const focusAfterEdit = useRef(false);
  useLayoutEffect(() => {
    if (focusAfterEdit.current) field.current?.focus();
    focusAfterEdit.current = false;
    // The sealed form can delegate to the ordinary widget. Only the mounted
    // editor registers, including the unsent draft in an existing conversation.
    if (!context?.evaluation || (!field.current && !canOpenDraft)) return;
    const {ask, evaluation} = context;
    ask.current = () => {
      const input = field.current;
      if (input?.value || input?.readOnly) {
        input.focus();
        return;
      }
      focusAfterEdit.current = true;
      edit(evaluation.draft);
    };
    return () => { ask.current = null; };
  });
}

export default function BuyerListingDisplay({slug, initialSummary, licenseDisplay, sampleFiles, evaluationEligible, children}: {
  evaluationEligible?: boolean;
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
  const [fresh, setFresh] = useState(true);
  const [previewMissing, setPreviewMissing] = useState(false);
  const ask = useRef<(() => void) | null>(null);
  const locale = useAllAILocale();
  const sample = display.at_a_glance?.sample_availability;
  const hideSampleAvailability = !!evaluationEligible
    && (!sample || sample.provenance === 'absent' || sample.value === 'No sample offered');
  const evaluation = hideSampleAvailability && fresh && previewMissing
    && !display.sample_files?.some(file => file.state === 'available')
    ? anonymousAllAIResources(locale).evaluation : null;

  useEffect(() => {
    let disposed = false;
    let current: AbortController | null = null;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    setFresh(true);
    setDisplay(initial);
    async function refresh() {
      if (document.visibilityState === 'hidden' || current) return;
      setFresh(false);
      setDisplay(keepSampleFiles);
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
        if (!disposed && !controller.signal.aborted) {
          setDisplay(value);
          setFresh(true);
        }
      } catch {
        if (!disposed && !controller.signal.aborted) setDisplay(cleared);
      } finally {
        clearTimeout(requestTimeout);
        if (current === controller) current = null;
      }
    }
    function visibility() {
      if (document.visibilityState === 'hidden') {
        setFresh(false);
        current?.abort();
        current = null;
        clearTimeout(timeout);
        setDisplay(keepSampleFiles);
      }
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
  return <Context.Provider value={{
    display, hideSampleAvailability, evaluation, ask,
    setPreviewMissing: evaluationEligible ? setPreviewMissing : undefined,
  }}>{children}</Context.Provider>;
}
