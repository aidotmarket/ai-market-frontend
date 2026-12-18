'use client';
import {Fragment, createContext, useContext, useEffect, useMemo, useState, useRef, type ReactNode} from 'react';
import axios from 'axios';
import {discardDraftError, listingDraftError} from '@/lib/listing-action-error';
import {readListingDraftEligibility, type ListingDraftContent, type SavedListingDraft} from '@/api/sellerListingDraft';
import {digest} from '@/api/connector-seller-settings';
import {authSessionOwner,isAuthSessionOwner} from '@/lib/auth-session-owner';
import {readListingSource, readSellerCategories, type SourceRead, type SourceSaveResponse, type SellerCategory} from '@/api/sellerListingSource';
import {readListingReview, listingReviewErrorReason, type ListingReview, type ApprovalReceipt} from '@/api/sellerListingReview';
import {readPublication, type PublicationState, type PublicationReceipt} from '@/api/sellerListingPublication';
import {SELLER_SETUP_STEPS} from '@/components/onboarding/SellerSetupProgressBar';
import {getCapabilities} from '@/api/capabilities';
import type {SellerWorkspaceCapabilities, SellerWorkspaceConnection} from '@/api/sellerWorkspace';
import {DiscardNotSentError,nativeListingDraftTarget,useSellerListingDraft} from './SellerListingDraftStore';
import {publicListingPriceCopy,publicPriceRefusal} from '@/lib/public-listing-price';
import {useAllAILocale} from '@/components/allai/AllAIContext';
import {listingSteps, type ListingStep} from './listingSteps';
import type {WorkspaceView} from './WorkspaceOverview';
import {listingPolishEnabled} from '@/api/listingPolish';
import {listingPolish as polishCopy} from '@/lib/i18n/listing-polish';
import {pendingPolishAccept, usePendingPolishAccept} from './pendingPolishAccept';

type PublicationPolish = {
  item: PublicationReceipt;
  workspaceEditorResetGeneration: number;
  successorId?: string;
};
type StartListingRecovery = 'published-refusal';

type Flow = {samplesBlocked:boolean; stepsForContent:(content:ListingDraftContent)=>ListingStep[]; sourceCurrentDraftId:string|null; sourceLoaded:boolean; sourceDraftChanged:boolean; reloadSource:()=>Promise<void>; sourceError:string; fileRevision:number; setFilesDirty:(dirty:boolean)=>void; setListingDirty:(dirty:boolean)=>void; setLicenceDirty:(dirty:boolean)=>void; source: SourceRead|null; categories: SellerCategory[]; steps: ListingStep[]; review: ListingReview|null;
  reviewError: string; reviewLoading: boolean; publication: PublicationState|null; publicationError: string;
  refreshReview: ()=>void; refreshPublication: ()=>void; sourceSaved: (response:SourceSaveResponse)=>void; sourceSaveRefused:(message:string)=>void;
  approved: (approval:ApprovalReceipt)=>void; published: (state:PublicationState)=>void;
  beginDraftStatusWrite:()=> (()=>void)|null; refreshDraftEligibility:()=>void;
  startAnotherListing:(recovery?:StartListingRecovery)=>void; startingListing:boolean; navigate: (view:WorkspaceView)=>void; licensesEnabled: boolean;
  polishLock: React.RefObject<boolean>; polishBusy: boolean; setPolishBusy:(busy:boolean)=>void;
  polishNotice: string; setPolishNotice:(notice:string)=>void; listingDirty:boolean;
  polishPublication: PublicationPolish | null; openPublicationPolish:(publication:PublicationReceipt,manual?:boolean)=>void;
  setPolishSuccessor:(draftId:string)=>void; closePublicationPolish:()=>void};
const Context = createContext<Flow|null>(null);
export function useListingFlow(){return useContext(Context);}

