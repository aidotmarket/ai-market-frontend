import {refuseCorrectionFields, refusePlatformCorrection} from '@/lib/publicPresentation';
import axios from 'axios';
import {nativeRead,nativeWrite,uuid} from './connector-seller-settings';
import { api } from './client';
import {isEdition, workspaceEditionsEnabled, type Edition} from '@/lib/workspaceEditions';
import type { SampleAmendmentDraft, ListingDraftContent, SavedListingDraft } from './sellerListingDraft';
import {isCompleteLicenseSelection,isSignableLicenseSelection,type LicenseSelection} from './listingLicenses';
import type { ListingAuthorityReferences } from './listingAuthority';
export const CONFIRMATION_KEYS = ['ownership_confirmed', 'privacy_confirmed', 'price_license_confirmed', 'public_disclosure_confirmed'] as const;
export const LICENSE_CONFIRMATION_KEYS = ['ownership_confirmed', 'privacy_confirmed', 'price_confirmed', 'license_confirmed', 'covenant_authority_confirmed', 'public_disclosure_confirmed'] as const;
export const SAMPLE_AMENDMENT_CONFIRMATION = 'seller-listing-confirmation-v6';
export const LISTING_CONFIRMATION_V4 = 'seller-listing-confirmation-v4';
const WORKSPACE_SAMPLE_CONFIRMATION = 'seller-listing-confirmation-v5';
const LICENSE_CONFIRMATION_KEYS_V4 = LICENSE_CONFIRMATION_KEYS.filter(key=>key!=='covenant_authority_confirmed');
export type ConfirmationKey = typeof CONFIRMATION_KEYS[number] | typeof LICENSE_CONFIRMATION_KEYS[number] | 'sample_files_confirmed' | 'sample_size_only_confirmed';
export interface ReviewSampleFile { index: number; sha256: string; key_basename: string; size: number }
export type SampleStatus = 'not_selected' | {state:'selected';files:ReviewSampleFile[]};
export interface SamplePreviewChoice {
  enabled: boolean;
  consent_revision: number;
  grant_ids: string[];
  profile: 'claude' | null;
}

type AmendmentMember = Pick<ReviewSampleFile, 'index' | 'sha256'> & {asset_id: string};
const isAmendmentMember = (member: AmendmentMember) => member && Number.isSafeInteger(member.index) && member.index >= 0 &&
  uuid(member.asset_id) && typeof member.sha256 === 'string' && /^[a-f0-9]{64}$/.test(member.sha256);
type SampleAmendmentBinding = {
  purpose: 'sample_amendment';
  state_action_id: string;
  decision: 'none' | 'member_files';
  before: AmendmentMember[];
  after: AmendmentMember[];
  ai_preview: SamplePreviewChoice;
};
type AmendmentFile = ReviewSampleFile & {state: 'available'; binding: 'etag_md5' | 'size_only'};
type SampleChanges = {retained: number[]; added_or_replaced: number[]; removed: number[]};

