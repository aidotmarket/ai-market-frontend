"use client";
import type {ListingSummary} from '@/lib/api';
import BuyerListingDisplay, {useBuyerListingDisplay} from './BuyerListingDisplay';
import {readPublicLicenseDisplay, type LicenseDisplay} from '@/lib/publicPresentation';
import type {Manifest} from '@/lib/listing-preview/types';
import AtAGlance, {hasSupportedSummaryFields, summaryLicenseDisplay} from './AtAGlance';
import ListingSamplePreview from './ListingSamplePreview';

export function BuyerPreviewContent({summary, licenseDisplay, slug, listingId, onManifest}: {
  summary?: ListingSummary | null; licenseDisplay?: LicenseDisplay | null; slug?: string; listingId?: string; onManifest?: (manifest: Manifest | null) => void;
}) {
  const currentDisplay = summaryLicenseDisplay(licenseDisplay);
  return <>{!currentDisplay && hasSupportedSummaryFields(summary) && <p className="text-sm text-gray-600">Seller-approved summary.</p>}<AtAGlance summary={summary} licenseDisplay={currentDisplay} />{listingId && <ListingSamplePreview slug={slug} listingId={listingId} onManifest={onManifest} />}</>;
}

export function BuyerSamplePreview({slug, listingId, emptyNotice}: {slug: string; listingId: string; emptyNotice?: string}) {
  const hasPublicSample = useBuyerListingDisplay()?.sample_files?.some(file => file.state === 'available');
  return <ListingSamplePreview slug={slug} listingId={listingId} emptyNotice={hasPublicSample ? undefined : emptyNotice} />;
}

type BuyerAtAGlanceProps = {
  slug: string; listingId?: string; initialSummary?: ListingSummary | null; licenseDisplay?: LicenseDisplay | null; includeSample?: boolean; hideSampleAvailability?: boolean;
};

export default function BuyerAtAGlance(props: BuyerAtAGlanceProps) {
  const display = useBuyerListingDisplay();
  if (!display) return <BuyerListingDisplay slug={props.slug} initialSummary={props.initialSummary} licenseDisplay={props.licenseDisplay}>
    <BuyerAtAGlance {...props} />
  </BuyerListingDisplay>;
  const {slug, listingId, includeSample = true, hideSampleAvailability = false} = props;
  const summary = display.at_a_glance;
  const visibleSummary = summary && hideSampleAvailability
    ? {...summary, sample_availability: undefined}
    : summary;
  let currentDisplay: LicenseDisplay | null = null;
  try {
    currentDisplay = readPublicLicenseDisplay(display.license_display);
  } catch {
    // Keep the approved summary when the public licence overlay is invalid.
  }
  return <BuyerPreviewContent licenseDisplay={currentDisplay} summary={visibleSummary} slug={slug} listingId={includeSample ? listingId : undefined} />;
}
