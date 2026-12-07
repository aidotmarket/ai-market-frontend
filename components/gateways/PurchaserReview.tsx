'use client';

import {useEffect,useRef,useState} from 'react';
import ReactMarkdown from 'react-markdown';
import Link from 'next/link';
import {useOptionalSellerListingDraft} from '@/components/seller-workspace/SellerListingDraftStore';
import {useAuthStore} from '@/store/auth';
import {sessionLifecycle} from '@/api/connector-seller-settings';
import {authorityAvailable,getAuthorityCapabilities,readAuthorityReview,confirmAuthorityReview,type AuthorityReview} from '@/api/sellerWorkspace';
import {ESTATE_PRESENTATION,isEstateCapability} from '@/api/listingAuthority';
import {readListingDraft, type SavedListingDraft} from '@/api/sellerListingDraft';
import type {EstateReconfirmationReceipt} from '@/api/sellerWorkspace';
import EstateAuthorityReview, {EstateMandateReview, EstatePrivateNames, EstateEditLink, EstateTermsEditor} from '@/components/seller-workspace/EstateAuthorityReview';
import {EstateSellerApproval} from '@/components/seller-workspace/SellerApproval';
import {VECTOR_ATTESTATION,authorityCode,authorityMessage,estateIdentityIssue,estateMessage,forgetEstateSampleLocator,identityMatches,type EstateSampleLocator} from '@/lib/vectoraizHandoff';

