'use client';
import {useEffect, useRef, useState} from 'react';
import axios from 'axios';
import {cancelSampleAmendment} from '@/api/sellerListingDraft';
import {readSampleAmendmentSource, rebindSampleAmendmentSource, type SourceRead} from '@/api/sellerListingSource';
import {readCurrentWorkspacePublication, type PublicationReceipt} from '@/api/sellerListingPublication';
import {readPreview, nativeAuthError, type PreviewStatus} from '@/api/connector-seller-settings';
import {readSampleAmendmentConsentRevision, readSampleAmendmentReview, recoverSampleAmendmentApproval, reviewSampleAmendment, type SampleAmendmentReview, type SamplePreviewChoice} from '@/api/sellerListingReview';
import {sampleAmendmentError, sampleAmendmentErrorCode} from '@/lib/listing-action-error';
import {listingLanguageNames, parseListingLanguage, type ListingLanguage} from '@/lib/i18n/listing-language';
import type {SellerWorkspaceConnection} from '@/api/sellerWorkspace';
import ListingLanguageSelect from '@/components/listing/ListingLanguageSelect';
import NativeSellerAuth from '@/components/NativeSellerAuth';
import {useSampleAmendmentDraft} from './SellerListingDraftStore';
import {FrozenWorkspaceSampleSelection} from './WorkspaceData';
import {SampleAmendmentPreviewConsent} from './SellerPreviewConsent';
import {SampleAmendmentConfirmation} from './SellerReview';

const buttonClass = 'rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50';

const emptyPreviewChoice = (consentRevision: number): SamplePreviewChoice => ({
  enabled: false, consent_revision: consentRevision, grant_ids: [], profile: null,
});
const languageConflict = 'listing_language_conflicts_with_unchanged_copy';

function languageFieldUnavailable(failure: unknown) {
  if (!axios.isAxiosError(failure) || failure.response?.status !== 422) return false;
  const detail = failure.response.data?.detail;
  return Array.isArray(detail) && detail.some(issue => issue?.type === 'extra_forbidden' &&
    JSON.stringify(issue.loc) === '["body","content","listing_language"]');
}

type AmendmentDetails = {
  source: SourceRead | null;
  publication: PublicationReceipt;
  consent: Pick<PreviewStatus, 'version' | 'eligible_grant_ids' | 'publication_version_id'> | null;
};

async function readAmendmentConsent(
  draftId: string, listingId: string, baseVersionId: string, signal: AbortSignal,
): Promise<NonNullable<AmendmentDetails['consent']>> {
  try {
    const consent = await readPreview(listingId, signal);
    if (consent.publication_version_id !== baseVersionId) throw new Error('STALE_BASE_VERSION');
    return consent;
  } catch (failure) {
    // Older readers can miss legacy publications. The scoped draft review supplies only the revision.
    if (!axios.isAxiosError(failure) || failure.response?.status !== 404) throw failure;
    const version = await readSampleAmendmentConsentRevision(draftId, listingId, baseVersionId, signal);
    return {version, publication_version_id: baseVersionId};
  }
}

async function readUploadedSampleIndices(draftId: string, publication: PublicationReceipt, signal: AbortSignal,
  onLanguageConflict: (failure: unknown) => void, expectedDraftVersion?: number) {
  try {
    const review = await readSampleAmendmentReview(draftId, publication.listing_id, publication.listing_version_id, signal);
    signal.throwIfAborted();
    if (expectedDraftVersion !== undefined && review.draft_version !== expectedDraftVersion) {
      throw new Error('DRAFT_CONFLICT');
    }
    return review.sample_files.filter(file => file.state === 'available').map(file => file.index);
  } catch (failure) {
    signal.throwIfAborted();
    const code = sampleAmendmentErrorCode(failure);
    if (code === languageConflict) {
      onLanguageConflict(failure);
      return [];
    }
    // If any binding is missing, the owner review cannot verify the selected set.
    if (code === 'sample_selection_changed') return [];
    throw failure;
  }
}

