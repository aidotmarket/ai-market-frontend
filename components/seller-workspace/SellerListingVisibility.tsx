'use client';
import {useEffect,useRef,useState} from 'react';
import axios from 'axios';
import {publicListingFloorEnabled,publicListingPriceCopy,publicPriceRefusal} from '@/lib/public-listing-price';
import {useAllAILocale} from '@/components/allai/AllAIContext';
import {setPublicationVisibility,type PublicationReceipt} from '@/api/sellerListingPublication';
import SellerListingPriceSupport from './SellerListingPriceSupport';
export default function SellerListingVisibility({publication,active,onChange}:{publication:PublicationReceipt;active:boolean;onChange:(value:PublicationReceipt)=>void}) {
  const priceCopy=publicListingPriceCopy[useAllAILocale()];
  const [busy,setBusy]=useState(false);const [error,setError]=useState<{message:string;priceRefusal?:boolean}|null>(null);const [stale,setStale]=useState(false);
  const action=useRef<AbortController|null>(null);
  const identity=useRef<{id:string;status:string;listed:boolean}|null>(null);
  useEffect(()=>()=>action.current?.abort(),[]);
  useEffect(()=>{setStale(false);setError(null);identity.current=null;},[publication]);
  useEffect(()=>{if (!active) {action.current?.abort();action.current=null;setBusy(false);}},[active]);
  const listed=publication.status==='published' && publication.is_listed;
  async function change() {
    if (!active || action.current || stale) return;
    const request=new AbortController();action.current=request;
    identity.current ??={id:crypto.randomUUID(),status:publication.status,listed:!listed};
    setBusy(true);setError(null);
    try {
      const result=await setPublicationVisibility(publication,identity.current.listed,identity.current.id,request.signal);
      if (!request.signal.aborted) {identity.current=null;onChange(result);}
    } catch (failure) {
      if (request.signal.aborted) return;
      const priceRefusal = !listed ? publicPriceRefusal(failure,priceCopy,'readOnly') : undefined;
      if (priceRefusal) setError({message:priceRefusal,priceRefusal:true});
      else if (axios.isAxiosError(failure) && failure.response?.status===409) {
        setStale(true);setError({message:'This listing changed or cannot resume. Refresh your listings and check its storage connection.'});
      } else setError({message:'The change could not be confirmed. Retry this same change or refresh your listings.'});
    } finally {if (action.current===request) {action.current=null;if (!request.signal.aborted) setBusy(false);}}
  }
  if (!['published','unlisted'].includes(publication.status)) return null;
  return <div className="mt-4 space-y-2">
    <button type="button" onClick={change} disabled={!active || busy || stale} className="rounded-lg border border-indigo-300 px-3 py-2 text-sm font-medium text-indigo-800 disabled:opacity-50">{busy?'Saving…':listed?'Pause new sales':'Resume sales'}</button>
    <p className="text-xs leading-5 text-gray-500">Stop new sales. Page stays viewable by link. Existing buyers keep their purchased access.</p>
    {!listed && publicListingFloorEnabled() && <p className="text-xs leading-5 text-gray-500">{priceCopy.workspaceResume}</p>}
    {error && <p role="alert" className="text-sm text-red-800">{error.message}{error.priceRefusal && <SellerListingPriceSupport/>}</p>}
  </div>;
}
