import { api } from './client';
import {nativeRead,nativeWrite} from './connector-seller-settings';

import type { ListingLanguage } from '@/lib/i18n/listing-language';
import type {LicenseSelection} from './listingLicenses';

export const EMPTY_LISTING_DRAFT:ListingDraftContent={brief:'',title:'',description:'',category:'',tags:'',price:'',license:''};

export interface ListingDraftContent {
  brief: string;
  title: string;
  description: string;
  listing_language?: ListingLanguage;
  description_source_version?: number | null;
  category: string;
  tags: string;
  price: string;
  license: string;
  license_selection?: LicenseSelection;
  buyer_approval_required?: boolean;
  sample_decision?: 'none' | 'member_files';
  sample_object_indices?: number[];
}
export interface SavedListingDraft {
  draft_id?: string | null;
  purpose?: 'sample_amendment' | null;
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
export async function readListingDraft(signal?: AbortSignal): Promise<SavedListingDraft | null> {
  return (await api.get<{ draft: SavedListingDraft | null }>(path, { signal })).data.draft;
}
export async function readScopedListingDraft(draft_id: string): Promise<SavedListingDraft | null> {
  return (await nativeRead<{ draft: SavedListingDraft | null }>(path, { params: { draft_id } })).draft;
}
export async function saveListingDraft(content: ListingDraftContent, version: number, requestId: string, draft_id?: string | null): Promise<SavedListingDraft> {
  if(draft_id)return (await nativeWrite<{draft:SavedListingDraft}>(path,{content,expected_version:version,request_id:requestId,draft_id},undefined,'put')).draft;
  return (await api.put<{ draft: SavedListingDraft }>(path, {
    content, expected_version: version, request_id: requestId,
  })).data.draft;
}

export async function createListingDraft(requestId:string):Promise<SavedListingDraft> {
  return (await nativeWrite<{draft:SavedListingDraft}>('/seller-workspace/listing-drafts', {request_id:requestId,content:EMPTY_LISTING_DRAFT})).draft;
}

export function stageEstateTerms(listingId: string, versionId: string, description: string, requestId: string) {
  return nativeWrite<SavedListingDraft>(`/seller-workspace/listing-publications/${encodeURIComponent(listingId)}/description`, {
    expected_base_version_id: versionId, description, request_id: requestId,
  });
}

export function saveEstateTerms(draft: SavedListingDraft, content: Pick<ListingDraftContent,
  'category' | 'price' | 'license_selection' | 'buyer_approval_required'>, key: string, signal?: AbortSignal) {
  if (!draft.draft_id) throw new Error('AUTHORITY_REVIEW_STALE');
  return nativeWrite<{draft: SavedListingDraft}>(path, {
    draft_id: draft.draft_id, expected_version: draft.version, content, request_id: key,
  }, signal, 'put').then(result => result.draft);
}