function approvedDraftLanguage(draftId: string, version: number, savedLanguage?: ListingLanguage) {
  const key = `workspace-sample-approved-language:${draftId}`;
  try {
    if (version > 1) return parseListingLanguage(sessionStorage.getItem(key));
    if (savedLanguage) sessionStorage.setItem(key, savedLanguage);
    else sessionStorage.removeItem(key);
  } catch { /* The stage response still identifies the approved language. */ }
  return version === 1 ? savedLanguage : undefined;
}

function currentConnection(connections: SellerWorkspaceConnection[], source: SourceRead | null | undefined) {
  return connections.find(item => item.id === source?.content.connection_id &&
    item.version === source.content.connection_version && item.status === 'verified');
}

function samePaidSource(previous: SourceRead, rebound: SourceRead) {
  const before = previous.content;
  const after = rebound.content;
  return rebound.version === previous.version && before.connection_id === after.connection_id &&
    before.version_mode === after.version_mode && before.objects.length === after.objects.length &&
    before.objects.every((file, index) => {
      const next = after.objects[index];
      return file.key === next.key && file.version_id === next.version_id && file.etag === next.etag && file.size === next.size;
    });
}

export default function SampleAmendmentEditor({draftId, connections, refreshConnections, onReturn, onDisabled}: {
  draftId: string;
  connections: SellerWorkspaceConnection[];
  refreshConnections: (signal: AbortSignal) => Promise<SellerWorkspaceConnection[]>;
  onReturn: (listingId?: string, published?: boolean) => void;
  onDisabled: (draftCopyRemoved?: boolean) => void;
}) {
  const {draft, error: draftError, retry, saveSamples, refreshAfterUpload} = useSampleAmendmentDraft(draftId);
  const [detailsRevision, setDetailsRevision] = useState(0);
  const [details, setDetails] = useState<AmendmentDetails | null>(null);
  const [choice, setChoice] = useState<SamplePreviewChoice>(emptyPreviewChoice(0));
  const [uploadedIndices, setUploadedIndices] = useState<number[] | null>(null);
  const [visibleIndices, setVisibleIndices] = useState<number[] | null>(null);
  const [approvedLanguage, setApprovedLanguage] = useState<ListingLanguage>();
  const [languageChoice, setLanguageChoice] = useState<ListingLanguage>();
  const [languageUnavailable, setLanguageUnavailable] = useState(false);
  const [languageFailure, setLanguageFailure] = useState<unknown>(null);
  const [review, setReview] = useState<SampleAmendmentReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [sampleBusy, setSampleBusy] = useState(false);
  const [reloadRequired, setReloadRequired] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const lifetime = useRef<AbortController | null>(null);
  const action = useRef(false);
  const reboundSource = useRef<SourceRead | null>(null);
  const uploadReloadRevision = useRef(0);
  const listingId = draft?.listing_id;
  const baseVersionId = draft?.base_listing_version_id;
  const savedLanguage = parseListingLanguage(draft?.content.listing_language);
  const draftVersion = draft?.version;
  const disabled = useRef(onDisabled);
  disabled.current = onDisabled;

  useEffect(() => {
    if (draftVersion === undefined) return;
    const known = approvedDraftLanguage(draftId, draftVersion, savedLanguage);
    if (draftVersion === 1 || known) setApprovedLanguage(known);
  }, [draftId, draftVersion, savedLanguage]);

  useEffect(() => {
    const controller = new AbortController();
    const revision = uploadReloadRevision.current;
    lifetime.current = controller;
    setDetails(null);
    setUploadedIndices(null);
    setError(null);
    setLanguageFailure(null);
    setReview(null);
    setBusy(false);
    setSampleBusy(false);
    if (!listingId || !baseVersionId) return () => controller.abort();
    const {signal} = controller;
    const stale = () => signal.aborted || revision !== uploadReloadRevision.current;
    Promise.all([
      readSampleAmendmentSource(draftId, signal),
      readCurrentWorkspacePublication(listingId, signal),
    ]).then(async ([source, publication]) => {
      if (stale()) return;
      const rebound = reboundSource.current;
      reboundSource.current = null;
      if (rebound && (!source || !samePaidSource(rebound, source) ||
          source.content.connection_version !== rebound.content.connection_version)) {
        setDetails({source: {...rebound, connection_current: false}, publication, consent: null});
        throw new Error('SOURCE_CONNECTION_CHANGED');
      }
      setDetails({source, publication, consent: null});
      if (!source?.connection_current || publication.listing_version_id !== baseVersionId) return;
      const verifiedIndices = await readUploadedSampleIndices(draftId, publication, signal, setLanguageFailure);
      if (stale()) return;
      setUploadedIndices(verifiedIndices);
      const consent = await readAmendmentConsent(draftId, listingId, baseVersionId, signal);
      if (!stale()) {
        setDetails(current => current && {...current, consent});
        setChoice(emptyPreviewChoice(consent.version));
        setReloadRequired(false);
      }
    }).catch(failure => {
      if (!stale()) setError(failure);
    });
    return () => controller.abort();
  }, [draftId, listingId, baseVersionId, detailsRevision]);

  const failure = draftError ?? error ?? languageFailure;
  useEffect(() => {
    if (sampleAmendmentErrorCode(failure) === 'sample_amendment_disabled') disabled.current();
  }, [failure]);

  async function run(operation: (signal: AbortSignal) => Promise<void>) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || action.current || sampleBusy) return;
    action.current = true;
    setBusy(true);
    setError(null);
    try {
      await operation(signal);
    } catch (failure) {
      if (!signal.aborted) setError(failure);
    } finally {
      action.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  const source = details?.source;
  const connection = currentConnection(connections, source);
  const movedBase = !!details && details.publication.listing_version_id !== baseVersionId;
  const paused = details?.publication.status === 'unlisted' && !details.publication.is_listed;
  const eligibleState = paused || (details?.publication.status === 'published' && details.publication.is_listed);
  const canEdit = !!draft && !!details && !!source?.connection_current && !!connection && !movedBase && eligibleState;
  const indices = draft?.content.sample_object_indices ?? [];
  const language = approvedLanguage ?? languageChoice ?? savedLanguage;
  const languageDirty = language !== savedLanguage;
  const consent = details?.consent;
  const reviewReady = !!consent && !busy && !sampleBusy && !reloadRequired && !languageDirty && !languageFailure && visibleIndices !== null &&
    JSON.stringify(indices) === JSON.stringify(visibleIndices) && (!choice.enabled || choice.grant_ids.length > 0);
  const authError = nativeAuthError(failure);

  const refresh = (rebound: SourceRead | null = null) => {
    reboundSource.current = rebound;
    setDetails(null);
    setReview(null);
    setVisibleIndices(null);
    setLanguageChoice(undefined);
    setDetailsRevision(value => value + 1);
    retry();
  };

  function requireUploadReload() {
    uploadReloadRevision.current++;
    setVisibleIndices(null);
    setReview(null);
    setDetails(current => current && {...current, consent: null});
    setChoice(emptyPreviewChoice(0));
    setReloadRequired(true);
  }

  function prepareReview() {
    if (!draft || !reviewReady || !details || !consent) return;
    void run(async signal => {
      const proposed = indices.length ? choice : emptyPreviewChoice(consent.version);
      try {
        if (consent.publication_version_id !== draft.base_listing_version_id) {
          throw new Error('STALE_BASE_VERSION');
        }
        const fresh = await reviewSampleAmendment(draft, proposed, signal);
        const saved = await readSampleAmendmentReview(draft.draft_id, draft.listing_id, draft.base_listing_version_id, signal);
        if (!signal.aborted) setReview(recoverSampleAmendmentApproval(fresh, saved));
      } catch (failure) {
        const code = sampleAmendmentErrorCode(failure);
        if (code === languageConflict) setLanguageFailure(failure);
        if (code === 'sample_consent_changed') {
          setDetails({...details, consent: null});
          setChoice(emptyPreviewChoice(consent.version));
          const nextConsent = await readAmendmentConsent(draft.draft_id, draft.listing_id, draft.base_listing_version_id, signal);
          if (!signal.aborted) {
            setDetails({...details, consent: nextConsent});
            setChoice(emptyPreviewChoice(nextConsent.version));
          }
        }
        throw failure;
      }
    });
  }

  function saveLanguage() {
    if (!language || !details) return;
    void run(async signal => {
      try {
        await saveSamples(indices, language);
      } catch (failure) {
        if (!languageFieldUnavailable(failure) || signal.aborted) throw failure;
        setLanguageUnavailable(true);
        setLanguageChoice(undefined);
        return;
      }
      if (signal.aborted) return;
      setLanguageChoice(undefined);
      setLanguageFailure(null);
      setChoice(current => emptyPreviewChoice(current.consent_revision));
      await refreshReviewInputs(details.publication, signal);
    });
  }

  async function refreshReviewInputs(publication: PublicationReceipt, signal: AbortSignal) {
    const verified = await readUploadedSampleIndices(draftId, publication, signal, setLanguageFailure);
    if (signal.aborted) return;
    setUploadedIndices(current => [...new Set([...(current ?? []), ...verified])]);
    if (!consent) {
      const next = await readAmendmentConsent(draftId, publication.listing_id, publication.listing_version_id, signal);
      if (!signal.aborted) {
        setDetails(current => current && {...current, consent: next});
        setChoice(emptyPreviewChoice(next.version));
      }
    }
  }

  async function selectExistingSamples(next: number[]) {
    const signal = lifetime.current?.signal;
    if (!details || !signal || signal.aborted || action.current) throw new Error('DRAFT_CONFLICT');
    setError(null);
    const saved = await saveSamples(next);
    if (signal.aborted) return;
    setDetails(current => current && {...current, consent: null});
    setChoice(emptyPreviewChoice(0));
    try {
      const verified = await readUploadedSampleIndices(draftId, details.publication, signal, setLanguageFailure, saved.version);
      if (JSON.stringify(verified) !== JSON.stringify(next)) throw new Error('sample_selection_changed');
      const nextConsent = await readAmendmentConsent(draftId, saved.listing_id, saved.base_listing_version_id, signal);
      if (!signal.aborted) {
        setUploadedIndices(verified);
        setDetails(current => current && {...current, consent: nextConsent});
        setChoice(emptyPreviewChoice(nextConsent.version));
      }
    } catch (failure) {
      if (!signal.aborted) setError(failure);
    }
  }

  return <section aria-label="Change free sample" className="space-y-5">
    <h2 className="text-xl font-semibold text-gray-900">Change free sample{draft?.content.title ? ` · ${draft.content.title}` : ''}</h2>
    {approvedLanguage && !languageDirty && <p className="text-sm text-gray-700">Original listing language: {listingLanguageNames[approvedLanguage]}</p>}
    {paused && <p className="text-sm text-gray-700">Your sample will appear when you resume sales.</p>}
    {(!details || canEdit && uploadedIndices === null) && !failure && <p role="status">Loading your saved sample draft…</p>}
    {details && (movedBase || !eligibleState) && <p role="alert">This listing changed. Return to the listing to check its current status before starting a fresh sample change.</p>}
    {!!failure && !authError && <p role="alert" className="text-sm text-red-800">
      {sampleAmendmentError(failure, 'The sample change could not be completed. Refresh the draft or try again.')}
    </p>}
    {!!authError && <NativeSellerAuth error={authError} />}
    {details && source && !movedBase && eligibleState && !canEdit && <>
      <p className="text-sm text-gray-700">The storage connection changed. Reconnect it in Seller Workspace if needed, then verify the original paid files.</p>
      <button type="button" className={buttonClass} disabled={busy} onClick={() => void run(async signal => {
        const rebound = await rebindSampleAmendmentSource(draftId, signal);
        if (!rebound?.connection_current || !samePaidSource(source, rebound)) throw new Error('PAID_FILES_CHANGED');
        const inventory = await refreshConnections(signal);
        if (signal.aborted) return;
        if (!currentConnection(inventory, rebound)) throw new Error('SOURCE_CONNECTION_CHANGED');
        refresh(rebound);
      })}>Verify original paid files</button>
    </>}
    {canEdit && uploadedIndices !== null && !review && <fieldset disabled={busy || reloadRequired} className="space-y-5">
      <legend className="sr-only">Choose the resulting free sample</legend>
      <p className="text-sm text-gray-700">The paid file selection is fixed. Clear all free sample choices to remove the sample.</p>
      {languageUnavailable && <p role="status" className="text-sm text-gray-700">Original listing language editing is unavailable.</p>}
      {!languageUnavailable && (!approvedLanguage || languageDirty) && <ListingLanguageSelect value={language} disabled={sampleBusy || !!approvedLanguage}
        allowUnknown={!savedLanguage} onChange={setLanguageChoice} className="block rounded-lg border border-gray-300 px-3 py-2 text-sm" />}
      {!languageUnavailable && languageDirty && language && <button type="button" className={buttonClass} disabled={sampleBusy}
        onClick={saveLanguage}>Save original listing language</button>}
      <FrozenWorkspaceSampleSelection connection={connection} source={source} indices={indices} uploadedIndices={uploadedIndices} onSave={async next => {
        const signal = lifetime.current?.signal;
        await saveSamples(next);
        if (JSON.stringify(next) !== JSON.stringify(indices)) {
          setChoice(current => emptyPreviewChoice(current.consent_revision));
        }
        if (signal && !signal.aborted && (!consent || next.some(index => !uploadedIndices.includes(index)))) {
          try {
            await refreshReviewInputs(details.publication, signal);
          } catch (failure) {
            if (!signal.aborted) setError(failure);
          }
        }
      }} onVisibleChange={setVisibleIndices} controls={{
        draftId, onBusyChange: setSampleBusy, onDisabled, onSelectExisting: selectExistingSamples,
        onUploadNeedsReload: index => {
          setUploadedIndices(current => current?.filter(uploaded => uploaded !== index) ?? null);
          requireUploadReload();
        },
        onSourceChanged: () => setDetails(current => current?.source
          ? {...current, source: {...current.source, connection_current: false}} : current),
        onUploaded: async index => {
          await refreshAfterUpload();
          setChoice(current => emptyPreviewChoice(current.consent_revision));
          setUploadedIndices(current => [...new Set([...(current ?? []), index])]);
        },
      }} />
      {indices.length > 0 && consent && <SampleAmendmentPreviewConsent status={consent} choice={choice} onChange={setChoice} />}
      <button type="button" className={buttonClass} disabled={!reviewReady} onClick={prepareReview}>Review sample change</button>
    </fieldset>}
    {review && canEdit && <SampleAmendmentConfirmation key={review.review_hash} review={review} source={source} connection={connection}
      onDisabled={onDisabled} onPublished={receipt => {
        if (receipt.listing_id === listingId) onReturn(listingId, true);
      }} />}
    <div className="flex flex-wrap gap-3">
      {review && <button type="button" className={buttonClass} onClick={() => {setReview(null);setVisibleIndices(null);}}>Back to sample choices</button>}
      {(draft || !!draftError) && <button type="button" className={buttonClass} disabled={busy || sampleBusy} onClick={() => refresh()}>Reload sample draft</button>}
      {draft && <button type="button" className={buttonClass} disabled={busy || sampleBusy} onClick={() => void run(async signal => {
        await cancelSampleAmendment(draftId, signal);
        if (!signal.aborted) onReturn(listingId);
      })}>Cancel sample change</button>}
      <button type="button" className={buttonClass} disabled={busy || sampleBusy} onClick={() => onReturn(listingId)}>Back to listing</button>
    </div>
  </section>;
}
