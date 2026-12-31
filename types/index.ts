// ============================================================================
// Auth types — matches backend app/schemas/user.py
// ============================================================================

export type UserRole = 'buyer' | 'seller' | 'model_provider' | 'admin';
export type UserStatus = 'pending' | 'active' | 'suspended' | 'deleted';

export interface User {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  company_name: string | null;
  /** Memberships supplied with the signed-in user, when available. */
  organizations?: { id: string; name: string; current_user_role: string }[];
  conversation_locale?: string | null;
  role: UserRole;
  status: UserStatus;
  created_at: string;
  email_verified_at: string | null;
  totp_enabled: boolean;
  auth_methods: string[];
  primary_auth: string;
  sso_enforced?: boolean;
  /** Current-request policy from authenticated /auth/me; optional for older servers. */
  two_factor_setup_eligible?: boolean;
  two_factor_setup_reason?: string | null;
  two_factor_provider?: 'google' | 'github' | null;
  seller_two_factor_satisfied?: boolean;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
}

export interface PreAuthRequiredResponse {
  pre_auth_token: string;
  requires_2fa: true;
  expires_in: number;
}

export type LoginResult = TokenResponse | PreAuthRequiredResponse;

export interface LoginRequest {
  email: string;
  password: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
  first_name?: string;
  last_name?: string;
  company_name?: string;
  role?: UserRole;
}

export interface TOTPSetupResponse {
  secret: string;
  qr_uri: string;
  setup_session_id: string;
  expires_in: number;
}

export interface TOTPVerifySetupResponse {
  backup_codes: string[];
}

export interface ReauthResponse {
  token: string | null;
  expires_in: number | null;
  token_type: 'reauth' | null;
  message: string | null;
  method: 'password' | 'totp' | 'magic_link' | null;
}

// ============================================================================
// Data-verification pay-in onboarding types — exact S1646 v1 server contracts
// ============================================================================

export type DataVerificationPayInReadinessState =
  | 'setup_required'
  | 'setup_pending'
  | 'ready'
  | 'blocked';

export interface DataVerificationPayInReadinessV1 {
  version: 'data_verification_payin_readiness_v1';
  state: DataVerificationPayInReadinessState;
  can_start_setup: boolean;
  can_replace_payment_method: boolean;
  message: string;
}

export interface DataVerificationPayInSetupCreateV1 {
  version: 'data_verification_payin_setup_v1';
}

export interface DataVerificationPayInSetupSessionV1 {
  version: 'data_verification_payin_setup_session_v1';
  setup_attempt_id: string;
  checkout_url: string;
  expires_at: string;
}

export interface DataVerificationPayInSetupReconcileV1 {
  version: 'data_verification_payin_reconcile_v1';
  setup_attempt_id: string;
  checkout_session_id: string;
}

export type DataVerificationPayInReconcileState = 'ready' | 'pending' | 'failed';

export interface DataVerificationPayInReconcileResultV1 {
  version: 'data_verification_payin_reconcile_result_v1';
  state: DataVerificationPayInReconcileState;
  message: string;
}

// ============================================================================
// Listing types — matches backend app/schemas/listing.py
// ============================================================================

export type ListingStatus = 'draft' | 'enhanced' | 'pending_review' | 'published' | 'unlisted' | 'suspended' | 'archived';
export type PricingType = 'one_time' | 'subscription' | 'both';
export type ComplianceStatus = 'not_checked' | 'low_risk' | 'medium_risk' | 'high_risk';
export type ModelProvider = 'openai' | 'anthropic' | 'google' | 'mistral' | 'local';
export type TrustLevel = 'L0' | 'L1' | 'L2' | 'L3';
export type VerificationStatus = 'unverified' | 'verified' | 'premium';
export type ListingType = 'queryable' | 'raw';
export type FulfillmentType = 'ai_queryable' | 'file_download' | 'pipeline_invocation' | 'model_access' | 'reference';

export type VerificationSkippedReason = 'permission_denied' | 'unsupported_type' | 'timeout';
type DecimalLeadingDigit = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
type LowercaseHexDigit = '0' | DecimalLeadingDigit | 'a' | 'b' | 'c' | 'd' | 'e' | 'f';
export type VerificationObjectId = `${LowercaseHexDigit}${Lowercase<string>}`;
export type VerificationNullRate = `${0 | 1}.${number}` | 'suppressed_low_occupancy';
type PositiveIntegerString = DecimalLeadingDigit | `${DecimalLeadingDigit}${bigint}`;
export type VerificationSchemaColumnType =
  | 'string'
  | 'integer'
  | 'float'
  | 'decimal'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'binary'
  | 'unknown';

