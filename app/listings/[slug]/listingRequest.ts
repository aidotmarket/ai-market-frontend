import { cache } from 'react';
import { fetchPublicListing } from '@/lib/api';
import { LISTING_DATA_HEADER } from '@/lib/listing-http-status';
import type { ListingWithSamples } from './SampleFiles';

export const fetchListingForRequest = cache(fetchPublicListing);

export function forwardedListing(requestHeaders: Headers): (ListingWithSamples & Record<string, unknown>) | undefined {
  const snapshot = requestHeaders.get(LISTING_DATA_HEADER);
  return snapshot === null ? undefined : JSON.parse(decodeURIComponent(snapshot));
}
