'use client';
import type {SellerWorkspaceConnection} from '@/api/sellerWorkspace';
import {authSessionIdentity,useAuthStore} from '@/store/auth';
import { useEffect, useRef, useState } from 'react';
import {sampleAmendmentError, sampleAmendmentErrorCode} from "@/lib/listing-action-error";
import type {PublicationReceipt} from "@/api/sellerListingPublication";
import axios from 'axios';
import NativeSellerAuth from '@/components/NativeSellerAuth';
import {nativeAuthError} from '@/api/connector-seller-settings';
import {useListingFlow} from './GuidedListingFlow';
import {publicListingPriceCopy,publicPriceRefusal} from '@/lib/public-listing-price';
import {editionCopy,editionError} from '@/lib/i18n/workspace-editions';
import {useAllAILocale} from '@/components/allai/AllAIContext';
import SellerPublication from './SellerPublication';
import { approveListingReview, canApproveReviewLicense, SAMPLE_AMENDMENT_CONFIRMATION, reviewConfirmationKeys, type ListingReview } from '@/api/sellerListingReview';
import CovenantConfirmationStatus from './CovenantConfirmationStatus';
import {hasEvaluationOnlySelection,isSignableLicenseSelection,licenseSelectionInvalid,LICENSE_SELECTION_INVALID} from '@/api/listingLicenses';
import {useEvaluationOnlyLicenceCapability,useEvaluationOnlyStockVerification} from '@/hooks/useEvaluationOnlyStockVerification';
import { listingPolishEnabled, reviewError, reviewNetworkFailure, type ReviewError } from '@/api/listingPolish';
import { listingPolish as polishCopy } from '@/lib/i18n/listing-polish';
import { useOptionalSellerListingDraft } from './SellerListingDraftStore';
import { PolishApprovalRecovery } from './PolishApprovalRecovery';
import { pendingPolishAccept, usePendingPolishAccept } from './pendingPolishAccept';

