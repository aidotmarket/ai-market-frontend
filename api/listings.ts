'use client';

import { authSessionIdentity, useAuthStore } from '@/store/auth';
import { api, type OwnedRequest } from './client';
import { withMarketplaceCooldown } from './marketplaceRateLimit';
import type { ListingLanguage } from '@/lib/i18n/listing-language';
import { isAxiosError, type AxiosRequestConfig } from 'axios';
import { privateReadOptions } from './privateReads';
import type {LicenseSelection} from './listingLicenses';
import type { ListingAuthorityReferences } from './listingAuthority';
import type { CatalogSort } from '@/lib/marketplaceListings';
import { isSponsoredSlotsEnabled } from '@/lib/sponsoredSlots';

import type { FacetInfo, FulfillmentType, ListingListItem, ListingDetail, ListingVersion, ReviewedCatalogListing, SearchResponse, SellerListingItem } from '@/types';
import type { TableFormat } from '@/components/gateways/fileMetadata';

export type SellerListingSummary = Pick<SellerListingItem, 'id' | 'title'> & ListingAuthorityReferences & {
  category?: SellerListingItem['category'];
  status: SellerListingItem['status'] | 'hidden' | 'withdrawn' | 'held';
  price?: number | null;
  updated_at?: ListingDetail['updated_at'];
  license_display?: ListingDetail['license_display'];
  at_a_glance?: ListingDetail['at_a_glance'];
  structured_metadata?: unknown;
  raw_metadata?: { object_count?: number | null; file_size_bytes?: number | null } | null;
};
export type ListingWithAuthority = ListingDetail & ListingAuthorityReferences;

export interface ListingAccessWindowResponse { listing_id: string; access_window_days: number }
export interface ListingAccessWindowReadResponse extends ListingAccessWindowResponse { authority_version_id: string | null }
export async function getListingAccessWindow(id: string): Promise<ListingAccessWindowReadResponse> {
  return (await api.get<ListingAccessWindowReadResponse>(`/listings/${encodeURIComponent(id)}/access-window`, privateReadOptions)).data;
}
// PATCH has the original response shape. It must never replace owner GET state.
export async function updateListingAccessWindow(id: string, access_window_days: number): Promise<ListingAccessWindowResponse> {
  return (await api.patch<ListingAccessWindowResponse>(`/listings/${encodeURIComponent(id)}/access-window`, {access_window_days})).data;
}

type FulfillmentTypeParam = FulfillmentType | FulfillmentType[];

interface CatalogListingParams {
  sort?: CatalogSort;
  data_type?: string;
  pagination?: 'cursor_v2';
  signal?: AbortSignal;
}

type BrowseItems = (ListingListItem | ReviewedCatalogListing)[];

interface CatalogBrowseResponse {
  items: BrowseItems;
  total: number;
  facets: FacetInfo & { formats: Record<string, number> };
}

export interface ListListingsParams extends CatalogListingParams {
  skip?: number;
  cursor?: string;
  listing_language?: ListingLanguage;
  limit?: number;
  category?: string;
  search?: string;
  listing_type?: string;
  fulfillment_type?: FulfillmentTypeParam;
  min_price?: number;
  max_price?: number;
  min_privacy_score?: number;
}

export async function listListings(params: ListListingsParams = {}): Promise<BrowseItems> {
  return (await listListingsPage(params)).items;
}

export async function listListingsPage({ signal, ...params }: ListListingsParams): Promise<
  ({ items: BrowseItems } | CatalogBrowseResponse) & { cursor?: string }
