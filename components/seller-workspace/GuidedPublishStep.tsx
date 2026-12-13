'use client';
import {useListingFlow} from './GuidedListingFlow';
import SellerPublication from './SellerPublication';
export default function GuidedPublishStep({active, showSample}:{active:boolean;showSample:boolean}){
  const flow=useListingFlow();
  const approval=flow?.steps[4].state==='done'?flow.review?.approval:null;
  return approval?<SellerPublication approval={approval} firstPublicationPrice={flow?.review?.fields?.price} active={active} rendered showSample={showSample}/>:<p role="status" className="rounded-xl border bg-white p-5">{flow?.steps.find(s=>s.next)?.reason??'Approve your current saved review before publishing.'}</p>;
}
