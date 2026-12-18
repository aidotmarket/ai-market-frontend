import { customerRefusal } from './customerMessages';
import { ACTION_AUTH_REFRESH, isLegacyActionAuthError } from './action-auth-error';
import { SELLER_SETUP_STEPS } from './seller-setup-steps';

export const LISTING_ACTION_FALLBACK = "We couldn't update your listing just now. Try again, or contact support if it keeps happening.";
export const LISTING_ACTION_WORKSPACE = 'Manage this listing in Seller Workspace.';

interface ListingActionError {
  message: string;
  workspaceHref?: '/dashboard/seller-workspace';
  setupHref?: '/dashboard';
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function formatListingActionError(error: unknown, action: 'update' | 'delete' = 'update'): ListingActionError {
  if (isLegacyActionAuthError(error)) return { message: ACTION_AUTH_REFRESH };

  const response = record(record(error)?.response);
  const status = response?.status;
  const data = record(response?.data);
  const detail = data?.detail;
  const capabilityFailure = [record(detail), data].find(value =>
    value?.code === 'capability_required' || value?.error === 'capability_required');
  if (capabilityFailure) {
    const missingSteps = capabilityFailure.missing_steps;
    if (Array.isArray(missingSteps) && missingSteps.length) {
      const labels = [...new Set(missingSteps.map(id =>
        SELLER_SETUP_STEPS.find(step => step.id === id)?.label ?? 'remaining setup steps'))];
      return {
        message: `Finish seller setup first: ${labels.join(', ')}, then try again.`,
        setupHref: '/dashboard',
      };
    }
    return { message: LISTING_ACTION_WORKSPACE, workspaceHref: '/dashboard/seller-workspace' };
  }

  const draftFailure = listingDraftError(error);
  if (draftFailure) return { message: draftFailure.message };

  const workspaceMessage = customerRefusal(error, {
    'This listing is managed in Seller Workspace. To stop new sales, open Seller Workspace, choose Manage listings, then Pause new sales.': 'To stop new sales, open Seller Workspace, choose Manage listings, then Pause new sales.',
    'This listing is managed in Seller Workspace. To sell it again, open Seller Workspace, choose Manage listings, then Resume sales.': 'To sell this listing again, open Seller Workspace, choose Manage listings, then Resume sales.',
  }, '');
  if (workspaceMessage) return { message: workspaceMessage, workspaceHref: '/dashboard/seller-workspace' };

  // The dashboard unpublish fixture pairs this exact detail with HTTP 409.
  if (status === 409 && detail === 'This listing has active orders.') {
    return { message: 'This listing has active orders. Wait until those orders are resolved before changing the listing.' };
  }

  console.error('Listing action failed', error);
  if (status === 401) return { message: ACTION_AUTH_REFRESH };
  if (status === 422 && action === 'update') return { message: 'Check the listing details and try again.' };

  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return {
      message: action === 'delete'
        ? "This listing can't be deleted. Contact support if you need help."
        : "This listing can't be updated. Contact support if you need help.",
    };
  }
  return { message: action === 'delete' ? "We couldn't delete your listing just now. Try again, or contact support if it keeps happening." : LISTING_ACTION_FALLBACK };
}

