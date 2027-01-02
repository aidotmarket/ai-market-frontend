'use client';
import type {SellerWorkspaceConnection} from '@/api/sellerWorkspace';
import {costConsent, disclosureVersion} from '@/lib/workspaceStorage';
import StorageDisclosure from './StorageDisclosure';
import Link from 'next/link';
import {authSessionIdentity,useAuthStore} from '@/store/auth';
import SellerListingPriceSupport from './SellerListingPriceSupport';
import SellerPreparation from './SellerPreparation';
import NativeSellerAuth from '@/components/NativeSellerAuth';
import {nativeAuthError,uuid} from '@/api/connector-seller-settings';
import type {PreparedListing} from '@/api/sellerListingPreparation';
import {notifyCapabilitiesChanged} from '@/components/onboarding/SellerSetupProgressBar';
import {useEffect,useRef,useState} from 'react';
import {DescribeListingAction,useListingFlow} from './GuidedListingFlow';
import SellerAtAGlance from '@/components/listings/SellerAtAGlance';
import ListingLiveShareCard from '@/components/listings/ListingLiveShareCard';
import {sampleAmendmentError, sampleAmendmentErrorCode, sampleAmendmentLicenceRefusal} from "@/lib/listing-action-error";
import axios from 'axios';
import {readPublication,publishListing,type PublicationReceipt,type PublicationState} from '@/api/sellerListingPublication';
import {belowPublicListingFloor,publicListingPriceCopy,publicPriceRefusal} from '@/lib/public-listing-price';
import {editionCopy,editionError} from '@/lib/i18n/workspace-editions';
import {useAllAILocale} from '@/components/allai/AllAIContext';
import {publicationRefusal} from '@/components/seller/provenance/SellerProvenance';
import type {ApprovalReceipt} from '@/api/sellerListingReview';
import {aiUseModeDisplaySummary,hasEvaluationOnlySelection,isCompleteLicenseSelection,licenseSelectionInvalid,LICENSE_SELECTION_INVALID} from '@/api/listingLicenses';
import {useEvaluationOnlyLicenceCapability,useEvaluationOnlyStockVerification} from '@/hooks/useEvaluationOnlyStockVerification';
import {EVALUATION_ONLY_SELLER_SUMMARY} from '@/lib/evaluationOnlyLicenceCopy';
import {legalIdentityFailure,LEGAL_IDENTITY_SUPPORT_PATH} from '@/api/sellerLegalIdentity';
import SellerTermsRefusalNotice from '@/components/legal/SellerTermsRefusalNotice';
import AcceptedTermsCoverChange from '@/components/legal/AcceptedTermsCoverChange';
import {currentSellerTermsReturnPath,sellerTermsRefusal,WORKSPACE_PUBLISH_RETURN,type SellerTermsRefusal} from '@/lib/seller-terms-refusal';
export default function SellerPublication({connection,approval,firstPublicationPrice,active,rendered,standalone=false,showSample,onPublished,onDisabled}:{connection?:SellerWorkspaceConnection;approval:ApprovalReceipt;firstPublicationPrice?:string;active:boolean;rendered:boolean;standalone?:boolean;showSample?:boolean;onPublished?:(receipt:PublicationReceipt)=>void;onDisabled?:()=>void}) {
  const workspaceFlow=useListingFlow();
  const flow=standalone ? null : workspaceFlow;
  const sessionIdentity=useAuthStore(authSessionIdentity);
  const storage = flow?.publicationConnection ?? connection;
  const provider = storage?.provider;
  const requiresConsent = provider === 'alibaba_oss' || provider === 'tencent_cos';
  const stage = requiresConsent && flow ? flow.capabilities?.providers[provider]?.publish : null;
  const paused = requiresConsent && !!flow && !(stage?.enabled && stage.status === 'available');
  const binding = requiresConsent && active && !paused ? JSON.stringify([sessionIdentity, approval.id, provider,
    storage?.id, storage?.version, storage?.bucket, storage?.region, storage?.scope, storage?.prefix, disclosureVersion]) : null;
  const [accepted, setAccepted] = useState(false);
  useEffect(() => { setAccepted(false); }, [binding]);
  const consentMissing = requiresConsent && (!accepted || paused);
  const amendment = !!approval.sample_amendment;
  const locale=useAllAILocale();
  const priceCopy=publicListingPriceCopy[locale];
  const edition = approval.new_edition;
  const copy = editionCopy(locale);
  const priceReadOnly=amendment || !!approval.base_listing_version_id;
  const priceBlocked=!priceReadOnly && belowPublicListingFloor(firstPublicationPrice ?? '');
  const resolvePreparation = !!approval.draft_id && (!amendment || !!approval.license_selection);
  // The approval receipt carries the server's authority and sample-amendment bindings.
  const unsignedSuccessor = !approval.license_selection &&
    (amendment || uuid(approval.authority_version_id));
  const requiresSignedPreparation = !!approval.base_listing_version_id && !unsignedSuccessor;
  const [preparationResolved,setPreparationResolved]=useState(false);
  const [preparation,setPreparation]=useState<PreparedListing|null>(null);
  const [localState,setState]=useState<PublicationState|null>(null);
  // An uncertain publication may already exist; recover it before offering preparation.
  const [publicationUnresolved,setPublicationUnresolved]=useState(false);
  const [busy,setBusy]=useState(false);
  const [localError,setError]=useState('');
  const [priceError,setPriceError]=useState<string>();
  const [authError,setAuthError]=useState<unknown>(null);
  const [stale,setStale]=useState(false);
  const [licenceRefusal,setLicenceRefusal]=useState<string>();
  const [termsRefusal,setTermsRefusal]=useState<{kind:SellerTermsRefusal;returnPath:string|null}|null>(null);
  const [retry,setRetry]=useState(0);
  // Set only when this view publishes; "Not now", a reload or another account clears it.
  const [shareListingId,setShareListingId]=useState<string|null>(null);
  const identity=useRef<string|null>(null);
  const action=useRef<AbortController|null>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const state=flow?flow.publication:localState;
  const selection = approval.license_selection;
  const evaluationOnly = hasEvaluationOnlySelection(selection);
  const standaloneCapability = useEvaluationOnlyLicenceCapability(active && evaluationOnly && !flow && !state?.publication);
  const evaluationOnlyEnabled = flow?.evaluationOnlyEnabled ?? standaloneCapability;
  const stock = useEvaluationOnlyStockVerification(selection, active && !state?.publication && evaluationOnlyEnabled);
  const flowPublication=flow?.publication;
  useEffect(()=>{
    // The provider clears publication while loading and leaves it null on failure.
    if (flowPublication && !action.current) setPublicationUnresolved(false);
  },[flowPublication]);
  const displayedLicenceRefusal=state?.publication ? undefined : licenceRefusal;
  const error=priceError||localError||displayedLicenceRefusal||(flow?.publicationError??'');
  useEffect(() => {
    if (edition && active && error) alert.current?.focus();
  }, [edition,active,error]);
  const canCorrectPrice=!priceReadOnly && (priceError===priceCopy.belowMinimum || priceError===priceCopy.refusal ||
    priceError===priceCopy.amountFormat || priceError===priceCopy.storageMinimum);
  const signedPreparation = preparation?.status === 'signed' && preparation.binding.approval_id === approval.id &&
    preparation.binding.base_version_id === (approval.base_listing_version_id ?? null) ? preparation : null;
  const preparationReady = (!resolvePreparation || preparationResolved) &&
    (signedPreparation !== null || (!requiresSignedPreparation && preparation === null));
  useEffect(()=>{
    if (flow || !active) return;
    const request=new AbortController();setError('');setPriceError(undefined);setState(null);
    readPublication(approval,request.signal).then(value=>{if (!request.signal.aborted) {setState(value);setPublicationUnresolved(false);}}).catch(()=>{
      if (!request.signal.aborted) setError(edition ? copy.failure : 'Publication status could not be checked. Refresh the status before publishing.');
    });
    return ()=>request.abort();
  },[active,approval,retry]);
  const publishedCallback = useRef(onPublished);
  publishedCallback.current = onPublished;
  useEffect(() => {
    if (amendment && localState?.publication) publishedCallback.current?.(localState.publication);
  }, [amendment, localState]);
  useEffect(()=>()=>{action.current?.abort();action.current=null;setBusy(false);setTermsRefusal(null);setShareListingId(null);},[sessionIdentity]);
  useEffect(()=>{if (!active) {action.current?.abort();action.current=null;setBusy(false);}},[active]);
  async function publish() {
    if (consentMissing || !stock.ready || !active || !rendered || !state?.publication_available || state.publication || priceBlocked || stale || licenceRefusal || action.current || !preparationReady ||
      (approval.license_selection && (!isCompleteLicenseSelection(approval.license_selection)||!Number.isSafeInteger(approval.license_selection.identity_version)))) return;
    const request=new AbortController();action.current=request;
    if (!identity.current) {
      identity.current = crypto.randomUUID();
      if (amendment || edition) {
        const key = `workspace-${edition ? 'edition' : 'sample'}-publish:${sessionIdentity}:${approval.id}`;
        try {
          identity.current = sessionStorage.getItem(key) ?? identity.current;
          sessionStorage.setItem(key, identity.current);
        } catch { /* Reuse the in-memory key while this view is mounted. */ }
      }
    }
    // An earlier attempt that may still commit keeps the publication unresolved through a Terms refusal.
    const unresolvedBefore=publicationUnresolved;
    // A Terms notice stays mounted, its retry disabled, until this attempt settles, so focus is kept.
    setBusy(true);setPublicationUnresolved(true);setError('');setPriceError(undefined);setAuthError(null);
    try {
      const publication=requiresConsent
        ? await publishListing(approval,identity.current,request.signal,signedPreparation?.id,costConsent)
        : await publishListing(approval,identity.current,request.signal,signedPreparation?.id);
      if (!request.signal.aborted) {setTermsRefusal(null);if (!amendment && publication.status==='published' && publication.is_listed && publication.listing_id) setShareListingId(publication.listing_id);const saved={publication_available:state.publication_available,publication};setState(saved);flow?.published(saved);notifyCapabilitiesChanged();}
    } catch (failure) {
      if (request.signal.aborted) return;
      const termsFailure=sellerTermsRefusal(failure);
      if (termsFailure) {
        // The Terms check runs before any publication write: this attempt published nothing.
        if (!unresolvedBefore) setPublicationUnresolved(false);
        setTermsRefusal({kind:termsFailure,returnPath:flow?WORKSPACE_PUBLISH_RETURN:currentSellerTermsReturnPath()});
        return;
      }
      setTermsRefusal(null);
      setAuthError(nativeAuthError(failure));
      if (amendment && sampleAmendmentErrorCode(failure) === "sample_amendment_disabled") onDisabled?.();
      const refusal=amendment ? sampleAmendmentLicenceRefusal(failure) : undefined;
      const identityFailure=legalIdentityFailure(failure);
      const priceRefusal=publicPriceRefusal(failure,priceCopy,priceReadOnly ? 'readOnly' : 'editable');
      const provenance = publicationRefusal(failure, locale === 'zh-Hans');
      if (edition && !provenance && identityFailure === 'other' && !priceRefusal && !licenseSelectionInvalid(failure)) {
        const conflict = axios.isAxiosError(failure) && failure.response?.status === 409;
        setStale(conflict);
        if (conflict) setPublicationUnresolved(false);
        setError(editionError(failure,copy,conflict ? copy.restart : copy.failure));
      } else if (provenance) {
        setPublicationUnresolved(false);setError(provenance);
      } else if (licenseSelectionInvalid(failure)) {
        setPublicationUnresolved(false);setError(LICENSE_SELECTION_INVALID);
      } else if(priceRefusal) {
        setPublicationUnresolved(false);
        setPriceError(priceRefusal);
      }
      else if(refusal) setLicenceRefusal(refusal);
      else if(identityFailure==='required') setError('Your legal name and country are not saved; return to Choose a licence. Publishing is not done.');
      else if(identityFailure==='conflict') setError('Your legal details need a quick check by our support team before you can publish.');
      else if(identityFailure==='unavailable') setError('We could not check your legal details right now. Retry publishing.');
      else if (axios.isAxiosError(failure) && failure.response?.status===409) {
        setStale(true);setError(amendment ? sampleAmendmentError(failure, 'Return to sample choices and review again.') : 'The listing or files changed. Refresh the saved review and approve it again.');
      } else setError('Publication could not be confirmed. Try again to check this same publication; a retry will not create a second listing.');
    } finally {if (action.current===request) {action.current=null;setBusy(false);}}
  }
  const publication=state?.publication;
  const licenseReady=!approval.license_selection||isCompleteLicenseSelection(approval.license_selection)&&Number.isSafeInteger(approval.license_selection.identity_version);
  return <section aria-label="Publish approved listing" className="space-y-4 rounded-xl border border-indigo-200 bg-white p-5">
    <h3 className="text-lg font-semibold text-gray-900">{edition ? copy.publish : amendment ? 'Publish your sample change' : 'Publish your listing'}</h3>
    {resolvePreparation&&!displayedLicenceRefusal&&<SellerPreparation key={approval.id} approval={approval} active={active} allowPreparation={amendment || !requiresSignedPreparation || !!approval.license_selection} onDisabled={onDisabled} onChange={setPreparation} onLoaded={setPreparationResolved} published={!!publication} publicationBlocked={!state||busy||publicationUnresolved||priceBlocked||!stock.ready}/>}
    {!state && !error && <p role="status" className="text-sm text-gray-600">Checking publication status…</p>}
    {publication ? <><p role="status" className="text-sm text-green-900">{publication.status==='published' && publication.is_listed?'Your listing is published and available in the marketplace.':'This review has been published, but the listing is hidden from search. Open Your listings to manage its availability.'}</p>
      {shareListingId && publication.listing_id===shareListingId && publication.status==='published' && publication.is_listed && <ListingLiveShareCard listingId={shareListingId} title={publication.title} onDismiss={()=>setShareListingId(null)} />}
      <a href={`/listings/${encodeURIComponent(publication.slug)}`} className="inline-block text-sm font-medium text-indigo-700 underline">View separately attributed current public display: {publication.title}</a>
      {approval.license_selection?.kind==='custom'&&<a href={`/listings/${encodeURIComponent(publication.slug)}`} className="text-sm text-indigo-700 underline">Open verified custom licence on listing</a>}
      {publication.listing_id && <SellerAtAGlance listingId={publication.listing_id} slug={publication.slug} active={active} workspace showSample={showSample ?? amendment} showSampleCount />}</> : state && <>
      {edition ? <div className="space-y-2 text-sm leading-6 text-gray-700">
        <p>{copy.buyers}</p>
        <p>{copy.checks}</p>
      </div> : <p className="text-sm leading-6 text-gray-700">{amendment ? 'Publishing applies the approved free sample to this listing.' : 'Your approved listing is private. Publishing makes the approved description, tags, price and licence public. The files stay in your storage.'}</p>}
      {approval.license_selection&&<p className="text-sm text-gray-700">{approval.license_selection.kind==='standard'?'Standard (recommended)':'My own licence'} · {aiUseModeDisplaySummary(approval.license_selection)} · covenant and authority {approval.license_selection.seller_acceptance.authority_confirmed?'confirmed':'not confirmed'}</p>}
      {evaluationOnly && <p className="text-sm leading-6 text-gray-700">{EVALUATION_ONLY_SELLER_SUMMARY}</p>}
      {evaluationOnly && !evaluationOnlyEnabled && <p role="alert" className="text-sm text-red-800">{LICENSE_SELECTION_INVALID}</p>}
      {stock.failed && <p role="alert" className="text-sm text-red-800">The licence documents could not be verified.</p>}
      {priceBlocked && <p role="status" className="text-sm text-amber-900">{priceCopy.publish} <DescribeListingAction/></p>}
      {paused && <p role="status" className="text-sm text-gray-700">Publishing from this storage is paused.</p>}
      {state.publication_available && requiresConsent && !paused && <>
        <p className="text-sm break-all whitespace-pre-wrap">{storage?.bucket} / {storage?.scope === 'whole_bucket' ? 'Whole bucket' : storage?.prefix + '/'}</p>
        <StorageDisclosure provider={provider} checked={accepted} onChange={setAccepted}/>
      </>}
      {state.publication_available ? <><button type="button" onClick={publish} disabled={consentMissing || busy || !active || !rendered || priceBlocked || stale || !!licenceRefusal || !licenseReady || !preparationReady || !stock.ready} className="rounded-lg bg-indigo-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{edition ? (busy ? copy.publishing : copy.publish) : busy?'Publishing…':amendment?'Publish sample change':'Publish this listing'}</button>
        {/* A sample change or a new version changes a listing published before; a first publication keeps its own Terms step. */}
        {priceReadOnly&&<AcceptedTermsCoverChange/>}</>:
        <p className="text-sm text-gray-600">Publishing is not enabled in this workspace yet. Your approval is saved. Open Your listings to manage your listings. <Link href="/dashboard/listings" className="underline">Your listings</Link></p>}
      {state.publication_available && !amendment && requiresSignedPreparation && !signedPreparation && <p role="status" className="text-sm text-amber-900">
        {approval.license_selection ? 'Prepare and sign the licence for this approved change before publishing.'
          : 'Publishing this change requires a signed licence for this approval. If you already signed, refresh preparation status. If licence signing is unavailable for this listing, the change must stay private.'}
      </p>}
      {state.publication_available&&!busy&&!licenceRefusal&&(!rendered||stale && !edition||!licenseReady)&&<p role="status" className="text-sm text-amber-900">{stale?'Refresh the saved review and approve it again before publishing.':!licenseReady?(approval.license_selection&&!isCompleteLicenseSelection(approval.license_selection)?'Complete and save the licence choice in Choose a licence before publishing.':'Your legal identity and licence choice are not yet saved together. Return to Choose a licence before publishing.'):'Wait for the saved review to finish loading before publishing.'}</p>}
    </>}
    {termsRefusal && !state?.publication && <SellerTermsRefusalNotice refusal={termsRefusal.kind} returnPath={termsRefusal.returnPath} onRetry={()=>void publish()} retryDisabled={consentMissing||busy||!active} className="text-sm text-red-800" />}
    {!!authError&&<NativeSellerAuth error={authError} />}
    {error && !authError && <p ref={alert} tabIndex={edition ? -1 : undefined} role="alert" className="text-sm text-red-800">{error}{priceError && priceReadOnly && <SellerListingPriceSupport/>}{canCorrectPrice && <> <DescribeListingAction/></>}{error===displayedLicenceRefusal&&<> <Link href="/support" className="underline">Contact support</Link> for help with this listing.</>}{error.startsWith('Your legal details need')&&<> <a className="underline" href={LEGAL_IDENTITY_SUPPORT_PATH}>Contact support</a></>}</p>}
    {!busy && <button type="button" disabled={!active} onClick={()=>flow?flow.refreshPublication():setRetry(value=>value+1)} className="block w-fit pt-2 text-sm text-indigo-700 underline">Refresh publication status</button>}
  </section>;
}