export interface ApprovalReceipt extends ListingAuthorityReferences {
  draft_id?: string;
  base_listing_version_id?: string | null;
  listing_id?: string | null;
  sample_amendment?: SampleAmendmentBinding;
  new_edition?: Edition;
  source_hash?: string;
  id: string; review_hash: string; render_hash: string; draft_version: number; source_version: number;
  approved_at: string; sample_decision: 'none' | 'member_files';
  license_selection?: LicenseSelection;
  covenant_confirmed_at?: string | null;
}
export interface ListingReview extends ListingAuthorityReferences {
  draft_id?: string;
  listing_id?: string | null;
  base_listing_version_id?: string | null;
  fields: Pick<ListingDraftContent, 'title' | 'description' | 'category' | 'tags' | 'price' | 'license' | 'listing_language'>;
  draft_version: number; source_version: number; presentation_version: string; review_hash: string;
  missing_fields: string[]; approval_available: boolean; sample_status?: SampleStatus;
  sample_amendment?: SampleAmendmentBinding;
  new_edition?: Edition;
  sample_decision?: 'none' | 'member_files'; sample_object_indices?: number[];
  rendered_html: string; render_hash: string;
  confirmation_version: 'seller-listing-confirmation-v1' | 'seller-listing-confirmation-v2' | 'seller-listing-confirmation-v3' | typeof LISTING_CONFIRMATION_V4 | typeof WORKSPACE_SAMPLE_CONFIRMATION | typeof SAMPLE_AMENDMENT_CONFIRMATION;
  confirmation_statements: Partial<Record<ConfirmationKey,string>>;
  license_selection?: LicenseSelection;
  covenant_confirmed_at?: string | null;
  approval?: ApprovalReceipt | null;
  source_hash: string;
  source_page?: ReviewSourcePage | null;
}
export interface SampleAmendmentReview extends ListingReview {
  purpose: 'sample_amendment';
  sample_amendment: SampleAmendmentBinding;
  sample_files: AmendmentFile[];
  sample_changes: SampleChanges;
}

/** Existing uncovered wire contracts; every required tick stays literal true. */
export interface ListingApprovalBase {
  draft_id?: string | null;
  csrf?: string | null;
  request_id: string;
  review_hash: string;
  render_hash: string;
  ownership_confirmed: true;
  privacy_confirmed: true;
  public_disclosure_confirmed: true;
}

export type ListingApprovalV1 = ListingApprovalBase & {
  confirmation_version: 'seller-listing-confirmation-v1';
  sample_decision: 'none';
  price_license_confirmed: true;
};

export type ListingApprovalSampleChoice =
  | { sample_decision: 'none'; sample_files_confirmed?: null }
  | { sample_decision: 'member_files'; sample_files_confirmed: true };

export type ListingApprovalV3 = ListingApprovalBase & ListingApprovalSampleChoice & {
  confirmation_version: 'seller-listing-confirmation-v3';
  license_selection: LicenseSelection;
  price_confirmed: true;
  license_confirmed: true;
  covenant_authority_confirmed: true;
};

function usesWorkspaceSampleContract(review: ListingReview) {
  return review.confirmation_version === WORKSPACE_SAMPLE_CONFIRMATION ||
    review.confirmation_version === SAMPLE_AMENDMENT_CONFIRMATION;
}

export function reviewConfirmationKeys(review:ListingReview):ConfirmationKey[] {
  const keys=(review.confirmation_version===LISTING_CONFIRMATION_V4 ||
    usesWorkspaceSampleContract(review) && review.license_selection) ? LICENSE_CONFIRMATION_KEYS_V4 :
    review.license_selection ? LICENSE_CONFIRMATION_KEYS : CONFIRMATION_KEYS;
  return [...keys,...(review.sample_decision==='member_files' ? ['sample_files_confirmed' as const] : []),
    ...(review.confirmation_version===SAMPLE_AMENDMENT_CONFIRMATION && review.confirmation_statements.sample_size_only_confirmed
      ? ['sample_size_only_confirmed' as const] : [])];
}

