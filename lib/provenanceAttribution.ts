import { generatedSampleState } from '@/lib/generatedSample';
import { getListingAvailability } from '@/lib/listingAvailability';
import type { PublicSourceReference, PublisherPublicInfo } from '@/types';

export const ANONYMOUS_PUBLISHER_NAME = 'ai.market Seller';

export interface ListingProvenanceDisplay {
  kind: 'public_source' | 'commercial_publisher';
  publisherName: string;
  badgeLabel: string | null;
}

type ProvenanceCandidate = Parameters<typeof getListingAvailability>[0] & {
  publisher?: PublisherPublicInfo | null;
  generated_sample?: unknown;
};

function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed || !/[\p{L}\p{N}]/u.test(trimmed)) return null;
  if (trimmed.toLowerCase() === ANONYMOUS_PUBLISHER_NAME.toLowerCase()) return null;
  return trimmed;
}

/**
 * Resolves honest upstream or named-publisher attribution for cards, headers,
 * and summaries. Never falls back to the generic "ai.market Seller" label and
 * never emits publisher claims for display-only generated samples.
 */
export function resolveListingProvenance(
  listing: ProvenanceCandidate | null | undefined,
  referenceOverride?: PublicSourceReference | null,
): ListingProvenanceDisplay | null {
  if (!listing) return null;
  if (generatedSampleState(listing) !== 'ordinary') return null;
  if (listing.publisher?.kind === 'generated_sample') return null;

  let reference = referenceOverride;
  if (reference === undefined) {
    // Compact semantic search results can omit fulfillment_type.
    const projection = listing.fulfillment_type === undefined && listing.purchase_hold_reason === 'public_source_reference'
      ? { ...listing, fulfillment_type: 'reference' } : listing;
    const availability = getListingAvailability(projection);
    if (availability.kind === 'public-source-reference') reference = availability.reference;
  }

  if (reference !== undefined || listing.publisher?.kind === 'reference') {
    const pubName = cleanName(reference === undefined ? listing.publisher?.display_name : reference?.publisher);
    if (pubName) {
      return {
        kind: 'public_source',
        publisherName: pubName,
        badgeLabel: 'Indexed public source',
      };
    }
    return null;
  }

  if (listing.fulfillment_type === 'reference') return null;
  const nameSource = listing.publisher && 'name_source' in listing.publisher ? listing.publisher.name_source : undefined;
  if (nameSource === 'anonymous') return null;

  const commercialName = cleanName(listing.publisher?.display_name);
  if (commercialName) {
    return {
      kind: 'commercial_publisher',
      publisherName: commercialName,
      badgeLabel: null,
    };
  }

  return null;
}