> {
  const requestParams = params.fulfillment_type?.length === 0
    ? { ...params, fulfillment_type: undefined }
    : params;
  const browseKey = JSON.stringify(['browse', authSessionIdentity(useAuthStore.getState()), { ...requestParams, skip: undefined, cursor: undefined }]);
  const res = await withMarketplaceCooldown(browseKey, () => api.get<BrowseItems | CatalogBrowseResponse>('/listings/', {
    adapter:'fetch', fetchOptions:{cache:'no-store'},
    ...(signal && { signal }),
    params: requestParams,
    paramsSerializer: { indexes: null },
  }));
  const cursor = listingContinuation(res.headers?.['x-listing-continuation']);
  return Array.isArray(res.data) ? { items: res.data, cursor } : { ...res.data, cursor };
}

function listingContinuation(header: unknown) {
  return typeof header === 'string' && header ? header : undefined;
}

export async function getListing(id: string): Promise<ListingWithAuthority> {
  const res = await api.get<ListingWithAuthority>(`/listings/${id}`);
  return res.data;
}

// Owner-facing fields from the existing single-listing endpoint. Call only
// after establishing ownership; the public detail type omits listing status.
export async function getSellerListing(id: string): Promise<SellerListingSummary> {
  const res = await api.get<SellerListingSummary>(`/listings/${encodeURIComponent(id)}`, privateReadOptions);
  return res.data;
}

export async function getListingOwnership(id: string): Promise<boolean> {
  const res = await api.get<{ is_owner?: unknown }>(`/listings/${encodeURIComponent(id)}/ownership`, privateReadOptions);
  return res.data?.is_owner === true;
}

export interface CreateDraftListingInput {
  title: string;
  description: string;
  price: number;
  model_provider: 'anthropic';
  listing_type: 'raw';
  data_format?: TableFormat;
  schema_info: { row_count: number; columns: Array<{ name: string; type: string }> };
}

export async function createDraftListing(body: CreateDraftListingInput): Promise<{ id: string; status: 'draft' }> {
  return (await api.post<{ id: string; status: 'draft' }>('/listings/', body)).data;
}

export async function getListingVersions(id: string): Promise<ListingVersion[]> {
  const res = await api.get<ListingVersion[]>(`/listings/${id}/versions`);
  return res.data;
}

const handoffSearchFields = ['buyer_request_handoff', 'search_assessment', 'suggested_action'] as const;

function publicSearchPayload<T>(payload: T): T {
  if (!payload || typeof payload !== 'object' || !handoffSearchFields.some(key => key in payload)) return payload;
  const publicFields = { ...payload } as Record<string, unknown>;
  for (const key of handoffSearchFields) delete publicFields[key];
  return publicFields as T;
}

type SearchListingsParams = CatalogListingParams & {
  category?: string;
  min_price?: number;
  max_price?: number;
  min_privacy_score?: number;
  compliance_status?: string;
  fulfillment_type?: FulfillmentTypeParam;
  limit?: number;
  offset?: number;
  skip?: number;
  cursor?: string;
  listing_language?: ListingLanguage;
  output_version?: 'confidence_v1';
};

const shelfKeys = new Set(['q', 'category', 'limit', 'offset', 'sort', 'placement_format', 'pagination', 'output_version']);

function eligibleForShelf(params: SearchListingsParams, skip: number) {
  const category = params.category?.trim();
  return skip === 0 && (params.offset ?? 0) === 0 && params.cursor == null
    && (params.sort == null || params.sort === 'relevance')
    && (params.category === undefined || (!!category && category !== 'all'))
    && Object.entries(params).every(([key, value]) => value == null || shelfKeys.has(key));
}