export interface ReviewSourcePage {
  review_hash: string; source_version: number; source_hash: string;
  offset: number; page_size: number; total_count: number; total_size_bytes: number;
  files: Array<{key: string; size: number; etag: string; version_id: string | null}>;
  next_cursor: string | null;
}
export function sameLicenseSelection(left?: LicenseSelection | null, right?: LicenseSelection | null): boolean {
  if (!left || !right) return !left && !right;
  return left.kind === right.kind && left.version === right.version &&
    left.identity_version === right.identity_version &&
    left.ai_training === right.ai_training &&
    Object.hasOwn(left, 'ai_use_mode') === Object.hasOwn(right, 'ai_use_mode') && left.ai_use_mode === right.ai_use_mode &&
    left.license_document_id === right.license_document_id &&
    left.license_sha256 === right.license_sha256 && left.rider_sha256 === right.rider_sha256 &&
    left.covenant_code === right.covenant_code && left.covenant_version === right.covenant_version &&
    left.covenant_sha256 === right.covenant_sha256 &&
    !!left.seller_acceptance && !!right.seller_acceptance &&
    left.seller_acceptance.signer_name === right.seller_acceptance.signer_name &&
    left.seller_acceptance.signer_title === right.seller_acceptance.signer_title &&
    left.seller_acceptance.authority_confirmed === right.seller_acceptance.authority_confirmed;
}
function verifySourcePage(page: ReviewSourcePage, review: ListingReview, offset: number) {
  if (!page || page.review_hash !== review.review_hash || page.source_version !== review.source_version ||
      page.source_hash !== review.source_hash || !/^[a-f0-9]{64}$/.test(page.source_hash) ||
      page.offset !== offset || !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(page.page_size) || page.page_size < 1 || page.page_size > 1000 ||
      !Number.isSafeInteger(page.total_count) || page.total_count < 1 || page.total_count > 50000 ||
      !Number.isSafeInteger(page.total_size_bytes) || page.total_size_bytes < 0 ||
      !Array.isArray(page.files) || page.files.length < 1 || page.files.length > page.page_size ||
      offset + page.files.length > page.total_count ||
      page.files.some(file => typeof file.key !== 'string' || !file.key || file.key.length > 1024 ||
        !Number.isSafeInteger(file.size) || file.size < 0 || typeof file.etag !== 'string' || !file.etag || file.etag.length > 256 ||
        (file.version_id !== null && (typeof file.version_id !== 'string' || file.version_id.length > 1024))) ||
      new Set(page.files.map(file => JSON.stringify([file.key, file.version_id]))).size !== page.files.length ||
      page.files.reduce((sum, file) => sum + file.size, 0) > page.total_size_bytes ||
      (offset + page.files.length < page.total_count ?
        typeof page.next_cursor !== 'string' || !page.next_cursor || page.next_cursor.length > 512 : page.next_cursor !== null) ||
      new TextEncoder().encode(JSON.stringify(page.files)).length > 256000 ||
      (review.source_page && (page.total_count !== review.source_page.total_count ||
        page.total_size_bytes !== review.source_page.total_size_bytes || page.page_size !== review.source_page.page_size)))
    throw new Error('Saved review files could not be verified');
}
export async function readReviewSourcePage(review: ListingReview, cursor: string, offset: number, signal: AbortSignal): Promise<ReviewSourcePage> {
  const page: ReviewSourcePage = (await api.get('/seller-workspace/listing-review/files', {params:{cursor,...(review.draft_id ? {draft_id:review.draft_id} : {})}, signal})).data;
  verifySourcePage(page, review, offset);
  if (signal.aborted) throw new Error('Saved review files could not be verified');
  return page;
}
async function verifyReviewRender(review: ListingReview, signal: AbortSignal) {
  if ((review.presentation_version !== 'seller-listing-review-v2' && review.presentation_version !== 'seller-listing-review-v3' && review.presentation_version !== 'seller-listing-review-v4') || typeof review.rendered_html !== 'string' ||
      !/^[a-f0-9]{64}$/.test(review.render_hash)) throw new Error('Saved review could not be verified');
  const bytes = new TextEncoder().encode(review.rendered_html);
  if (bytes.length > 100000) throw new Error('Saved review could not be verified');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
  if (hash !== review.render_hash || signal.aborted) throw new Error('Saved review could not be verified');
}

function samePreviewChoice(left: SamplePreviewChoice, right: SamplePreviewChoice) {
  return Array.isArray(left?.grant_ids) && left.enabled === right.enabled && left.consent_revision === right.consent_revision &&
    left.profile === right.profile && JSON.stringify(left.grant_ids) === JSON.stringify([...right.grant_ids].sort());
}

