'use client';

import {workspaceEditionsEnabled} from '@/lib/workspaceEditions';
import { getListing } from '@/api/listings';
import { sessionLifecycle, nativeAuthError } from '@/api/connector-seller-settings';
import NativeSellerAuth from '@/components/NativeSellerAuth';
import {useEffect,useRef,useState} from 'react';
import type {ListingDraftContent} from '@/api/sellerListingDraft';
import {authorityCode} from '@/lib/vectoraizHandoff';
import {DRAFT_SUPERSEDED_MESSAGE,listingDraftError} from '@/lib/listing-action-error';
import SellerListingEditor, { type ListingAssistant } from '@/components/seller-workspace/SellerListingEditor';
import {useSellerListingDraft} from './SellerListingDraftStore';
import {useListingFlow} from './GuidedListingFlow';
import {listingPolishEnabled} from '@/api/listingPolish';
import {listingPolish as copy} from '@/lib/i18n/listing-polish';
import {pendingPolishAccept,usePendingPolishAccept} from './pendingPolishAccept';

export default function SavedListingEditor({ active, assistant }: { active: boolean; assistant?: ListingAssistant }) {
  const [replacementNotice,setReplacementNotice]=useState(false);
  const {draft,loaded,error,retry,requestLoad,saveListingFields,reload,stageDescription}=useSellerListingDraft();
  const flow = useListingFlow();
  const localLock = useRef(false);
  const lock = flow?.polishLock ?? localLock;
  const enabled = listingPolishEnabled();
  const pending = usePendingPolishAccept(enabled);
  const publicationReview = flow?.polishPublication;
  const publication = publicationReview?.item;
  const publicationDraft = publicationReview?.successorId && draft?.draft_id === publicationReview.successorId
    ? draft : null;
  const edition = workspaceEditionsEnabled() && draft?.purpose === 'new_edition' ? draft : null;
  const descriptionOnly = !!(publicationDraft || draft?.base_listing_version_id);
  const stageAttempt = useRef<{ publication: string; description: string; requestId: string } | null>(null);
  const [stageError, setStageError] = useState<unknown>();
  const [staging, setStaging] = useState(false);
  async function stagePublishedDescription() {
    if (!publication || !loaded || lock.current || pendingPolishAccept() || flow?.listingDirty) return;
    const sameSession = sessionLifecycle();
    lock.current = true;
    flow?.setPolishBusy(true);
    setStaging(true);
    setStageError(undefined);
    try {
      if (stageAttempt.current?.publication !== publication.id) {
        const listing = await getListing(publication.listing_id);
        if (!sameSession() || listing.id !== publication.listing_id || !listing.description) throw new Error('Listing changed');
        stageAttempt.current = { publication: publication.id, description: listing.description, requestId: crypto.randomUUID() };
      }
      const result = await stageDescription(publication, stageAttempt.current.description, stageAttempt.current.requestId);
      if (sameSession() && result.draft_id) {
        stageAttempt.current = null;
        flow?.setPolishSuccessor(result.draft_id);
      }
    } catch (failure) {
      if (sameSession()) {
        if (authorityCode(failure) === 'STALE_BASE_VERSION') stageAttempt.current = null;
        setStageError(failure);
      }
    } finally {
      lock.current = false;
      flow?.setPolishBusy(false);
      if (sameSession()) setStaging(false);
    }
  }
  const editorIdentity=useRef({draftId:draft?.draft_id,generation:0});
  // Assigning the first ID keeps in-flight edits; replacing an existing draft starts a fresh editor.
  if(!lock.current&&!pending&&editorIdentity.current.draftId&&draft?.draft_id&&editorIdentity.current.draftId!==draft.draft_id)editorIdentity.current.generation+=1;
  editorIdentity.current.draftId=draft?.draft_id;
  useEffect(()=>{if(active)requestLoad();},[active,requestLoad]);
  if (!loaded && !lock.current && !pending && !publication) return <div className="rounded-xl border border-gray-200 bg-white p-6">
    {error ? <><p role="alert">Your saved draft could not be loaded. Try again before editing.</p><button type="button" className="mt-3 text-indigo-700 underline" onClick={retry}>Try loading draft again</button></> : <p role="status">Loading your saved draft…</p>}
  </div>;
  async function save(fields: ListingDraftContent, baseline?: number) {
    try{const version=await saveListingFields(fields,baseline,descriptionOnly);setReplacementNotice(false);return version;}
    catch(failure){if(authorityCode(failure)==='DRAFT_SUPERSEDED')setReplacementNotice(true);throw failure;}
  }
  const sharedPolish = { reload, lock, sharedBusy: flow?.polishBusy, onBusy: flow?.setPolishBusy };
  const draftEditor = <SellerListingEditor key={editorIdentity.current.generation} active={active && !publication}
    assistant={assistant} initialContent={draft?.content} savedVersion={draft?.version??0}
    descriptionOnly={descriptionOnly} editionDraftId={edition?.draft_id ?? undefined}
    listingPolish={enabled && !edition ? { ...sharedPolish, draft } : undefined} reportListingDirty={!publicationReview?.successorId} onSave={save} />;
  return <>{replacementNotice&&<p role="alert">{DRAFT_SUPERSEDED_MESSAGE}</p>}
    {(enabled || publication) ? <div hidden={!!publication} inert={!!publication}>{draftEditor}</div> : draftEditor}
    {publication && <>
      <button type="button" disabled={flow?.polishBusy} className="text-sm text-indigo-700 underline"
        onClick={flow?.closePublicationPolish}>{copy.returnToDraft}</button>
      {!publicationDraft && <button type="button" disabled={!loaded || flow?.polishBusy}
        className="block rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:opacity-50"
        onClick={() => void stagePublishedDescription()}>{staging ? 'Opening draft…' : 'Open private description draft'}</button>}
      {stageError != null && <div role="alert" className="text-sm text-red-800">
        {listingDraftError(stageError)?.message ?? (authorityCode(stageError) === 'STALE_BASE_VERSION'
          ? 'This listing changed. Refresh your published listings before editing.' : 'The published description could not be opened for editing. Try again.')}
        <NativeSellerAuth error={nativeAuthError(stageError)} />
      </div>}
      <SellerListingEditor key={publication.listing_version_id} active={active} assistant={assistant}
        initialContent={publicationDraft?.content} savedVersion={publicationDraft?.version??0} reportListingDirty={!!publicationReview?.successorId}
        listingPolish={{ ...sharedPolish, allowPolish: enabled, draft: publicationDraft, onPublishedDraft: flow?.setPolishSuccessor,
          publishedTitle: publication.title, published: {
            listing_id: publication.listing_id, expected_base_version_id: publication.listing_version_id,
          } }} onSave={save} />
    </>}
  </>;
}
