import type { LicenseSelection } from './listingLicenses';
import type { ConfirmationKey, ListingApprovalV1, ListingApprovalV3 } from './sellerListingReview';

/** Backend PR #1063, 117f3468b86c4dbb0679a82cbf4300376b28a11c.
 * C0 contracts only: no endpoint calls or rollout activation.
 */
export const LISTING_AUTHORITY_CONTRACT_VERSION = 'listing-authority-v1' as const;
export type ListingAuthorityContractVersion = typeof LISTING_AUTHORITY_CONTRACT_VERSION;
export const NO_ORGANISATION = 'none (not on ai.market)' as const;

/** Checks only the version token, never validates an entire binding or proves coverage. */
export function isListingAuthorityContractVersion(value: unknown): value is ListingAuthorityContractVersion {
  return value === LISTING_AUTHORITY_CONTRACT_VERSION;
}

/** Absent/null references preserve uncovered records; they never imply consent. */
export interface ListingAuthorityReferences {
  authority_import_id?: string | null;
  authority_version_id?: string | null;
}

export interface AuthoritySubject {
  kind: 'organisation' | 'seller_none';
  id: string;
}

export interface NativeAttestation {
  pack_id: string;
  source_revision: number;
  commitment: string;
  reviewed: true;
}

export interface PurchaserConfirmation {
  gateway_metadata_revision: number;
  view_hash: string;
  confirmed: true;
}

/** UUID/digest/revision constraints and binding consistency are validated by the server. */
export interface AuthorityBinding {
  contract_version: ListingAuthorityContractVersion;
  seller_id: string;
  organisation_id: string | null;
  provenance_id: string;
  pack_id: string;
  source_kind: 'gateway' | 'bucket';
  source_revision: number;
  delivery_revision: number;
  native_commitment: string;
  file_hash_set_commitment?: string | null;
  bucket_selection_fingerprint?: string | null;
  public_fields_hash: string;
  render_hash: string;
  presentation_version: string;
  native_attestation: NativeAttestation;
  purchaser_confirmation?: PurchaserConfirmation | null;
  legal_identity_id: string;
  license_selection: LicenseSelection | null;
  policy_revision: number;
  stop_generation: number;
  version_stop_sequence: number;
}

export type AuthorityStatementVariant = 'organisation_authorised' | 'own_data' | 'estate_mandate_authorised';

interface CoveredApprovalFields {
  authority_binding_hash: string;
  organisation_authority_confirmed: true;
  authority_statement_variant: AuthorityStatementVariant;
}

export type CoveredApprovalV1 = Omit<ListingApprovalV1, 'confirmation_version'> & CoveredApprovalFields & {
  confirmation_version: 'seller-listing-confirmation-v1-authority-v1';
};

// Distribute over the sample choice so member_files always requires its true tick.
export type CoveredApprovalV3 = (ListingApprovalV3 extends infer Choice
  ? Choice extends ListingApprovalV3 ? Omit<Choice, 'confirmation_version'> : never
  : never) & CoveredApprovalFields & {
  confirmation_version: 'seller-listing-confirmation-v3-authority-v1';
};
export type CoveredApproval = CoveredApprovalV1 | CoveredApprovalV3;
export type ListingApproval = ListingApprovalV1 | ListingApprovalV3 | CoveredApproval;
export type CoveredConfirmationVersion = CoveredApproval['confirmation_version'];

/** Version discrimination only. Unknown versions are neither covered nor uncovered. */
export function isCoveredConfirmationVersion(value: unknown): value is CoveredConfirmationVersion {
  return value === 'seller-listing-confirmation-v1-authority-v1' ||
    value === 'seller-listing-confirmation-v3-authority-v1';
}

/** Intentionally excludes legacy seller-listing-confirmation-v2; must not gate the legacy v2 reader path. */
export function isUncoveredConfirmationVersion(value: unknown): value is ListingApprovalV1['confirmation_version'] | ListingApprovalV3['confirmation_version'] {
  return value === 'seller-listing-confirmation-v1' || value === 'seller-listing-confirmation-v3';
}

export function isCoveredApproval(value: ListingApproval): value is CoveredApproval {
  return isCoveredConfirmationVersion(value.confirmation_version);
}

/** Server statement_snapshot wire shape. No organisation name is collected.
 * statement is the exact server-supplied sentence, never client-authored authority.
 */
