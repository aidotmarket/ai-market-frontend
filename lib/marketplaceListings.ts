import type { FulfillmentType } from '@/types';

export const DATA_FULFILLMENT_TYPES: FulfillmentType[] = ['ai_queryable', 'file_download', 'reference'];

export type CatalogSort = 'relevance' | 'newest' | 'price-asc' | 'price-desc';

export function catalogCurationV2Enabled() {
  return process.env.NEXT_PUBLIC_CATALOG_CURATION_V2 === 'true';
}

export function parseCatalogSort(value: string | null | undefined): CatalogSort | undefined {
  if (value === 'price_asc') return 'price-asc';
  if (value === 'price_desc') return 'price-desc';
  if (value === 'relevance' || value === 'newest' || value === 'price-asc' || value === 'price-desc') return value;
}

export function normalizeCatalogFormat(value: string | null | undefined) {
  return value?.trim().toLowerCase() || undefined;
}
