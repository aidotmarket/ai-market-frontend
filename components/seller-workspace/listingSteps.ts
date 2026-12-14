import type {SellerWorkspaceConnection} from '@/api/sellerWorkspace';
import type {SavedListingDraft} from '@/api/sellerListingDraft';
import type {SourceRead, SellerCategory} from '@/api/sellerListingSource';
import type {ListingReview} from '@/api/sellerListingReview';
import type {PublicationReceipt} from '@/api/sellerListingPublication';
import {isCompleteLicenseSelection} from '@/api/listingLicenses';
import {belowListingStorageMinimum, belowPublicListingFloor, listingPriceCents, publicListingFloorEnabled, publicListingPriceCopy} from '@/lib/public-listing-price';
import type {AnonymousAllAILocale} from '@/lib/i18n/anonymous-allai';
import type {WorkspaceView} from './WorkspaceOverview';

export const LISTING_STEPS = [
  ['storage', 'Connect your storage'], ['data', 'Choose your files'], ['license', 'Choose a licence'],
  ['listing', 'Describe and price'], ['review', 'Review'], ['publish', 'Publish'],
] as const;
export type ListingStep = {view: WorkspaceView; name: string; state: 'done'|'skipped'|'current'|'blocked'|'to do'; reason: string; next: boolean};
export const PRICE_REASON = 'Enter $0 for a free listing or $25 to $999,999.99 for a paid listing. Use a dot or comma for up to two decimal places and omit thousands separators.';
const WORKSPACE_MAX_PRICE_CENTS = 99_999_999;
export function admissiblePrice(price: string) {
  const cents = listingPriceCents(price);
  return cents !== undefined && !belowListingStorageMinimum(cents) && cents <= WORKSPACE_MAX_PRICE_CENTS;
}
export function draftPriceReason(locale: AnonymousAllAILocale) {
  return publicListingFloorEnabled() ? publicListingPriceCopy[locale].workspaceDraftPrice : PRICE_REASON;
}

export function reviewRefusal(review: ListingReview, locale: AnonymousAllAILocale = 'en'): string {
  if (review.missing_fields.includes('price')) return draftPriceReason(locale);
  if (review.missing_fields.includes('category')) return 'Choose a category from the list in Describe and price, then save.';
  if (review.missing_fields.includes('tags')) return 'Add at least one tag in Describe and price, then save.';
  if (review.missing_fields.includes('sample_set_unchanged')) return 'Change the free sample files before reviewing.';
  if (review.missing_fields.includes('listing_language')) return 'Choose the original listing language for the edited description in Describe and price, then save.';
  return review.missing_fields.length ? `Complete and save these listing fields: ${review.missing_fields.join(', ')}.` : '';
}
export function listingSteps({connections, source, draft, categories, licensesEnabled, review, publication, reviewReason = '', pending = false, licenceDirty = false, locale = 'en'}: {
  connections: SellerWorkspaceConnection[]; source: SourceRead|null; draft: SavedListingDraft|null; categories: SellerCategory[];
  licensesEnabled: boolean; review: ListingReview|null; publication: PublicationReceipt|null; reviewReason?: string; pending?: boolean; licenceDirty?: boolean; locale?: AnonymousAllAILocale;
}): ListingStep[] {
  const content = draft?.content;
  const connected = connections.some(c => c.status === 'verified');
  const files = !!source?.connection_current && connections.some(c=>c.id===source.content.connection_id&&c.version===source.content.connection_version&&c.status==='verified') && !pending;
  const licence = !licensesEnabled || !licenceDirty && !!content?.license_selection && isCompleteLicenseSelection(content.license_selection);
  const currentReview = !!review && review.draft_version === draft?.version && review.source_version === source?.version;
  const successor = !!draft?.base_listing_version_id;
  const legacyApproved = currentReview && !!review?.approval && content?.description_source_version == null;
  let describeReason = !content?.title.trim() ? 'Add a title in Describe and price, then save.'
    : !content.description.trim() ? 'Add a description in Describe and price, then save.'
    : !successor && !categories.some(c => c.slug === content.category) ? 'Choose a category from the list in Describe and price, then save.'
    : !content.tags.split(',').some(t => t.trim()) ? 'Add at least one tag in Describe and price, then save.'
    : !admissiblePrice(content.price) ? draftPriceReason(locale)
    : !source || !successor && content.description_source_version !== source.version ? 'Your files changed after this description was written. Update it with allAI or confirm it matches your files, then save.' : '';
  // Never let a local field check overrule the current server review.
  if (currentReview && reviewRefusal(review, locale)) describeReason = reviewRefusal(review, locale);
  if (review && !currentReview) describeReason = 'The saved review changed elsewhere. Refresh Review to reload your saved files and draft before continuing.';
  if (reviewReason) describeReason = reviewReason;
  const described = !describeReason;
  // Keep a matching pre-rollout approval visible; new approval still requires confirmation.
  const existingApprovalValid = legacyApproved && describeReason === 'Your files changed after this description was written. Update it with allAI or confirm it matches your files, then save.';
  const approved = connected && files && licence && (described || existingApprovalValid) && currentReview && !!review?.approval;
  const published = approved && publication?.approval_id === review?.approval?.id;
  const firstPublication = !successor && !(currentReview &&
    (review?.base_listing_version_id || review?.approval?.base_listing_version_id || review?.sample_amendment));
  const publicationPriceBlocked = firstPublication && !!content && belowPublicListingFloor(content.price) && !published;
  const done = [connected, files, licence, described, approved, !!published];
  const reasons = ['Add and verify a current storage connection.', pending ? 'Finish saving your file and sample choices before continuing.' : 'Choose and save files from a current storage connection.',
    'Choose a licence, read the terms and confirm your authority, then save.', describeReason,
    'Read the saved listing and confirm each statement to approve this review.', publicationPriceBlocked ? publicListingPriceCopy[locale].publish : 'Publish your approved listing to make it available to buyers.'];
  const prerequisites=[[],[0],[],[1,2],[0,1,2,3],[4]];
  const first = done.findIndex(d => !d);
  return LISTING_STEPS.map(([view, name], i) => ({view, name, next: i === first, state: i === 2 && !licensesEnabled ? 'skipped' : done[i] ? 'done' : i === 5 && publicationPriceBlocked ? 'blocked' : i === first ? 'current' : prerequisites[i].some(p=>!done[p]) ? 'blocked' : 'to do', reason: done[i] ? '' : reasons[i]}));
}
