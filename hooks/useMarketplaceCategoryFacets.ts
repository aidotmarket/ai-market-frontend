'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getMarketplaceFacets } from '@/api/listings';
import { marketplaceRetry } from '@/api/marketplaceRateLimit';

import { authSessionIdentity, useAuthStore } from '@/store/auth';
import type { ListingLanguage } from '@/lib/i18n/listing-language';

export function useMarketplaceCategoryFacets(listingLanguage?: ListingLanguage, enabled = true) {
  const client = useQueryClient();
  const audience = useAuthStore(authSessionIdentity);
  const queryKey = ['marketplace-category-facets', listingLanguage, audience];
  const query = useQuery({
    queryKey,
    enabled,
    queryFn: () => getMarketplaceFacets(listingLanguage),
    retry: marketplaceRetry(client, queryKey),
  });
  const facets = query.isPlaceholderData ? undefined : query.data;
  return { ...query, data: facets?.categories, price: facets?.price };
}