export function GuidedListingFlow({connections, capabilities, view, navigate, children}: {connections:SellerWorkspaceConnection[]; capabilities:SellerWorkspaceCapabilities|null; view:WorkspaceView; navigate:(view:WorkspaceView)=>void; children:ReactNode}) {
  const locale=useAllAILocale();
  const {draft, editorResetGeneration, available, loaded, requestLoad, reload, selectionSavePending, selectionSaveFailed,
    startNewDraft, discardDraft, recovery, reconcileCurrentDraft} = useSellerListingDraft();
  const draftAction=useRef(false);
  const [draftActionBusy,setDraftActionBusy]=useState(false);
  const statusWrite=useRef(false);
  const [statusWriteBusy,setStatusWriteBusy]=useState(false);
  const [eligibilityRetry,refreshEligibility]=useState(0);
  const [startingListing,setStartingListing]=useState(false);
  const editRevision=useRef(0);
  const [startError,setStartError]=useState<{message:string;draftId:string|null;recovery?:StartListingRecovery}|null>(null);
  const [sourceSaveNotice,setSourceSaveNotice]=useState('');
  const polishLock = useRef(false);
  const [polishActionBusy, setPolishBusy] = useState(false);
  const polishEnabled = listingPolishEnabled();
  const pendingAccept = usePendingPolishAccept(polishEnabled);
  const polishBusy = polishActionBusy || !!pendingAccept;
  const [polishNotice, setPolishNotice] = useState('');
  const [polishPublication, setPolishPublication] = useState<PublicationPolish | null>(null);
  const [draftEditNotice, setDraftEditNotice] = useState('');
  const startAttempt=useRef<string|null>(null);
  const startPending=useRef(false);
  const startAnotherListing=async(startRecovery?:StartListingRecovery)=>{
    if(startPending.current||draftAction.current||recovery||statusWrite.current||polishLock.current||polishEnabled&&pendingPolishAccept())return;
    if(polishEnabled&&listingDirty){
      if(startRecovery!=='published-refusal'){setDraftEditNotice(polishCopy.dirtyStartAnother);return;}
      if(!window.confirm(polishCopy.discardPublishedEdits))return;
    }
    const session=authSessionOwner();
    startPending.current=true;setStartingListing(true);setStartError(null);
    startAttempt.current??=crypto.randomUUID();
    try {
      await startNewDraft(startAttempt.current);
      if(!isAuthSessionOwner(session))return;
      startAttempt.current=null;
      setSource(null);setSourceLoaded(false);setFilesDirty(false);setListingDirty(false);setLicenceDirty(false);
      setFileRevision(n=>n+1);setReview(null);setReviewError('');setReviewLoading(false);
      setPublication(null);setPublicationError('');reconciled.current='';
      setPolishPublication(null);
      setPolishNotice('');
      setDiscardNotice('');
      navigate('data');
    } catch(error){
      if(!isAuthSessionOwner(session))return;
      const detail=axios.isAxiosError(error)?error.response?.data?.detail:undefined;
      if(axios.isAxiosError(error)&&error.response?.status===404&&(detail==='UNAVAILABLE'||detail?.code==='UNAVAILABLE')){
        startAttempt.current=null;
        navigate('data');
      }else setStartError({message:listingDraftError(error)?.message??"We couldn't start a new listing. Refresh and try again.",draftId:draft?.draft_id??null,recovery:startRecovery});
    }
    finally{startPending.current=false;if(isAuthSessionOwner(session))setStartingListing(false);}
  };
  const [filesDirty,setFilesDirty]=useState(false);
  const [listingDirty,setListingDirty]=useState(false);
  useEffect(() => {
    if (view !== 'listing' && !listingDirty && !pendingAccept) setPolishPublication(null);
  }, [view, listingDirty, pendingAccept]);
  useEffect(() => {
    if (!listingDirty) setDraftEditNotice('');
    if ((!polishEnabled && !polishPublication && !draft?.base_listing_version_id) || !listingDirty) return;
    const confirmLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', confirmLeaving);
    return () => window.removeEventListener('beforeunload', confirmLeaving);
  }, [polishEnabled, polishPublication, draft?.base_listing_version_id, listingDirty]);
  const [licenceDirty,setLicenceDirty]=useState(false);
  const [fileRevision,setFileRevision]=useState(0);
  const [sourceLoaded,setSourceLoaded]=useState(false);
  const [sourceCurrentDraftId,setSourceCurrentDraftId]=useState<string|null>(null);
  const [sourceDraftId,setSourceDraftId]=useState<string|null>(null);
  const [source,setSource] = useState<SourceRead|null>(null);
  const [categories,setCategories] = useState<SellerCategory[]>([]);
  const [readError,setReadError] = useState('');
  const [readRetry,setReadRetry] = useState(0);
  const [review,setReview] = useState<ListingReview|null>(null);
  const [reviewError,setReviewError] = useState('');
  const [reviewStatus,setReviewStatus] = useState('');
  const [reviewNeedsFiles,setReviewNeedsFiles] = useState(false);
  const [reviewLoading,setReviewLoading] = useState(false);
  const [reviewRetry,setReviewRetry] = useState(0);
  const [publication,setPublication] = useState<PublicationState|null>(null);
  const [publicationError,setPublicationError] = useState('');
  const [publicationRetry,setPublicationRetry] = useState(0);
  const [accountNext,setAccountNext] = useState<string|null>(null);
  const [expanded,setExpanded] = useState(false);
  const licensesEnabled = capabilities?.listing_licenses === true;
  const sourcesEnabled = capabilities?.master.enabled && capabilities.sources?.enabled && capabilities.sources.status === 'available';
  const reviewEnabled = capabilities?.master.enabled && capabilities.review?.enabled && capabilities.review.status === 'available';
  useEffect(()=>{requestLoad();},[requestLoad]);
  useEffect(()=>{
    const controller=new AbortController();
    getCapabilities().then(c=>{if(!controller.signal.aborted)setAccountNext(c.seller?.effective_status==='provisioning' ? c.next_action?.step??c.seller.missing_steps?.[0]??null : null);}).catch(()=>{});
    const changed=()=>getCapabilities().then(c=>setAccountNext(c.seller?.effective_status==='provisioning'?c.next_action?.step??c.seller.missing_steps?.[0]??null:null)).catch(()=>{});
    window.addEventListener('capabilities:changed',changed);
    return()=>{controller.abort();window.removeEventListener('capabilities:changed',changed);};
  },[]);
  useEffect(()=>{
    if(!sourcesEnabled)return;
    let alive=true;setReadError('');setSourceLoaded(false);
    Promise.all([readListingSource(draft?.draft_id),readSellerCategories()]).then(([s,c])=>{if(alive){setSource(s.source);setSourceCurrentDraftId(s.current_draft_id);setCategories(c);setSourceDraftId(draft?.draft_id??null);setSourceLoaded(true);}}).catch(()=>{if(alive)setReadError('Your saved files and category list could not be loaded. Retry before continuing.');});
    return()=>{alive=false;};
  },[sourcesEnabled,readRetry,draft?.draft_id]);
  const reconciled=useRef('');
  const pending=selectionSavePending||selectionSaveFailed||filesDirty;
  useEffect(()=>{
    setReview(null);setReviewError('');setReviewStatus('');setReviewNeedsFiles(false);setReviewLoading(false);setPublication(null);
    if(!reviewEnabled||!source||!draft||pending)return;
    const controller=new AbortController();setReviewLoading(true);
    readListingReview(controller.signal,draft.draft_id).then(async r=>{
      if(controller.signal.aborted)return;
      if(r.source_version!==source.version||r.draft_version!==draft.version){
        const key=`${reviewRetry}:${r.source_version}:${r.draft_version}`;
        if(reconciled.current===key){setReviewNeedsFiles(r.source_version!==source.version);setReviewError(r.source_version!==source.version?'Your storage changed since you last saved. Choose your files again, then review.':'Your saved draft changed. Save your listing in Describe and price, then try again.');return;}
        reconciled.current=key;
        setReviewStatus('The saved review changed elsewhere. Reloading your saved files and draft…');
        const savedSource=await readListingSource(draft?.draft_id);
        if(controller.signal.aborted)return;
        await reload(controller.signal,()=>{setSource(savedSource.source);setSourceCurrentDraftId(savedSource.current_draft_id);});
        return;
      }
      setReview(r);
    }).catch(error=>{
      if(controller.signal.aborted)return;
      const detail=axios.isAxiosError(error)?error.response?.data?.detail:undefined;
      const code=typeof detail==='string'?detail:detail?.code;
      setReviewNeedsFiles(code==='source_connection_changed'||code==='source_required');
      setReviewError(publicPriceRefusal(error,publicListingPriceCopy[locale]) ??
        (code==='source_connection_changed'?'Your storage changed since you last saved. Choose your files again, then review.':['draft_required','source_required','listing_language_conflicts_with_unchanged_copy'].includes(code)?listingReviewErrorReason(error):"We couldn't load your saved review. Try again."));
    }).finally(()=>{if(!controller.signal.aborted){setReviewLoading(false);setReviewStatus('');}});
    return()=>controller.abort();
  },[locale,reviewEnabled,source,draft,pending,reviewRetry]);
  const approval=review?.approval;
  useEffect(()=>{
    setPublication(null);setPublicationError('');
    if(!approval)return;
    const controller=new AbortController();
    readPublication(approval,controller.signal).then(p=>{if(!controller.signal.aborted)setPublication(p);}).catch(()=>{if(!controller.signal.aborted)setPublicationError('Publication status could not be checked. Refresh the status before publishing.');});
    return()=>controller.abort();
  },[approval,publicationRetry]);
  const steps=listingSteps({connections,source,draft,categories,licensesEnabled,review,publication:publication?.publication??null,pending,licenceDirty,locale,reviewReason:listingDirty?'Save your changes in Describe and price before continuing.':reviewError});
  const next=steps.find(s=>s.next);
  const sourceMatchesDraft=sourceDraftId===(draft?.draft_id??null);
  const pointerMatchesDraft=!available||sourceCurrentDraftId===(draft?.draft_id??null);
  const sourceDraftChanged=sourceLoaded&&available&&loaded&&sourceMatchesDraft&&!pointerMatchesDraft;
  const reloadSource=async()=>{
    setSourceLoaded(false);
    try{await reload();}finally{setReadRetry(n=>n+1);}
  };
  // Every changed input invalidates the previous answer, including source
  // and publication changes that leave the draft version unchanged.
  const eligibilityCheck=useMemo(()=>({draft}),[
    draft,source,sourceDraftChanged,approval,publication,reviewRetry,publicationRetry,readRetry,available,loaded,
    statusWriteBusy,polishBusy,polishPublication,selectionSavePending,startingListing,recovery,draftActionBusy,eligibilityRetry,
  ]);
  type EligibleDraft={check:typeof eligibilityCheck;baseline:SavedListingDraft;saved:SavedListingDraft};
  const [eligibleDraft,setEligibleDraft]=useState<EligibleDraft|null>(null);
  const [confirmation,setConfirmation]=useState<EligibleDraft|null>(null);
  const [discardError,setDiscardError]=useState('');
  const [discardNotice,setDiscardNotice]=useState('');
  const keepDraft=useRef<HTMLButtonElement>(null);
  const discardButton=useRef<HTMLButtonElement>(null);
  const eligibilityAvailable=available&&loaded&&!!draft?.draft_id&&!sourceDraftChanged&&!polishPublication&&!recovery&&
    !draftActionBusy&&!statusWriteBusy&&!selectionSavePending&&!startingListing&&!polishBusy;
  useEffect(()=>{
    if(!eligibilityAvailable||!draft)return;
    const baseline=draft;
    const controller=new AbortController();
    const session=authSessionOwner();
    async function check() {
      try {
        const saved=await readListingDraftEligibility(controller.signal,nativeListingDraftTarget(baseline));
        if(!controller.signal.aborted&&isAuthSessionOwner(session)&&saved?.draft_id===baseline.draft_id&&
          saved?.version===baseline.version&&saved.discard_eligible===true&&digest(saved.discard_revision))
          setEligibleDraft({check:eligibilityCheck,baseline,saved});
      } catch {/* The discard action requires a successful eligibility read. */}
    }
    void check();
    return()=>controller.abort();
  },[draft,eligibilityAvailable,eligibilityCheck]);
  const canDiscard=eligibilityAvailable&&eligibleDraft?.check===eligibilityCheck;
  const confirming=canDiscard&&confirmation===eligibleDraft?confirmation:null;
  const discardBlocked=pending||listingDirty||licenceDirty||polishBusy;
  useEffect(()=>{if(confirming)keepDraft.current?.focus();},[confirming]);

  const beginDraftStatusWrite=()=>{
    if(draftAction.current||startPending.current||statusWrite.current||recovery)return null;
    statusWrite.current=true;setStatusWriteBusy(true);
    return ()=>{
      statusWrite.current=false;setStatusWriteBusy(false);
      refreshEligibility(n=>n+1);
    };
  };
  async function resolveDraft(action:'discard'|'retry'|'reload'){
    if(draftAction.current||startPending.current||statusWrite.current||polishLock.current||
      polishEnabled&&pendingPolishAccept()||action==='discard'&&(!confirming||discardBlocked))return;
    const session=authSessionOwner();
    const revision=editRevision.current;
    const canReplaceEditor=()=>editRevision.current===revision&&
      (action==='reload'||!filesDirty&&!listingDirty&&!licenceDirty);
    draftAction.current=true;setDraftActionBusy(true);setConfirmation(null);setDiscardError('');setDiscardNotice('');
    try {
      let alreadyDiscarded=false;
      if(action==='reload')await reconcileCurrentDraft(canReplaceEditor);
      else alreadyDiscarded=await discardDraft(canReplaceEditor,action==='discard'?confirming??undefined:undefined);
      if(!isAuthSessionOwner(session))return;
      startAttempt.current=null;setStartError(null);
      setFilesDirty(false);setListingDirty(false);setLicenceDirty(false);
      setSource(null);setSourceLoaded(false);setSourceSaveNotice('');setReadRetry(n=>n+1);
      setReview(null);setPublication(null);setPolishPublication(null);setPolishNotice('');reconciled.current='';
      setFileRevision(n=>n+1);
      setDiscardNotice(action==='reload'?'Current draft loaded.':alreadyDiscarded
        ?'The previous draft was already superseded. Current workspace loaded.'
        :'Private draft discarded. Current workspace loaded.');
      if(action!=='reload')navigate('data');
    } catch(failure) {
      if(isAuthSessionOwner(session))setDiscardError(action==='reload'?"We couldn't load your current draft. Your edits are still here."
        :failure instanceof DiscardNotSentError?'No discard request was sent. Check your saved draft before confirming again.':discardDraftError(failure));
    } finally {
      draftAction.current=false;
      if(isAuthSessionOwner(session)){setDraftActionBusy(false);refreshEligibility(n=>n+1);}
    }
  }
  const flow:Flow={startAnotherListing:recovery=>void startAnotherListing(recovery),startingListing,samplesBlocked:selectionSavePending||selectionSaveFailed,stepsForContent:content=>listingSteps({connections,source,draft:{base_listing_version_id:draft?.base_listing_version_id,version:draft?.version??0,updated_at:draft?.updated_at??'',content:{...draft?.content,...content}},categories,licensesEnabled,review:null,publication:null,pending,licenceDirty,locale}),sourceCurrentDraftId,sourceLoaded:sourceLoaded&&sourceMatchesDraft&&pointerMatchesDraft,sourceDraftChanged,reloadSource,sourceError:readError,fileRevision,
    setFilesDirty:dirty=>{setFilesDirty(dirty);if(dirty){editRevision.current+=1;setFileRevision(n=>n+1);}},
    setListingDirty:dirty=>{if(dirty)editRevision.current+=1;setListingDirty(dirty);},
    setLicenceDirty:dirty=>{if(dirty)editRevision.current+=1;setLicenceDirty(dirty);},
    source,categories,steps,review,reviewError,reviewLoading,publication,publicationError,licensesEnabled,navigate,
    refreshReview:()=>setReviewRetry(n=>n+1),refreshPublication:()=>setPublicationRetry(n=>n+1),sourceSaveRefused:setSourceSaveNotice,sourceSaved:value=>{setSourceSaveNotice('');setSource(value.source);setSourceCurrentDraftId(value.current_draft_id);setFilesDirty(false);},
    approved:a=>setReview(r=>r?{...r,approval:a}:r),published:setPublication,beginDraftStatusWrite,
    refreshDraftEligibility:()=>refreshEligibility(n=>n+1),
    polishLock,polishBusy,setPolishBusy,polishPublication,polishNotice,setPolishNotice,listingDirty,
    openPublicationPolish:(item,manual)=>{
      if ((!polishEnabled && !manual) || draftAction.current || recovery || polishLock.current || pendingPolishAccept()) return;
      if (listingDirty) { setDraftEditNotice(polishCopy.dirtyPublication); return; }
      setPolishPublication({item,workspaceEditorResetGeneration:editorResetGeneration});
      navigate('listing');
    },
    setPolishSuccessor:draftId=>setPolishPublication(current=>current?{...current,successorId:draftId}:null),
    closePublicationPolish:()=>{
      if (polishLock.current || pendingPolishAccept()) return;
      if (listingDirty) { setDraftEditNotice(polishCopy.dirtyReturn); return; }
      setPolishPublication(null);
    }};
  const published=steps[5].state==='done' ? publication?.publication : null;
  return <Context.Provider value={flow}><div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_290px]">
    <aside aria-label="Listing checklist" className="rounded-xl border border-gray-200 bg-white p-4 xl:sticky xl:top-5 xl:col-start-2 xl:row-start-1">
      <div hidden={!!confirming}>
      <button type="button" aria-expanded={expanded} aria-controls="listing-checklist-steps" onClick={()=>setExpanded(v=>!v)} className="w-full text-left font-semibold xl:hidden">Listing checklist · {published?'Published':`Next: ${next?.name??'Check publication'}`} {expanded?'−':'+'}</button>
      <h2 className="hidden font-semibold xl:block">Listing checklist</h2>
      <div id="listing-checklist-steps" className={`${expanded?'block':'hidden'} mt-4 space-y-4 xl:block`}>
        {accountNext&&<a href="#seller-setup-next" onClick={()=>window.dispatchEvent(new Event('seller-setup:next'))} className="block text-sm text-indigo-700 underline">Finish account setup: {SELLER_SETUP_STEPS.find(s=>s.id===accountNext)?.label??'Next account step'}</a>}
        <ol className="space-y-4">{steps.map((s,i)=><li key={s.view}><button type="button" aria-current={view===s.view?'step':undefined} onClick={()=>navigate(s.view)} className="text-left text-sm font-medium"><span aria-hidden="true">{s.state==='done'?'✓':s.state==='blocked'?'🔒':'○'}</span> {i+1}. {s.name} <span className="text-xs">· {s.state==='blocked'?'Needs attention':s.state==='done'?'Complete':'To do'}{s.next?' · Next':''}</span></button>{s.reason&&s.reason!==reviewError&&<p className="mt-1 text-xs leading-5 text-gray-600">{s.reason}</p>}</li>)}</ol>
        {published?<><a href={`/listings/${encodeURIComponent(published.slug)}`} className="block text-sm text-indigo-700 underline">Published: view your listing</a><button type="button" disabled={startingListing} onClick={()=>void startAnotherListing()} className="text-sm text-indigo-700 underline">Start another listing</button><p className="text-xs text-gray-600">Choose new files and update your draft. Your published listing stays saved.</p></>:next&&<button type="button" onClick={()=>navigate(next.view)} className="w-full rounded-lg bg-indigo-700 px-4 py-2 text-sm font-semibold text-white">Next: {next.name} →</button>}
        {startError&&<p role="alert" className="text-sm text-red-800">{startError.message} <button disabled={startingListing} onClick={()=>void startAnotherListing(startError.draftId===(draft?.draft_id??null)?startError.recovery:undefined)} className="underline">Retry</button></p>}
        {readError&&<p role="alert" className="text-sm text-red-800">{readError} <button onClick={()=>setReadRetry(n=>n+1)} className="underline">Retry</button></p>}
      </div>
        {view==='review'&&reviewStatus&&<p role="status" className="text-sm text-gray-600">{reviewStatus}</p>}
        {view==='review'&&reviewError&&<p role="alert" className="text-sm text-red-800">{reviewError} {reviewNeedsFiles?<button onClick={()=>navigate('data')} className="min-h-11 underline">Choose files</button>:<button onClick={()=>setReviewRetry(n=>n+1)} className="min-h-11 underline">Retry review</button>}</p>}
        {canDiscard&&!confirming&&<div className="mt-4">
          <button ref={discardButton} type="button" disabled={discardBlocked} onClick={()=>{setDiscardError('');setDiscardNotice('');setConfirmation(eligibleDraft);}} className="text-sm text-red-800 underline disabled:opacity-50">Discard draft</button>
          {(filesDirty||listingDirty||licenceDirty)&&<p className="text-xs text-gray-600">Finish your unsaved changes before discarding this draft.</p>}
        </div>}
      </div>
        {confirming&&<section aria-label="Confirm discard private draft" className="mt-4 space-y-2 text-sm">
          {/* Only show saved details from the authorized read that supplied the revision. */}
          <p className="font-semibold">{confirming.saved.content.title || 'Untitled private draft'}</p>
          {confirming.saved.content.description&&<p className="whitespace-pre-wrap break-words">{confirming.saved.content.description}</p>}
          <p>Saved draft version {confirming.saved.version}{confirming.saved.status==='prepared'?' · Prepared for publication':''}</p>
          <p>Discard this private draft and its saved file selection, samples, and any unpublished approval or publication preparation? This cannot be undone.</p>
          <button ref={keepDraft} type="button" onClick={()=>{setConfirmation(null);requestAnimationFrame(()=>discardButton.current?.focus());}} className="mr-3 underline">Keep draft</button>
          <button type="button" disabled={discardBlocked} onClick={()=>void resolveDraft('discard')} className="text-red-800 underline">Confirm discard</button>
        </section>}
        {recovery?.kind==='discard'&&<div className="mt-4 space-y-2 text-sm">
          {recovery.alreadyDiscarded===undefined
            ? <p role="status">The discard outcome is unconfirmed. Retrying resends the discard for the same draft state you confirmed.</p>
            : <p role="status">{recovery.alreadyDiscarded?'The previous draft was already superseded.':'The private draft was discarded.'} Retry loading the current workspace.</p>}
          <button type="button" disabled={draftActionBusy} onClick={()=>void resolveDraft('retry')} className="underline">{recovery.alreadyDiscarded===undefined?'Retry discard':'Retry loading current draft'}</button>
        </div>}
        {recovery?.kind==='changed'&&<div className="mt-4 space-y-2 text-sm">
          <p role="status">Load the current draft to continue. Any unsaved edits are still here.</p>
          <button type="button" disabled={draftActionBusy} onClick={()=>void resolveDraft('reload')} className="underline">Load current draft and replace unsaved edits</button>
        </div>}
        {discardError&&<p role="alert" className="mt-2 text-sm text-red-800">{discardError}</p>}
        {discardNotice&&<p role="status" className="mt-2 text-sm text-green-900">{discardNotice}</p>}
    </aside><fieldset hidden={!!confirming} disabled={!!confirming||startingListing||draftActionBusy||!!recovery} aria-busy={startingListing||draftActionBusy} className="min-w-0 space-y-6 border-0 p-0 xl:col-start-1 xl:row-start-1">
      {sourceSaveNotice&&<p role="alert" className="text-sm text-red-800">{sourceSaveNotice}</p>}
      {draftEditNotice && listingDirty && <p role="alert" className="text-sm text-amber-900">{draftEditNotice} {view !== 'listing' && <DescribeListingAction/>}</p>}
      {pendingAccept && view !== 'listing' && <p role="status" className="text-sm text-indigo-900">{polishCopy.acceptPendingElsewhere} <DescribeListingAction/></p>}
      {/* Keep the publication review mounted while its own successor is staged. */}
      <Fragment key={polishPublication?.workspaceEditorResetGeneration??editorResetGeneration}>{children}</Fragment>
    </fieldset>
  </div></Context.Provider>;
}
export function StepNext({from}:{from:WorkspaceView}) {
  const flow=useListingFlow();if(!flow)return null;
  const index=flow.steps.findIndex(s=>s.view===from);
  const next=flow.steps.slice(index+1).find(s=>s.view!=='license'||flow.licensesEnabled);
  return next&&flow.steps[index]?.state==='done'?<button type="button" onClick={()=>flow.navigate(next.view)} className="rounded-lg bg-indigo-700 px-4 py-2.5 text-sm font-semibold text-white">Next: {next.name} →</button>:null;
}

export function StartAnotherListingAction(){
  const flow=useListingFlow();
  return flow?<button type="button" disabled={flow.startingListing} onClick={()=>flow.startAnotherListing('published-refusal')} className="underline">Start another listing</button>:null;
}

export function DescribeListingAction(){
  const flow=useListingFlow();
  return flow?<button type="button" onClick={()=>flow.navigate('listing')} className="underline">Describe and price</button>:<span>Use the Describe and price tab.</span>;
}