export interface VerificationSchemaColumn {
  name: string;
  type: VerificationSchemaColumnType;
}

export interface VerificationSchemaObject {
  object_id: VerificationObjectId;
  columns: VerificationSchemaColumn[];
}

export interface VerificationRowCount {
  object_id: VerificationObjectId;
  count: number;
  method: 'exact' | 'catalog_estimate' | `deterministic_sample_estimate(${PositiveIntegerString})`;
}

export interface VerificationCoverage {
  objects_discovered: number;
  objects_scanned: number;
  objects_skipped_by_reason: Record<VerificationSkippedReason, number>;
  skipped: Array<{
    object_id: VerificationObjectId;
    reason: VerificationSkippedReason;
  }>;
}

export interface VerificationApproxDistinct {
  algorithm: 'hll-sha256-v1';
  estimate: number;
  relative_error_ppm: number;
}

export interface VerificationFactColumn {
  position: number;
  null_rate: VerificationNullRate;
  approx_distinct_count: VerificationApproxDistinct | 'suppressed_low_occupancy';
  length_histogram: number[] | 'suppressed_low_occupancy' | null;
  numeric_range_buckets: number[] | 'suppressed_low_occupancy' | null;
}

export interface VerificationFactObject {
  object_id: VerificationObjectId;
  columns: VerificationFactColumn[];
}

interface ScanFindingsArtifactBase {
  publication_state: 'PUBLISHED';
  verification_series_id: string;
  epoch_id: string;
  listing_id: string;
  title: string;
  scan_date_utc: string;
  scanned_at_utc: string;
  completed_at_utc: string;
  duration_ms: number;
  published_at_utc: string;
  spec: {
    listing_version_id?: string;
    id: string;
    version: '1';
    depth_class: 'complete_standard_v1';
    canonicalization_version: 'python-json-sort-compact-v1';
  };
  execution: {
    agent_version: string;
    runner_kind?: 'gateway' | 'aws' | 'r2' | 'cloudflare';
    scanner_version?: string;
    connector_type: 'eolymp' | 'aim_gateway' | 'aws_s3_verifier' | 'r2_verifier';
    connector_version: 'eolymp-v1' | 'aim_gateway-v1' | 'aws_s3_verifier-v1' | 'r2_verifier-v1';
  };
  methods: {
    row_count_algorithm_version: 'exact-v1';
    distinct_algorithm_version: 'hll-sha256-v1';
    histogram_version: 'fixed-buckets-v1';
    numeric_bucket_version: 'fixed-buckets-v1';
  };
  coverage: VerificationCoverage;
  deterministic_facts: VerificationFactObject[];
  fingerprint_hash: string;
  narrative_state: 'grounded' | 'withheld_grounding_failed';
  // Artifact serialization can omit null text fields.
  narrative?: string | null;
  listing_claim_comparison?: string | null;
  narrative_notice?: string | null;
  seller_context_provided: boolean;
  preview_requested: boolean;
  schema_preview?: VerificationSchemaObject[];
  row_counts?: VerificationRowCount[];
  provenance_label?: string;
  attestation: string;
  disclaimer: string;
}

type ScanFindingsArtifactVersion =
  | {
    artifact_version: 'data-verification-public-artifact-v1';
    spec: ScanFindingsArtifactBase['spec'] & { hash: string };
    execution: ScanFindingsArtifactBase['execution'] & { content_sha256_reference: string };
  }
  | {
    artifact_version: 'data-verification-public-artifact-v2';
    spec: ScanFindingsArtifactBase['spec'] & { hash?: string };
    execution: ScanFindingsArtifactBase['execution'] & { content_sha256_reference?: string };
  };

export type PublishedScanFindings = ScanFindingsArtifactBase & ScanFindingsArtifactVersion;

export type SellerScanFindings = Omit<ScanFindingsArtifactBase, 'publication_state' | 'published_at_utc'> & ScanFindingsArtifactVersion & {
  publication_state: 'PUBLISHED' | 'NOT_PUBLISHED';
  published_at_utc: string | null;
};

export interface WithdrawnScanFindings {
  publication_state: 'WITHDRAWN';
  withdrawn_at_utc: string;
  marker: string;
}

export type ScanFindings = PublishedScanFindings | WithdrawnScanFindings;

/** Safe public projection of the controlled version-1 display-only marker.
 * Raw structured_metadata is never a public presentation contract. */
export interface GeneratedSampleProjection {
  label: 'SAMPLE';
  display_only: true;
}
export interface GeneratedSampleFields {
  generated_sample?: GeneratedSampleProjection | null;
  availability?: 'display_only' | 'unavailable';
  fulfillment_method?: 'none';
}

