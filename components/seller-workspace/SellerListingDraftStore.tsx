'use client';

import {authorityCode} from '@/lib/vectoraizHandoff';
import {createContext,useCallback,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {readListingDraft,readListingDraftEligibility,discardListingDraft,saveListingDraft,createListingDraft,readSampleAmendment,saveSampleAmendment,type SampleAmendmentDraft,type ListingDraftContent,type SavedListingDraft} from '@/api/sellerListingDraft';
import {digest,uuid} from '@/api/connector-seller-settings';
import {authSessionOwner,assertAuthSessionOwner,isAuthSessionOwner} from '@/lib/auth-session-owner';
import {beginSellerWorkspaceDraftObservation,checkSellerWorkspaceCrashDraft,clearSellerWorkspaceCrashDraft} from '@/lib/seller-workspace-crash-access';
import {useAuthStore} from '@/store/auth';
import {importAuthorityDraft,type AuthorityImportRequest,type AuthorityImportReceipt} from '@/api/sellerWorkspace';
import { stageDescriptionSuccessor, type PublicationReceipt } from '@/api/sellerListingPublication';
import type {LicenseSelection} from '@/api/listingLicenses';

const EMPTY_DRAFT:ListingDraftContent={brief:'',title:'',description:'',category:'',tags:'',price:'',license:''};
export class DraftNotLoadedError extends Error { constructor(){super('Load your saved draft before saving.');this.name='DraftNotLoadedError';} }
export class DraftChangedError extends Error { constructor(){super('Your saved draft changed. Reload it before saving.');this.name='DraftChangedError';} }
export class SampleSourceChangedError extends Error {}
export class SampleSaveUnverifiedError extends Error {}
export class DiscardNotSentError extends Error {}
export type SampleSourceBinding={draftId:string|null;check:(draftId:string|null)=>Promise<void>};
type DiscardConfirmation={baseline:SavedListingDraft; saved:SavedListingDraft};
type DraftStore={importDraft:(request:AuthorityImportRequest)=>Promise<AuthorityImportReceipt>;draft:SavedListingDraft|null;available:boolean;loaded:boolean;error:boolean;sampleCapability:boolean;sampleIndices:number[];
  draftGeneration:number;editorResetGeneration:number;recovery:DraftRecovery|null;
  discardDraft:(canReplaceEditor:()=>boolean,confirmation?:DiscardConfirmation)=>Promise<boolean>;
  reconcileCurrentDraft:(canReplaceEditor:()=>boolean)=>Promise<void>;
  selectionSavePending:boolean;selectionSaveFailed:boolean;requestLoad:()=>void;reload:ReloadListingDraft;retry:()=>void;startNewDraft:(requestId:string)=>Promise<SavedListingDraft>;
  stageDescription:(publication:PublicationReceipt,description:string,requestId:string)=>Promise<SavedListingDraft>;
  beginSelectionSave:()=>void;finishSelectionSave:(succeeded:boolean)=>void;setVisibleSampleIndices:(indices:number[]|null,unresolved?:boolean)=>void;
  saveListingFields:(fields:ListingDraftContent,baselineVersion?:number,descriptionOnly?:boolean)=>Promise<number>;saveLicenseSelection:(selection:LicenseSelection)=>Promise<void>;saveSamples:(indices:number[],targetId?:string,sampleSource?:SampleSourceBinding)=>Promise<void>};
const DraftContext=createContext<DraftStore|null>(null);
// Imports and publication successors already use explicit targets and native session proof.
export function nativeListingDraftTarget(draft:SavedListingDraft|null):string|undefined {
  return draft?.authority_version_id||draft?.base_listing_version_id?draft.draft_id??undefined:undefined;
}
export type ReloadListingDraft = (
  signal?: AbortSignal, onLoaded?: () => void, verify?: (draft: SavedListingDraft | null) => void
) => Promise<SavedListingDraft | null>;

type DiscardAttempt={kind:'discard';draftId:string;revision:string;alreadyDiscarded?:boolean};
type DraftRecovery=DiscardAttempt|{kind:'changed'};
type OwnerSnapshot={recoveryRevision:number;recovery:DraftRecovery|null;loaded:boolean;draft:SavedListingDraft|null;selectionSaveCount:number;selectionSaveFailed:boolean};
const createOwner=(session:number)=>({
  session,recoveryRevision:0,
  draft:null as SavedListingDraft|null,draftGeneration:0,editorResetGeneration:0,version:0,saveRevision:0,saveAttempt:0,reconciliationRevision:0,loaded:false,queue:Promise.resolve() as Promise<unknown>,
  readSequence:0,latestAppliedRead:0,
  pending:null as {serialized:string;version:number;id:string;targetId?:string;expectedCurrentDraftId?:string|null}|null,
  recovery:null as DraftRecovery|null, reconciling:false,
  selectionSaveCount:0,selectionSaveFailed:false,listeners:new Set<(snapshot:OwnerSnapshot)=>void>(),
});
let currentOwner=createOwner(authSessionOwner());
type Owner=ReturnType<typeof createOwner>;
const snapshot=(owner:Owner):OwnerSnapshot=>({recoveryRevision:owner.recoveryRevision,recovery:owner.recovery,loaded:owner.loaded,draft:owner.draft,selectionSaveCount:owner.selectionSaveCount,selectionSaveFailed:owner.selectionSaveFailed});
const publish=(owner:Owner)=>{if(!isAuthSessionOwner(owner.session))return;const value=snapshot(owner);owner.listeners.forEach(listener=>listener(value));};
const beginOwnerSelectionSave=(owner:Owner)=>{if(!isAuthSessionOwner(owner.session))return;if(owner.selectionSaveCount===0)owner.selectionSaveFailed=false;owner.selectionSaveCount+=1;publish(owner);};
const finishOwnerSelectionSave=(owner:Owner,succeeded:boolean)=>{if(!isAuthSessionOwner(owner.session))return;owner.selectionSaveCount=Math.max(0,owner.selectionSaveCount-1);if(!succeeded)owner.selectionSaveFailed=true;else if(owner.selectionSaveCount===0)owner.selectionSaveFailed=false;publish(owner);};
type DraftBinding={draftGeneration:number;baselineVersion?:number;targetId?:string;sampleSource?:SampleSourceBinding};
const matchesDraft=(owner:Owner,draftId:string|null)=>(owner.draft?.draft_id??null)===draftId;
type BeginDraftRead=()=> (draft:SavedListingDraft|null)=>void;
function requireWritable(owner:Owner) {
  assertAuthSessionOwner(owner.session);
  if(owner.recovery||owner.reconciling)throw new DraftChangedError();
}
const persist=(owner:Owner,binding:DraftBinding,beginDraftRead:BeginDraftRead,build:(base:ListingDraftContent)=>ListingDraftContent)=>{
  requireWritable(owner);
  const operation=owner.queue.catch(()=>undefined).then(async()=>{
    assertAuthSessionOwner(owner.session);
    if(owner.recovery)throw new DraftChangedError();
    if(!owner.loaded)throw new DraftNotLoadedError();
    // Bind before enqueueing: a real draft transition retires old callbacks,
    // while this store's first save assigning an ID keeps the same generation.
    const sampleSource=binding.sampleSource;
    if(owner.draftGeneration!==binding.draftGeneration||
      (binding.targetId&&!matchesDraft(owner,binding.targetId)))throw sampleSource?new SampleSourceChangedError():new DraftChangedError();
    if(sampleSource){
      if(!matchesDraft(owner,sampleSource.draftId))throw new SampleSourceChangedError();
      await sampleSource.check(sampleSource.draftId);
      assertAuthSessionOwner(owner.session);
      if(owner.draftGeneration!==binding.draftGeneration)throw new SampleSourceChangedError();
    }
    const content=build(owner.draft?.content??EMPTY_DRAFT);
    const serialized=JSON.stringify(content);
    // Same-draft saves merge over the preceding commit. Explicit editor
    // baselines still reach the backend unchanged for conflict handling.
    const version=binding.baselineVersion??owner.version;
    const targetId=binding.targetId??nativeListingDraftTarget(owner.draft);
    const observedId=owner.draft?.draft_id;
    const expectedCurrentDraftId=targetId?undefined:owner.draft===null?null:uuid(observedId)?observedId:undefined;
    if(!owner.pending||owner.pending.serialized!==serialized||owner.pending.version!==version||
      owner.pending.targetId!==targetId||owner.pending.expectedCurrentDraftId!==expectedCurrentDraftId)
      owner.pending={serialized,version,id:crypto.randomUUID(),targetId,expectedCurrentDraftId};
    // Count every attempt, including identical retries that reuse pending.
    owner.saveAttempt+=1;
    const checkCrashDraft=checkSellerWorkspaceCrashDraft();
    let result:SavedListingDraft;
    try{result=await saveListingDraft(content,version,owner.pending.id,
      ...(targetId?[targetId] as const:expectedCurrentDraftId!==undefined?[undefined,expectedCurrentDraftId] as const:[]));}
    catch(failure){
      assertAuthSessionOwner(owner.session);
      if(authorityCode(failure)==='CURRENT_DRAFT_CHANGED'){
        owner.reconciliationRevision+=1;
        owner.recovery={kind:'changed'};
        publish(owner);
      }
      if(authorityCode(failure)==='DRAFT_SUPERSEDED'){
        checkCrashDraft(null);
        const observeDraft=beginDraftRead();
        owner.draftGeneration+=1;owner.editorResetGeneration+=1;owner.saveRevision+=1;owner.pending=null;owner.loaded=false;owner.draft=null;owner.version=0;
        owner.selectionSaveCount=0;owner.selectionSaveFailed=false;
        const readId=++owner.readSequence;
        try{const current=await readListingDraft();assertAuthSessionOwner(owner.session);owner.draft=current;owner.version=current?.version??0;owner.loaded=true;owner.latestAppliedRead=readId;observeDraft(current);}
        catch{/* Keep editing fenced; the load retry will recover the current pointer. */}
        finally{owner.recoveryRevision+=1;publish(owner);}
      }
      throw failure;
    }
    assertAuthSessionOwner(owner.session);
    if(owner.draftGeneration!==binding.draftGeneration)throw sampleSource?new SampleSourceChangedError():new DraftChangedError();
    checkCrashDraft(result.draft_id);
    owner.pending=null;owner.draft=result;owner.version=result.version;owner.saveRevision+=1;publish(owner);
    // Keep the accepted PUT as the write baseline even if verification fails.
    if(sampleSource){
      const savedId=result.draft_id??null;
      try{
        if(sampleSource.draftId!==null&&savedId!==sampleSource.draftId)throw new SampleSourceChangedError();
        const [read,source]=await Promise.allSettled([readListingDraft(),sampleSource.check(savedId)]);
        if(source.status==='rejected')throw source.reason;
        assertAuthSessionOwner(owner.session);
        if(owner.draftGeneration!==binding.draftGeneration)throw new SampleSourceChangedError();
        if(read.status==='fulfilled'&&(read.value?.draft_id??null)!==savedId)throw new SampleSourceChangedError();
        const saved=read.status==='fulfilled'?read.value:null;
        if(!saved||saved.version!==result.version||
          saved.content.sample_decision!==content.sample_decision||
          JSON.stringify(saved.content.sample_object_indices)!==JSON.stringify(content.sample_object_indices))throw new SampleSaveUnverifiedError();
      }catch(failure){
        if(failure instanceof SampleSourceChangedError)throw failure;
        throw new SampleSaveUnverifiedError();
      }
    }
    return result;
  });
  owner.queue=operation;
  return operation;
};
const readCheckpoint=(owner:Owner)=>({id:++owner.readSequence,saveAttempt:owner.saveAttempt,saveRevision:owner.saveRevision,reconciliationRevision:owner.reconciliationRevision});
type ReadCheckpoint=ReturnType<typeof readCheckpoint>;
// A newer applied read supersedes older requests even if the version went down.
// Polish reconciliation also publishes Accept results without a normal Save.
const isCurrentRead=(owner:Owner,checkpoint:ReadCheckpoint)=>
  !owner.recovery&&!owner.reconciling&&checkpoint.id>owner.latestAppliedRead&&checkpoint.reconciliationRevision===owner.reconciliationRevision;
const reconcileRead=(owner:Owner,value:SavedListingDraft|null,checkpoint:ReadCheckpoint,verify?:Parameters<ReloadListingDraft>[2])=>{
  if(!isCurrentRead(owner,checkpoint))return false;
  // An intervening uncertain/in-flight attempt retains its content, expected
  // version and request identity even if this GET reports equal/newer data.
  if(owner.saveAttempt!==checkpoint.saveAttempt&&owner.pending)return false;
  // A committed save or rollover invalidates overlapping reads of an older draft. Without such
  // activity, an intentional reset (including null/lower versions) is valid.
  if(owner.saveRevision!==checkpoint.saveRevision&&(!value||value.draft_id!==owner.draft?.draft_id||value.version<owner.version))return false;
  verify?.(value);
  if(!matchesDraft(owner,value?.draft_id??null)){
    if(owner.draft?.draft_id)owner.editorResetGeneration+=1;
    owner.draftGeneration+=1;owner.selectionSaveCount=0;owner.selectionSaveFailed=false;
  }
  owner.draft=value;owner.version=value?.version??0;owner.loaded=true;owner.pending=null;owner.latestAppliedRead=checkpoint.id;
  return true;
};

export function resetSellerListingDraftOwnerForTests() {
  if(process.env.NODE_ENV!=='test')return;
  currentOwner=createOwner(authSessionOwner());
}

export function SellerListingDraftProvider({enabled,sampleCapability,children}:{enabled:boolean;sampleCapability:boolean;children:React.ReactNode}) {
  // Auth store notifications expose even coalesced account changes via the
  // existing monotonic lifecycle. Token refresh keeps this snapshot unchanged.
  const session=useSyncExternalStore(useAuthStore.subscribe,authSessionOwner,authSessionOwner);
  if(currentOwner.session!==session)currentOwner=createOwner(session);
  return <OwnedSellerListingDraftProvider key={session} owner={currentOwner} enabled={enabled} sampleCapability={sampleCapability}>{children}</OwnedSellerListingDraftProvider>;
}

function OwnedSellerListingDraftProvider({owner,enabled,sampleCapability,children}:{owner:Owner;enabled:boolean;sampleCapability:boolean;children:React.ReactNode}) {
  const initial=snapshot(owner);
  const [draft,setDraft]=useState<SavedListingDraft|null>(initial.draft);
  const [loaded,setLoaded]=useState(false);
  const [error,setError]=useState(false);
  const [requested,setRequested]=useState(enabled);
  const [selectionSaveCount,setSelectionSaveCount]=useState(initial.selectionSaveCount);
  const [selectionSaveFailed,setSelectionSaveFailed]=useState(initial.selectionSaveFailed);
  const [recovery,setRecovery]=useState(initial.recovery);
  const [visibleSamples,setVisibleSamples]=useState<{draftGeneration:number;indices:number[];unresolved:boolean}|null>(null);
  const [retryKey,setRetryKey]=useState(0);
  const draftVisit=useRef<object|null>(null);
  useLayoutEffect(()=>{
    clearSellerWorkspaceCrashDraft();
    draftVisit.current=enabled?{}:null;
    // Retain the last proven pointer for Next's root fallback after teardown.
    // Any unfinished work from this provider loses the right to establish it.
    return()=>{draftVisit.current=null;};
  },[enabled,owner]);
  const beginDraftRead=useCallback<BeginDraftRead>(()=>{
    const visit=draftVisit.current;
    const observe=visit&&beginSellerWorkspaceDraftObservation();
    return current=>{if(draftVisit.current===visit)observe?.(current?.draft_id);};
  },[]);
  useEffect(()=>{let recoveryRevision=owner.recoveryRevision;const listener=(value:OwnerSnapshot)=>{setDraft(value.draft);setRecovery(value.recovery);if(value.recoveryRevision!==recoveryRevision){recoveryRevision=value.recoveryRevision;setLoaded(value.loaded);setError(!value.loaded);setVisibleSamples(null);}setSelectionSaveCount(value.selectionSaveCount);setSelectionSaveFailed(value.selectionSaveFailed);};owner.listeners.add(listener);listener(snapshot(owner));return()=>{owner.listeners.delete(listener);};},[owner]);
  useEffect(()=>{if(sampleCapability)setRequested(true);},[sampleCapability]);
  useEffect(()=>{
    if(!enabled){owner.loaded=false;setDraft(null);setVisibleSamples(null);setLoaded(false);setError(false);return;}
    if(!requested)return;
    // A remount must not revoke saves already admitted by this lifecycle.
    // The local loaded flag still gates new edits until this visit has loaded.
    if(owner.recovery||owner.reconciling){setLoaded(owner.loaded);return;}
    const controller=new AbortController();setLoaded(false);setError(false);
    let checkpoint:ReadCheckpoint|undefined;
    let observeDraft:ReturnType<BeginDraftRead>|undefined;
    owner.queue.catch(()=>undefined).then(()=>{assertAuthSessionOwner(owner.session);if(controller.signal.aborted||owner.recovery||owner.reconciling)return null;checkpoint=readCheckpoint(owner);observeDraft=beginDraftRead();return readListingDraft(controller.signal);}).then(value=>{
      if(controller.signal.aborted||!isAuthSessionOwner(owner.session)||!checkpoint)return;
      const accepted=reconcileRead(owner,value,checkpoint);
      if(accepted){observeDraft?.(value);if(owner.selectionSaveCount===0)owner.selectionSaveFailed=false;}
      publish(owner);setLoaded(owner.loaded);
    }).catch(()=>{if(!controller.signal.aborted&&isAuthSessionOwner(owner.session)&&checkpoint&&isCurrentRead(owner,checkpoint)){setError(true);setLoaded(false);}});
    return()=>controller.abort();
  },[owner,enabled,retryKey,requested,beginDraftRead]);
  const reload=useCallback<ReloadListingDraft>(async(signal,onLoaded,verify)=>{
    const observeDraft=beginDraftRead();
    await owner.queue.catch(()=>undefined);
    requireWritable(owner);
    const checkpoint=readCheckpoint(owner);
    let value:SavedListingDraft|null;
    try{value=await readListingDraft(signal);}
    catch(failure){if(!signal?.aborted&&isAuthSessionOwner(owner.session)&&isCurrentRead(owner,checkpoint))setError(true);throw failure;}
    assertAuthSessionOwner(owner.session);
    if(signal?.aborted)return value;
    if(!reconcileRead(owner,value,checkpoint,verify))return owner.draft;
    if(verify)owner.reconciliationRevision+=1;
    observeDraft(value);
    onLoaded?.();publish(owner);setLoaded(true);setError(false);
    return value;
  },[owner,beginDraftRead]);
  const adoptCurrentDraft=useCallback((current:SavedListingDraft|null,observe:ReturnType<BeginDraftRead>)=>{
    owner.draft=current;owner.version=current?.version??0;owner.loaded=true;
    owner.draftGeneration+=1;owner.editorResetGeneration+=1;owner.pending=null;owner.recovery=null;
    owner.selectionSaveCount=0;owner.selectionSaveFailed=false;owner.recoveryRevision+=1;
    observe(current);publish(owner);
  },[owner]);
  const discardDraft=useCallback(async(canReplaceEditor:()=>boolean,confirmation?:DiscardConfirmation)=>{
    assertAuthSessionOwner(owner.session);
    const retry=!confirmation&&owner.recovery?.kind==='discard'?owner.recovery:null;
    const saved=confirmation?.saved;
    const baseline=confirmation?.baseline;
    const draftId=retry?.draftId??saved?.draft_id;
    const revision=retry?.revision??saved?.discard_revision;
    if(!uuid(draftId)||!digest(revision)||owner.reconciling||
      !retry&&(owner.recovery||!owner.loaded||owner.draft!==baseline||baseline?.draft_id!==draftId||
        saved?.version!==baseline.version||saved.discard_eligible!==true))
      throw new DiscardNotSentError();
    owner.reconciling=true;
    owner.reconciliationRevision+=1;
    const observe=beginDraftRead();
    try {
      await owner.queue.catch(()=>undefined);
      assertAuthSessionOwner(owner.session);
      if(!retry){
        if(owner.recovery||owner.draft!==baseline||owner.pending||owner.selectionSaveCount||!canReplaceEditor())
          throw new DiscardNotSentError();
        // Verify the current pointer without replacing the seller's confirmed revision.
        let current:SavedListingDraft|null;
        try{current=await readListingDraftEligibility();}
        catch{
          assertAuthSessionOwner(owner.session);
          owner.recovery={kind:'changed'};
          publish(owner);
          throw new DiscardNotSentError();
        }
        assertAuthSessionOwner(owner.session);
        if(current?.draft_id!==draftId){
          owner.recovery={kind:'changed'};
          publish(owner);
          throw new DiscardNotSentError();
        }
        if(!canReplaceEditor())throw new DiscardNotSentError();
      }
      let alreadyDiscarded=retry?.alreadyDiscarded;
      if(alreadyDiscarded===undefined){
        try {
          const receipt=await discardListingDraft(draftId,revision);
          if(receipt?.discarded_draft_id!==draftId||receipt.status!=='superseded'||typeof receipt.already_discarded!=='boolean')
            throw new Error('INVALID_DISCARD_RECEIPT');
          alreadyDiscarded=receipt.already_discarded;
        } catch(failure) {
          assertAuthSessionOwner(owner.session);
          const status=(failure as {response?:{status?:number}}|null)?.response?.status;
          const missingSession=failure instanceof Error&&failure.message==='FIRST_PARTY_SESSION_REQUIRED';
          owner.recovery=missingSession||status&&status>=400&&status<500&&status!==408&&status!==429
            ?{kind:'changed'}:{kind:'discard',draftId,revision};
          publish(owner);
          throw failure;
        }
        assertAuthSessionOwner(owner.session);
        owner.recovery={kind:'discard',draftId,revision,alreadyDiscarded};
        publish(owner);
      }
      const current=await readListingDraftEligibility().catch(cause=>{
        throw new Error('Current draft could not be loaded after discard', {cause});
      });
      assertAuthSessionOwner(owner.session);
      if(current!==null&&(!uuid(current?.draft_id)||current.draft_id===draftId||current.status==='superseded'))
        throw new DraftChangedError();
      if(!canReplaceEditor()){
        owner.recovery={kind:'changed'};
        publish(owner);
        throw new DraftChangedError();
      }
      adoptCurrentDraft(current,observe);
      return alreadyDiscarded;
    } finally {owner.reconciling=false;}
  },[owner,beginDraftRead,adoptCurrentDraft]);
  const reconcileCurrentDraft=useCallback(async(canReplaceEditor:()=>boolean)=>{
    assertAuthSessionOwner(owner.session);
    if(owner.recovery?.kind!=='changed'||owner.reconciling)throw new DraftChangedError();
    owner.reconciling=true;
    const observe=beginDraftRead();
    try {
      await owner.queue.catch(()=>undefined);
      assertAuthSessionOwner(owner.session);
      const current=await readListingDraft();
      assertAuthSessionOwner(owner.session);
      if(!canReplaceEditor())throw new DraftChangedError();
      adoptCurrentDraft(current,observe);
    } finally {owner.reconciling=false;}
  },[owner,beginDraftRead,adoptCurrentDraft]);
  const draftGeneration=owner.draftGeneration;
  const editorResetGeneration=owner.editorResetGeneration;
  // The first save may assign an ID to an empty draft. Only an actual pointer
  // transition retires its selection callbacks.
  const beginSelectionSave=useCallback(()=>{
    if(owner.draftGeneration!==draftGeneration)return;
    requireWritable(owner);
    beginOwnerSelectionSave(owner);
  },[owner,draftGeneration]);
  const finishSelectionSave=useCallback((succeeded:boolean)=>{if(owner.draftGeneration===draftGeneration)finishOwnerSelectionSave(owner,succeeded);},[owner,draftGeneration]);
  const setVisibleSampleIndices=useCallback((indices:number[]|null,unresolved=false)=>{
    if(owner.draftGeneration!==draftGeneration)return;
    setVisibleSamples(indices===null?null:{draftGeneration,indices,unresolved});
  },[owner,draftGeneration]);
  const sampleIndices=sampleCapability&&draft?.content.sample_decision==='member_files'?(draft.content.sample_object_indices??[]):[];
  const visibleSelection=visibleSamples?.draftGeneration===draftGeneration?visibleSamples:null;
  const selectionMismatch=!!visibleSelection&&(visibleSelection.unresolved||JSON.stringify(visibleSelection.indices)!==JSON.stringify(sampleIndices));
  const value=useMemo<DraftStore>(()=>({draft,draftGeneration,editorResetGeneration,recovery,discardDraft,reconcileCurrentDraft,available:enabled,loaded,error,sampleCapability,sampleIndices,
    selectionSavePending:selectionSaveCount>0||selectionMismatch,selectionSaveFailed,reload,requestLoad:()=>setRequested(true),retry:()=>{if(draftVisit.current)clearSellerWorkspaceCrashDraft();setRequested(true);setRetryKey(value=>value+1);},
    importDraft:async(request)=>{
      requireWritable(owner);
      if(draftVisit.current)clearSellerWorkspaceCrashDraft();
      const operation=owner.queue.catch(()=>undefined).then(async()=>{
        assertAuthSessionOwner(owner.session);
        if(owner.recovery)throw new DraftChangedError();
        if(draftVisit.current)clearSellerWorkspaceCrashDraft();
        const receipt=await importAuthorityDraft(request);
        assertAuthSessionOwner(owner.session);
        // The backend atomically adopts only a new import. Exact replay never
        // moves its pointer: read current rather than adopting the receipt ID.
        owner.draftGeneration+=1;owner.editorResetGeneration+=1;owner.saveRevision+=1;owner.pending=null;
        owner.loaded=false;owner.draft=null;owner.version=0;publish(owner);setLoaded(false);setError(false);
        owner.selectionSaveCount=0;owner.selectionSaveFailed=false;setVisibleSamples(null);
        // The receipt belongs to the committed POST. The caller can retain it
        // before attempting a separate, retryable current-draft read.
        return receipt;
      });
      owner.queue=operation;return operation;
    },
    startNewDraft:async(requestId)=>{
      requireWritable(owner);
      if(draftVisit.current)clearSellerWorkspaceCrashDraft();
      const operation=owner.queue.catch(()=>undefined).then(async()=>{
        assertAuthSessionOwner(owner.session);
        if(owner.recovery)throw new DraftChangedError();
        if(draftVisit.current)clearSellerWorkspaceCrashDraft();
        const result=await createListingDraft(requestId);
        assertAuthSessionOwner(owner.session);
        owner.draft=result;owner.draftGeneration+=1;owner.editorResetGeneration+=1;owner.version=result.version;owner.loaded=true;owner.pending=null;owner.saveRevision+=1;
        owner.selectionSaveCount=0;owner.selectionSaveFailed=false;setVisibleSamples(null);
        publish(owner);setLoaded(true);setError(false);return result;
      });
      owner.queue=operation;return operation;
    },
    stageDescription:(publication,description,requestId)=>{
      requireWritable(owner);
      const operation=owner.queue.catch(()=>undefined).then(async()=>{
        assertAuthSessionOwner(owner.session);
        if (!owner.loaded || owner.recovery || owner.draftGeneration !== draftGeneration) throw new DraftChangedError();
        const result=await stageDescriptionSuccessor(publication,description,requestId);
        assertAuthSessionOwner(owner.session);
        if (!result.draft_id || result.base_listing_version_id !== publication.listing_version_id) throw new DraftChangedError();
        // Confirm that the staged draft is still current before enabling edits.
        const observe=beginDraftRead();
        const current=await readListingDraft();
        assertAuthSessionOwner(owner.session);
        if (current?.draft_id !== result.draft_id || current.version < result.version) throw new DraftChangedError();
        owner.draft=current;owner.draftGeneration+=1;owner.editorResetGeneration+=1;owner.version=current.version;owner.pending=null;owner.saveRevision+=1;
        owner.selectionSaveCount=0;owner.selectionSaveFailed=false;setVisibleSamples(null);
        observe(current);publish(owner);
        return current;
      });
      owner.queue=operation;
      return operation;
    },
    beginSelectionSave,finishSelectionSave,setVisibleSampleIndices,
    saveListingFields:async(fields,baselineVersion,descriptionOnly)=>{
      if(!loaded)throw new DraftNotLoadedError();
      const result=await persist(owner,{draftGeneration,baselineVersion},beginDraftRead,base=>{
        const { listing_language: retainedLanguage, ...otherFields } = base;
        const copyUnchanged = fields.description === base.description && (descriptionOnly || fields.title === base.title);
        const language = fields.listing_language ?? (copyUnchanged ? retainedLanguage : undefined);
        const updates = descriptionOnly ? { description: fields.description } : {
          brief:fields.brief,title:fields.title,description:fields.description,category:fields.category,
          tags:fields.tags,price:fields.price,license:fields.license,description_source_version:fields.description_source_version??null,
        };
        return { ...otherFields, ...updates, ...(language && { listing_language: language }) };
      });
      return result.version;
    },
    saveLicenseSelection:async(selection)=>{if(!loaded)throw new DraftNotLoadedError();await persist(owner,{draftGeneration},beginDraftRead,base=>({...base,license_selection:selection}));},
    saveSamples:async(indices,targetId,sampleSource)=>{if(!loaded)throw new DraftNotLoadedError();beginSelectionSave();try{await persist(owner,{draftGeneration,targetId,sampleSource},beginDraftRead,base=>sampleCapability
      ?{...base,sample_decision:indices.length?'member_files':'none',sample_object_indices:[...indices]}
      :base);finishSelectionSave(true);}
      catch(failure){finishSelectionSave(false);throw failure;}},
  }),[owner,draft,draftGeneration,editorResetGeneration,recovery,discardDraft,reconcileCurrentDraft,enabled,loaded,error,sampleCapability,sampleIndices,selectionSaveCount,selectionSaveFailed,selectionMismatch,reload,beginDraftRead,beginSelectionSave,finishSelectionSave,setVisibleSampleIndices]);
  return <DraftContext.Provider value={value}>{children}</DraftContext.Provider>;
}

export function useSellerListingDraft() {
  const value=useContext(DraftContext);
  if(!value)throw new Error('SellerListingDraftProvider is required');
  return value;
}

export function useSellerListingDraftStatus() {
  const value=useContext(DraftContext);
  return value ? {draft_id:value.draft?.draft_id,available:value.available,selectionSavePending:value.selectionSavePending,selectionSaveFailed:value.selectionSaveFailed,sampleIndices:value.sampleIndices} :
    {draft_id:undefined,available:false,selectionSavePending:false,selectionSaveFailed:false,sampleIndices:[] as number[]};
}

/** The gateway importer has no Workspace provider; bucket imports use the
 * provider queue so old editor callbacks cannot write into the imported draft. */
export function useOptionalSellerListingDraft(){return useContext(DraftContext);}

/** The explicit amendment never reads or moves the current-draft pointer. */
export function useSampleAmendmentDraft(draftId: string) {
  const [draft, setDraft] = useState<SampleAmendmentDraft | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  const current = useRef<SampleAmendmentDraft | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  const request = useRef<{key: string; id: string} | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    current.current = null;
    request.current = null;
    setDraft(null);
    setError(null);
    readSampleAmendment(draftId, controller.signal).then(value => {
      if (!controller.signal.aborted) {
        current.current = value;
        setDraft(value);
      }
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure);
    });
    return () => controller.abort();
  }, [draftId, retry]);

  async function saveSamples(indices: number[], language?: ListingDraftContent['listing_language']) {
    const baseline = current.current;
    const signal = lifetime.current?.signal;
    if (!baseline || !signal || signal.aborted) throw new DraftNotLoadedError();
    const key = JSON.stringify([baseline.version, indices, language]);
    if (request.current?.key !== key) request.current = {key, id: crypto.randomUUID()};
    const saved = await saveSampleAmendment(baseline, indices, request.current.id, signal, language);
    signal.throwIfAborted();
    current.current = saved;
    setDraft(saved);
    request.current = null;
    return saved;
  }

  async function refreshAfterUpload() {
    const baseline = current.current;
    const signal = lifetime.current?.signal;
    if (!baseline || !signal || signal.aborted) throw new DraftNotLoadedError();
    const saved = await readSampleAmendment(draftId, signal);
    signal.throwIfAborted();
    // A pending replacement can advance twice (retirement and install). The
    // receipt has no revision to distinguish that from an intervening edit.
    if (saved.version !== baseline.version + 1 || saved.listing_id !== baseline.listing_id ||
        saved.base_listing_version_id !== baseline.base_listing_version_id ||
        saved.content.listing_language !== baseline.content.listing_language ||
        saved.content.sample_decision !== baseline.content.sample_decision ||
        JSON.stringify(saved.content.sample_object_indices) !== JSON.stringify(baseline.content.sample_object_indices)) {
      throw new DraftChangedError();
    }
    current.current = saved;
    setDraft(saved);
    request.current = null;
  }

  return {draft, error, retry: () => setRetry(value => value + 1), saveSamples, refreshAfterUpload};
}