export type AuthorityStatementSnapshot = {
  statement: string;
  confirmation_version: CoveredConfirmationVersion;
} & (
  | { organisation: string; variant: 'organisation_authorised' }
  | { organisation: typeof NO_ORGANISATION; variant: 'own_data' | 'estate_mandate_authorised' }
);

/** Discriminates the required explicit organisation_id in a server binding.
 * A no-org seller may choose either statement, without an organisation name.
 */
export type BoundOrganisationAuthority = {
  organisation_id: string;
  authority_statement_variant: 'organisation_authorised';
};
export type NoOrganisationAuthority = {
  organisation_id: null;
  organisation: typeof NO_ORGANISATION;
  authority_statement_variant: AuthorityStatementVariant;
};
/** Client-side helper combining binding organisation_id and snapshot organisation, not a backend wire shape. */
export type AuthorityStatementContext = BoundOrganisationAuthority | NoOrganisationAuthority;

/** covered_confirmation_contract output; sentences always come from the server. */
export interface CoveredConfirmationContract {
  version: CoveredConfirmationVersion;
  statements: Partial<Record<ConfirmationKey, string>>;
  authority_statement_variants: Partial<Record<AuthorityStatementVariant, string>>;
}

export interface PolicyUpdate {
  contract_version: ListingAuthorityContractVersion;
  expected_revision: number;
  idempotency_key: string;
  listing_enabled: boolean;
  approval_required: boolean;
}

export interface CompanyDecision {
  contract_version: ListingAuthorityContractVersion;
  decision: 'approve' | 'refuse' | 'withdraw';
  expected_binding_hash: string;
  expected_policy_revision: number;
  idempotency_key: string;
}

export interface ReviewConfirmation {
  contract_version: ListingAuthorityContractVersion;
  authority_version_id: string;
  expected_binding_hash: string;
  idempotency_key: string;
  confirmed: true;
}

/** Gate 2 C3 discriminants; C0 adds no error mapping or fallback behavior. */
export type ListingAuthorityConflictCode =
  | 'AUTHORITY_CONFIRMATION_REQUIRED'
  | 'AUTHORITY_LISTING_STOPPED'
  | 'AUTHORITY_REVIEW_STALE';

export type ListingAuthorityError =
  | { status: 409; code: ListingAuthorityConflictCode }
  // The spec defines a status only for this case, not a backend wire code.
  | { status: 503; kind: 'enforcement_unavailable' };

export const ESTATE_PRESENTATION = 'seller-listing-review-v3-authority-estate-v1';
export const ESTATE_INVENTORY = 'public-surface-inventory-estate-v1';
export const ESTATE_ATTESTATION = 'The seller attests: this estate ZIP contains reviewed derived text, table values, a data card and a member index. It contains no original source files or vectors.';

export function isEstateCapability(value: {
  import_enabled?: boolean;
  contract_version?: string;
  handoff_versions?: number[];
  estate_import_enabled?: boolean;
  estate_presentation_version?: string;
  estate_inventory_version?: string;
}) {
  return value.import_enabled === true && value.contract_version === LISTING_AUTHORITY_CONTRACT_VERSION &&
    value.estate_import_enabled === true && Array.isArray(value.handoff_versions) &&
    value.handoff_versions.includes(1) && value.handoff_versions.includes(2) &&
    value.estate_presentation_version === ESTATE_PRESENTATION && value.estate_inventory_version === ESTATE_INVENTORY;
}

export const ESTATE_FORMATS = ['txt', 'md', 'markdown', 'html', 'htm', 'docx', 'pptx', 'xlsx', 'csv', 'eml', 'mbox', 'pdf', 'png', 'jpg', 'jpeg', 'tif', 'tiff'] as const;
export const ESTATE_FINDINGS = ['person', 'email', 'phone', 'national_id', 'iban', 'address'] as const;
export const ESTATE_ROLES = ['administrator', 'liquidator', 'trustee', 'broker'] as const;

export interface EstateCard {
  version: 1;
  description: string;
  source_description: string;
  document_count: number;
  table_count: number;
  derived_bytes: number;
  date_from?: string | null;
  date_until?: string | null;
  formats: (typeof ESTATE_FORMATS)[number][];
  scan_outcome: 'no_findings' | 'findings_reviewed';
  finding_categories: (typeof ESTATE_FINDINGS)[number][];
  findings: number;
  redactions: number;
  exclusions: number;
  retentions: number;
  csv_transform_rule: 'formula-apostrophe-v1';
  csv_transform_count: number;
  role: (typeof ESTATE_ROLES)[number];
  authority_statement: string;
  authority_document_sha256: string;
}