export interface ListingListItem extends GeneratedSampleFields {
  publisher?: PublisherPublicInfo | null;
  license_display?: import('@/lib/publicPresentation').LicenseDisplay | null;
  license_status?: ListingDetail['license_status'] | null;
  public_reference?: PublicSourceReference | null;
  purchasable?: boolean;
  purchase_hold_reason?: string | null;
  id: string;
  slug: string;
  share_card_url?: string | null;
  title: string;
  short_description: string | null;
  summary?: string | null;
  data_format?: string | null;
  price: number;
  pricing_type: PricingType;
  access_window_days: number;
  category: string;
  tags: string[];
  privacy_score: number | null;
  listing_type: ListingType;
  fulfillment_type: FulfillmentType;
  task_category: string | null;
  domain_tags: string[] | null;
  model_provider: ModelProvider | null;
  trust_level: TrustLevel;
  view_count: number;
  created_at: string;
}

export interface ListingPublicListItem extends GeneratedSampleFields {
  publisher?: PublisherPublicInfo | null;
  public_reference?: PublicSourceReference | null;
  id: string;
  slug: string;
  share_card_url?: string | null;
  title: string;
  short_description: string | null;
  summary?: string | null;
  category: string;
  tags: string[];
  fulfillment_type: string;
  task_category: string | null;
  domain_tags: string[] | null;
  pricing: {
    price: number;
    pricing_type: string;
    subscription_price_monthly: number | null;
  };
  price: number | null;
  privacy_score: number | null;
  privacy_scan_status: 'scanned' | 'not_scanned';
  trust_level: string;
  view_count: number;
  published_at: string | null;
  purchasable: boolean;
  purchase_hold_reason: string | null;
  license_status?: 'bound' | 'pending_seller_terms';
  license_provenance?: string | null;
  license_display?: import('@/lib/publicPresentation').LicenseDisplay | null;
}

export interface ListingPublicListResponse {
  items: ListingPublicListItem[];
  pagination: {
    page: number;
    per_page: number;
    total: number;
    total_pages: number;
    has_next: boolean;
    has_prev: boolean;
  };
  jsonld: Record<string, unknown> | null;
}

export type ListingVersionStatus = 'active' | 'superseded' | 'quarantined';

export interface ListingVersion {
  version_id: string;
  version_label: string;
  published_at: string;
  object_count: number;
  total_size_bytes: number;
  status: ListingVersionStatus;
}

export type AiUseMode = 'ai_training_allowed' | 'ai_evaluation_only' | 'no_ai_training';

export interface ListingLicenseDetails {
  code: 'standard' | 'custom';
  version: string;
  variant?: string | null;
  params: {
    ai_training: boolean;
    ai_use_mode?: 'ai_evaluation_only';
    source_sha256?: string;
  };
  summary: string[];
  full_text_url: string;
  download_url: string;
  sha256: string;
  // Optional for historical API responses; disclosure verifies the pinned hash before inferring 1.0.
  covenant_code?: string;
  covenant_version?: string;
  covenant_sha256: string;
  rider_sha256: string | null;
}

export interface PublicSourceReference {
  url: string;
  label: string;
  publisher: string;
  license_url: string;
  metadata_url: string;
  access_kind?: 'download' | 'instructions';
}

/** Count-only gateway groups from backend app/services/gateway_file_metadata.py. */
export interface FileBreakdownGroup {
  format: 'csv' | 'tsv' | 'jsonl' | 'parquet' | 'other';
  count: number;
  size_bytes: number;
}

/** Flag-off responses retain only the legacy name and optional trust field. */
export interface LegacyPublisher {
  display_name: string;
  trust_level?: string | null;
  schema_version?: null;
  kind?: 'marketplace';
}

export interface MarketplacePublisher {
  display_name: string;
  schema_version: 'seller-presentation-v1';
  kind: 'marketplace';
  name_source?: 'seller_supplied' | 'anonymous' | null;
  stripe_connected?: boolean | null;
  provider_observed_at?: string | null;
  completed_order_count?: number | null;
  seller_domain_verified?: boolean | null;
  // Seller-wide reputation is independent of listing.rating_avg/rating_count.
  seller_rating_count?: number | null;
  seller_rating_average?: number | null;
}

export interface SourcePublisher {
  display_name: string;
  schema_version: 'seller-presentation-v1';
  kind: 'reference' | 'generated_sample';
}

export type PublisherPublicInfo = LegacyPublisher | MarketplacePublisher | SourcePublisher;

