'use client';

import { useMemo, useRef, useState } from 'react';
import { saveListingDraft, type ListingDraftContent, type SavedListingDraft } from '@/api/sellerListingDraft';
import { readListingSource, type SourceRead } from '@/api/sellerListingSource';
import { stageSampleAmendment, type PublicationReceipt } from '@/api/sellerListingPublication';
import { DEFAULT_SAMPLE_LIMITS, type SellerWorkspaceConnection, type WorkspaceObject } from '@/api/sellerWorkspace';
import { nativeAuthError, sessionLifecycle } from '@/api/connector-seller-settings';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import { authorityCode } from '@/lib/vectoraizHandoff';
import { listingDraftError } from '@/lib/listing-action-error';
import { parseListingLanguage, type ListingLanguage } from '@/lib/i18n/listing-language';
import ListingLanguageSelect from '@/components/listing/ListingLanguageSelect';
import NativeSellerAuth from '@/components/NativeSellerAuth';
import { ObjectBrowser } from './WorkspaceData';
import SellerReview from './SellerReview';

const buttonClass = 'rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 disabled:opacity-50';

export default function SellerSampleAmendment({ publication, connections, active }: {
  publication: PublicationReceipt;
  connections: SellerWorkspaceConnection[];
  active: boolean;
}) {
  const account = useAuthStore(authSessionIdentity);
  const [draft, setDraft] = useState<SavedListingDraft>();
  const current = useRef<SavedListingDraft>(undefined);
  const [source, setSource] = useState<SourceRead>();
  const [failure, setFailure] = useState<unknown>();
  const inFlight = useRef(false);
  const [opening, setOpening] = useState(false);
  const stageId = useRef<string>(undefined);
  const [pendingSaves, setPendingSaves] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [visibleIndices, setVisibleIndices] = useState<number[] | null>(null);
  const [language, setLanguage] = useState<ListingLanguage>();
  const [reviewing, setReviewing] = useState(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const attempt = useRef<{ payload: string; version: number; requestId: string }>(undefined);

  const objects = useMemo((): WorkspaceObject[] => source?.content.objects.map(object => ({
    ...object, last_modified: '', format_candidate: 'unknown',
  })) ?? [], [source]);
  const connection = connections.find(item => item.id === source?.content.connection_id &&
    item.version === source?.content.connection_version && item.status === 'verified');

  async function open() {
    if (!active || !account || inFlight.current) return;
    const sameSession = sessionLifecycle();
    inFlight.current = true;
    setOpening(true);
    setFailure(undefined);
    try {
      const storageKey = `workspace-sample-amendment:${account}:${publication.id}`;
      if (!stageId.current) {
        try {
          stageId.current = sessionStorage.getItem(storageKey) ?? crypto.randomUUID();
          sessionStorage.setItem(storageKey,stageId.current);
        } catch { stageId.current ??= crypto.randomUUID(); }
      }
      const staged = await stageSampleAmendment(publication,stageId.current);
      if (!sameSession()) return;
      if (!staged.draft_id || staged.purpose !== 'sample_amendment' || staged.listing_id !== publication.listing_id ||
        staged.base_listing_version_id !== publication.listing_version_id) throw new Error('Sample amendment could not be verified');
      const savedSource = await readListingSource(staged.draft_id);
      if (!sameSession()) return;
      if (!savedSource.source?.connection_current) throw new Error('SOURCE_CONNECTION_CHANGED');
      current.current = staged;
      setDraft(staged);
      setLanguage(parseListingLanguage(staged.content.listing_language));
      setSource(savedSource.source);
      attempt.current = undefined;
    } catch (error) {
      if (sameSession()) setFailure(error);
    } finally {
      inFlight.current = false;
      if (sameSession()) setOpening(false);
    }
  }

  function save(update: Partial<ListingDraftContent>) {
    const sameSession = sessionLifecycle();
    setPendingSaves(count => count + 1);
    setFailure(undefined);
    const operation = queue.current.catch(() => undefined).then(async () => {
      const staged = current.current;
      if (!sameSession() || !staged?.draft_id) throw new Error('SESSION_CHANGED');
      const content = { ...staged.content, ...update };
      const payload = JSON.stringify(content);
      if (attempt.current?.payload !== payload || attempt.current.version !== staged.version) {
        attempt.current = { payload, version: staged.version, requestId: crypto.randomUUID() };
      }
      const saved = await saveListingDraft(content,staged.version,attempt.current.requestId,staged.draft_id);
      if (!sameSession() || saved.draft_id !== staged.draft_id || saved.version !== staged.version + 1) throw new Error('Sample amendment changed');
      attempt.current = undefined;
      current.current = saved;
      setDraft(saved);
    });
    queue.current = operation;
    return operation.catch(error => {
      if (sameSession()) setFailure(error);
      throw error;
    }).finally(() => { if (sameSession()) setPendingSaves(count => count - 1); });
  }

  const savedLanguage = parseListingLanguage(draft?.content.listing_language);
  const savedIndices = draft?.content.sample_object_indices ?? [];
  const samplesPending = uploading || pendingSaves > 0 ||
    (visibleIndices !== null && JSON.stringify(visibleIndices) !== JSON.stringify(savedIndices));
  const code = authorityCode(failure);
  return <section aria-label="Change free sample files" className="mt-4 space-y-3">
    {!draft && <button type="button" className={buttonClass} disabled={!account || inFlight.current} onClick={() => void open()}>
      {opening ? 'Opening sample draft…' : 'Change free sample files'}
    </button>}
    {failure != null && <>
      <p role="alert" className="text-sm text-red-800">
        {code === 'SAMPLE_AMENDMENT_DISABLED' || code === 'SAMPLE_AMENDMENT_UNAVAILABLE' || code === 'UNAVAILABLE'
          ? 'Changing samples is unavailable for this listing.'
          : code === 'SOURCE_CONNECTION_CHANGED' || code === 'STALE_BASE_VERSION'
            ? 'The listing or storage changed. Refresh your published listings and try again.'
            : listingDraftError(failure)?.message ?? 'The sample draft could not be saved or loaded. Try again.'}
      </p>
      <NativeSellerAuth error={nativeAuthError(failure)} />
      {draft && <button type="button" className={buttonClass} disabled={uploading || pendingSaves > 0 || opening}
        onClick={() => void open()}>Reload sample draft</button>}
    </>}
    {draft?.draft_id && source && (connection ? <>
      {reviewing ? <>
        <button type="button" className={buttonClass} onClick={() => setReviewing(false)}>Edit sample choices</button>
        <SellerReview active={active} enabled sampleDraftId={draft.draft_id} />
      </> : <>
        <ListingLanguageSelect value={language} disabled={!!savedLanguage || pendingSaves > 0}
          className="block rounded-lg border border-gray-300 px-3 py-2 text-sm" onChange={setLanguage} />
        {language !== savedLanguage && <button type="button" className={buttonClass} disabled={samplesPending}
          onClick={() => void save({ listing_language: language }).catch(() => undefined)}>Save original listing language</button>}
        <ObjectBrowser connection={connection} initialSelection={objects} sourceVersion={source.version} draftId={draft.draft_id}
          sampleFilesAvailable initialSampleIndices={savedIndices} sampleLimits={DEFAULT_SAMPLE_LIMITS} samplesOnly
          onUploadPending={setUploading} onVisibleSampleSelectionChange={setVisibleIndices}
          onSaveSampleSelection={indices => save({ sample_decision: indices.length ? 'member_files' : 'none', sample_object_indices: indices })} />
        <button type="button" className={buttonClass} disabled={samplesPending || opening || !!failure || language !== savedLanguage}
          onClick={() => setReviewing(true)}>Review sample changes</button>
      </>}
    </> : <p role="alert">The storage connection changed. Refresh your published listings before editing the sample.</p>)}
  </section>;
}
