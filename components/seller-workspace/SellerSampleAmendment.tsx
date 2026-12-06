'use client';

import { useMemo, useRef, useState } from 'react';
import { readScopedListingDraft, saveListingDraft, type ListingDraftContent, type SavedListingDraft } from '@/api/sellerListingDraft';
import { readListingSource, type SourceRead } from '@/api/sellerListingSource';
import { stageSampleAmendment, type PublicationReceipt } from '@/api/sellerListingPublication';
import { DEFAULT_SAMPLE_LIMITS, type SellerWorkspaceConnection, type WorkspaceObject } from '@/api/sellerWorkspace';
import { nativeAuthError, sessionLifecycle } from '@/api/connector-seller-settings';
import { authorityCode } from '@/lib/vectoraizHandoff';
import { listingDraftError } from '@/lib/listing-action-error';
import { parseListingLanguage, type ListingLanguage } from '@/lib/i18n/listing-language';
import ListingLanguageSelect from '@/components/listing/ListingLanguageSelect';
import NativeSellerAuth from '@/components/NativeSellerAuth';
import { ObjectBrowser } from './WorkspaceData';
import SellerReview from './SellerReview';

const buttonClass = 'rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 disabled:opacity-50';
const sampleIndices = (content: ListingDraftContent) => JSON.stringify(content.sample_object_indices ?? []);

function reflectsChoice(content: ListingDraftContent, expected: ListingDraftContent) {
  return content.sample_decision === expected.sample_decision && sampleIndices(content) === sampleIndices(expected) &&
    parseListingLanguage(content.listing_language) === parseListingLanguage(expected.listing_language);
}

function contentSnapshot(content: ListingDraftContent) {
  return JSON.stringify(content, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, (value as Record<string, unknown>)[key]]))
      : value);
}