export interface ListingDetail extends GeneratedSampleFields {
  available_locales?: string[] | null;
  active_locale?: string | null;
  verification_scope?: string | null;
  file_breakdown?: FileBreakdownGroup[] | null;
  public_reference?: PublicSourceReference | null;
  at_a_glance?: import('@/lib/api').ListingSummary | null;
  approved_presentation?: import('@/lib/publicPresentation').PublicPresentation;
  id: string;
  slug: string;
  share_card_url?: string | null;
  title: string;
  description: string;
  description_html?: string | null;
  short_description: string | null;
  summary?: string | null;
  publisher?: PublisherPublicInfo | null;
  pricing: {
    price: number;
    pricing_type: PricingType;
    subscription_price_monthly: number | null;
  };
  license: string | ListingLicenseDetails | null;
  license_status?: 'bound' | 'pending_seller_terms';
  license_provenance?: string | null;
  license_display?: import('@/lib/publicPresentation').LicenseDisplay | null;
  category: string;
  secondary_categories: string[] | null;
  tags: string[];
  task_category: string | null;
  domain_tags: string[] | null;
  schema_summary: {
    columns: string[] | null;
    column_count: number | null;
    sample_types: Record<string, string> | null;
  } | null;
  row_count: number | null;
  data_format: string | null;
  update_frequency: string | null;
  coverage: {
    temporal: string | null;
    spatial: string | null;
  } | null;
  privacy_score: number | null;
  privacy_scan_status: 'scanned' | 'not_scanned';
  searchability_score: number;
  trust_level: TrustLevel;
  is_accessible_for_free: boolean;
  view_count: number;
  inquiry_count: number;
  noindex: boolean;
  purchasable: boolean;
  purchase_hold_reason: string | null;
  created_at: string;
  updated_at: string | null;
  published_at: string | null;
  fulfillment_type: FulfillmentType;
  scan_findings: ScanFindings | null;
  jsonld: Record<string, unknown> | null;
}

// ============================================================================
// Search types — matches backend app/api/v1/endpoints/search.py
// ============================================================================

export interface SearchRequest {
  query: string;
  category?: string;
  min_price?: number;
  max_price?: number;
  min_privacy_score?: number;
  compliance_status?: string;
  fulfillment_type?: FulfillmentType | FulfillmentType[];
  limit?: number;
  offset?: number;
}

export interface SearchResultItem extends GeneratedSampleFields {
  license_display?: import('@/lib/publicPresentation').LicenseDisplay | null;
  license_status?: ListingDetail['license_status'] | null;
  public_reference?: PublicSourceReference | null;
  purchasable?: boolean;
  purchase_hold_reason?: string | null;
  id: string;
  title: string | null;
  slug: string;
  description: string | null;
  short_description: string | null;
  summary?: string | null;
  category: string;
  price: number;
  privacy_score: number | null;
  compliance_status: string | null;
  data_format: string | null;
  source_row_count: number | null;
  tags: string[] | null;
}

export interface ReviewedCatalogListing {
  id: string;
  slug: string;
  canonical_url: string;
  presentation_version: 'seller-listing-review-v3-authority-vector-v1';
  inventory_version: 'public-surface-inventory-v2';
  public_fields: {
    title?: string | null;
    description?: string | null;
    category?: string | null;
    price?: string | null;
    tags?: string | null;
    formats_available?: string[];
  };
  rendered_html: string;
  render_hash: string;
}

export interface PriceFacet {
  min: number;
  max: number;
  avg?: number;
}

export interface FacetInfo {
  categories: Record<string, number>;
  price: PriceFacet;
  formats?: Record<string, number>;
}

export type CoveredDiscoverySearchResult = ReviewedCatalogListing & {
  listing_language?: import('@/lib/i18n/listing-language').ListingLanguage | null;
};

export type DiscoverySearchResultItem = SearchResultItem & {
  listing_language?: import('@/lib/i18n/listing-language').ListingLanguage | null;
};

export interface SponsoredShelfItem {
  slot_position: 1 | 2;
  scope_type: 'global' | 'category';
  scope_key: string;
  disclosure_label: 'Sponsored';
  approved_public_label: string;
  approved_payer_label: string | null;
  period_start: string;
  period_end: string;
  match_explanation: string;
  why_seeing_this: { sponsor: string; payer: string; basis: string };
  listing: CoveredDiscoverySearchResult | DiscoverySearchResultItem;
  serve_token: string;
}

export interface SearchResponse {
  sponsored?: SponsoredShelfItem[];
  has_more?: boolean;
  next_cursor?: string | null;
  results: (SearchResultItem | ReviewedCatalogListing)[];
  total: number;
  query: string;
  facets: FacetInfo;
  fallback?: boolean;
  match_state?: 'direct_matches' | 'suggestions_only' | 'no_matches';
  suggested_query?: string | null;
  hint?: string | null;
}

// ============================================================================
// Stripe Connect types — matches backend app/api/v1/endpoints/connect.py
// ============================================================================

