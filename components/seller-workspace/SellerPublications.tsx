'use client';
import PublishUpdate from './PublishUpdate';
import { workspaceEditionsEnabled } from '@/lib/workspaceEditions';
import Link from 'next/link';
import axios from 'axios';
import ListingDocumentsEditor from '@/components/listing/ListingDocumentsEditor';
import {useEffect,useMemo,useRef,useState} from 'react';
import {readPublicationPage,stageSampleAmendment,type PublicationPage,type PublicationReceipt} from '@/api/sellerListingPublication';
import SellerAtAGlance from '@/components/listings/SellerAtAGlance';
import SellerShareControls, {type ListingShareRequests} from '@/components/listings/SellerShareControls';
import SellerListingVisibility from './SellerListingVisibility';
import SellerPreviewConsent from './SellerPreviewConsent';
import {formatPublishedDate} from '@/lib/format';
import {listingPolishEnabled, reviewAvailable} from '@/api/listingPolish';
import {listingPolish as polishCopy} from '@/lib/i18n/listing-polish';
import {sampleAmendmentError, sampleAmendmentErrorCode} from '@/lib/listing-action-error';
import {nativeAuthError} from '@/api/connector-seller-settings';
import NativeSellerAuth from '@/components/NativeSellerAuth';
import {useListingFlow} from './GuidedListingFlow';
import {authSessionIdentity,useAuthStore} from '@/store/auth';
export default function SellerPublications({active,enabled,refresh=0,onRefreshOwnerListings,sampleFilesAvailable=false,sampleAmendmentsAvailable=false,onAmendment,onSamplesDisabled,returnListingId,returnAfterPublication=false,descriptionEdits}:{
  active:boolean;enabled:boolean;refresh?:number;onRefreshOwnerListings?:()=>void;
  descriptionEdits?:boolean;sampleFilesAvailable?:boolean;sampleAmendmentsAvailable?:boolean;
  onAmendment?:(draftId:string)=>void;onSamplesDisabled?:()=>void;returnListingId?:string;returnAfterPublication?:boolean;
}) {
  const account = useAuthStore(authSessionIdentity);
  const [page,setPage]=useState(0);
  useEffect(() => { if (returnAfterPublication) setPage(0); }, [returnAfterPublication, refresh]);
  const [openDocuments,setOpenDocuments]=useState<Record<string,boolean>>({});
  const [openSummaries,setOpenSummaries]=useState<Record<string,boolean>>({});
  const [result,setResult]=useState<PublicationPage|null>(null);
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);
  const [stageError,setStageError]=useState<unknown>(null);
  const [staging,setStaging]=useState<string|null>(null);
  const stageRequest=useRef<{key:string;id:string}|null>(null);
  const stageAction=useRef<AbortController|null>(null);
  useEffect(() => () => stageAction.current?.abort(), [account,active,sampleAmendmentsAvailable]);
  const returnedListing=useRef<HTMLLIElement|null>(null);
  useEffect(() => { if (active && returnListingId) returnedListing.current?.focus(); }, [active, result, returnListingId]);

  async function changeSample(item: PublicationReceipt) {
    if (!active || !sampleAmendmentsAvailable || !onAmendment || stageAction.current) return;
    const controller = new AbortController();
    stageAction.current = controller;
    setStaging(item.listing_id);
    setStageError(null);
    const key = `workspace-sample-stage:${account}:${item.listing_id}:${item.listing_version_id}`;
    if (stageRequest.current?.key !== key) {
      let id: string = crypto.randomUUID();
      try {
        id = sessionStorage.getItem(key) ?? id;
        sessionStorage.setItem(key, id);
      } catch { /* Reuse the in-memory key while this view is mounted. */ }
      stageRequest.current = {key, id};
    }
    const clearRequest = () => {
      stageRequest.current = null;
      try { sessionStorage.removeItem(key); } catch { /* Storage may be unavailable. */ }
    };
    try {
      const draft = await stageSampleAmendment(item, stageRequest.current.id, controller.signal);
      if (!controller.signal.aborted) {
        clearRequest();
        onAmendment(draft.draft_id);
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        const code = sampleAmendmentErrorCode(failure);
        if (axios.isAxiosError(failure) && failure.response?.status === 409 &&
            (code === 'stale_base_version' || code === 'draft_expired' || code === 'draft_superseded')) clearRequest();
        if (code === 'sample_amendment_disabled') onSamplesDisabled?.();
        else setStageError(failure);
      }
    } finally {
      if (stageAction.current === controller) {
        stageAction.current = null;
        setStaging(null);
      }
    }
  }
  const flow = useListingFlow();
  const shareRequests = useMemo<ListingShareRequests>(() => new Map(), [account]);
  const [polishAvailable, setPolishAvailable] = useState(false);
  const canPolish = listingPolishEnabled() && !!flow;
  useEffect(() => {
    if (!active || !enabled || !canPolish) return;
    const request = new AbortController();
    void reviewAvailable(request.signal).then(value => {
      if (!request.signal.aborted) setPolishAvailable(value);
    });
    return () => request.abort();
  }, [active, enabled, canPolish]);
  useEffect(()=>{
    if (!active || !enabled) return;
    const request=new AbortController();setResult(null);setError('');
    readPublicationPage(page,request.signal).then(value=>{if (!request.signal.aborted) setResult(value);}).catch(()=>{
      if (!request.signal.aborted) setError('Your listings could not be loaded. Try refreshing.');
    });return ()=>request.abort();
  },[active,enabled,page,retry,refresh]);
  return <section aria-label="Your Workspace listings" className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-semibold text-gray-900">Your Workspace listings</h2>
      <p className="mt-2 text-sm text-gray-600">See what you have published from your storage. Each listing keeps its approved description and file selection.</p></div>
      <button type="button" onClick={()=>{setRetry(value=>value+1);onRefreshOwnerListings?.();}} disabled={!active || !enabled} className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm disabled:opacity-50">Refresh listings</button></div>
    {!!stageError && sampleAmendmentsAvailable && (nativeAuthError(stageError) ? <NativeSellerAuth error={stageError} /> :
      <p role="alert" className="text-sm text-red-800">{sampleAmendmentError(stageError, 'The sample change could not be opened. Try again.')}</p>)}
    {!enabled ? <p className="text-sm text-gray-600">Saved listings are not enabled in this workspace yet. Open Your listings to manage your listings. <Link href="/dashboard/listings" className="underline">Your listings</Link></p>:error ? <p role="alert" className="text-sm text-red-800">{error}</p>:!result ? <p role="status" className="text-sm text-gray-600">Loading your listings…</p>:<>
      {result.items.length===0 && <p className="rounded-xl border border-gray-200 bg-white p-6 text-sm text-gray-600">No Workspace listings on this page. Your saved draft stays in Describe and price until you approve and publish it.</p>}
      <ul className="space-y-4">{result.items.map(item=><li key={item.id} tabIndex={item.listing_id === returnListingId ? -1 : undefined} ref={item.listing_id === returnListingId ? returnedListing : undefined} className="rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-semibold text-gray-900">{item.title}</h3><span className="rounded-full bg-gray-100 px-3 py-1 text-xs text-gray-700">{item.status==='published' && item.is_listed?'Published':'Not listed'}</span></div>
        <p className="mt-2 text-xs text-gray-500">Published {formatPublishedDate(item.published_at)}</p>
        <a href={`/listings/${encodeURIComponent(item.slug)}`} className="mt-4 inline-block text-sm font-medium text-indigo-700 underline">View listing</a>
        {descriptionEdits && flow && <button type="button" className="ml-4 text-sm font-medium text-indigo-700 underline disabled:opacity-50"
          disabled={flow.polishBusy} onClick={() => flow.openPublicationPolish(item,true)}>Edit published description</button>}
        {polishAvailable && flow && <button type="button" className="ml-4 text-sm font-medium text-indigo-700 underline disabled:opacity-50"
          disabled={flow.polishBusy} onClick={() => flow.openPublicationPolish(item)}>{polishCopy.title}</button>}
        {sampleAmendmentsAvailable && onAmendment &&
          ((item.status === 'published' && item.is_listed) || (item.status === 'unlisted' && !item.is_listed)) &&
          <button type="button" className="ml-4 text-sm font-medium text-indigo-700 underline disabled:opacity-50"
            disabled={!!staging} onClick={() => void changeSample(item)}>
            {staging === item.listing_id ? 'Opening sample draft…' : 'Change free sample'}
          </button>}
        {workspaceEditionsEnabled() && flow && item.status === 'published' && item.is_listed && item.listing_id &&
          <PublishUpdate key={`${account}:${item.listing_version_id}`} item={item} account={account} active={active} />}
        {item.listing_id && <details className="mt-4" onToggle={event=>{const open=event.currentTarget.open;setOpenSummaries(current=>({...current,[item.id]:open}));}}><summary className="cursor-pointer text-sm font-medium text-indigo-700">Review At a glance</summary>{openSummaries[item.id] && <SellerAtAGlance listingId={item.listing_id} slug={item.slug} active={active} revision={retry} workspace showSample={sampleFilesAvailable} />}</details>}
        <details className="mt-4" onToggle={event=>{const open=event.currentTarget.open;setOpenDocuments(current=>({...current,[item.id]:current[item.id] || open}));}}><summary className="cursor-pointer text-sm font-medium text-indigo-700">Manage documents</summary>{openDocuments[item.id] && <ListingDocumentsEditor listingId={item.listing_id}/>}</details>
        {sampleFilesAvailable && <SellerPreviewConsent listingId={item.listing_id} amendmentAvailable={sampleAmendmentsAvailable} />}
        <SellerListingVisibility publication={item} active={active} onChange={updated=>{setResult(current=>current?{...current,items:current.items.map(value=>value.id===updated.id?updated:value)}:current);onRefreshOwnerListings?.();}} />
        {item.status === 'published' && item.is_listed && item.listing_id && (
          <div className="mt-4">
            <SellerShareControls key={account} listingId={item.listing_id} compact shareRequests={shareRequests} />
          </div>
        )}
      </li>)}</ul>
      <div className="flex gap-4"><button type="button" disabled={page===0} onClick={()=>setPage(value=>value-1)} className="text-sm text-indigo-700 disabled:opacity-50">Previous page</button><button type="button" disabled={!result.has_more || page>=500} onClick={()=>setPage(value=>value+1)} className="text-sm text-indigo-700 disabled:opacity-50">Next page</button></div>
    </>}
  </section>;
}