export default function SellerApproval({review, connection, active, rendered,disabled=false,standalone=false,showSample,onPublished,onDisabled}: {review: ListingReview; connection?: SellerWorkspaceConnection; active: boolean; rendered: boolean;disabled?:boolean;standalone?:boolean;showSample?:boolean;onPublished?:(receipt:PublicationReceipt)=>void;onDisabled?:()=>void}) {
  const locale = useAllAILocale();
  const priceCopy=publicListingPriceCopy[locale];
  const workspaceFlow=useListingFlow();
  const flow=standalone ? null : workspaceFlow;
  const draftStore = useOptionalSellerListingDraft();
  const polishEnabled = !standalone && listingPolishEnabled();
  const pendingAccept = usePendingPolishAccept(polishEnabled);
  const sessionIdentity=useAuthStore(authSessionIdentity);
  const [confirmed, setConfirmed] = useState(false);
  const [receipt, setReceipt] = useState(review.approval ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authError,setAuthError] = useState<unknown>(null);
  const [stale, setStale] = useState(false);
  const [polishRefusal, setPolishRefusal] = useState<ReviewError | null>(null);
  const [polishNotice, setPolishNotice] = useState('');
  const identity = useRef<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => {controller.current?.abort();controller.current = null;setBusy(false);};
  }, [sessionIdentity]);
  useEffect(() => {
    if (!active) {controller.current?.abort();controller.current = null;setBusy(false);}
  }, [active]);
  const sampleDecision=review.sample_decision??'none';
  const confirmationKeys=reviewConfirmationKeys(review);
  const signoffAtLicence=!!review.license_selection && !confirmationKeys.includes('covenant_authority_confirmed');
  const covenantConfirmed=!!review.license_selection&&isSignableLicenseSelection(review.license_selection);
  const amendment = review.confirmation_version === SAMPLE_AMENDMENT_CONFIRMATION;
  const selection = review.license_selection;
  const evaluationOnly = hasEvaluationOnlySelection(selection);
  const standaloneCapability = useEvaluationOnlyLicenceCapability(active && evaluationOnly && !flow);
  const evaluationOnlyEnabled = flow?.evaluationOnlyEnabled ?? standaloneCapability;
  const stock = useEvaluationOnlyStockVerification(selection, active && !receipt && evaluationOnlyEnabled);
  const ready = !flow?.editionLocked && stock.ready && active && rendered && !disabled && confirmed &&
    (amendment || signoffAtLicence ? canApproveReviewLicense(review) : true) &&
    !stale && !receipt && !polishRefusal && !flow?.polishBusy && !pendingAccept;
  async function approve(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || controller.current || flow?.polishLock?.current || polishEnabled && pendingPolishAccept()) return;
    const request = new AbortController();controller.current = request;
    if (!identity.current) {
      const storageKey = `workspace-sample-approval:${review.draft_id}:${review.review_hash}`;
      identity.current = crypto.randomUUID();
      if (amendment) {
        try {
          identity.current = sessionStorage.getItem(storageKey) ?? identity.current;
          sessionStorage.setItem(storageKey, identity.current);
        } catch { /* The in-memory key still protects retries during this visit. */ }
      }
    }
    setBusy(true);setError(null);setAuthError(null);setPolishNotice('');
    if (polishEnabled) flow?.setPolishNotice?.('');
    try {
      const saved = await approveListingReview(review, identity.current, request.signal);
      if (!request.signal.aborted) {setReceipt(saved);flow?.approved(saved);}
    } catch (failure) {
      if (request.signal.aborted) return;
      if (amendment && sampleAmendmentErrorCode(failure) === "sample_amendment_disabled") onDisabled?.();
      if (!amendment && polishEnabled && !reviewNetworkFailure(failure)) identity.current = null;
      setAuthError(nativeAuthError(failure));
      const priceRefusal=publicPriceRefusal(failure,priceCopy);
      if (review.new_edition) {
        setStale(axios.isAxiosError(failure) && failure.response?.status === 409);
        setError(editionError(failure,editionCopy(locale)));
      } else if (licenseSelectionInvalid(failure)) setError(LICENSE_SELECTION_INVALID);
      else if (priceRefusal) setError(priceRefusal);
      else if (axios.isAxiosError(failure) && failure.response?.status === 409) {
        const refusal = reviewError(failure);
        if (!amendment && polishEnabled && (refusal.code === 'REVIEW_CONFLICT' || refusal.stale_removals?.length || refusal.removals_required ||
            refusal.message?.startsWith(polishCopy.evidenceChanged) || refusal.code === 'FACT_CONFIRMATION_REQUIRED')) {
          setPolishRefusal(refusal);
        } else {
          setStale(true);
          setError(amendment ? sampleAmendmentError(failure, "Return to sample choices and review again.") :
            "The listing or files changed. Refresh the saved review and confirm it again.");
        }
      } else setError('Approval saving could not be confirmed. Your choices are still here. Try approving again.');
    } finally {
      if (controller.current === request) {controller.current = null;setBusy(false);}
    }
  }
  const sampleFiles=typeof review.sample_status==='object'?review.sample_status.files:[];
  const covenantStatus=!amendment&&signoffAtLicence&&covenantConfirmed&&<CovenantConfirmationStatus confirmedAt={review.covenant_confirmed_at}/>;
  if (receipt) return <><p role="status" className="rounded-xl border border-green-200 bg-green-50 p-5 text-sm text-green-900">Review approved and saved.</p>{covenantStatus}{!flow&&<SellerPublication connection={connection} key={receipt.id} approval={receipt} firstPublicationPrice={review.fields?.price} active={active} rendered={rendered} standalone={standalone} showSample={showSample} onPublished={onPublished} onDisabled={onDisabled} />}</>;
  return <><form onSubmit={approve} className="space-y-5 rounded-xl border border-gray-200 bg-white p-5 sm:p-6">
    <fieldset disabled={busy || !active || stale || disabled || !!polishRefusal} className="space-y-4"><legend className="text-lg font-semibold text-gray-900">Confirm this review</legend>
      {review.source_page&&<p className="text-sm font-medium text-gray-900">Files included ({review.source_page.total_count.toLocaleString('en')})</p>}
      <p className="text-sm leading-6 text-gray-600">By ticking the box below you confirm that:</p>
      <ul aria-label="Review confirmations" className="ml-5 list-disc space-y-1 text-sm leading-6 text-gray-700">
        {sampleDecision==='none'&&<li>This listing has no public sample.</li>}
        {confirmationKeys.map(key => <li key={key}>{review.confirmation_statements[key]}{key==='sample_files_confirmed'&&<ul aria-label="Files covered by sample confirmation" className="mt-1 space-y-1 text-xs text-gray-600">{sampleFiles.map(file=><li key={file.index}>{file.key_basename} · {file.size.toLocaleString('en')} bytes · index {file.index}</li>)}</ul>}</li>)}
      </ul>
      <label className="flex items-start gap-3 text-sm font-medium leading-6 text-gray-900"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-indigo-700" /><span>I confirm all of the above.</span></label>
    </fieldset>
    {covenantStatus}
    {evaluationOnly && !evaluationOnlyEnabled && <p role="alert" className="text-sm text-red-800">{LICENSE_SELECTION_INVALID}</p>}
    {stock.failed && <p role="alert" className="text-sm text-red-800">The licence documents could not be verified.</p>}
    <button type="submit" disabled={!ready || busy} className="rounded-lg bg-indigo-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-800 disabled:cursor-not-allowed disabled:opacity-50">{busy ? 'Saving approval…' : 'Approve this review'}</button>
    {!ready&&!busy&&!polishRefusal&&<p role="status" className="text-sm text-amber-900">{stale?'Refresh the saved review before approving.':disabled?'Finish saving your file or sample choice in Choose your files, then refresh this review.':!rendered?'Wait for the saved listing and file preview to finish loading.':'Tick the confirmation box to continue.'}</p>}
    <p className="text-sm text-gray-600">Approval saves this exact review. It does not publish your listing.</p>
    {!!authError&&<NativeSellerAuth error={authError} />}
    {error && !authError && <p role="alert" className="text-sm text-red-800">{error}</p>}
    {polishNotice && <p role="status" className="text-sm text-green-900">{polishNotice}</p>}
  </form>
    {polishRefusal && <PolishApprovalRecovery refusal={polishRefusal} active={active && !pendingAccept}
      dirty={flow?.listingDirty} displayedVersion={review.draft_version}
      draft={draftStore?.draft?.draft_id === review.draft_id ? draftStore?.draft ?? null : null}
      reload={draftStore?.reload} lock={flow?.polishLock} onBusy={flow?.setPolishBusy}
      onEdit={flow ? () => flow.navigate('listing') : undefined}
      onResolved={() => { setPolishRefusal(null); setPolishNotice(polishCopy.confirmed); }}
      onDiscarded={saved => {
        const notice = saved?.draft_id === review.draft_id && saved?.review_run_id ? polishCopy.removedWithEarlierReview : polishCopy.removed;
        setPolishRefusal(null);setStale(true);
        if (flow) { flow.setPolishNotice(notice); flow.refreshReview(); }
        else setPolishNotice(notice);
      }} />}
  </>;
}