export interface StripeOnboardingResponse {
  url: string;
}

export interface StripeConnectStatus {
  payouts_enabled: boolean;
  details_submitted: boolean;
  charges_enabled?: boolean;
}

export interface StripeLoginLinkResponse {
  url: string;
}

// ============================================================================
// Seller dashboard types — matches backend app/api/v1/endpoints/seller.py
// ============================================================================

export type SellerOrderStatus =
  | 'created'
  | 'paid'
  | 'in_escrow'
  | 'pending_delivery'
  | 'delivered'
  | 'completed'
  | 'disputed'
  | 'resolved'
  | 'delivery_failed'
  | 'refunded'
  | 'cancelled';

export interface SellerStats {
  period: string;
  total_listings: number;
  total_views: number;
  total_inquiries: number;
  total_sales: number;
  period_sales: number;
  period_revenue_cents: number;
  period_revenue_display: string;
  pending_fulfillments: number;
  conversion_rate: number;
}

export interface SellerFinancials {
  total_revenue: number;
  pending_payouts: number;
  completed_payouts: number;
}

export interface SellerOrder {
  id: string;
  order_number: string;
  listing_id: string;
  listing_title: string;
  buyer_email: string;
  amount_cents: number;
  seller_amount_cents: number;
  status: SellerOrderStatus;
  needs_action: boolean;
  created_at: string | null;
  paid_at: string | null;
  delivered_at: string | null;
  completed_at: string | null;
  license_record_available?: boolean;
}

// ============================================================================
// Listing creation types
// ============================================================================

export interface CreateListingRequest {
  title?: string;
  description: string;
  short_description?: string;
  category: string;
  tags?: string[];
  price: number;
  pricing_type: PricingType;
  data_format?: string;
  source_row_count?: number;
  schema_info?: Record<string, string>;
  license?: string;
}

export interface UpdateListingRequest {
  status?: ListingStatus;
  title?: string;
  description?: string;
  short_description?: string;
  category?: string;
  tags?: string[];
  price?: number;
  pricing_type?: PricingType;
  data_format?: string;
  source_row_count?: number;
  schema_info?: Record<string, string>;
  license?: string;
}

// ============================================================================
// Seller Wizard types — AI enhancement & preview
// ============================================================================

export interface EnhanceResponse {
  title?: string;
  description?: string;
  short_description?: string;
  tags?: string[];
  category?: string;
  suggested_price?: number;
  pricing_type?: PricingType;
}

export interface SchemaColumn {
  name: string;
  type: string;
  pii_flag: boolean;
  description: string;
}

export interface ListingPreview {
  id: string;
  title?: string;
  description: string;
  short_description: string | null;
  category: string;
  tags: string[];
  price: number;
  pricing_type: PricingType;
  data_format: string | null;
  row_count: number | null;
  schema: SchemaColumn[];
  pii_score: number;
  compliance_frameworks: string[];
  compliance_status: ComplianceStatus;
  ai_generated_fields: string[];
}

export interface SellerListingItem {
  id: string;
  title?: string;
  status: ListingStatus;
  category: string;
  price: number;
  pricing_type: PricingType;
  view_count: number;
  created_at: string;
}

// ============================================================================
// Checkout types — matches backend app/api/v1/endpoints/checkout.py
// ============================================================================

export interface CheckoutCreateRequest {
  listing_id: string;
  version_id?: string;
  success_url?: string;
  cancel_url?: string;
  accept_license_sha256?: string;
  accept_covenant_sha256?: string;
  accept_rider_sha256?: string | null;
  authority_confirmed?: boolean;
  typed_name?: string;
  signer_title?: string;
  business_legal_name?: string;
  jurisdiction?: string;
  checkout_request_id?: string;
  handoff_token?: string;
  csrf?: string;
}

export interface LicenseAcceptanceFields {
  held_agreement_version?: string;
  held_agreement_sha256?: string;
  held_agreement_accepted?: true;
  accept_license_sha256: string;
  accept_covenant_sha256: string;
  accept_rider_sha256: string | null;
  authority_confirmed: true;
  typed_name: string;
  signer_title: string;
  business_legal_name: string;
  jurisdiction: string;
}

export interface CheckoutCreateResponse {
  checkout_url: string | null;
  session_id?: string;
  order_id?: string;
  order_number?: string;
  transaction_id?: string;
  card_quote?: Record<string, unknown>;
}

export interface CheckoutVerifyResponse {
  status: 'pending' | 'completed' | 'expired';
  order_id?: string;
  listing_title?: string;
  amount?: number;
  transaction_id?: string;
  tx_number?: string;
}

// ============================================================================
// Buyer order types — matches backend app/api/v1/endpoints/orders.py
// ============================================================================