export function isPlainListingMessage(message:unknown):message is string {
  return typeof message==='string'&&!!message.trim()&&!/[<>\u0000-\u001f\u007f]/.test(message)&&!/^\s*[\[{]/.test(message)&&!message.includes('[object Object]');
}

export const DRAFT_SUPERSEDED_MESSAGE='This import was replaced by a newer import or a new listing. Reload the current draft in Seller Workspace.';

export function discardDraftError(error:unknown):string {
  const response=record(record(error)?.response);
  const detail=record(response?.data)?.detail;
  switch(record(detail)?.code??detail){
    case 'DISCARD_STATE_CHANGED':return 'The saved draft state changed. Load it and confirm again to discard it.';
    case 'DRAFT_ALREADY_PUBLISHED':return 'This draft has been published and cannot be discarded.';
    case 'DRAFT_HAS_LIVE_PUBLICATION':return 'This draft is linked to a publication and cannot be discarded.';
    case 'DRAFT_HAS_ACTIVE_ORDERS':return 'This draft is linked to orders and cannot be discarded.';
  }
  if(error instanceof Error&&error.message==='FIRST_PARTY_SESSION_REQUIRED')return 'A seller session is required. No discard request was sent on this attempt.';
  if(response?.status===401||response?.status===403||response?.status===404)return 'This draft is unavailable to discard in your current session.';
  if(typeof response?.status==='number'&&response.status>=400&&response.status<500&&response.status!==408&&response.status!==429)
    return 'The discard request was rejected. Load the current draft before confirming again.';
  return '';
}

export function listingDraftError(error:unknown):{message:string;alreadyPublished:boolean}|null {
  const detail=record(record(record(record(error)?.response)?.data)?.detail);
  if(detail?.code==='CURRENT_DRAFT_CHANGED')return {message:'Your listing draft changed. Reload the current draft before saving your files again.',alreadyPublished:false};
  if(detail?.code==='DRAFT_SUPERSEDED')return {message:DRAFT_SUPERSEDED_MESSAGE,alreadyPublished:false};
  if(!detail||!['DRAFT_IN_PROGRESS','DRAFT_ALREADY_PUBLISHED'].includes(typeof detail.code==='string'?detail.code:''))return null;
  const message=detail.message;
  if(!isPlainListingMessage(message))return null;
  return {message:detail.code==='DRAFT_ALREADY_PUBLISHED'?'This draft has already been published. Start another listing to choose new files.':'You already have a listing draft in progress. Open Seller Workspace to finish it before starting another.',alreadyPublished:detail.code==='DRAFT_ALREADY_PUBLISHED'};
}

export function sampleAmendmentErrorCode(error: unknown): string | undefined {
  const detail = record(record(record(error)?.response)?.data)?.detail;
  const code = typeof detail === 'string' ? detail : record(detail)?.code ?? (error instanceof Error ? error.message : undefined);
  return typeof code === 'string' ? code.toLowerCase() : undefined;
}

export const SAMPLE_AMENDMENTS_DISABLED_MESSAGE = 'Sample changes are currently unavailable.';
export const SAMPLE_DRAFT_COPY_REMOVED_MESSAGE = 'Your previous draft copy was removed.';
export const LIVE_SAMPLE_UNCHANGED_MESSAGE = 'The live sample is unchanged.';

export function sampleAmendmentLicenceRefusal(error: unknown): string | undefined {
  if (record(record(error)?.response)?.status !== 409) return undefined;
  switch (sampleAmendmentErrorCode(error)) {
    case 'license_acceptance_stale':
      return 'We could not verify the licence acceptance for this sample change. No sample change was published.';
    case 'license_signing_unavailable':
      return 'Licence signing is currently unavailable for this sample change. No sample change was published.';
  }
}

export function sampleAmendmentError(error: unknown, fallback: string): string {
  switch (sampleAmendmentErrorCode(error)) {
    case 'sample_amendment_disabled': return SAMPLE_AMENDMENTS_DISABLED_MESSAGE;
    case 'sample_amendment_unavailable':
    case 'authority_confirmation_required':
    case 'authority_listing_stopped': return 'This listing is not eligible for a free sample change.';
    case 'source_connection_changed': return 'Reconnect your storage in Seller Workspace, then start the sample change again.';
    case 'paid_files_changed': return 'The paid files have changed in storage. Restore the original paid files before changing the free sample.';
    case 'listing_state_changed':
    case 'stale_base_version': return 'This listing changed. Return to the listing and start a fresh sample change.';
    case 'sample_set_unchanged': return 'The resulting free sample is unchanged. Choose a different set, replace a copy, or remove the sample.';
    case 'sample_selection_changed': return 'A selected sample is unavailable. Upload a local copy again or remove it from the sample.';
    case 'sample_consent_changed': return 'AI preview consent changed. Review the current consent and choose the audience again.';
    case 'listing_language_conflicts_with_unchanged_copy': return 'The published description already has an approved original listing language. Select and save that language, or return to the listing to start a fresh sample draft.';
    case 'draft_expired': return 'This sample draft expired. Open a fresh sample draft from the listing.';
    case 'draft_required': return 'This sample draft can no longer be used. Open a fresh sample draft from the listing.';
    case 'draft_conflict':
    case 'draft_superseded': return 'Your private draft changed. Reload it before continuing.';
    default: return fallback;
  }
}