/** Owner-only review. Nothing from this component is passed to company approval. */
const publicLabels:Record<string,string>={title:'Title',description:'Description',category:'Category',tags:'Tags',price:'Price (USD)',license:'Licence',buyer_approval_required:'Buyer approval required',seller_attestation:'Seller attestation',object_count:'Files',file_size_bytes:'Download size (bytes)',formats_available:'Formats'};
const publicValue=(value:unknown):string=>typeof value==='boolean'?(value?'Yes':'No'):Array.isArray(value)?value.map(publicValue).join(', '):value===null?'Unknown':typeof value==='object'?JSON.stringify(value):String(value);
export default function PurchaserReview({versionId, identityTerms = [], draft, listingId, onEstate, onReconfirmed, sample}: {
  versionId?: string | null;
  identityTerms?: string[];
  draft?: SavedListingDraft | null;
  listingId?: string | null;
  onEstate?: (value: boolean) => void;
  sample?: EstateSampleLocator | null;
  onReconfirmed?: (receipt: EstateReconfirmationReceipt) => void;
}) {
  const store=useOptionalSellerListingDraft();
  const [superseded,setSuperseded]=useState(false);
  const account=useAuthStore(state=>state.user?.id);
  const [reviewOwner,setReviewOwner]=useState<string|undefined>(undefined);
  const [review,setReview]=useState<AuthorityReview|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [enabled,setEnabled]=useState(false);
  const [estateEnabled,setEstateEnabled]=useState(false);
  const [knownEstate,setKnownEstate]=useState(false);
  const [editedDraft,setEditedDraft]=useState<SavedListingDraft|null>(null);
  const [successor,setSuccessor]=useState<{account:string|undefined; entry:string|null|undefined; receipt:EstateReconfirmationReceipt}|null>(null);
  const isEstate = review?.public_review?.presentation_version === ESTATE_PRESENTATION || !!review?.published?.estate;
  const successorReceipt = successor?.account === account && successor?.entry === versionId ? successor?.receipt : undefined;
  const locator = successorReceipt?.authority_version_id ?? versionId;
  const [native,setNative]=useState(false),[purchaser,setPurchaser]=useState(false);
  const [terms,setTerms]=useState(identityTerms.join('\n'));
  const [warningsAccepted,setWarningsAccepted]=useState(false);
  const pending=useRef<{binding:string;kind:string;key:string}|null>(null);
  const generation=useRef(0);
  const binding=review?.binding_hash;
  useEffect(()=>{setNative(false);setPurchaser(false);setWarningsAccepted(false);},[binding,terms]);
  useEffect(()=>{
    const run=++generation.current;const same=sessionLifecycle();
    setReview(null);setSuperseded(false);setError(null);setEnabled(false);setEstateEnabled(false);setKnownEstate(false);setEditedDraft(null);setBusy(false);setReviewOwner(account);setTerms(identityTerms.join('\n'));pending.current=null;
    if(!locator)return;
    void (async()=>{try{
      const caps=await getAuthorityCapabilities();if(run!==generation.current||!same()||!authorityAvailable(caps))return;
      setEnabled(true);
      setEstateEnabled(isEstateCapability(caps));
      const value=await readAuthorityReview(locator);
      if(run===generation.current&&same()){
        acceptReview(value);
        if (successorReceipt) {
          const saved = await readListingDraft();
          if (run===generation.current && same() && saved?.draft_id === successorReceipt.draft_id) setEditedDraft(saved);
        }
      }
    }catch(cause){if(run===generation.current&&same())void refusal(cause);}})();
    return()=>{++generation.current;};
    // Terms are deliberately local; a caller's array identity is not a new review.
  },[locator,account]);
  function acceptReview(value: AuthorityReview) {
    setReview(value);
    const estate = value.public_review?.presentation_version === ESTATE_PRESENTATION || !!value.published?.estate;
    if (estate) setKnownEstate(true);
    onEstate?.(estate);
  }
  async function refusal(cause:unknown){
    setReview(null);setError((isEstate || knownEstate) ? estateMessage(cause) : authorityMessage(cause));
    if(authorityCode(cause)==='DRAFT_SUPERSEDED'){
      setSuperseded(true);pending.current=null;
      // Adopt the current pointer, never retry confirmation against the replaced draft.
      try{if(store)await store.reload();}catch{/* The Workspace link also offers load retry. */}
    }
  }
  async function refresh(){
    if(!locator)return;const run=++generation.current,same=sessionLifecycle();
    setBusy(true);setReview(null);setError(null);
    try{const value=await readAuthorityReview(locator);if(run===generation.current&&same())acceptReview(value);}
    catch(cause){if(run===generation.current&&same())await refusal(cause);}
    finally{if(run===generation.current&&same())setBusy(false);}
  }
  async function confirm(kind:'native'|'purchaser'){
    if(!review)return;const current=review,run=generation.current,same=sessionLifecycle();
    setBusy(true);setError(null);
    if(!pending.current||pending.current.binding!==current.binding_hash||pending.current.kind!==kind)
      pending.current={binding:current.binding_hash,kind,key:crypto.randomUUID()};
    try{
      await confirmAuthorityReview(current,kind,pending.current.key);
      if(run!==generation.current||!same())return;
      pending.current=null;
      // Backend derives confirmation validity from pack/source and metadata
      // independently. Never carry ticks across a refreshed binding locally.
      const next=await readAuthorityReview(current.authority_version_id);
      if(run===generation.current&&same()){acceptReview(next);setNative(false);setPurchaser(false);}
    }catch(cause){
      if(run===generation.current&&same()){setReview(null);setNative(false);setPurchaser(false);setWarningsAccepted(false);await refusal(cause);}
    }finally{if(run===generation.current&&same())setBusy(false);}
  }
  if(!enabled||reviewOwner!==account)return null;
  const localTerms=terms.split(/\n/).map(t=>t.trim()).filter(Boolean);
  const view=review?.purchaser_view;
  if (isEstate && !estateEnabled) return null;
  if (review?.published) return review.published.estate && estateEnabled ?
    <EstateMandateReview key={review.authority_version_id} review={review} onReconfirmed={receipt => {
      if (listingId && receipt.listing_id !== listingId) return;
      setSuccessor({account,entry:versionId,receipt});
      setTerms('');
      onReconfirmed?.(receipt);
      if (store) void store.reload().catch(() => undefined);
    }} /> : null;
  const estateDraft = editedDraft ?? draft;
  const privacyIssue = isEstate && view ? estateIdentityIssue(localTerms, view.door_host, view.files.map(file => file.delivery_name)) : null;
  if (isEstate && review?.public_review) {
    const fields = review.seller_review?.public_preview?.public_fields ?? review.public_review.public_fields;
    const needsNative = !review.native_confirmed;
    const needsPurchaser = !!view && !review.purchaser_confirmed;
    return <section aria-label="Estate listing review" className="space-y-3 rounded border bg-white p-4">
      <h2 className="text-lg font-semibold">Review your estate listing</h2>
      {typeof fields.title === 'string' && <h3 className="font-semibold">{fields.title}</h3>}
      {typeof fields.description === 'string' && <ReactMarkdown disallowedElements={['img']}>{fields.description}</ReactMarkdown>}
      <dl>
        {(typeof fields.price === 'string' || typeof fields.price === 'number') && <div><dt>Price (USD)</dt><dd>{fields.price || 'Set a price in Edit listing terms.'}</dd></div>}
        {typeof fields.category === 'string' && <div><dt>Category</dt><dd>{fields.category}</dd></div>}
        {typeof fields.license === 'string' && fields.license && <div><dt>Licence</dt><dd>{fields.license}</dd></div>}
        {fields.buyer_approval_required === true && <div><dt>Purchase requests</dt><dd>You review requests before buyers can purchase.</dd></div>}
      </dl>
      <EstateAuthorityReview fields={fields} />
      {view && <div className="space-y-2">
        <h3 className="font-semibold">Names your buyer will see</h3>
        <p>Gateway address {view.door_host ?? 'could not be verified'}</p>
        <ul>{view.files.map(file => <li key={file.file_id}>{file.delivery_name} · {file.size_bytes} bytes</li>)}</ul>
        <EstatePrivateNames value={terms} disabled={busy} onChange={setTerms}/>
        {privacyIssue && <p role="status">{privacyIssue}</p>}
      </div>}
      {error && <p role="alert">{error}</p>}
      {needsNative ? <>
        <label className="block"><input type="checkbox" checked={native} onChange={e => setNative(e.target.checked)}/> I reviewed this exact pack in vectorAIz.</label>
        <button type="button" className="rounded border px-3 py-2" disabled={busy || !native || !!privacyIssue}
          onClick={() => void confirm('native')}>Confirm pack review</button>
      </> : needsPurchaser ? <>
        <label className="block"><input type="checkbox" checked={purchaser} onChange={e => setPurchaser(e.target.checked)}/> I reviewed the names my buyer will see.</label>
        <button type="button" className="rounded border px-3 py-2" disabled={busy || !purchaser || !!privacyIssue}
          onClick={() => void confirm('purchaser')}>Confirm buyer names</button>
      </> : !privacyIssue && <>
        {estateDraft && <EstateTermsEditor key={estateDraft.draft_id} draft={estateDraft} onSaved={value => {
          setEditedDraft(value);
          if (store) void store.reload().catch(() => undefined);
          void refresh();
        }}/>}
        {review.seller_review?.blocked === 'AUTHORITY_SAMPLE_MISMATCH' && sample ? <EstateAuthorityReview sample={sample.commitment}
          importId={sample.importId} onVerified={() => {forgetEstateSampleLocator();void refresh();}}/> :
          review.seller_review?.blocked && <p role="status">{review.seller_review.blocked === 'AUTHORITY_SAMPLE_MISMATCH'
            ? 'The reviewed sample still needs to be uploaded. Open the listing link again in vectorAIz to choose it.'
            : estateMessage(new Error(review.seller_review.blocked))}</p>}
        {review.seller_review?.blocked === 'AUTHORITY_REVIEW_REQUIRED' && <EstateEditLink />}
        {estateDraft && <EstateSellerApproval key={JSON.stringify([review.binding_hash, review.seller_review?.authority_binding_hash,
          review.seller_review?.frozen_confirmation?.authority_version_id])} review={review} draft={estateDraft}
          listingId={successorReceipt?.listing_id ?? listingId ?? estateDraft.listing_id} onRefresh={() => void refresh()}/>}
      </>}
      <button type="button" disabled={busy} onClick={() => void refresh()} className="underline">Refresh review</button>
    </section>;
  }
  if (knownEstate) return estateEnabled ? <section aria-label="Estate listing review" className="space-y-3">
    {error && <p role="alert">{error}</p>}
    <button type="button" disabled={busy} onClick={() => void refresh()} className="underline">{error ? 'Try again' : 'Refresh review'}</button>
  </section> : null;
  const publicStrings=Object.values(review?.public_review?.public_fields??{}).filter((v):v is string=>typeof v==='string');
  const blocked=identityMatches(localTerms,[...publicStrings,...(view?[view.door_host??'',...view.files.map(f=>f.delivery_name)]:[])]);
  const warnings=view?.files.flatMap(f=>f.columns.map(c=>c.name)).filter((name):name is string=>typeof name==='string').filter(name=>identityMatches(localTerms,[name]).length||/confidential|client|project/i.test(name))??[];
  return <section aria-label="vectorAIz review" className="space-y-3 rounded border bg-white p-4">
    <h2 className="text-lg font-semibold">Review your vectorAIz listing</h2>
    <p>{VECTOR_ATTESTATION}</p>
    {error&&<p role="alert">{error}</p>}
    {superseded&&<Link href="/dashboard/seller-workspace" className="underline">Open current draft</Link>}
    <button type="button" disabled={busy||superseded} onClick={()=>void refresh()} className="rounded border px-3 py-2">Refresh review</button>
    {review?.public_review&&<>
      <h3 className="font-semibold">What everyone can see</h3>
      <dl>{Object.entries(review.public_review.public_fields).map(([key,value])=><div key={key}><dt>{publicLabels[key]??key.replaceAll('_',' ')}</dt><dd className="whitespace-pre-wrap break-words">{publicValue(value)}</dd></div>)}</dl>
      <label className="block">Names to keep private (one per line)
        <textarea value={terms} maxLength={16384} onChange={e=>setTerms(e.target.value)} className="block w-full rounded border"/>
      </label>
      <p>These names stay in this browser. Review content as well: vectors do not make it anonymous.</p>
      {blocked.length>0&&<p role="alert">A private name appears in public text, a delivery name or the gateway address: {blocked.join(', ')}. Change it before confirming.</p>}
      {!review.native_confirmed?<><label className="block"><input type="checkbox" checked={native} onChange={e=>setNative(e.target.checked)}/> I reviewed this exact pack in vectorAIz.</label>
      <button type="button" disabled={busy||!native||blocked.length>0} onClick={()=>void confirm('native')} className="rounded border px-3 py-2">Confirm pack review</button></>:<p>Pack review confirmed.</p>}
      {view&&<>
        <h3 className="font-semibold">Names your buyer will see</h3>
        <p>Private to you. These names are excluded from company approval.</p>
        <p>Gateway address: {view.door_host??'Unknown'}</p>
        {view.files.map(file=><article key={file.file_id} className="rounded border p-3">
          <h4>{file.delivery_name}</h4><p>{file.size_bytes} bytes</p>
          {file.columns.length?<ul>{file.columns.map((column,index)=><li key={index}>{column.name} — {column.type??'Unknown type'}</li>)}</ul>:<p>No columns.</p>}
        </article>)}
        {warnings.length>0&&<label className="block"><input type="checkbox" checked={warningsAccepted} onChange={e=>setWarningsAccepted(e.target.checked)}/> I reviewed these potentially private column names and choose to include them: {warnings.join(', ')}.</label>}
        {review.purchaser_confirmed?<p>Buyer names confirmed.</p>:<><label className="block"><input type="checkbox" checked={purchaser} onChange={e=>setPurchaser(e.target.checked)}/> I reviewed the names my buyer will see.</label>
        <button type="button" disabled={busy||!review.native_confirmed||!purchaser||blocked.length>0||warnings.length>0&&!warningsAccepted} onClick={()=>void confirm('purchaser')} className="rounded border px-3 py-2">Confirm buyer names</button></>}
      </>}
    </>}
  </section>;
}