export default function SellerSampleAmendment({ publication, connections, active, account }: {
  publication: PublicationReceipt;
  connections: SellerWorkspaceConnection[];
  active: boolean;
  account: string;
}) {
  const [draft, setDraft] = useState<SavedListingDraft>();
  const current = useRef<SavedListingDraft>(undefined);
  const [source, setSource] = useState<SourceRead>();
  const [baseLanguage, setBaseLanguage] = useState<ListingLanguage>();
  const [editorRevision, setEditorRevision] = useState(0);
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
  const storageKey = `workspace-sample-amendment:${account}:${publication.id}:${publication.listing_version_id}`;

  const objects = useMemo((): WorkspaceObject[] => source?.content.objects.map(object => ({
    ...object, last_modified: '', format_candidate: 'unknown',
  })) ?? [], [source]);
  const connection = connections.find(item => item.id === source?.content.connection_id &&
    item.version === source?.content.connection_version && item.status === 'verified');

  function verifyDraft(candidate: SavedListingDraft | null, draftId?: string): asserts candidate is SavedListingDraft & { draft_id: string } {
    if (!candidate?.draft_id || (draftId && candidate.draft_id !== draftId) || candidate.purpose !== 'sample_amendment' ||
      candidate.listing_id !== publication.listing_id || candidate.base_listing_version_id !== publication.listing_version_id ||
      !Number.isSafeInteger(candidate.version) || candidate.version < 1 || !candidate.content) {
      throw new Error('Sample amendment could not be verified');
    }
  }

  function recordFailure(error: unknown) {
    if (authorityCode(error) === 'DRAFT_SUPERSEDED') {
      try {
        if (sessionStorage.getItem(storageKey) === stageId.current) sessionStorage.removeItem(storageKey);
      } catch { /* The in-memory key is also retired. */ }
      stageId.current = undefined;
      current.current = undefined;
      attempt.current = undefined;
    }
    setFailure(error);
  }

  async function open() {
    if (!active || inFlight.current) return;
    const sameSession = sessionLifecycle();
    inFlight.current = true;
    setOpening(true);
    setFailure(undefined);
    try {
      if (!stageId.current) {
        try {
          stageId.current = sessionStorage.getItem(storageKey) ?? crypto.randomUUID();
          sessionStorage.setItem(storageKey,stageId.current);
        } catch { stageId.current ??= crypto.randomUUID(); }
      }
      const staged = await stageSampleAmendment(publication,stageId.current);
      if (!sameSession()) return;
      verifyDraft(staged);
      const savedSource = await readListingSource(staged.draft_id);
      if (!sameSession()) return;
      if (!savedSource.source?.connection_current) throw new Error('SOURCE_CONNECTION_CHANGED');
      const savedLanguage = parseListingLanguage(staged.content.listing_language);
      // Only a newly staged draft is known to still have the approved language.
      const approvedLanguage = current.current?.draft_id === staged.draft_id
        ? baseLanguage
        : staged.version === 1 ? savedLanguage : undefined;
      setBaseLanguage(approvedLanguage);
      current.current = staged;
      setDraft(staged);
      setLanguage(approvedLanguage ?? savedLanguage);
      setSource(savedSource.source);
      setVisibleIndices(null);
      setEditorRevision(value => value + 1);
      attempt.current = undefined;
    } catch (error) {
      if (sameSession()) recordFailure(error);
    } finally {
      inFlight.current = false;
      if (sameSession()) setOpening(false);
    }
  }

  function save(update: Partial<ListingDraftContent>, uploadedIndex?: number) {
    const sameSession = sessionLifecycle();
    setPendingSaves(count => count + 1);
    setFailure(undefined);
    const operation = queue.current.catch(() => undefined).then(async () => {
      const previous = current.current;
      const draftId = previous?.draft_id;
      if (!sameSession() || !previous || !draftId) throw new Error('SESSION_CHANGED');
      let staged = previous;
      if (uploadedIndex !== undefined) {
        // Upload can advance the draft without returning a version. Rebase on the
        // scoped read and require a reload if sample choices changed elsewhere.
        const latest = await readScopedListingDraft(draftId);
        if (!sameSession()) throw new Error('SESSION_CHANGED');
        verifyDraft(latest, draftId);
        if (latest.version < previous.version || sampleIndices(latest.content) !== sampleIndices(previous.content) ||
          latest.content.sample_decision !== previous.content.sample_decision) throw new Error('SAMPLE_DRAFT_CHANGED');
        staged = latest;
      }
      const content = { ...staged.content, ...update };
      const payload = contentSnapshot(content);
      if (attempt.current?.payload !== payload || attempt.current.version !== staged.version) {
        attempt.current = { payload, version: staged.version, requestId: crypto.randomUUID() };
      }
      const saved = await saveListingDraft(content,staged.version,attempt.current.requestId,draftId);
      if (!sameSession()) throw new Error('SESSION_CHANGED');
      verifyDraft(saved, draftId);
      const verifiedNoOp = saved.version === staged.version && contentSnapshot(staged.content) === payload &&
        contentSnapshot(saved.content) === payload;
      if ((!verifiedNoOp && saved.version !== staged.version + 1) || !reflectsChoice(saved.content, content)) {
        throw new Error('SAMPLE_DRAFT_CHANGED');
      }
      attempt.current = undefined;
      current.current = saved;
      setDraft(saved);
      const previousLanguage = parseListingLanguage(previous.content.listing_language);
      setLanguage(choice => baseLanguage ?? (choice === previousLanguage ? parseListingLanguage(saved.content.listing_language) : choice));
    });
    queue.current = operation;
    return operation.catch(error => {
      if (sameSession()) recordFailure(error);
      throw error;
    }).finally(() => { if (sameSession()) setPendingSaves(count => count - 1); });
  }

  const savedLanguage = parseListingLanguage(draft?.content.listing_language);
  const savedIndices = draft?.content.sample_object_indices ?? [];
  const samplesPending = uploading || pendingSaves > 0 ||
    (visibleIndices !== null && JSON.stringify(visibleIndices) !== JSON.stringify(savedIndices));
  const code = authorityCode(failure);
  const superseded = code === 'DRAFT_SUPERSEDED';
  return <section aria-label="Change free sample files" className="mt-4 space-y-3">
    {!draft && <button type="button" className={buttonClass} disabled={opening} onClick={() => void open()}>
      {opening ? 'Opening sample draft…' : 'Change free sample files'}
    </button>}
    {failure != null && <>
      <p role="alert" className="text-sm text-red-800">
        {superseded ? 'This sample draft expired. Open a new private sample draft to continue.'
          : code === 'SAMPLE_DRAFT_CHANGED' ? 'The sample draft changed. Reload it to see the saved choices before continuing.'
          : code === 'SAMPLE_AMENDMENT_DISABLED' || code === 'SAMPLE_AMENDMENT_UNAVAILABLE' || code === 'UNAVAILABLE'
          ? 'Changing samples is unavailable for this listing.'
          : code === 'SOURCE_CONNECTION_CHANGED' || code === 'STALE_BASE_VERSION'
            ? 'The listing or storage changed. Refresh your published listings and try again.'
            : listingDraftError(failure)?.message ?? 'The sample draft could not be saved or loaded. Try again.'}
      </p>
      <NativeSellerAuth error={nativeAuthError(failure)} />
      {draft && <button type="button" className={buttonClass} disabled={uploading || pendingSaves > 0 || opening}
        onClick={() => void open()}>{superseded ? 'Open new sample draft' : 'Reload sample draft'}</button>}
    </>}
    {draft?.draft_id && source && (connection ? <>
      {reviewing ? <>
        <button type="button" className={buttonClass} onClick={() => setReviewing(false)}>Edit sample choices</button>
        <SellerReview active={active} enabled sampleDraftId={draft.draft_id} />
      </> : <>
        <ListingLanguageSelect value={language} disabled={!!baseLanguage || pendingSaves > 0 || opening || superseded}
          allowUnknown={!savedLanguage}
          className="block rounded-lg border border-gray-300 px-3 py-2 text-sm" onChange={setLanguage} />
        {language !== savedLanguage && <button type="button" className={buttonClass} disabled={samplesPending || opening || superseded}
          onClick={() => void save({ listing_language: language }).catch(() => undefined)}>Save original listing language</button>}
        <fieldset disabled={uploading || pendingSaves > 0 || opening || superseded} className="min-w-0">
          <ObjectBrowser key={editorRevision} connection={connection} initialSelection={objects} sourceVersion={source.version} draftId={draft.draft_id}
            sampleFilesAvailable initialSampleIndices={savedIndices} sampleLimits={DEFAULT_SAMPLE_LIMITS} samplesOnly
            onUploadPending={setUploading} onVisibleSampleSelectionChange={setVisibleIndices}
            onSampleUploadFailure={recordFailure}
            onSaveSampleSelection={(indices, _draftId, uploadedIndex) => save({ sample_decision: indices.length ? 'member_files' : 'none', sample_object_indices: indices }, uploadedIndex)} />
        </fieldset>
        <button type="button" className={buttonClass} disabled={samplesPending || opening || !!failure || language !== savedLanguage}
          onClick={() => setReviewing(true)}>Review sample changes</button>
      </>}
    </> : <p role="alert">The storage connection changed. Refresh your published listings before editing the sample.</p>)}
  </section>;
}
