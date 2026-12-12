import { readEstatePresentation } from '@/api/listingAuthority';
import type { ListingListItem, SearchResultItem } from '@/types';

export function readMarketplaceListingPresentation(listing: ListingListItem | SearchResultItem) {
  try {
    const estateFields = readEstatePresentation(listing)?.public_fields;
    return { estateFields, price: estateFields ? Number(estateFields.price) : listing.price };
  } catch {
    return null;
  }
}