export async function searchListings(
  q: string,
  { signal, skip, ...params }: SearchListingsParams = {},
  refuseFirstAttempt?: () => void,
): Promise<SearchResponse> {
  const requestParams = params.fulfillment_type?.length === 0
    ? { ...params, fulfillment_type: undefined }
    : params;
  const shelf = isSponsoredSlotsEnabled() && eligibleForShelf(requestParams, skip ?? 0);
  // A refetch starts at page zero. All pages of this filtered search share its cooldown.
  const searchKey = JSON.stringify([
    q, requestParams.category, requestParams.min_price, requestParams.max_price,
    requestParams.min_privacy_score, requestParams.compliance_status,
    requestParams.fulfillment_type, requestParams.listing_language, authSessionIdentity(useAuthStore.getState()),
    ...(requestParams.pagination || requestParams.sort || requestParams.data_type
      ? [requestParams.pagination, requestParams.sort, requestParams.data_type] : []),
  ]);
  try {
    const firstAttempt: Pick<OwnedRequest, 'onAuthRefreshWait' | 'validateStatus'> | undefined = refuseFirstAttempt && {
      onAuthRefreshWait: refuseFirstAttempt,
      validateStatus: (status: number) => {
        const accepted = api.defaults.validateStatus?.(status) ?? true;
        if (!accepted) refuseFirstAttempt();
        return accepted;
      },
    };
    const res = await withMarketplaceCooldown(searchKey, () => api.get<SearchResponse>('/search/listings', {
      ...privateReadOptions,
      ...(shelf ? {
        withCredentials: true,
        fetchOptions: { cache: 'no-store', credentials: 'include' },
      } : {}),
      ...(signal && { signal }),
      ...firstAttempt,
      params: { q, ...requestParams, ...(shelf && { placement_format: 'shelf_v1' }) },
      paramsSerializer: { indexes: null },
    }));
    const data = publicSearchPayload(res.data);
    const cursor = requestParams.pagination === 'cursor_v2'
      ? listingContinuation(res.headers?.['x-listing-continuation']) : undefined;
    return cursor ? { ...data, next_cursor: cursor } : data;
  } catch (error) {
    if (isAxiosError(error) && error.response) error.response.data = publicSearchPayload(error.response.data);
    throw error;
  }
}

export async function getMarketplaceFacets(listing_language?: ListingLanguage): Promise<FacetInfo> {
  const response = await withMarketplaceCooldown(JSON.stringify(['facets', listing_language, authSessionIdentity(useAuthStore.getState())]), () =>
    listing_language
      ? api.get<FacetInfo>('/search/facets', { params: { listing_language } })
      : api.get<FacetInfo>('/search/facets'),
  );
  if (!response.data?.categories || typeof response.data.categories !== 'object') {
    throw new Error('Category facets are unavailable');
  }
  return response.data;
}

export async function getMarketplaceCategoryFacets(): Promise<Record<string, number>> {
  return (await getMarketplaceFacets()).categories;
}

export const getListings = () => api.get('/listings/');
export interface MyListingsPaging {
  skip?: number;
  limit?: number;
}

export type OwnerListingItem = SellerListingItem & {authority_version_id?: string | null};

// Preserve the overview's no-argument request and the existing array response.
export const getMyListings = (paging?: MyListingsPaging) => paging === undefined
  ? api.get('/listings/mine')
  : api.get('/listings/mine', { params: paging });

export interface PendingSellerTermsListing extends ListingAuthorityReferences {
  id: string;
  slug: string;
  title: string;
  status: string;
  license_status: 'pending_seller_terms';
}

export const getPendingSellerTermsListings = (options?: Pick<AxiosRequestConfig, 'timeout' | 'signal' | 'validateStatus'>) =>
  api.get<{ count: number; listings: PendingSellerTermsListing[] }>('/sellers/me/listings', {
    ...options,
    params: { license_status: 'pending_seller_terms' },
  });
export const updateListing = (id: string, data: any) => api.patch(`/listings/${id}`, data);
export const getListingBySlug = (slug: string) => api.get(`/listings/${slug}`);

export const getListingPreview = (id: string) => api.get(`/listings/${id}/preview`);
export const publishListing = (id: string, licenseSelection?: LicenseSelection) => licenseSelection
  ? api.post(`/listings/${id}/publish`, {license_selection: licenseSelection})
  : api.post(`/listings/${id}/publish`);
export const unpublishListing = (id: string) => api.post(`/listings/${id}/unpublish`);
export const deleteListing = (id: string) => api.delete(`/listings/${id}`);
