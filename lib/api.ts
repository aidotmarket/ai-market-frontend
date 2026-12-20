import {ListingUnavailable, listingHttpStatus} from './listing-http-status';
import {requestPublicListing, syntheticListingFetchOptions} from './public-listing-read';
import {verifyCurrentListing} from './publicPresentation';
import {sessionCsrf} from './session-csrf';
import { DATA_FULFILLMENT_TYPES, type CatalogSort } from './marketplaceListings';
import type { FulfillmentType, ListingPublicListResponse } from '@/types';
import type {ListingDocument} from '@/types/listingDocuments';
import type {PublicSampleFile} from '@/app/listings/[slug]/SampleFiles';

const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_API_URL;

export interface ShareMetadataResponse {
  og: {
    'og:title'?: string;
    'og:description'?: string;
    'og:url'?: string;
    'og:type'?: 'website' | string;
    'og:site_name'?: string;
    'og:image'?: string;
    'og:locale'?: string;
    'twitter:card'?: 'summary_large_image' | string;
    'twitter:title'?: string;
    'twitter:description'?: string;
    'twitter:image'?: string;
  };
  jsonld: Record<string, unknown>;
  card_url: string;
  canonical: string;
  locale?: string;
  alternates?: unknown[];
}

export type ShareMetadataFetchResult =
  | { status: 'published'; data: ShareMetadataResponse }
  | { status: 'gone' }
  | { status: 'error' };

export type PaginatedListings = ListingPublicListResponse;
export type PublicListingSort = CatalogSort | 'price_asc' | 'price_desc';

export async function requestUsdcPayment(listingId: string, slug: string, title: string, amount: number): Promise<void> {
  const { api } = await import('@/api/client');
  const response = await api.post('/support/tickets', {
    subject: `USDC payment request: ${title}`,
    issue_class: 'customer',
    channel: 'web',
    priority: 'medium',
    links: { listing_id: listingId, listing_slug: slug },
    payload: {
      kind: 'usdc_large_purchase_request',
      listing_id: listingId,
      listing_slug: slug,
      amount,
      currency: 'USD',
    },
  });
  if (response.status !== 201) throw new Error('Ticket was not created');
}

// Enterprise Wire / Escrow.com preference (S2195 I3 AC7). Native first-party
// session only: the bearer and its derived X-CSRF-Token stay together and the
// shared client's refresh/replay is never used. No identifier goes in a URL
// query; the idempotency key travels only in its header.
export type EnterpriseSettlementRail = 'corporate_wire' | 'escrow_com';

export interface EnterpriseSettlementReview {
  listing_label: string;
  active_version_label: string | null;
  currency: 'USD';
  price_cents: number;
  review_revision: string;
}

export interface EnterpriseSettlementReceipt {
  request_id: string;
  reference: string;
  status: 'received';
}

/** The immutable, non-contact input of one deliberate confirmation. */
export interface EnterpriseSettlementAttempt {
  listing_id: string;
  idempotency_key: string;
  rail: EnterpriseSettlementRail;
  review_revision: string;
  currency: 'USD';
  price_cents: number;
}

export type EnterpriseSettlementFailure =
  | 'session' | 'not_found' | 'listing_ineligible' | 'listing_changed' | 'idempotency_conflict'
  | 'invalid' | 'throttled' | 'unavailable' | 'ambiguous';

export type EnterpriseSettlementResult<T> =
  | { ok: true; value: T }
  | { ok: false; failure: EnterpriseSettlementFailure };

export const ENTERPRISE_LISTING_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const ENTERPRISE_IDEMPOTENCY_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const ENTERPRISE_REVIEW_REVISION = /^v1\.[0-9a-f]{64}$/;
const ENTERPRISE_RECEIPT_REFERENCE = /^ESR-[A-Z2-7]{16}$/;
const ENTERPRISE_REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ENTERPRISE_MIN_CENTS = 1_000_000;
const ENTERPRISE_MAX_CENTS = 999_999_999_999;
const ENTERPRISE_TIMEOUT_MS = 20_000;

export function isEnterpriseSettlementCents(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= ENTERPRISE_MIN_CENTS && (value as number) <= ENTERPRISE_MAX_CENTS;
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype;
}

