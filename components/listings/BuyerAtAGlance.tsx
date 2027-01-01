"use client";
import type {ListingSummary} from '@/lib/api';
import BuyerListingDisplay, {useBuyerListingDisplay} from './BuyerListingDisplay';
import {readPublicLicenseDisplay, type LicenseDisplay} from '@/lib/publicPresentation';
import type {Manifest} from '@/lib/listing-preview/types';
import AtAGlance from './AtAGlance';
import ListingSamplePreview from './ListingSamplePreview';

export function BuyerPreviewContent({summary, licenseDisplay, listingSummaryText, sampleNotice, slug, listingId, onManifest}: {
  summary?: ListingSummary | null;
  licenseDisplay?: LicenseDisplay | null;
  listingSummaryText?: string;
  sampleNotice?: string;
  slug?: string;
  listingId?: string;
  onManifest?: (manifest: Manifest | null) => void;
}) {
  return <>
    <AtAGlance summary={summary} licenseDisplay={licenseDisplay} listingSummaryText={listingSummaryText} sampleNotice={sampleNotice} />
    {listingId && <ListingSamplePreview slug={slug} listingId={listingId} onManifest={onManifest} />}
  </>;
}

export function BuyerSamplePreview({slug, listingId, emptyNotice}: {slug: string; listingId: string; emptyNotice?: string}) {
  const context = useBuyerListingDisplay();
  const hasPublicSample = context?.display.sample_files?.some(file => file.state === 'available');
  return <ListingSamplePreview slug={slug} listingId={listingId} onPreviewMissing={context?.setPreviewMissing} emptyNotice={hasPublicSample ? undefined : emptyNotice} />;
}

type BuyerAtAGlanceProps = {
  slug: string; listingId?: string; initialSummary?: ListingSummary | null; licenseDisplay?: LicenseDisplay | null; includeSample?: boolean; hideSampleAvailability?: boolean;
  listingSummaryText?: string;
};

export default function BuyerAtAGlance(props: BuyerAtAGlanceProps) {
  const context = useBuyerListingDisplay();
  if (!context) return <BuyerListingDisplay slug={props.slug} initialSummary={props.initialSummary} licenseDisplay={props.licenseDisplay}>
    <BuyerAtAGlance {...props} />
  </BuyerListingDisplay>;
  const {slug, listingId, listingSummaryText, includeSample = true, hideSampleAvailability = false} = props;
  const {display, evaluation} = context;
  const summary = display.at_a_glance;
  const visibleSummary = summary && (hideSampleAvailability || context.hideSampleAvailability)
    ? {...summary, sample_availability: undefined}
    : summary;
  let currentDisplay: LicenseDisplay | null = null;
  try {
    currentDisplay = readPublicLicenseDisplay(display.license_display);
  } catch {
    // Keep the approved summary when the public licence overlay is invalid.
  }
  return <BuyerPreviewContent licenseDisplay={currentDisplay} summary={visibleSummary} sampleNotice={evaluation?.notice} listingSummaryText={listingSummaryText}
    slug={slug} listingId={includeSample ? listingId : undefined} />;
}
