'use client';
import type {ComponentProps} from 'react';
import InquiryWidget from '@/components/InquiryWidget';
import {useBuyerListingDisplay} from '@/components/listings/BuyerListingDisplay';
import SampleFiles from './SampleFiles';

export function CurrentSampleFiles() {
  return <SampleFiles files={useBuyerListingDisplay()?.sample_files} />;
}

export function ListingInquiry({showSample, ...props}: Omit<ComponentProps<typeof InquiryWidget>, 'sampleHref'> & {showSample: boolean}) {
  const files = useBuyerListingDisplay()?.sample_files;
  const sampleHref = files?.some(file => file.state === 'available') ? '#listing-sample-files' : '#listing-sample-preview';
  return <InquiryWidget {...props} sampleHref={showSample ? sampleHref : undefined} />;
}