export function parseEnterpriseSettlementReview(value: unknown): EnterpriseSettlementReview | null {
  if (!plainRecord(value)) return null;
  const allowed = ['listing_label', 'active_version_label', 'currency', 'price_cents', 'review_revision'];
  if (Object.keys(value).some(key => !allowed.includes(key))) return null;
  const label = value.listing_label;
  const version = value.active_version_label ?? null;
  if (typeof label !== 'string' || !label.trim() || (version !== null && (typeof version !== 'string' || !version.trim()))
      || value.currency !== 'USD' || !isEnterpriseSettlementCents(value.price_cents)
      || typeof value.review_revision !== 'string' || !ENTERPRISE_REVIEW_REVISION.test(value.review_revision)) return null;
  return { listing_label: label, active_version_label: version, currency: 'USD',
    price_cents: value.price_cents, review_revision: value.review_revision };
}

export function parseEnterpriseSettlementReceipt(value: unknown): EnterpriseSettlementReceipt | null {
  if (!plainRecord(value)) return null;
  const keys = Object.keys(value).sort();
  if (keys.length !== 3 || keys[0] !== 'reference' || keys[1] !== 'request_id' || keys[2] !== 'status') return null;
  if (typeof value.request_id !== 'string' || !ENTERPRISE_REQUEST_ID.test(value.request_id)
      || typeof value.reference !== 'string' || !ENTERPRISE_RECEIPT_REFERENCE.test(value.reference)
      || value.status !== 'received') return null;
  return { request_id: value.request_id, reference: value.reference, status: 'received' };
}

function enterpriseSettlementUrl(listingId: string): string {
  if (!ENTERPRISE_LISTING_ID.test(listingId)) throw new Error('INVALID_LISTING');
  return `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/v1/listings/${listingId}/enterprise-settlement-request`;
}

function enterpriseSettlementSessionHeaders(token: string): Record<string, string> {
  if (!token) throw new Error('FIRST_PARTY_SESSION_REQUIRED');
  return { Authorization: `Bearer ${token}`, 'X-CSRF-Token': sessionCsrf(token) };
}

function enterpriseSettlementFailure(status: number, body: unknown): EnterpriseSettlementFailure {
  const detail = plainRecord(body) ? body.detail : undefined;
  if (status === 401 || status === 403) return 'session';
  if (status === 404) return 'not_found';
  if (status === 409) {
    if (detail === 'listing_changed' || detail === 'idempotency_conflict' || detail === 'listing_ineligible') return detail;
    return 'ambiguous';
  }
  if (status === 422) return 'invalid';
  if (status === 429) return 'throttled';
  if (status === 503) return 'unavailable';
  return 'ambiguous';
}