export type OrderStatus =
  // Current backend wire values (schemas/order.py).
  | 'created'
  | 'paid'
  | 'in_escrow'
  | 'pending_delivery'
  | 'delivered'
  | 'completed'
  | 'disputed'
  | 'resolved'
  | 'delivery_failed'
  | 'partially_refunded'
  | 'refunded'
  | 'cancelled'
  // Legacy compatibility values; the current backend does not emit these.
  | 'pending_fulfillment'
  | 'fulfilled'
  | 'payment_failed';

export interface BuyerOrder {
  id: string;
  order_number?: string | null;
  listing_id: string;
  listing_title: string;
  seller_name: string | null;
  amount: number;
  status: OrderStatus;
  created_at: string;
  updated_at: string | null;
  access_expires_at?: string | null;
  access_expired?: boolean;
  purchased_version?: PurchasedVersion | null;
  newer_version_available?: boolean;
  license_record_available?: boolean;
}

export interface LicenseRecordIdentifiedParty {
  user_id: string;
  organization_id: string | null;
  party_type: string;
  legal_name: string;
  jurisdiction: string;
}

export interface LicenseRecordReferencedParty {
  role: 'buyer' | 'seller';
  reference: string;
}

export interface LicenseRecordLicenseDocument {
  code: string;
  version: string;
  params: Record<string, string | boolean>;
  text: string | null;
  pdf_source_sha256: string | null;
  sha256: string;
}

export interface LicenseRecordCovenantDocument {
  code: string;
  version: string;
  text: string;
  sha256: string;
}

export interface LicenseRecordRiderDocument {
  text: string;
  sha256: string;
}

export interface LicenseRecordLifecycleEvent {
  event_type: string;
  reason: string | null;
  actor_type: string | null;
  occurred_at: string;
  deletion_due_at: string | null;
  metadata: Record<string, unknown> | null;
}

interface LicenseRecordBase {
  acceptance_id: string;
  order: { id: string; number: string | null };
  listing: { id: string; title: string | null; version_id: string | null };
  license: LicenseRecordLicenseDocument;
  rider: LicenseRecordRiderDocument | null;
  covenant: LicenseRecordCovenantDocument;
  status: 'active' | 'terminated';
  identity_notice: string;
  lifecycle_events: LicenseRecordLifecycleEvent[];
  fulfilment_history: Array<{
    event_type: string;
    created_at: string;
    metadata: Record<string, unknown> | null;
  }>;
}

interface LicenseRecordSignatureBase {
  channel: string;
  authority_confirmed: boolean;
  accepted_at: string;
}

export type LicenseRecord = LicenseRecordBase & (
  | {
      buyer: LicenseRecordIdentifiedParty;
      seller: LicenseRecordReferencedParty & { role: 'seller' };
      signature: LicenseRecordSignatureBase & {
        typed_name: string | null;
        signer_title: string | null;
        principal_ref: string | null;
        credential_id: string | null;
      };
    }
  | {
      buyer: LicenseRecordReferencedParty & { role: 'buyer' };
      seller: LicenseRecordIdentifiedParty;
      signature: LicenseRecordSignatureBase;
    }
);

export interface LicenseDeletionConfirmation {
  status: 'confirmed';
  occurred_at: string;
}

export interface PurchasedPresentation {
  state: 'approved' | 'redacted' | 'unavailable';
  approval_id?: string | null;
  listing_version_id?: string | null;
  render_hash?: string | null;
  rendered_html?: string | null;
  notice?: string | null;
}

export interface BuyerOrderDetail extends BuyerOrder {
  auto_confirm_at?: string | null;
  confirmed_at?: string | null;
  purchased_presentation?: PurchasedPresentation | null;
  listing_notice?: string | null;
  delivery_access_state?: string | null;
  workspace_delivery?: boolean;
  buyer_id: string;
  seller_id: string;
  access_url?: string | null;
  download_count?: number;
}

export interface PurchasedVersion {
  version_id?: string;
  id?: string;
  version_label?: string;
  label?: string;
  published_at?: string;
  object_count?: number;
  total_size_bytes?: number;
  status?: ListingVersionStatus | string;
}

export interface OrderEvent {
  id: string;
  event_type: string;
  description?: string | null;
  created_at: string;
}

export interface OrderAccessResponse {
  /** Existing server closure decision; delivery and transport limits also apply. */
  access_open?: boolean;
  order_id?: string;
  is_delivered?: boolean;
  is_revoked?: boolean;
  downloads_remaining?: number | null;
  message?: string;
  delivery_type?: 'reference';
  can_download?: boolean;
  download_urls?: Array<{ url: string; filename?: string | null; expires_at?: string | null }>;
}

