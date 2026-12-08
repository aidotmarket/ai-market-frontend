import type { ListingDetail, PublicSourceReference } from '@/types';

type AvailabilityProjection = Pick<Partial<ListingDetail>,
  'approved_presentation' | 'public_reference' | 'purchasable' | 'purchase_hold_reason'> & {
  fulfillment_type?: string;
  license_status?: ListingDetail['license_status'] | null;
  pricing?: { price: number };
  price?: number | null;
};

type ListingAvailability =
  | { kind: 'public-source-reference'; reference: PublicSourceReference | null }
  | { kind: 'pending-seller-terms' }
  | { kind: 'unavailable'; hidePurchasePanel: boolean; disabledReason?: string }
  | { kind: 'purchasable' | 'unknown' };

function safeExternalHttps(value: unknown): value is string {
  if (typeof value !== 'string' || /[\u0000-\u0020\u007f\\]/.test(value) || !value.startsWith('https://')) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

function verifiedReference(listing: AvailabilityProjection): PublicSourceReference | null {
  const reference = listing.public_reference;
  const price = listing.pricing ? listing.pricing.price : listing.price;
  if (listing.fulfillment_type !== 'reference' || price !== 0 ||
      listing.purchasable !== false || listing.purchase_hold_reason !== 'public_source_reference' ||
      !reference || typeof reference !== 'object' || Array.isArray(reference) ||
      ('access_kind' in reference && reference.access_kind !== 'download' && reference.access_kind !== 'instructions') ||
      typeof reference.label !== 'string' || !reference.label.trim() ||
      typeof reference.publisher !== 'string' || !reference.publisher.trim() ||
      !safeExternalHttps(reference.url) || !safeExternalHttps(reference.license_url) ||
      !safeExternalHttps(reference.metadata_url)) return null;
  return reference;
}

export function getListingAvailability(listing: AvailabilityProjection): ListingAvailability {
  // Either reference marker opts in. Free access requires the full projection.
  if (listing.public_reference != null || listing.purchase_hold_reason === 'public_source_reference') {
    return { kind: 'public-source-reference', reference: verifiedReference(listing) };
  }
  if (listing.license_status === 'pending_seller_terms') return { kind: 'pending-seller-terms' };

  // Unavailable approved offers hide the panel. The explicit publication hold
  // disables new purchases in retained panels that handle orders and recovery.
  const hidePurchasePanel = !!listing.approved_presentation && !listing.purchasable;
  const disabledReason = listing.purchase_hold_reason === 'listing_publication_unavailable'
    ? 'This listing is currently unavailable for new purchases.'
    : undefined;
  if (disabledReason || hidePurchasePanel || listing.purchasable === false) {
    return { kind: 'unavailable', hidePurchasePanel, disabledReason };
  }
  return { kind: listing.purchasable === true ? 'purchasable' : 'unknown' };
}