export type EstateArtifact = { size: number; sha256: string };
export type EstateSample = { mode: 'none' } | (EstateArtifact & { mode: 'standalone'; name: 'sample.txt' | 'sample.csv' });
export interface EstatePublishedMandate {
  authority_document_sha256: string;
  estate_zip_sha256: string;
  effective_deadline: string;
  open_ended: boolean;
  expired: boolean;
}

export function estateSellerConfirmation(input: {
  draftId: string;
  requestId: string;
  reviewHash: string;
  renderHash: string;
  bindingHash: string;
  authorityConfirmed: boolean;
  variants: Partial<Record<AuthorityStatementVariant, string>>;
  license?: LicenseSelection;
}): CoveredApproval {
  const {draftId, requestId, reviewHash, renderHash, bindingHash, authorityConfirmed, variants, license} = input;
  const variant = variants.estate_mandate_authorised === 'I am authorised under the reviewed mandate to sell the data covered by this listing.'
    && !variants.organisation_authorised ? 'estate_mandate_authorised'
    : variants.organisation_authorised === 'I am authorised to sell this for my organisation'
      && !variants.estate_mandate_authorised ? 'organisation_authorised' : null;
  if (authorityConfirmed !== true || !variant || variants.own_data || license && license.kind !== 'standard')
    throw new Error('AUTHORITY_REVIEW_REQUIRED');
  const common = {
    draft_id: draftId, request_id: requestId, review_hash: reviewHash, render_hash: renderHash, authority_binding_hash: bindingHash,
    authority_statement_variant: variant, organisation_authority_confirmed: true, ownership_confirmed: true,
    privacy_confirmed: true, public_disclosure_confirmed: true, sample_decision: 'none',
  } as const;
  return license ? {...common, confirmation_version: 'seller-listing-confirmation-v3-authority-v1',
    license_selection: license, price_confirmed: true, license_confirmed: true, covenant_authority_confirmed: true}
    : {...common, confirmation_version: 'seller-listing-confirmation-v1-authority-v1', price_license_confirmed: true};
}

export async function confirmEstateSeller(
  versionId: string,
  purchaser: boolean,
  body: CoveredApproval,
  signal: AbortSignal,
) {
  const {nativeWrite} = await import('./connector-seller-settings');
  const {sameLicenseSelection} = await import('./sellerListingReview');
  if (purchaser) return {gateway: await nativeWrite<{authority_version_id: string; binding_hash: string}>(
    `/listing-authority/versions/${encodeURIComponent(versionId)}/confirm-seller`, body, signal)};
  const approval = await nativeWrite<import('./sellerListingReview').ApprovalReceipt>('/seller-workspace/listing-approval', body, signal);
  if (!approval.id || approval.review_hash !== body.review_hash || approval.render_hash !== body.render_hash ||
      approval.sample_decision !== 'none' || ('license_selection' in body && !sameLicenseSelection(approval.license_selection, body.license_selection)))
    throw new Error('AUTHORITY_ENFORCEMENT_UNAVAILABLE');
  return {approval: {...approval, draft_id: body.draft_id ?? undefined}};
}

export interface EstatePublicPresentation {
  id: string;
  slug: string;
  public_fields: Record<string, unknown> & {title: string; description: string; price: string | number};
}

export function readEstatePresentation(value: unknown): EstatePublicPresentation | null {
  const projection = value as {id?: unknown; slug?: unknown; presentation_version?: unknown;
    inventory_version?: unknown; public_fields?: EstatePublicPresentation['public_fields']} | null;
  if (projection?.presentation_version !== ESTATE_PRESENTATION) return null;
  const fields = projection.public_fields;
  if (projection.inventory_version !== ESTATE_INVENTORY || typeof projection.id !== 'string' ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(projection.id) ||
      typeof projection.slug !== 'string' || typeof fields?.title !== 'string' ||
      typeof fields.description !== 'string' || fields.seller_attestation !== ESTATE_ATTESTATION ||
      (typeof fields.price !== 'number' && (typeof fields.price !== 'string' || !/^\d+(?:\.\d{1,2})?$/.test(fields.price))) ||
      !Number.isFinite(Number(fields.price)) || Number(fields.price) < 0)
    throw new Error('Estate listing presentation could not be verified');
  return {id: projection.id, slug: projection.slug, public_fields: fields};
}
