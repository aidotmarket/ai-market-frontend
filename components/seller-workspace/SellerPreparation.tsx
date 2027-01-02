'use client';
import {useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {sampleAmendmentError, sampleAmendmentErrorCode, sampleAmendmentLicenceRefusal} from "@/lib/listing-action-error";
import {editionCopy,editionError} from '@/lib/i18n/workspace-editions';
import {useAllAILocale} from '@/components/allai/AllAIContext';
import {nativeAuthError} from '@/api/connector-seller-settings';
import {authSessionIdentity,useAuthStore} from '@/store/auth';
import type {ApprovalReceipt} from '@/api/sellerListingReview';
import {isSignableLicenseSelection,licenseSelectionInvalid,LICENSE_SELECTION_INVALID} from '@/api/listingLicenses';
import {lookupPreparation,prepareListing,preparationRequest,preparationError,preparationErrorCode,preparationUnavailable,preparationStatus,type PreparationRequest,type PreparedListing} from '@/api/sellerListingPreparation';
import type {SigningInstrument} from '@/api/seller-batch-signing';
import NativeSellerAuth from '@/components/NativeSellerAuth';
import WorkspaceBatchSigning from './WorkspaceBatchSigning';
import CovenantConfirmationStatus from './CovenantConfirmationStatus';

export default function SellerPreparation({approval,active,onChange,onLoaded,published=false,publicationBlocked=false,allowPreparation=true,onDisabled}:{approval:ApprovalReceipt;active:boolean;published?:boolean;publicationBlocked?:boolean;allowPreparation?:boolean;onDisabled?:()=>void;onChange:(value:PreparedListing|null)=>void;onLoaded:(ready:boolean)=>void}) {
  const sessionIdentity=useAuthStore(authSessionIdentity);
  const [value,setValue]=useState<PreparedListing|null>(null);
  const [loaded,setLoaded]=useState(false);
  const [justSigned,setJustSigned]=useState(false);
  const [unavailable,setUnavailable]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<unknown>(null);
  const [retry,setRetry]=useState(0);
  const request=useRef<PreparationRequest|null>(null);
  const action=useRef<AbortController|null>(null);
  const changed=useRef(onChange);changed.current=onChange;
  const loadedChanged=useRef(onLoaded);loadedChanged.current=onLoaded;
  useEffect(()=>{
    setValue(null);setJustSigned(false);changed.current(null);setLoaded(false);loadedChanged.current(false);setError(null);setUnavailable(false);
    if(!active)return;
    const controller=new AbortController();
    lookupPreparation(approval,controller.signal).then(p=>{if(!controller.signal.aborted){setValue(p);changed.current(p);setLoaded(true);loadedChanged.current(true);}})
      .catch(e=>{if(!controller.signal.aborted){
        if(preparationUnavailable(e)){setUnavailable(true);setLoaded(true);loadedChanged.current(true);}
        else setError(e);
      }});
    return()=>{controller.abort();action.current?.abort();action.current=null;setBusy(false);};
  },[approval,active,retry,sessionIdentity]);
  async function prepare() {
    if(!allowPreparation||!active||!loaded||value||published||publicationBlocked||unavailable||action.current)return;
    // Publication must wait until this create has a confirmed outcome or B2 recovers it.
    const controller=new AbortController();action.current=controller;setBusy(true);setError(null);loadedChanged.current(false);
    try {
      request.current??=preparationRequest(approval);
      const p=await prepareListing(request.current,approval,controller.signal);
      if(!controller.signal.aborted){setValue(p);changed.current(p);loadedChanged.current(true);}
    } catch(e) {
      if(controller.signal.aborted)return;
      if(preparationErrorCode(e)==='PREPARATION_EXISTS') {
        try {const p=await lookupPreparation(approval,controller.signal);if(!controller.signal.aborted){setValue(p);changed.current(p);loadedChanged.current(true);if(!p)setError(e);}}
        catch(failure){if(!controller.signal.aborted)setError(failure);}
      } else {
        if (approval.sample_amendment && sampleAmendmentErrorCode(e) === "sample_amendment_disabled") onDisabled?.();
        setError(e);
      }
    } finally {if(action.current===controller){action.current=null;setBusy(false);}}
  }
  const copy = editionCopy(useAllAILocale());
  const authError=nativeAuthError(error);
  const licenceRefusal=approval.sample_amendment ? sampleAmendmentLicenceRefusal(error) : undefined;
  if(unavailable)return allowPreparation ? null :
    <button type="button" disabled={!active} onClick={()=>setRetry(n=>n+1)}>Refresh preparation status</button>;
  return <section aria-label="Listing preparation" className="space-y-4">
    {!approval.sample_amendment&&approval.license_selection&&isSignableLicenseSelection(approval.license_selection)&&<CovenantConfirmationStatus confirmedAt={approval.covenant_confirmed_at}/>}
    <p role="status">{published?preparationStatus.published:value?preparationStatus[value.status]:loaded?(allowPreparation?'Ready to prepare your listing for publishing':'No signed licence preparation was found for this approval.'):'Checking listing status…'}</p>
    {approval.sample_amendment && !published && value?.binding.licence_carry && <p className="text-sm text-gray-700">Your existing licence acceptance covers this sample change.</p>}
    {approval.sample_amendment && !published && value?.signing_required && <p className="text-sm text-gray-700">Sign the licence for the existing paid files before publishing the sample change.</p>}
    {!published&&justSigned&&<p role="status">{approval.new_edition ? copy.signed : 'Licence signed. Your listing is not published yet. Select Publish this listing when you’re ready.'}</p>}
    {!published&&allowPreparation&&loaded&&!value&&<button disabled={!active||busy||publicationBlocked} onClick={()=>void prepare()}>{busy?'Preparing…':'Prepare for publishing'}</button>}
    {!!error&&!authError&&<p role="alert">{approval.new_edition ? editionError(error,copy) : licenseSelectionInvalid(error) ? LICENSE_SELECTION_INVALID : licenceRefusal ? <>{licenceRefusal} <Link href="/support" className="underline">Contact support</Link> for help with this listing.</> : approval.sample_amendment ? sampleAmendmentError(error, preparationError(error)) : preparationError(error)}</p>}
    {!!authError&&<NativeSellerAuth error={authError} />}
    {!busy&&<button disabled={!active} onClick={()=>setRetry(n=>n+1)}>Refresh preparation status</button>}
    {!published&&active&&value?.status==='prepared'&&value.license_selection&&<WorkspaceBatchSigning preparation={value as SigningInstrument} onSigned={rows=>{const signed=rows.find(row=>row.id===value.id);if(signed){const next={...value,...signed};setValue(next);setJustSigned(true);changed.current(next);}}}/>}
  </section>;
}