// ============================================================================
// Transaction types — matches backend app/api/v1/endpoints/transactions.py
// ============================================================================

export type TransactionStatus =
  | 'initiated'
  | 'quoted'
  | 'accepted'
  | 'checkout_pending'
  | 'paid'
  | 'fulfilling'
  | 'delivered'
  | 'confirmed'
  | 'settled';

export interface Transaction {
  id: string;
  order_id: string | null;
  tx_number: string;
  status: TransactionStatus;
  buyer_type: string;
  amount_cents: number;
  currency: string;
  platform_fee_cents: number;
  seller_amount_cents: number;
  listing_title?: string;
  seller_name?: string;
  created_at: string;
  updated_at: string;
  paid_at: string | null;
  delivered_at: string | null;
  settled_at: string | null;
  events?: TransactionEvent[];
}

export interface TransactionEvent {
  id: string;
  event_type: string;
  actor_type: string;
  from_status: string | null;
  to_status: string | null;
  created_at: string;
}

export interface DeliverRequest {
  proof_type: string;
  notes?: string;
}

// ============================================================================
// Conversation / Inquiry types — matches backend InquiryService
// ============================================================================

export type MessageRole = 'buyer' | 'seller' | 'allai' | 'system';

export type ConversationStatus =
  | 'auto_answered'
  | 'escalated'
  | 'awaiting_seller'
  | 'seller_replied'
  | 'awaiting_buyer'
  | 'closed'
  | 'resolved';

export interface ConversationMessage {
  id: string;
  /** Native inquiry records use inquiry_id; legacy widget records use conversation_id. */
  inquiry_id?: string;
  conversation_id?: string;
  role: MessageRole;
  was_filtered?: boolean;
  content: string;
  created_at: string;
}

export interface ConversationListItem {
  id: string;
  listing_id: string;
  listing_title: string;
  status: ConversationStatus;
  last_message_at: string;
  last_message_preview: string | null;
  unread_by_buyer: number;
  unread_by_seller: number;
  created_at: string;
}

export interface ConversationDetail {
  id: string;
  listing_id: string;
  listing_title: string;
  buyer_id: string | null;
  seller_id: string | null;
  status: ConversationStatus;
  last_message_at: string | null;
  unread_by_buyer: number;
  unread_by_seller: number;
  messages: ConversationMessage[];
  created_at: string;
}

// ============================================================================
// Data Request types — matches backend app/schemas/data_request.py
// ============================================================================

export type DataRequestStatus = 'draft' | 'open' | 'matched' | 'responses_received' | 'fulfilled' | 'closed' | 'expired';
export type DataRequestUrgency = 'low' | 'normal' | 'high' | 'urgent';
export type RequestPublicationDecision = 'eligible' | 'action_required' | 'needs_review' | 'ineligible';
export type RequestPublicationCheckOutcome = 'clean' | 'contact_or_personal_data' | 'rejected' | 'uncertain' | 'unavailable';
export type RequestPublicationRetryStage = 'none' | 'fast_retry' | 'recovery_probe';
export type RequestPublicationReason =
  | 'eligible'
  | 'email_verification_required'
  | 'public_consent_required'
  | 'public_content_changed'
  | 'contact_or_personal_data_detected'
  | 'automated_check_unavailable'
  | 'safety_uncertain'
  | 'synthetic_identity'
  | 'moderation_rejected'
  | 'consent_withdrawn'
  | 'request_not_open'
  | 'request_expired';