function sameAmendmentFiles(left: SampleAmendmentBinding, right: SampleAmendmentBinding) {
  const membersMatch = (actual: AmendmentMember[], expected: AmendmentMember[]) =>
    Array.isArray(actual) && actual.length === expected.length && actual.every((member, index) =>
      member?.index === expected[index].index && member.asset_id === expected[index].asset_id &&
      member.sha256 === expected[index].sha256);
  return !!left && !!right && left.purpose === right.purpose && left.state_action_id === right.state_action_id &&
    left.decision === right.decision &&
    membersMatch(left.before, right.before) && membersMatch(left.after, right.after);
}

function sameAmendmentBinding(left: SampleAmendmentBinding, right: SampleAmendmentBinding) {
  return sameAmendmentFiles(left, right) && samePreviewChoice(left.ai_preview, right.ai_preview);
}

export function canApproveReviewLicense(review: ListingReview): boolean {
  const selection = review.license_selection;
  if (!selection) return review.confirmation_version !== LISTING_CONFIRMATION_V4;
  return review.confirmation_version === SAMPLE_AMENDMENT_CONFIRMATION
    ? isCompleteLicenseSelection(selection)
    : isSignableLicenseSelection(selection);
}

function bindAmendmentApproval(receipt: ApprovalReceipt, review: ListingReview): ApprovalReceipt {
  refuseCorrectionFields(receipt);
  if (receipt.license_selection != null) refusePlatformCorrection(receipt.license_selection);
  if (!uuid(receipt.id) || typeof receipt.approved_at !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(receipt.approved_at) ||
      !Number.isFinite(Date.parse(receipt.approved_at)) ||
      receipt.review_hash !== review.review_hash || receipt.render_hash !== review.render_hash ||
      receipt.draft_version !== review.draft_version || receipt.source_version !== review.source_version ||
      receipt.sample_decision !== review.sample_decision ||
      (receipt.draft_id !== undefined && receipt.draft_id !== review.draft_id) ||
      (receipt.listing_id !== undefined && receipt.listing_id !== review.listing_id) ||
      (receipt.base_listing_version_id !== undefined && receipt.base_listing_version_id !== review.base_listing_version_id) ||
      (receipt.source_hash !== undefined && receipt.source_hash !== review.source_hash) ||
      (receipt.authority_import_id != null && receipt.authority_import_id !== review.authority_import_id) ||
      (receipt.authority_version_id ?? null) !== (review.authority_version_id ?? null) ||
      !receipt.sample_amendment || !review.sample_amendment ||
      !sameAmendmentBinding(receipt.sample_amendment, review.sample_amendment) ||
      !sameLicenseSelection(receipt.license_selection, review.license_selection))
    throw new Error('Sample approval could not be verified');
  return {...receipt, draft_id: review.draft_id, listing_id: review.listing_id,
    base_listing_version_id: review.base_listing_version_id, source_hash: review.source_hash};
}

export function recoverSampleAmendmentApproval(review: SampleAmendmentReview, saved: SampleAmendmentReview): SampleAmendmentReview {
  const sameHash = saved.review_hash === review.review_hash;
  if (!review.approval && (!saved.approval || !review.approval_available || review.missing_fields.length || !sameHash)) return review;
  if (saved.purpose !== review.purpose || saved.confirmation_version !== review.confirmation_version ||
      saved.draft_id !== review.draft_id || saved.draft_version !== review.draft_version ||
      saved.listing_id !== review.listing_id || saved.base_listing_version_id !== review.base_listing_version_id ||
      saved.source_version !== review.source_version || saved.source_hash !== review.source_hash ||
      saved.render_hash !== review.render_hash || saved.rendered_html !== review.rendered_html ||
      saved.sample_decision !== review.sample_decision ||
      JSON.stringify(saved.sample_object_indices) !== JSON.stringify(review.sample_object_indices) ||
      !sameAmendmentFiles(saved.sample_amendment, review.sample_amendment) ||
      saved.sample_amendment.ai_preview.consent_revision !== review.sample_amendment.ai_preview.consent_revision ||
      !sameLicenseSelection(saved.license_selection, review.license_selection))
    throw new Error('Saved sample review could not be verified');
  if (!sameHash) {
    // The scoped GET rebuilds the preview-off choice. Its receipt belongs to that review.
    if (saved.approval && (saved.approval.id === review.approval?.id || saved.approval.review_hash === review.review_hash))
      throw new Error('Saved sample approval could not be verified');
    return review;
  }
  if (!samePreviewChoice(saved.sample_amendment.ai_preview, review.sample_amendment.ai_preview) ||
      (saved.approval && (!saved.approval_available || saved.missing_fields.length)))
    throw new Error('Saved sample review could not be verified');
  if (!saved.approval) return review;
  const approval = bindAmendmentApproval(saved.approval, review);
  if (review.approval && (approval.id !== review.approval.id || approval.approved_at !== review.approval.approved_at))
    throw new Error('Saved sample approval could not be verified');
  return {...review, approval};
}

