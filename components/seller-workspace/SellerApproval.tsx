'use client';
import {authSessionIdentity,useAuthStore} from '@/store/auth';
import { useEffect, useRef, useState } from 'react';
import {sampleAmendmentError, sampleAmendmentErrorCode} from "@/lib/listing-action-error";
import type {PublicationReceipt} from "@/api/sellerListingPublication";
import axios from 'axios';
import NativeSellerAuth from '@/components/NativeSellerAuth';
import Link from 'next/link';
import {estateSellerConfirmation, confirmEstateSeller} from '@/api/listingAuthority';
import {publishEstateGateway} from '@/api/sellerGateways';
import {readPublication, type PublicationState} from '@/api/sellerListingPublication';
import type {AuthorityReview} from '@/api/sellerWorkspace';
import type {SavedListingDraft} from '@/api/sellerListingDraft';
import {authorityCode, estateMessage} from '@/lib/vectoraizHandoff';
import {nativeAuthError, nativeRead, nativeWrite, sessionLifecycle} from '@/api/connector-seller-settings';
import {useListingFlow} from './GuidedListingFlow';
import {publicListingPriceCopy,publicPriceRefusal} from '@/lib/public-listing-price';
import {useAllAILocale} from '@/components/allai/AllAIContext';
import SellerPublication from './SellerPublication';
import { approveListingReview, canApproveReviewLicense, SAMPLE_AMENDMENT_CONFIRMATION, reviewConfirmationKeys, type ListingReview, type ApprovalReceipt } from '@/api/sellerListingReview';
import CovenantConfirmationStatus from './CovenantConfirmationStatus';
import {isSignableLicenseSelection} from '@/api/listingLicenses';
import { listingPolishEnabled, reviewError, reviewNetworkFailure, type ReviewError } from '@/api/listingPolish';
import { listingPolish as polishCopy } from '@/lib/i18n/listing-polish';
import { useOptionalSellerListingDraft } from './SellerListingDraftStore';
import { PolishApprovalRecovery } from './PolishApprovalRecovery';
import { pendingPolishAccept, usePendingPolishAccept } from './pendingPolishAccept';