export interface DataRequestListItem {
  is_sample?: boolean;
  id: string;
  slug: string | null;
  title?: string;
  description: string;
  categories: string[];
  urgency: DataRequestUrgency;
  price_range_min: number | null;
  price_range_max: number | null;
  currency: string;
  status: DataRequestStatus;
  response_count?: number;
  buyer_display_name: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface RequestPublicationBinding {
  revision: string;
  render_digest: string;
  screening_policy_version: string;
}

export type RequestPublicationPreparation =
  | { status: 'unprepared' | 'preparing' | 'correction_required' | 'approved' }
  | {
      status: 'preview_ready';
      binding: RequestPublicationBinding;
      public_content_hash: string;
      policy_version: string;
      presentation: {
        language: string;
        slug: string;
        fields: { label: string; value: string }[];
      };
    };

export interface DataRequestDetail extends DataRequestListItem {
  publication_preparation?: RequestPublicationPreparation | null;
  draft_fields?: Pick<DataRequestDetail,
    'title' | 'description' | 'categories' | 'format_preferences' | 'regulatory_requirements' | 'provenance_requirements'
  > | null;
  response_refusal?: string | null;
  format_preferences: string[];
  regulatory_requirements?: string[];
  provenance_requirements: string | null;
  published_at: string | null;
  expires_at?: string | null;
  jsonld?: Record<string, unknown>;
  indexing?: { index: boolean; robots: string };
  buyer_id: string;
  public_consent_status?: 'required' | 'consented' | 'withdrawn';
  public_consent_at?: string | null;
  public_consent_policy_version?: string | null;
  required_public_consent_policy_version?: string;
  public_content_hash?: string | null;
  publication_decision?: RequestPublicationDecision;
  publication_reason?: RequestPublicationReason;
  publication_decision_version?: number;
  publication_next_action?: string;
  publication_check_outcome?: RequestPublicationCheckOutcome | null;
  publication_checked_at?: string | null;
  publication_retry_count?: number;
  publication_retry_at?: string | null;
  publication_retry_stage?: RequestPublicationRetryStage;
}

export interface CreateDataRequestPayload {
  title?: string;
  description: string;
  categories?: string[];
  format_preferences?: string[];
  regulatory_requirements?: string[];
  price_range_min?: number;
  price_range_max?: number;
  currency?: string;
  urgency?: DataRequestUrgency;
  provenance_requirements?: string;
}

export interface DataRequestResponse {
  id: string;
  request_id: string;
  responder_id?: string;
  client_response_id?: string | null;
  proposal: string;
  proposed_price: number | string | null;
  timeline?: string | null;
  proposed_timeline?: string | null;
  status: string;
  created_at: string;
  updated_at: string | null;
}

// S1791 seller-session gateway verification contracts.
export interface GatewayVerificationDescription {
  domain_class: 'education_learning' | 'software_technology' | 'business_finance' | 'health_life_sciences' | 'public_social' | 'physical_environment';
  record_granularity: 'entity' | 'event' | 'measurement' | 'document' | 'relationship' | 'aggregate';
  temporal_scope: 'current_snapshot' | 'historical_period' | 'time_series' | 'mixed_periods' | 'not_time_based';
  update_cadence: 'one_time' | 'irregular' | 'continuous' | 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly';
  intended_use_tags: Array<'analysis_reporting' | 'research_education' | 'machine_learning' | 'benchmarking' | 'reference_lookup' | 'operations_planning'>;
  known_limitation_tags: Array<'incomplete_coverage' | 'missing_values' | 'estimated_fields' | 'historical_cutoff' | 'sampled_source' | 'known_duplicates' | 'source_defined_categories'>;
}
export interface GatewayVerificationProbeCommand {
  confirm: true;
  preview_requested: boolean;
  idempotency_key: string;
}
export interface GatewayVerificationProbe {
  verification_scope?: string | null;
  probe_id: string;
  state: 'queued' | 'complete' | 'refused';
  quote_id?: string | null;
  refusal?: string | null;
  maximum_hold_usd?: string | null;
}
export interface GatewayVerificationStartCommand {
  quote_id: string;
  idempotency_key: string;
  d6_description: GatewayVerificationDescription;
  preview_requested: boolean;
  publication_terms_acknowledged: true;
  corpus_consent_acknowledged: true;
}
export type GatewayVerificationAction = 'cancel' | 'publish' | 'decline' | 'withdraw';
export interface GatewayVerificationLifecycleCommand {
  verification_id: string;
  listing_id: string;
  source_handle_id: string;
  requested_action: GatewayVerificationAction;
  confirm: true;
}
export interface GatewayVerificationEpoch {
  verification_scope?: string | null;
  listing_id?: string;
  source_handle_id?: string;
  findings?: SellerScanFindings | null;
  verification_id: string;
  state: 'CREATED' | 'QUOTED' | 'AUTHORIZING' | 'AUTHORIZED' | 'SCANNING_LOCAL' | 'NARRATING_CLOUD' | 'CAPTURE_PENDING' | 'CAPTURE_RECONCILING' | 'CAPTURED' | 'PUBLISHED' | 'DECLINED' | 'WITHDRAWN' | 'SUPERSEDED' | 'AUTH_FAILED' | 'CANCELLED_VOIDED' | 'FAILED_VOIDED' | 'CAPTURE_FAILED';
  authorization_usd: string | null;
  captured_usd: string | null;
  result_available: boolean;
  publication_allowed: boolean;
  reconciliation_required: boolean;
  narrative: string | null;
  listing_claim_comparison: string | null;
  withdrawn_at_utc: string | null;
}

export interface ConversationReplyAck {
  success: boolean;
  message_id: string;
  filtered: boolean;
  mediation_disclosure?: string | null;
}

export interface ConversationPollResponse {
  new_messages: ConversationMessage[];
  inquiry_status: ConversationStatus;
  has_more: boolean;
}
