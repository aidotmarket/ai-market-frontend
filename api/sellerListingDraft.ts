import { api } from './client';
import {isEdition, workspaceEditionsEnabled, type Edition} from '@/lib/workspaceEditions';
import {nativeRead,nativeWrite,uuid} from './connector-seller-settings';

import type { ListingLanguage } from '@/lib/i18n/listing-language';
import type {LicenseSelection} from './listingLicenses';

export const EMPTY_LISTING_DRAFT:ListingDraftContent={brief:'',title:'',description:'',category:'',tags:'',price:'',license:''};

export interface ListingDraftContent extends Partial<Edition> {
  brief: string;
  title: string;
  description: string;
  listing_language?: ListingLanguage;
  description_source_version?: number | null;
  category: string;
  tags: string;
  price: string;
  license: string;
  license_selection?: LicenseSelection | null;
  sample_decision?: 'none' | 'member_files';
  sample_object_indices?: number[];
}
export interface SavedListingDraft {
  draft_id?: string | null;
  purpose?: 'sample_amendment' | 'new_edition' | null;
  status?: 'draft' | 'prepared' | 'published' | 'superseded';
  history?: { ever_approved: boolean; ever_published: boolean };
  listing_id?: string | null;
  /** Owner-only authority reference; null for ordinary drafts. Optional during backend rollout. */
  authority_version_id?: string | null;
  base_listing_version_id?: string | null;
  review_run_id?: string | null;
  version: number;
  content: ListingDraftContent;
  updated_at: string;
}
const path = '/seller-workspace/listing-draft';

export type EditionDraft = SavedListingDraft & {
  purpose: 'new_edition';
  draft_id: string;
  listing_id: string;
  base_listing_version_id: string;
  content: ListingDraftContent & Edition;
};

export function requireEditionDraft(draft: SavedListingDraft): EditionDraft {
  const content = draft?.content;
  if (!workspaceEditionsEnabled() || draft?.purpose !== 'new_edition' ||
      !uuid(draft.draft_id) || !uuid(draft.listing_id) || !uuid(draft.base_listing_version_id) ||
      draft.authority_version_id != null || !Number.isSafeInteger(draft.version) || draft.version < 1 ||
      typeof draft.updated_at !== 'string' || !Number.isFinite(Date.parse(draft.updated_at)) ||
      !isEdition(content) || !['brief','title','description','category','tags','price','license'].every(
        key => typeof content[key as keyof ListingDraftContent] === 'string') || !content.title.trim() ||
      (draft.status !== undefined && !['draft','prepared','published','superseded'].includes(draft.status)) ||
      (draft.history !== undefined && (typeof draft.history?.ever_approved !== 'boolean' ||
        typeof draft.history?.ever_published !== 'boolean')))
    throw new Error('Edition draft could not be verified');
  return draft as EditionDraft;
}

function verifyDraft(draft: SavedListingDraft | null) {
  if (draft?.purpose === 'new_edition') return requireEditionDraft(draft);
  if (draft?.content?.edition_name !== undefined || draft?.content?.whats_changed !== undefined)
    throw new Error('Unexpected edition fields');
  return draft;
}
export async function readListingDraft(signal?: AbortSignal): Promise<SavedListingDraft | null> {
  return verifyDraft((await api.get<{ draft: SavedListingDraft | null }>(path, { signal })).data.draft);
}
export async function saveListingDraft(content: ListingDraftContent, version: number, requestId: string, draft_id?: string | null): Promise<SavedListingDraft> {
  if (draft_id) {
    // Edition writes are patches. The server keeps the immutable base fields.
    const patch = content.edition_name === undefined ? content : {
      edition_name: content.edition_name, whats_changed: content.whats_changed,
      description: content.description, listing_language: content.listing_language,
      sample_decision: content.sample_decision, sample_object_indices: content.sample_object_indices,
    };
    const {draft} = await nativeWrite<{draft:SavedListingDraft}>(path,
      {content:patch,expected_version:version,request_id:requestId,draft_id},undefined,'put');
    if (content.edition_name !== undefined || draft?.purpose === 'new_edition') {
      const saved = requireEditionDraft(draft);
      if (saved.draft_id !== draft_id || saved.version < version ||
          saved.content.edition_name !== content.edition_name || saved.content.whats_changed !== content.whats_changed ||
          saved.content.description !== content.description ||
          saved.content.sample_decision !== content.sample_decision ||
          JSON.stringify(saved.content.sample_object_indices) !== JSON.stringify(content.sample_object_indices))
        throw new Error('Edition save could not be verified');
    }
    return draft;
  }
  return (await api.put<{ draft: SavedListingDraft }>(path, {
    content, expected_version: version, request_id: requestId,
  })).data.draft;
}

export async function createListingDraft(requestId:string):Promise<SavedListingDraft> {
  return (await nativeWrite<{draft:SavedListingDraft}>('/seller-workspace/listing-drafts', {request_id:requestId,content:EMPTY_LISTING_DRAFT})).draft;
}

export type SampleAmendmentDraft = SavedListingDraft & {
  draft_id: string;
  listing_id: string;
  base_listing_version_id: string;
  purpose: 'sample_amendment';
};

export function requireSampleAmendment(draft: SavedListingDraft | null): SampleAmendmentDraft {
  if (draft?.purpose !== 'sample_amendment' || !draft.draft_id || !draft.listing_id || !draft.base_listing_version_id ||
      !draft.content || !Number.isSafeInteger(draft.version) || draft.version < 1)
    throw new Error('Sample amendment draft could not be verified');
  return {...draft, purpose: draft.purpose, draft_id: draft.draft_id,
    listing_id: draft.listing_id, base_listing_version_id: draft.base_listing_version_id};
}

export async function readSampleAmendment(draftId: string, signal: AbortSignal): Promise<SampleAmendmentDraft> {
  const {draft} = await nativeRead<{draft: SavedListingDraft | null}>(path, {params: {draft_id: draftId}, signal});
  const saved = requireSampleAmendment(draft);
  if (saved.draft_id !== draftId) throw new Error('Sample amendment draft could not be verified');
  return saved;
}

export async function saveSampleAmendment(draft: SampleAmendmentDraft, indices: number[], requestId: string, signal: AbortSignal, language?: ListingLanguage) {
  const decision = indices.length ? 'member_files' : 'none';
  const expectedLanguage = language ?? draft.content.listing_language;
  const unchanged = draft.content.sample_decision === decision &&
    JSON.stringify(draft.content.sample_object_indices) === JSON.stringify(indices) &&
    draft.content.listing_language === expectedLanguage;
  const {draft: value} = await nativeWrite<{draft: SavedListingDraft}>(path, {
    draft_id: draft.draft_id, expected_version: draft.version, request_id: requestId,
    content: {sample_decision: decision, sample_object_indices: indices, ...(language && {listing_language: language})},
  }, signal, 'put');
  const saved = requireSampleAmendment(value);
  if (saved.draft_id !== draft.draft_id || saved.listing_id !== draft.listing_id ||
      saved.base_listing_version_id !== draft.base_listing_version_id ||
      saved.content.listing_language !== expectedLanguage ||
      saved.content.sample_decision !== decision ||
      (saved.version !== draft.version + 1 && !(unchanged && saved.version === draft.version)) ||
      JSON.stringify(saved.content.sample_object_indices) !== JSON.stringify(indices))
    throw new Error('Sample choice could not be verified');
  return saved;
}

export async function cancelSampleAmendment(draftId: string, signal: AbortSignal) {
  await nativeWrite('/seller-workspace/listing-drafts/sample-amendment/cancel', {draft_id: draftId}, signal);
}