export default function SellerApproval({review, active, rendered,disabled=false,standalone=false,showSample,onPublished,onDisabled}: {review: ListingReview; active: boolean; rendered: boolean;disabled?:boolean;standalone?:boolean;showSample?:boolean;onPublished?:(receipt:PublicationReceipt)=>void;onDisabled?:()=>void}) {
  const priceCopy=publicListingPriceCopy[useAllAILocale()];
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
  const ready = active && rendered && !disabled && confirmed &&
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
      if (priceRefusal) setError(priceRefusal);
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
  if (receipt) return <><p role="status" className="rounded-xl border border-green-200 bg-green-50 p-5 text-sm text-green-900">Review approved and saved.</p>{covenantStatus}{!flow&&<SellerPublication key={receipt.id} approval={receipt} firstPublicationPrice={review.fields?.price} active={active} rendered={rendered} standalone={standalone} showSample={showSample} onPublished={onPublished} onDisabled={onDisabled} />}</>;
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

type EstateSellerApprovalProps = {
  review: AuthorityReview;
  draft: SavedListingDraft;
  listingId?: string | null;
  onRefresh: () => void;
};

export function EstateSellerApproval(props: EstateSellerApprovalProps) {
  const {review, draft} = props;
  const saved = review.seller_review;
  const binding = JSON.stringify([draft.draft_id, draft.version, review.binding_hash, saved?.authority_binding_hash,
    saved?.frozen_confirmation?.authority_version_id]);
  return <EstateSellerConfirmation key={binding} {...props} />;
}

function EstateSellerConfirmation({review, draft, listingId, onRefresh}: EstateSellerApprovalProps) {
  const [checked, setChecked] = useState(false);
  const [mandateConfirmed, setMandateConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [approval, setApproval] = useState<ApprovalReceipt | null>(null);
  const action = useRef<AbortController | null>(null);
  const key = useRef<string | null>(null);
  const frozen = review.seller_review?.frozen_confirmation;
  const purchaser = !!review.purchaser_view;
  const saved = review.seller_review;
  const licensed = saved?.public_preview?.public_fields.license_terms != null ||
    (saved?.public_preview === undefined && !!draft.content.license_selection);
  const license = licensed ? draft.content.license_selection : undefined;
  const mandateStatement = saved?.statement_variants?.estate_mandate_authorised;
  const authorityConfirmed = mandateStatement ? mandateConfirmed : checked;
  useEffect(() => () => {action.current?.abort();}, []);
  async function act() {
    if (action.current || ((!checked || !authorityConfirmed) && frozen?.state !== 'current')) return;
    const controller = new AbortController();
    const same = sessionLifecycle();
    action.current = controller;
    setBusy(true);
    setError('');
    key.current ??= crypto.randomUUID();
    try {
      if (purchaser && frozen?.state === 'current' && listingId && frozen.binding_hash) {
        await publishEstateGateway(listingId, frozen.authority_version_id, frozen.binding_hash, key.current, controller.signal);
      } else {
        if (licensed && !license || !draft.draft_id || !saved?.review_hash || !saved.render_hash || !saved.authority_binding_hash || !saved.statement_variants) return;
        const body = estateSellerConfirmation({draftId: draft.draft_id, requestId: key.current,
          reviewHash: saved.review_hash, renderHash: saved.render_hash, bindingHash: saved.authority_binding_hash,
          variants: saved.statement_variants, authorityConfirmed, license});
        const receipt = await confirmEstateSeller(review.authority_version_id, purchaser, body, controller.signal);
        if (!same() || controller.signal.aborted) return;
        if (receipt.approval) {setApproval(receipt.approval);return;}
      }
      if (same() && !controller.signal.aborted) onRefresh();
    } catch (failure) {
      if (same() && !controller.signal.aborted) setError(authorityCode(failure) === 'AUTHORITY_CONFIRMATION_REQUIRED'
        ? 'This review may need company approval before you can publish. Ask your company administrator to check the review, then try again.'
        : estateMessage(failure));
    } finally {
      if (action.current === controller) action.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (approval) return <EstateBucketPublication approval={approval} onPublished={onRefresh}/>;
  if (frozen?.state === 'current' && purchaser) return listingId ? <>
    <p>The seller review is saved. Publish when you are ready for buyers to see this listing.</p>
    <button className="rounded bg-indigo-700 px-3 py-2 text-white" type="button" disabled={busy} onClick={() => void act()}>
      {busy ? 'Publishing…' : error ? 'Try again' : 'Publish listing'}
    </button>{error && <p role="alert">{error}</p>}
  </> : <p>Open the listing in Your listings to continue publishing. <Link className="underline" href="/dashboard/listings">Your listings</Link></p>;
  if (frozen?.state === 'current' && frozen.approval_id && draft.draft_id && saved?.review_hash && saved.render_hash)
    return <RecoveredEstateApproval review={review} draft={draft} onPublished={onRefresh} />;
  const organisationStatement = saved?.statement_variants?.organisation_authorised;
  if ((!mandateStatement && !organisationStatement) || !saved?.review_hash) return null;
  return <section className="space-y-3" aria-label="Confirm your authority to sell">
    <ul className="list-disc pl-5">
      <li>I have the rights needed to sell the selected data.</li>
      <li>I have reviewed the selected data and am authorized to make it available under this listing.</li>
      {license ? <>
        <li>I confirm the price shown in this review.</li>
        <li>I confirm the selected licence and AI-training setting shown in this review.</li>
        <li>I accept the ai.market Marketplace Listing Covenant shown in this review and confirm my authority to do so.</li>
      </> : <li>I confirm the price and license shown in this review.</li>}
      <li>When I publish, the listing fields and my sample choice become public on ai.market. They may be shared with search engines, AI assistants, HuggingFace and other AI discovery systems, and may be used by AI-training crawlers.</li>
      {organisationStatement && <li>{organisationStatement}</li>}
    </ul>
    <label className="block"><input type="checkbox" checked={checked} disabled={busy} onChange={event => setChecked(event.target.checked)} /> I confirm all of the above.</label>
    {mandateStatement && <label className="block"><input type="checkbox" checked={mandateConfirmed} disabled={busy}
      onChange={event => setMandateConfirmed(event.target.checked)} /> {mandateStatement}</label>}
    <button type="button" className="rounded bg-indigo-700 px-3 py-2 text-white disabled:opacity-50" disabled={!checked || !authorityConfirmed || busy || licensed && !license} onClick={() => void act()}>
      {busy ? 'Saving review…' : error ? 'Try again' : 'Confirm seller review'}
    </button>
    {error && <p role="alert">{error}</p>}
  </section>;
}

function RecoveredEstateApproval({review, draft, onPublished}: {review: AuthorityReview; draft: SavedListingDraft; onPublished: () => void}) {
  const [receipt, setReceipt] = useState<ApprovalReceipt | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const id = review.seller_review?.frozen_confirmation?.approval_id;
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    // Recover the existing approval from the seller review read, with no new freeze.
    void nativeRead<{approval?: ApprovalReceipt | null}>('/seller-workspace/listing-review', {
      params: {draft_id: draft.draft_id}, signal: controller.signal,
    }).then(response => {
      const value = response.approval;
      if (!value || value.id !== id || value.review_hash !== review.seller_review?.review_hash ||
          value.render_hash !== review.seller_review?.render_hash) throw new Error('AUTHORITY_REVIEW_STALE');
      setReceipt({...value, draft_id: draft.draft_id ?? undefined, license_selection: value.license_selection ?? undefined});
    }).catch(() => {if (!controller.signal.aborted) setError(true);});
    return () => controller.abort();
  }, [draft, id, retry, review]);
  if (receipt) return <EstateBucketPublication approval={receipt} onPublished={onPublished}/>;
  return error ? <><p role="alert">We could not load your saved approval. Try again before publishing.</p>
    <button type="button" className="underline" onClick={() => setRetry(value => value + 1)}>Try again</button>
  </> : <p role="status">Loading your saved approval…</p>;
}

function EstateBucketPublication({approval, onPublished}: {approval: ApprovalReceipt; onPublished: () => void}) {
  if (approval.license_selection) return <SellerPublication approval={approval} active rendered />;
  return <EstateBucketPublishWithoutSigning approval={approval} onPublished={onPublished}/>;
}

function EstateBucketPublishWithoutSigning({approval, onPublished}: {approval: ApprovalReceipt; onPublished: () => void}) {
  const [state, setState] = useState<PublicationState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const action = useRef<AbortController|null>(null);
  const key = useRef<string|null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const same = sessionLifecycle();
    setError('');
    void readPublication(approval, controller.signal).then(result => {
      if (same() && !controller.signal.aborted) setState(result);
    }).catch(() => {
      if (same() && !controller.signal.aborted) setError('We could not check publication. Try again before publishing.');
    });
    return () => {controller.abort();action.current?.abort();};
  }, [approval, retry]);
  async function publish() {
    if (!state?.publication_available || state.publication || action.current) return;
    const controller = new AbortController();
    const same = sessionLifecycle();
    action.current = controller;
    key.current ??= crypto.randomUUID();
    setBusy(true);
    setError('');
    try {
      await nativeWrite('/seller-workspace/listing-publication', {
        approval_id: approval.id, request_id: key.current, review_hash: approval.review_hash, render_hash: approval.render_hash,
      }, controller.signal);
      if (same() && !controller.signal.aborted) onPublished();
    } catch (failure) {
      if (same() && !controller.signal.aborted) setError(authorityCode(failure) === 'AUTHORITY_CONFIRMATION_REQUIRED'
        ? 'This review may need company approval. Ask your company administrator to check it, then try again.'
        : estateMessage(failure));
    } finally {
      if (action.current === controller) action.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  if (state?.publication) return <Link className="underline" href={`/listings/${encodeURIComponent(state.publication.slug)}`}>View published listing</Link>;
  return <section aria-label="Publish your estate listing" className="space-y-2">
    {error && <p role="alert">{error}</p>}
    {state ? state.publication_available ? <button className="rounded bg-indigo-700 px-3 py-2 text-white" type="button"
      disabled={busy} onClick={() => void publish()}>{busy ? 'Publishing…' : error ? 'Try again' : 'Publish listing'}</button> :
      <p>Publishing is unavailable for this listing. <Link className="underline" href="/support">Get help publishing</Link></p> :
      error ? <button type="button" className="underline" onClick={() => setRetry(value => value + 1)}>Try again</button> :
        <p role="status">Checking publication status…</p>}
  </section>;
}