/** Throws only when the caller aborts; a timeout or network loss is `ambiguous`. */
async function enterpriseSettlementFetch(url: string, init: RequestInit, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, ENTERPRISE_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...init, cache: 'no-store', credentials: 'include', signal: controller.signal });
    let body: unknown;
    try { body = await response.json(); } catch { body = undefined; }
    signal?.throwIfAborted();
    return { status: response.status, body };
  } catch {
    signal?.throwIfAborted();
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

export async function getEnterpriseSettlementReview(
  listingId: string, token: string, signal?: AbortSignal,
): Promise<EnterpriseSettlementResult<EnterpriseSettlementReview>> {
  const reply = await enterpriseSettlementFetch(enterpriseSettlementUrl(listingId), {
    method: 'GET', headers: enterpriseSettlementSessionHeaders(token),
  }, signal);
  if (!reply) return { ok: false, failure: 'ambiguous' };
  if (reply.status !== 200) return { ok: false, failure: enterpriseSettlementFailure(reply.status, reply.body) };
  const review = parseEnterpriseSettlementReview(reply.body);
  return review ? { ok: true, value: review } : { ok: false, failure: 'ambiguous' };
}

export async function submitEnterpriseSettlementRequest(
  attempt: EnterpriseSettlementAttempt, token: string, signal?: AbortSignal,
): Promise<EnterpriseSettlementResult<EnterpriseSettlementReceipt>> {
  if (!ENTERPRISE_IDEMPOTENCY_KEY.test(attempt.idempotency_key)) throw new Error('INVALID_ATTEMPT');
  const reply = await enterpriseSettlementFetch(enterpriseSettlementUrl(attempt.listing_id), {
    method: 'POST',
    headers: {
      ...enterpriseSettlementSessionHeaders(token),
      'Content-Type': 'application/json',
      'Idempotency-Key': attempt.idempotency_key,
    },
    body: JSON.stringify({
      rail: attempt.rail,
      review_revision: attempt.review_revision,
      currency: attempt.currency,
      price_cents: attempt.price_cents,
      confirmed: true,
    }),
  }, signal);
  if (!reply) return { ok: false, failure: 'ambiguous' };
  if (reply.status !== 200 && reply.status !== 201) return { ok: false, failure: enterpriseSettlementFailure(reply.status, reply.body) };
  // Only a validated committed receipt counts as received.
  const receipt = parseEnterpriseSettlementReceipt(reply.body);
  return receipt ? { ok: true, value: receipt } : { ok: false, failure: 'ambiguous' };
}

export type FeaturedItemSource ='just_listed' | 'recently_sold' | 'trending' | 'cold_start' | 'curated';

export interface FeaturedPriceDisplay {
  currency: string | null;
  amount: number | null;
  label: string;
  on_request: boolean;
}

export interface FeaturedItem {
  listing_id: string;
  seller_id: string;
  slug: string;
  title: string;
  summary: string | null;
  canonical_url: string;
  locale: string;
  source: FeaturedItemSource;
  slot: number;
  price: FeaturedPriceDisplay;
  placement_id: string | null;
}

export interface FeaturedFeedResponse {
  generated_at?: string;
  locale?: string;
  currency?: string;
  items: FeaturedItem[];
  item_list: Record<string, unknown>;
}

// Both homepage catalogue inputs must cross the current backend marker boundary.
// Keep these reads out of Next's Data Cache; unrelated fetch caches stay scoped.
export async function fetchPublicListings(params?: {
  page?: number;
  per_page?: number;
  category?: string;
  sort?: PublicListingSort;
  fulfillmentTypes?: readonly FulfillmentType[];
  signal?: AbortSignal;
}): Promise<PaginatedListings | null> {
  const searchParams = new URLSearchParams();
  if (params?.page) searchParams.set('page', String(params.page));
  if (params?.per_page) searchParams.set('per_page', String(params.per_page));
  if (params?.category) searchParams.set('category', params.category);
  if (params?.sort) searchParams.set('sort', params.sort);
  for (const type of params?.fulfillmentTypes ?? DATA_FULFILLMENT_TYPES) searchParams.append('fulfillment_type', type);

  const qs = searchParams.toString();
  const res = await fetch(`${API_URL || 'http://localhost:8000'}/api/v1/public/listings${qs ? `?${qs}` : ''}`, {
    cache: 'no-store',
    ...(params?.signal && { signal: params.signal }),
  });
  if (!res.ok) return null;
  return res.json();
}

export async function fetchPublicListingSitemapSlugs(signal: AbortSignal): Promise<Set<string> | null> {
  const res = await fetch(`${API_URL || 'http://localhost:8000'}/api/v1/public/sitemap-entries`, {
    cache: 'no-store',
    signal,
  });
  if (!res.ok) return null;
  const data = await res.json() as { entries: { slug: string }[] };
  return new Set(data.entries.map(({ slug }) => slug));
}

export async function fetchFeaturedFeed(params?: {
  locale?: string;
  currency?: string;
  limit?: number;
}): Promise<FeaturedFeedResponse | null> {
  const searchParams = new URLSearchParams();
  if (params?.locale) searchParams.set('locale', params.locale);
  if (params?.currency) searchParams.set('currency', params.currency);
  if (params?.limit) searchParams.set('limit', String(params.limit));

  const qs = searchParams.toString();
  const res = await fetch(`${API_URL}/api/v1/public/featured-listings${qs ? `?${qs}` : ''}`, {
    cache: 'no-store',
  });
  if (!res.ok) return null;
  return res.json();
}

export async function fetchPublicListing(slug: string, userAgent?: string | null) {
  const res = await requestPublicListing(API_URL, slug, userAgent);
  if (!res.ok) {
    const status = listingHttpStatus(res.status);
    throw new ListingUnavailable(status === 204 ? 503 : status);
  }
  const listing = await res.json();
  await verifyCurrentListing(listing);
  return listing;
}

export async function fetchPublicListingDocuments(listingId: string): Promise<ListingDocument[]> {
  try {
    const res = await fetch(`${API_URL}/api/v1/public/listings/${encodeURIComponent(listingId)}/documents`, {cache: 'no-store'});
    if (!res.ok) return [];
    const documents: unknown = await res.json();
    return Array.isArray(documents) ? documents : [];
  } catch { return []; }
}

export async function fetchShareMetadata(code: string): Promise<ShareMetadataFetchResult> {
  try {
    const res = await fetch(`${API_URL}/api/v1/public/share/${encodeURIComponent(code)}`, {
      cache: 'no-store',
    });
    if (res.ok) {
      return { status: 'published', data: await res.json() };
    }
    if (res.status === 410 || res.status === 404) {
      return { status: 'gone' };
    }
    return { status: 'error' };
  } catch {
    return { status: 'error' };
  }
}

export async function fetchListingVersions(listingId: string) {
  const res = await fetch(`${API_URL}/api/v1/listings/${encodeURIComponent(listingId)}/versions`, {
    cache: 'no-store',
  });
  if (!res.ok) return [];
  return res.json();
}

export async function fetchListingAccessWindowDays(listingId: string, userAgent?: string | null): Promise<number | null> {
  const options = { cache: 'no-store' as const, ...syntheticListingFetchOptions(userAgent) };
  const res = await fetch(`${API_URL}/api/v1/listings/${encodeURIComponent(listingId)}`, options);
  if (!res.ok) return null;
  const listing = await res.json();
  return typeof listing.access_window_days === 'number' ? listing.access_window_days : null;
}

export async function resolveListingUUID(uuid: string) {
  const res = await fetch(`${API_URL}/api/v1/public/listings/resolve/${encodeURIComponent(uuid)}`);
  if (!res.ok) {
    const status = listingHttpStatus(res.status);
    if (status === 404 || status === 410 || status === 451) throw new ListingUnavailable(status);
    return null;
  }
  return res.json();
}

// ============================================================================
// Data Requests — public browse
// ============================================================================

export async function fetchDataRequests(params?: {
  page?: number;
  per_page?: number;
  category?: string;
  search?: string;
}) {
  const searchParams = new URLSearchParams();
  if (params?.page) searchParams.set('page', String(params.page));
  if (params?.per_page) searchParams.set('per_page', String(params.per_page));
  if (params?.category) searchParams.set('category', params.category);
  if (params?.search) searchParams.set('search', params.search);

  const qs = searchParams.toString();
  const res = await fetch(`${API_URL}/api/v1/data-requests${qs ? `?${qs}` : ''}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  return res.json();
}

export async function fetchDataRequest(slugOrId: string) {
  const res = await fetch(
    `${API_URL}/api/v1/data-requests/${encodeURIComponent(slugOrId)}`,
    { cache: 'no-store' }
  );
  if (!res.ok) return null;
  return res.json();
}

// Phase 1 metadata-only summary. Seller calls reuse the authenticated client.
export interface SummaryField<T = string | number | string[] | Record<string, string>[]> {
  value: T;
  provenance: 'aim_metadata' | 'seller_entered' | 'allai_generated' | 'absent';
  authority: 'seller_entered' | 'seller_local_report' | 'publication_bound';
  source_reference: string;
  source_revision: string;
  guard_result_reference?: string | null;
  artifact_id?: string | null;
}
export type DerivationSource = 'locally_derived' | 'seller_entered';
export interface AggregateBucket { lower_bound?: string | null; upper_bound?: string | null; count: number }
export interface AggregateGroup { label: string; count: number }
export interface ColumnAggregate {
  column: string;
  kind: 'numeric' | 'temporal' | 'categorical';
  source: DerivationSource;
  derived_at: string;
  buckets: AggregateBucket[];
  groups: AggregateGroup[];
  null_count?: number | null;
}
export interface AggregateStatistics {
  profile: 'aim-aggregate-statistics-v1';
  row_count: number;
  row_count_source: DerivationSource;
  row_count_derived_at: string;
  temporal_coverage?: {start?: string | null; end?: string | null} | null;
  temporal_coverage_source?: DerivationSource | null;
  temporal_coverage_derived_at?: string | null;
  columns: ColumnAggregate[];
}
export interface ListingSummary {
  profile: 'aim-listing-enrichment-profile-v2';
  row_meaning?: SummaryField<string> | null;
  intended_uses?: SummaryField<string[]> | null;
  key_fields?: SummaryField<{name: string; type: string}[]> | null;
  field_descriptions?: SummaryField<{name: string; description?: string; unit?: string}[]> | null;
  row_count?: SummaryField<number> | null;
  column_count?: SummaryField<number> | null;
  size_bytes?: SummaryField<number> | null;
  format?: SummaryField<string> | null;
  spatial_coverage?: SummaryField<string> | null;
  temporal_coverage?: SummaryField<string> | null;
  data_languages?: SummaryField<string[]> | null;
  freshness?: SummaryField<string> | null;
  license?: SummaryField<string> | null;
  delivery?: SummaryField<string> | null;
  privacy_status?: SummaryField<string> | null;
  sample_availability?: SummaryField<string> | null;
  dataset_origin_statement?: SummaryField<string> | null;
  dataset_limitations?: SummaryField<string[]> | null;
  aggregate_statistics?: SummaryField<AggregateStatistics> | null;
}
export interface SummaryApprovalRequest {
  summary_id: string;
  source_revision: string;
  summary_hash: string;
  render_hash: string;
  request_id: string;
  sample_decision: 'none';
}
export interface SummaryWithdrawalRequest extends SummaryApprovalRequest {
  approval_id?: string;
}
export interface SummaryPreview extends Omit<SummaryApprovalRequest, 'request_id'> {
  approval_id?: string | null;
  state: 'pending' | 'approved' | 'invalidated';
  status: 'pending' | 'approved' | 'invalidated';
  locale: 'en' | 'es' | 'zh-Hans';
  at_a_glance: ListingSummary;
  approval_text: string;
  approval_version: string;
  generator_version: string;
}
export interface SummaryDecision { decision_id: string; decision: 'approved' | 'withdrawn' }
const summaryPath = (id: string) => `/listings/${encodeURIComponent(id)}/at-a-glance`;
export async function fetchSummaryPreview(id: string, signal?: AbortSignal): Promise<SummaryPreview> {
  const {api} = await import('@/api/client');
  return (await api.get<SummaryPreview>(`${summaryPath(id)}/preview`, {signal})).data;
}
export async function regenerateSummary(id: string, locale: SummaryPreview['locale'], signal?: AbortSignal): Promise<SummaryPreview> {
  const {api} = await import('@/api/client');
  return (await api.post<SummaryPreview>(`${summaryPath(id)}/regenerate`, {locale}, {signal})).data;
}
export async function approveSummary(id: string, request: SummaryApprovalRequest, signal?: AbortSignal): Promise<SummaryDecision> {
  const {api} = await import('@/api/client');
  return (await api.post<SummaryDecision>(`${summaryPath(id)}/approve`, request, {signal})).data;
}
export async function withdrawSummary(id: string, request: SummaryWithdrawalRequest, signal?: AbortSignal): Promise<SummaryDecision> {
  const {api} = await import('@/api/client');
  return (await api.post<SummaryDecision>(`${summaryPath(id)}/withdraw`, request, {signal})).data;
}

export async function fetchBuyerSummary(slug: string, signal: AbortSignal): Promise<{
  at_a_glance: ListingSummary | null;
  license_display: import('@/lib/publicPresentation').LicenseDisplay | null;
  sample_files?: PublicSampleFile[] | null;
}> {
  const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/v1/public/listings/${encodeURIComponent(slug)}`, {
    cache: 'no-store', credentials: 'omit', signal,
  });
  if (!response.ok) throw new Error('Summary could not be refreshed');
  const listing: {at_a_glance?: ListingSummary; license_display?: import('@/lib/publicPresentation').LicenseDisplay;
    sample_files?: PublicSampleFile[] | null; approved_presentation?: {sample_files?: PublicSampleFile[] | null}} = await response.json();
  // Pre-C4 Workspace responses carry the live set inside the approved presentation.
  const files = listing.sample_files === null ? listing.approved_presentation?.sample_files ?? null : listing.sample_files;
  return {at_a_glance: listing.at_a_glance ?? null, license_display: listing.license_display ?? null,
    ...(files !== undefined ? {sample_files: files} : {})};
}

export interface LogicalTypeParameters {
  precision?: number | null;
  scale?: number | null;
  timestamp_precision?: number | null;
  element_type?: {type: string; type_parameters: LogicalTypeParameters} | null;
  object_fields?: {name: string; type: string; type_parameters: LogicalTypeParameters; nullable: boolean}[] | null;
}
export interface EnrichmentDictionaryField {
  name: string;
  type: string;
  type_parameters: LogicalTypeParameters;
  description?: string | null;
  cardinality?: number | null;
  nullable?: boolean | null;
  unit?: string | null;
}
export interface EnrichmentDictionaryWriteField extends EnrichmentDictionaryField {
  description: string;
  nullable: boolean;
}
export interface EnrichmentDictionary {
  profile?: 'aim-data-dictionary-v1' | 'aim-data-dictionary-v2';
  fields?: EnrichmentDictionaryField[];
  columns?: EnrichmentDictionaryField[];
}
export interface EnrichmentView {
  profile: 'aim-listing-enrichment-profile-v2';
  source_revision: string;
  source_language?: string | null;
  summary_id: string;
  state: 'pending' | 'approved' | 'invalidated';
  values: {
    dataset_origin_statement?: SummaryField<string>;
    dataset_limitations?: SummaryField<string[]>;
  };
  schema_info?: EnrichmentDictionary | null;
  aggregate_statistics?: AggregateStatistics | null;
  drafts: unknown[];
}
export interface EnrichmentWrite {
  profile: 'aim-listing-enrichment-profile-v2';
  source_revision: string;
  request_id: string;
  dataset_origin_statement?: {text: string; attribution: 'seller_entered'} | null;
  dataset_limitations?: {statements: string[]; attribution: 'seller_entered'} | null;
  schema_info?: {profile: 'aim-data-dictionary-v2'; fields: EnrichmentDictionaryWriteField[]} | null;
  aggregate_statistics?: AggregateStatistics | null;
}
export interface EnrichmentWriteResult {
  profile: 'aim-listing-enrichment-profile-v2'; request_id: string; summary_id: string;
  source_revision: string; changed: boolean;
}
const enrichmentPath = (id: string) => `/listings/${encodeURIComponent(id)}/enrichment`;
export async function fetchListingEnrichment(id: string, signal?: AbortSignal): Promise<EnrichmentView> {
  const {api} = await import('@/api/client');
  return (await api.get<EnrichmentView>(enrichmentPath(id), {signal})).data;
}
export async function saveListingEnrichment(id: string, request: EnrichmentWrite, signal?: AbortSignal): Promise<EnrichmentWriteResult> {
  const {api} = await import('@/api/client');
  return (await api.put<EnrichmentWriteResult>(enrichmentPath(id), request, {signal})).data;
}

// Preview calls use only identifiers. Never route a package body, row, filter,
// arbitrary exception, or detector output through this API client.
export async function fetchPreviewManifest(slug: string, signal: AbortSignal): Promise<import('./listing-preview/types').Manifest | null> {
  const manifest = await readPreviewManifest(slug, signal);
  return manifest === 'missing' ? null : manifest;
}

export async function readPreviewManifest(slug: string, signal: AbortSignal): Promise<import('./listing-preview/types').Manifest | 'missing' | null> {
  try {
    const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/v1/public/listings/${encodeURIComponent(slug)}/preview-manifest`, {
      cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal,
    });
    if (signal.aborted || (response.status !== 200 && response.status !== 404)) return null;
    const {boundedBody, metadataResponse} = await import('./listing-preview/transport');
    if (response.status === 404) {
      const bytes = await boundedBody(response, 1024, signal, 404);
      const error = JSON.parse(new TextDecoder().decode(bytes)) as {detail?: unknown} | null;
      return error?.detail === 'Preview unavailable' ? 'missing' : null;
    }
    const value = await metadataResponse(response, signal, true) as import('./listing-preview/types').Manifest;
    return value?.profile === 'aim-listing-preview-v1' && value.package_profile === 'aim-preview-package-v2' && value.preview_type === 'table' && value.content_type === 'tabular' ? value : null;
  } catch {return null;}
}
/** Optional current-head metadata. Missing rollout or invalid data is identity-only. */
export async function fetchSignedSummaryPayload(slug: string, signal: AbortSignal): Promise<unknown | null> {
  try {
    const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/v1/public/listings/${encodeURIComponent(slug)}/at-a-glance/signed-payload`, {
      cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal,
    });
    if (response.status !== 200 || signal.aborted) return null;
    const {metadataResponse} = await import('./listing-preview/transport');
    return await metadataResponse(response, signal);
  } catch {return null;}
}
// Non-content trust only, in memory. This never supplies a missing key response.
const observedPreviewKeys = new Map<string, string>();
export async function fetchPreviewKeys(signal: AbortSignal): Promise<import('./listing-preview/types').TrustedKeys | null> {
  try {
    const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/v1/public/transparency/keys`, {
      cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal,
    });
    if (response.status !== 200 || signal.aborted) return null;
    const {metadataResponse} = await import('./listing-preview/transport');
    const primitives = await import('./listing-preview/primitives');
    const closed: typeof primitives.closed = primitives.closed;
    const requirePreview: typeof primitives.requirePreview = primitives.requirePreview;
    const unb64 = primitives.unb64;
    const raw = await metadataResponse(response, signal); closed(raw, 'profile keys');
    requirePreview(raw.profile === 'aim-preview-platform-keys-v1' && Array.isArray(raw.keys) && raw.keys.length > 0);
    const keys: Record<string, string> = Object.create(null), material = new Set<string>();
    for (const key of raw.keys) {
      closed(key, 'key_id algorithm public_key');
      requirePreview(typeof key.key_id === 'string' && /^[A-Za-z0-9._:-]{1,255}$/.test(key.key_id) && typeof key.public_key === 'string' && key.algorithm === 'ed25519');
      unb64(key.public_key, 32); requirePreview(!Object.hasOwn(keys, key.key_id) && !material.has(key.public_key));
      requirePreview(!observedPreviewKeys.has(key.key_id) || observedPreviewKeys.get(key.key_id) === key.public_key);
      keys[key.key_id] = key.public_key; material.add(key.public_key);
    }
    for (const [id, key] of Object.entries(keys)) observedPreviewKeys.set(id, key);
    return keys;
  } catch {return null;}
}

export async function fetchPreviewConsistency(fromSize: number, toSize: number, signal: AbortSignal): Promise<string[] | null> {
  try {
    if (!Number.isSafeInteger(fromSize) || !Number.isSafeInteger(toSize) || fromSize < 1 || toSize < fromSize) return null;
    const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/v1/public/transparency/consistency?from_size=${fromSize}&to_size=${toSize}`, {
      cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal,
    });
    if (response.status !== 200 || signal.aborted) return null;
    const {metadataResponse} = await import('./listing-preview/transport');
    const raw = await metadataResponse(response, signal);
    const primitives = await import('./listing-preview/primitives');
    const closed: typeof primitives.closed = primitives.closed;
    const check: typeof primitives.requirePreview = primitives.requirePreview;
    closed(raw, 'from_size to_size consistency_path');
    check(raw.from_size === fromSize && raw.to_size === toSize && Array.isArray(raw.consistency_path) && raw.consistency_path.length <= 63);
    for (const item of raw.consistency_path) {check(typeof item === 'string'); primitives.unb64(item, 32);}
    return raw.consistency_path as string[];
  } catch {return null;}
}
