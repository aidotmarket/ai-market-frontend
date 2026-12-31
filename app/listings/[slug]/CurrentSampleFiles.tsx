'use client';
import type {ComponentProps} from 'react';
import InquiryWidget from '@/components/InquiryWidget';
import {useBuyerListingDisplay} from '@/components/listings/BuyerListingDisplay';
import SampleFiles from './SampleFiles';
import {usePublicListingAllAI} from '@/components/allai/AllAIContext';

export function CurrentSampleFiles() {
  return <SampleFiles files={useBuyerListingDisplay()?.display.sample_files} />;
}

export function EvaluationButton() {
  const context = useBuyerListingDisplay();
  if (!context?.evaluation) return null;
  return <button type="button" onClick={() => context.ask.current?.()}
    className="mt-3 min-h-11 w-full rounded-lg border border-indigo-700 px-3 py-2 text-sm font-medium text-indigo-700 focus-visible:outline-2 focus-visible:outline-indigo-700">
    {context.evaluation.button}
  </button>;
}

export function ListingInquiry({showSample, ...props}: Omit<ComponentProps<typeof InquiryWidget>, 'sampleHref'> & {showSample: boolean}) {
  usePublicListingAllAI(props.listingId, props.listingSlug);
  const files = useBuyerListingDisplay()?.display.sample_files;
  const sampleHref = files?.some(file => file.state === 'available') ? '#listing-sample-files' : '#listing-sample-preview';
  return <InquiryWidget {...props} sampleHref={showSample ? sampleHref : undefined} />;
}
