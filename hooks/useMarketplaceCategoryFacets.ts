'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getMarketplaceCategoryFacets } from '@/api/listings';
import { marketplaceRetry } from '@/api/marketplaceRateLimit';

const queryKey = ['marketplace-category-facets'];

export function useMarketplaceCategoryFacets() {
  const client = useQueryClient();
  return useQuery({
    queryKey,
    queryFn: getMarketplaceCategoryFacets,
    retry: marketplaceRetry(client, queryKey),
  });
}
