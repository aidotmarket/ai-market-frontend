'use client';
import {useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {getPurchasedLicenseDisplay,type PurchasedLicenseDisplay as Display} from '@/api/purchasedLicenseDisplay';
import ApprovedListingPreview from '@/components/ApprovedListingPreview';
import TechnicalDetails,{type TechnicalDetail} from '@/components/TechnicalDetails';
import {authSessionIdentity,useAuthStore} from '@/store/auth';

// The backend computes original_snapshot_hash from the listing snapshot stored
// on the order at purchase. Nothing on this page re-checks it, so the visible
// line only says that the snapshot is kept.
export const ORIGINAL_SNAPSHOT_KEPT='ai.market keeps a copy of the listing as it was when this order was placed.';
type TechnicalDetailsSink=(items:TechnicalDetail[])=>void;
export default function PurchasedLicenseDisplay({orderId,listingId,omitOriginalEvidence=false,onTechnicalDetails}:{orderId:string;listingId:string;omitOriginalEvidence?:boolean;
  /** When set, the exact values go to the page's own Technical details instead of this section. */
  onTechnicalDetails?:TechnicalDetailsSink}) {
  const session=useAuthStore(authSessionIdentity);
  return <PurchasedDisplayVisit key={JSON.stringify([session,orderId,listingId])} orderId={orderId} listingId={listingId} omitOriginalEvidence={omitOriginalEvidence} onTechnicalDetails={onTechnicalDetails}/>;
}
function PurchasedDisplayVisit({orderId,listingId,omitOriginalEvidence,onTechnicalDetails}:{orderId:string;listingId:string;omitOriginalEvidence:boolean;onTechnicalDetails?:TechnicalDetailsSink}) {
  const [display,setDisplay]=useState<Display|null>(null);
  const [error,setError]=useState(false);
  const [missing,setMissing]=useState(false);
  useEffect(()=>{
    const request=new AbortController();
    getPurchasedLicenseDisplay(orderId,listingId,request.signal).then(value=>{if(!request.signal.aborted){setDisplay(value);setMissing(value===null);}})
      .catch(()=>{if(!request.signal.aborted)setError(true);});
    return ()=>request.abort();
  },[orderId,listingId]);
  const sink=useRef(onTechnicalDetails);
  useEffect(()=>{sink.current=onTechnicalDetails;});
  const snapshotHash=display?.original_snapshot_hash;
  useEffect(()=>{
    sink.current?.(snapshotHash?[{label:'Listing snapshot at purchase SHA-256',value:snapshotHash}]:[]);
    return ()=>sink.current?.([]);
  },[snapshotHash]);
  if(error)return <p role="status">We could not load your purchased licence summary just now. Open the original licence record on this order for your terms.</p>;
  if(missing)return null;
  if(!display)return <p role="status">Loading purchased licence evidence…</p>;
  const original=display.original_license;
  const originalLabel=typeof original==='string'?original:original&&typeof original==='object'&&'code' in original&&'version' in original
    ? `${String(original.code)} ${String(original.version)}`:'No original licence label retained';
  return <section aria-label="Purchased licence display" className="space-y-3 rounded-lg border border-gray-200 p-6">
    <h2 className="font-semibold">Purchased licence and original evidence</h2>
    {display.instrument_display ? <><p>{display.instrument_display.license_label??`${display.instrument_display.license_code} ${display.instrument_display.license_version}`}</p><p>{display.instrument_display.notice}</p></>:<p>No purchased instrument display is available.</p>}
    <p>Original accepted snapshot licence: {originalLabel}</p>
    <p className="text-sm text-gray-700">{ORIGINAL_SNAPSHOT_KEPT}</p>
    {!onTechnicalDetails&&<TechnicalDetails items={[{label:'Listing snapshot at purchase SHA-256',value:display.original_snapshot_hash}]}/>}
    {!omitOriginalEvidence&&display.license_record_url&&<Link href={`/dashboard/orders/${encodeURIComponent(orderId)}/license-record`} className="text-indigo-700 underline">Original licence record</Link>}
    {display.retained_presentation&&<><p>{display.retained_presentation.notice}</p>{!omitOriginalEvidence&&display.retained_presentation.presentation.rendered_html!==null&&<ApprovedListingPreview title="Original seller evidence for purchased version" html={display.retained_presentation.presentation.rendered_html}/>}</>}
    {!omitOriginalEvidence&&!display.retained_presentation&&<p>Original seller presentation is {display.retained_presentation_status??'not retained'}.</p>}
    <Link href={`/listings/${encodeURIComponent(listingId)}`} prefetch={false} className="block text-indigo-700 underline">Current public display (may differ from this purchase)</Link>
  </section>;
}
