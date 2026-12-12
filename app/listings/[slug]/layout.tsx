import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import { generatedSampleState, samplePresentation } from '@/lib/generatedSample';
import { LISTING_UUID, ListingUnavailable } from '@/lib/listing-http-status';
import { getListingAvailability } from '@/lib/listingAvailability';
import { buildListingSummary } from '@/lib/listingSummary';
import { verifyCurrentListing } from '@/lib/publicPresentation';
import type { ListingDetail } from '@/types';
import { fetchListingForRequest, forwardedListing } from './listingRequest';

function publicSummary(listing: ListingDetail) {
  const sampleState = generatedSampleState(listing);
  if (sampleState === 'sample') return `“${listing.title}” is a generated marketplace example for display only.`;
  if (sampleState === 'unavailable') return samplePresentation(listing).description;

  const availability = getListingAvailability(listing);
  if (availability.kind === 'public-source-reference') {
    return availability.reference ? buildListingSummary(listing, availability.reference) : 'Public source reference unavailable.';
  }
  return buildListingSummary(listing);
}

// The segment's loading boundary can stream the page in a hidden container.
// Keep the summary in the layout so its paragraph is readable without scripts.
export default async function ListingLayout({ children, params }: {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  if (LISTING_UUID.test(slug)) return children;

  const requestHeaders = await headers();
  const snapshot = forwardedListing(requestHeaders);
  if (snapshot) await verifyCurrentListing(snapshot);
  const listing: ListingDetail | null = snapshot ?? await fetchListingForRequest(slug, requestHeaders.get('user-agent')).catch(error => {
    if (error instanceof ListingUnavailable) return null;
    throw error;
  });
  const summary = listing && publicSummary(listing);

  return <>
    {summary && <div className="mx-auto max-w-7xl px-4 pt-6 sm:px-6 lg:px-8">
      <p id="listing-summary" className="max-w-prose text-sm leading-6 text-gray-600">{summary}</p>
    </div>}
    {children}
  </>;
}