export async function readSampleAmendmentReview(
  draftId: string, listingId: string, baseVersionId: string, signal: AbortSignal,
): Promise<SampleAmendmentReview> {
  const review = await nativeRead<SampleAmendmentReview>('/seller-workspace/listing-review', {
    params: {draft_id: draftId}, signal,
  });
  const revision = review.sample_amendment?.ai_preview?.consent_revision;
  if (review.purpose !== 'sample_amendment' || review.draft_id !== draftId ||
      review.listing_id !== listingId || review.base_listing_version_id !== baseVersionId ||
      typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
    throw new Error('Saved sample review could not be verified');
  return review;
}

export async function readSampleAmendmentConsentRevision(
  draftId: string, listingId: string, baseVersionId: string, signal: AbortSignal,
): Promise<number> {
  const review = await readSampleAmendmentReview(draftId, listingId, baseVersionId, signal);
  return review.sample_amendment.ai_preview.consent_revision;
}

export async function reviewSampleAmendment(draft: SampleAmendmentDraft, choice: SamplePreviewChoice, signal: AbortSignal): Promise<SampleAmendmentReview> {
  const review = await nativeWrite<Omit<SampleAmendmentReview, 'sample_status'> & {sample_status: 'member_files' | 'not_selected'}>(
    '/seller-workspace/listing-review', {draft_id: draft.draft_id, ai_preview: choice}, signal);
  const binding = review.sample_amendment;
  const indices = draft.content.sample_object_indices ?? [];
  if (review.purpose !== 'sample_amendment' || review.confirmation_version !== SAMPLE_AMENDMENT_CONFIRMATION ||
      review.draft_id !== draft.draft_id || review.draft_version !== draft.version ||
      review.listing_id !== draft.listing_id || review.base_listing_version_id !== draft.base_listing_version_id ||
      typeof review.review_hash !== 'string' || !/^[a-f0-9]{64}$/.test(review.review_hash) ||
      typeof review.source_hash !== 'string' || !/^[a-f0-9]{64}$/.test(review.source_hash) ||
      !Number.isSafeInteger(review.source_version) || review.source_version < 1 ||
      typeof review.approval_available !== 'boolean' || !Array.isArray(review.missing_fields) ||
      (draft.content.license_selection && !sameLicenseSelection(review.license_selection, draft.content.license_selection)) ||
      binding?.purpose !== 'sample_amendment' || !binding.ai_preview || !samePreviewChoice(binding.ai_preview, choice) ||
      binding.decision !== review.sample_decision || review.sample_decision !== draft.content.sample_decision ||
      review.sample_status !== (indices.length ? 'member_files' : 'not_selected') ||
      JSON.stringify(review.sample_object_indices) !== JSON.stringify(indices) ||
      !Array.isArray(review.sample_files) || !Array.isArray(binding.before) || !Array.isArray(binding.after) ||
      !uuid(binding.state_action_id) || !binding.before.every(isAmendmentMember) || !binding.after.every(isAmendmentMember) ||
      review.sample_files.length !== indices.length || binding.after.length !== indices.length ||
      review.sample_files.some((file, i) => !file || file.index !== indices[i] || binding.after[i].index !== file.index ||
        binding.after[i].sha256 !== file.sha256 || typeof file.key_basename !== 'string' || !file.key_basename ||
        !Number.isSafeInteger(file.size) || file.size < 0 ||
        file.state !== 'available' || !['etag_md5', 'size_only'].includes(file.binding)) ||
      (review.sample_files.some(file => file.binding === 'size_only') && !review.confirmation_statements.sample_size_only_confirmed))
    throw new Error('Sample review could not be verified');
  const verified: SampleAmendmentReview = {...review, sample_status: indices.length
    ? {state:'selected', files: review.sample_files} : 'not_selected'};
  refuseCorrectionFields(verified);
  refuseCorrectionFields(verified.fields);
  if (verified.license_selection != null) refusePlatformCorrection(verified.license_selection);
  await verifyReviewRender(verified, signal);
  if (review.approval_available && reviewConfirmationKeys(verified).some(key => !verified.confirmation_statements[key]?.trim()))
    throw new Error('Sample review could not be verified');
  if (review.approval == null) return verified;
  if (!review.approval_available || review.missing_fields.length || !canApproveReviewLicense(verified))
    throw new Error('Sample approval could not be verified');
  return {...verified, approval: bindAmendmentApproval(review.approval, verified)};
}

function verifyEditionReview(review: ListingReview, draft?: SavedListingDraft) {
  if (review.new_edition === undefined && draft?.purpose !== 'new_edition') return;
  if (!workspaceEditionsEnabled() || !isEdition(review.new_edition) || review.sample_amendment ||
      Object.keys(review.new_edition).length !== 2 || !/^[a-f0-9]{64}$/.test(review.review_hash) ||
      !review.fields || typeof review.fields.title !== 'string' || !review.fields.title.trim() ||
      !Array.isArray(review.missing_fields) || typeof review.approval_available !== 'boolean' ||
      !uuid(review.draft_id) || !uuid(review.listing_id) || !uuid(review.base_listing_version_id) ||
      !Number.isSafeInteger(review.draft_version) || review.draft_version < 1 ||
      !Number.isSafeInteger(review.source_version) || review.source_version < 1 ||
      (review.approval && !uuid(review.approval.id)) ||
      (draft && (draft.purpose !== 'new_edition' || draft.draft_id !== review.draft_id ||
        draft.listing_id !== review.listing_id || draft.base_listing_version_id !== review.base_listing_version_id ||
        (draft.version === review.draft_version && (draft.content.edition_name !== review.new_edition.edition_name ||
          draft.content.whats_changed !== review.new_edition.whats_changed)))))
    throw new Error('Edition review could not be verified');
}

function editionBinding(review: ListingReview) {
  return review.new_edition ? {new_edition: review.new_edition, listing_id: review.listing_id} : {};
}

export async function readListingReview(signal: AbortSignal, draft_id?: string | null, draft?: SavedListingDraft): Promise<ListingReview> {
  const review: ListingReview & { sample_files?: Array<ReviewSampleFile & { state: string }> } = (await api.get('/seller-workspace/listing-review', {signal,...(draft_id ? {params:{draft_id}} : {})})).data;
  refuseCorrectionFields(review);
  if (review.fields !== undefined) refuseCorrectionFields(review.fields);
  if (review.approval) refuseCorrectionFields(review.approval);
  if (review.license_selection) refusePlatformCorrection(review.license_selection);
  if (draft_id && review.draft_id !== draft_id) throw new Error('Saved review could not be verified');
  verifyEditionReview(review, draft);
  await verifyReviewRender(review, signal);
  const sampleDecision=review.sample_decision??'none';
  const workspaceSamples = usesWorkspaceSampleContract(review);
  const amendment = review.confirmation_version === SAMPLE_AMENDMENT_CONFIRMATION;
  if (amendment) {
    const preview = review.sample_amendment?.ai_preview;
    if (!review.draft_id || review.sample_amendment?.purpose !== 'sample_amendment' || !preview ||
        !Number.isSafeInteger(preview.consent_revision) || preview.consent_revision < 0 ||
        typeof preview.enabled !== 'boolean' || !Array.isArray(preview.grant_ids) ||
        (preview.enabled ? !preview.grant_ids.length || preview.profile !== 'claude'
          : preview.grant_ids.length !== 0 || preview.profile !== null)) throw new Error('Saved review could not be verified');
  }
  if (workspaceSamples && sampleDecision === 'member_files' && Array.isArray(review.sample_files)) {
    review.sample_status = { state: 'selected', files: review.sample_files.filter(file => file?.state === 'available') };
  }
  const sampleIndices=review.sample_object_indices??[];
  const sampleFiles = typeof review.sample_status === 'object' && review.sample_status?.state === 'selected'
    ? review.sample_status.files : [];
  const confirmationVersionValid = workspaceSamples
    ? (sampleDecision === 'member_files' || amendment) &&
      (!review.approval_available || canApproveReviewLicense(review))
    : review.license_selection
    ? review.confirmation_version === 'seller-listing-confirmation-v3' ||
      (review.confirmation_version === LISTING_CONFIRMATION_V4 && (!review.approval_available || isSignableLicenseSelection(review.license_selection)))
    : review.confirmation_version === (sampleDecision === 'member_files' ? 'seller-listing-confirmation-v2' : 'seller-listing-confirmation-v1');
  const sampleShapeValid = sampleDecision === 'member_files'
    ? confirmationVersionValid && sampleIndices.length > 0 &&
      sampleIndices.length <= 10 && sampleFiles.length === sampleIndices.length &&
      sampleFiles.every((file, position) => file.index === sampleIndices[position] &&
        Number.isSafeInteger(file.index) && file.index >= 0 && Number.isSafeInteger(file.size) && file.size >= 0 &&
        typeof file.key_basename === 'string' && !!file.key_basename && /^[a-f0-9]{64}$/.test(file.sha256))
    : sampleDecision === 'none' && confirmationVersionValid &&
      sampleIndices.length === 0 && (review.sample_status===undefined || review.sample_status === 'not_selected');
  const requiredConfirmations = reviewConfirmationKeys(review);
  if (review.approval_available && (!sampleShapeValid ||
      requiredConfirmations.some(key => typeof review.confirmation_statements?.[key] !== 'string' || !review.confirmation_statements[key].trim())))
    throw new Error('Saved review could not be verified');
  if (review.approval_available) {
    try { verifySourcePage(review.source_page as ReviewSourcePage, review, 0); }
    catch { throw new Error('Saved review could not be verified'); }
  }
  if (review.approval && (review.approval.review_hash !== review.review_hash || review.approval.render_hash !== review.render_hash ||
      review.approval.draft_version !== review.draft_version || review.approval.source_version !== review.source_version || review.approval.sample_decision !== sampleDecision ||
      (review.license_selection && !sameLicenseSelection(review.approval.license_selection, review.license_selection))))
    throw new Error('Saved review could not be verified');
  if (review.approval && amendment) review.approval = bindAmendmentApproval(review.approval, review);
  else if (review.approval) review.approval = {...review.approval, ...editionBinding(review), draft_id:review.draft_id,
    ...(review.base_listing_version_id ? {base_listing_version_id:review.base_listing_version_id} : {}),
    ...(review.covenant_confirmed_at ? {covenant_confirmed_at:review.covenant_confirmed_at} : {})};
  return review;
}

export async function approveListingReview(review: ListingReview, request_id: string, signal: AbortSignal): Promise<ApprovalReceipt> {
  refuseCorrectionFields(review);
  if (review.fields !== undefined) refuseCorrectionFields(review.fields);
  if (review.approval) refuseCorrectionFields(review.approval);
  if (review.license_selection) refusePlatformCorrection(review.license_selection);
  const sampleDecision=review.sample_decision??'none';
  const workspaceSamples=usesWorkspaceSampleContract(review);
  const amendment=review.confirmation_version===SAMPLE_AMENDMENT_CONFIRMATION ? review.sample_amendment : undefined;
  if (review.confirmation_version === SAMPLE_AMENDMENT_CONFIRMATION && !amendment)
    throw new Error('Sample review could not be verified');
  const signoffAtLicence=review.confirmation_version===LISTING_CONFIRMATION_V4 || workspaceSamples;
  if (signoffAtLicence && !canApproveReviewLicense(review))
    throw new Error('Saved licence confirmation is required');
  const licenseConfirmations=review.license_selection ? {price_confirmed:true,license_confirmed:true,
    ...(!signoffAtLicence && !amendment ? {covenant_authority_confirmed:true} : {}),license_selection:review.license_selection} : {price_license_confirmed:true};
  const body = {request_id,...(review.draft_id ? {draft_id:review.draft_id} : {}),review_hash:review.review_hash,render_hash:review.render_hash,
    confirmation_version:review.confirmation_version,sample_decision:sampleDecision,
    ownership_confirmed:true,privacy_confirmed:true,...licenseConfirmations,public_disclosure_confirmed:true,
    ...(sampleDecision === 'member_files' ? {sample_files_confirmed:true} : {}),
    ...(workspaceSamples ? {sample_object_indices:review.sample_object_indices ?? []} : {}),
    ...(review.sample_amendment ? {ai_preview:review.sample_amendment.ai_preview} : {}),
    ...(reviewConfirmationKeys(review).includes('sample_size_only_confirmed') ? {sample_size_only_confirmed:true} : {}),
  };
  const receipt: ApprovalReceipt = review.draft_id ? await nativeWrite<ApprovalReceipt>('/seller-workspace/listing-approval',body,signal) : (await api.post('/seller-workspace/listing-approval',body,{signal})).data;
  signal.throwIfAborted();
  if (amendment) return bindAmendmentApproval(receipt, review);
  refuseCorrectionFields(receipt);
  if (receipt.review_hash !== review.review_hash || receipt.render_hash !== review.render_hash ||
      receipt.draft_version !== review.draft_version || receipt.source_version !== review.source_version ||
      receipt.sample_decision !== sampleDecision || signal.aborted ||
      (review.license_selection && !sameLicenseSelection(receipt.license_selection, review.license_selection)))
    throw new Error('Approval could not be verified');
  if (review.new_edition && !uuid(receipt.id)) throw new Error('Edition approval could not be verified');
  return {...receipt,...editionBinding(review),draft_id:review.draft_id,...(review.base_listing_version_id ? {base_listing_version_id:review.base_listing_version_id} : {}),...(review.covenant_confirmed_at ? {covenant_confirmed_at:review.covenant_confirmed_at} : {})};
}

export function listingReviewErrorReason(error: unknown): string {
  const detail=axios.isAxiosError(error)?error.response?.data?.detail:null;
  const code=typeof detail==='string'?detail:detail?.code;
  if(code==='sample_set_unchanged')return 'Change the free sample files before reviewing.';
  if(code==='sample_consent_changed')return 'The sample preview setting changed. Refresh and review the current setting.';
  if(code==='listing_language_conflicts_with_unchanged_copy')return 'This text already has an approved original listing language. Select that language in Describe and price, then save.';
  if(code==='source_required')return 'Choose and save your files before reviewing the listing.';
  if(code==='draft_required')return 'Save your listing in Describe and price before reviewing it.';
  if(code==='source_connection_changed')return 'Your storage connection has changed. Choose and save the current files before reviewing.';
  const message=typeof detail==='string'?detail:detail?.message;
  return typeof message==='string'?message:'Your saved listing could not be loaded. Try again.';
}
