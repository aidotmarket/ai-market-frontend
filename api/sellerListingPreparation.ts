import {refusePlatformCorrection} from '@/lib/publicPresentation';
import axios from 'axios';
import {nativeRead,nativeWrite,nativeAuthError} from './connector-seller-settings';
import {validView,type PreparationView,type SigningInstrument} from './seller-batch-signing';
import {sameLicenseSelection,type ApprovalReceipt} from './sellerListingReview';
import {isCompleteLicenseSelection} from './listingLicenses';

export type PreparedListing = PreparationView & {license_selection?: SigningInstrument['license_selection'] | null};
export type PreparationRequest = {request_id:string;draft_id:string;expected_draft_version:number;approval_id:string;review_hash:string;render_hash:string};
export function preparationRequest(approval:ApprovalReceipt):PreparationRequest {
  refusePlatformCorrection(approval);
  if (!approval.draft_id) throw new Error('PREPARATION_STALE');
  return {request_id:crypto.randomUUID(),draft_id:approval.draft_id,expected_draft_version:approval.draft_version,
    approval_id:approval.id,review_hash:approval.review_hash,render_hash:approval.render_hash};
}
function verified(value:PreparedListing, approval:ApprovalReceipt):PreparedListing {
  refusePlatformCorrection(approval);
  refusePlatformCorrection(value);
  if (value.license_selection) refusePlatformCorrection(value.license_selection);
  if (!validView(value) || (value.license_selection && (!isCompleteLicenseSelection(value.license_selection) ||
      (approval.license_selection && !sameLicenseSelection(value.license_selection,approval.license_selection)))) || value.binding.draft_id!==approval.draft_id || value.binding.draft_version!==approval.draft_version ||
      value.binding.approval_id!==approval.id || value.binding.render_hash!==approval.render_hash ||
      value.binding.base_version_id!==(approval.base_listing_version_id??null) ||
      (approval.new_edition && (value.binding.listing_id !== approval.listing_id ||
        value.binding.licence_carry || (value.status === 'prepared' && !value.signing_required))) ||
      (approval.sample_amendment && approval.listing_id && value.binding.listing_id !== approval.listing_id) ||
      (['signed','published'].includes(value.status) ? !/^[a-f0-9]{64}$/.test(value.signed_coverage_hash??'') : value.signed_coverage_hash!=null))
    throw new Error('INVALID_PREPARATION');
  // Amendment reviews bind the effective sample set, listing state and consent.
  if (approval.sample_amendment && (value.binding.sample_set_hash !== approval.review_hash ||
      (approval.source_hash && value.binding.source_hash !== approval.source_hash) ||
      (approval.license_selection && value.binding.legal_identity_version !== approval.license_selection.identity_version)))
    throw new Error('INVALID_PREPARATION');
  return value;
}
export async function lookupPreparation(approval:ApprovalReceipt,signal:AbortSignal):Promise<PreparedListing|null> {
  refusePlatformCorrection(approval);
  try {
    const data=await nativeRead<PreparedListing>('/seller-workspace/listing-preparation', {signal,
      params:{draft_id:approval.draft_id,draft_version:approval.draft_version}});
    if (approval.sample_amendment && validView(data) && data.binding.draft_id === approval.draft_id &&
        data.binding.draft_version === approval.draft_version && data.binding.approval_id !== approval.id) return null;
    if (approval.sample_amendment && !sameLicenseSelection(data?.license_selection ?? undefined, approval.license_selection))
      throw new Error('INVALID_PREPARATION');
    return verified(data,approval);
  } catch(error) {
    if(axios.isAxiosError(error)&&error.response?.status===404&&error.response.data?.detail==='NOT_FOUND')return null;
    throw error;
  }
}
export async function prepareListing(request:PreparationRequest,approval:ApprovalReceipt,signal:AbortSignal):Promise<PreparedListing> {
  refusePlatformCorrection(request);
  refusePlatformCorrection(approval);
  const data=await nativeWrite<PreparedListing>('/seller-workspace/listing-preparation',request,signal);
  const value=verified(data,approval);
  return approval.license_selection ? {...value,license_selection:approval.license_selection} : value;
}
export function preparationErrorCode(error:unknown):string|undefined {
  const detail=axios.isAxiosError(error)?error.response?.data?.detail:undefined;
  return typeof detail==='string'?detail:typeof detail?.code==='string'?detail.code:error instanceof Error?error.message:undefined;
}
export function preparationUnavailable(error:unknown):boolean {
  return axios.isAxiosError(error)&&error.response?.status===404&&preparationErrorCode(error)==='UNAVAILABLE';
}
export function preparationError(error:unknown):string {
  const status=axios.isAxiosError(error)?error.response?.status:undefined;
  const code=preparationErrorCode(error);
  if(nativeAuthError(error))return 'Sign in again to prepare this listing.';
  if(status===403&&code==='POLICY_DENIED')return 'Preparation is not allowed by the current seller policy. Retry the status check before publishing.';
  if(status===404)return 'Listing preparation is currently unavailable.';
  if(status===503)return 'Approval or policy checks are currently unavailable. Retry this same preparation.';
  switch(code) {
    case 'PREPARATION_EXISTS':return 'A preparation already exists. Refresh preparation status to recover it.';
    case 'IDEMPOTENCY_CONFLICT':return 'This request no longer matches the saved preparation. Refresh the saved review before preparing again.';
    case 'LICENSE_ACCEPTANCE_STALE':return 'This saved licence selection is out of date. Return to Choose a licence, re-select the licence and covenant at the current version, then prepare and sign again.';
    case 'LICENSE_SIGNING_UNAVAILABLE':return 'Licence signing is currently unavailable for this listing.';
    case 'PREPARATION_STALE':return 'The listing or files changed. Refresh the saved review and approve it again.';
    default:return 'Preparation could not be confirmed. Retry the same preparation or refresh its status before publishing.';
  }
}
export const preparationStatus = {prepared:'Needs signing',signed:'Ready to publish',published:'Published',superseded:'Superseded'};
