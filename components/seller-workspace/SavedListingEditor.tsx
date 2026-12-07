'use client';

import {useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {saveEstateTerms, type ListingDraftContent, type SavedListingDraft} from '@/api/sellerListingDraft';
import {getSellerWorkspaceCapabilities} from '@/api/sellerWorkspace';
import {readSellerCategories, type SellerCategory} from '@/api/sellerListingSource';
import {sessionLifecycle} from '@/api/connector-seller-settings';
import {getSellerLegalIdentity, type SellerLegalIdentity} from '@/api/sellerLegalIdentity';
import {createStandardSelection, COVENANT_CONFIRMATION, isSignableLicenseSelection, licenseDocumentPath} from '@/api/listingLicenses';
import {EstateEditLink} from './EstateAuthorityReview';
import {authorityCode, estateMessage} from '@/lib/vectoraizHandoff';
import {DRAFT_SUPERSEDED_MESSAGE} from '@/lib/listing-action-error';
import SellerListingEditor, { type ListingAssistant } from '@/components/seller-workspace/SellerListingEditor';
import {useSellerListingDraft} from './SellerListingDraftStore';
import {useListingFlow} from './GuidedListingFlow';
import {listingPolishEnabled} from '@/api/listingPolish';
import {listingPolish as copy} from '@/lib/i18n/listing-polish';
import {usePendingPolishAccept} from './pendingPolishAccept';

export default function SavedListingEditor({ active, assistant }: { active: boolean; assistant?: ListingAssistant }) {
  const [replacementNotice,setReplacementNotice]=useState(false);
  const {draft,loaded,error,retry,requestLoad,saveListingFields,reload}=useSellerListingDraft();
  const flow = useListingFlow();
  const localLock = useRef(false);
  const lock = flow?.polishLock ?? localLock;
  const enabled = listingPolishEnabled();
  const pending = usePendingPolishAccept(enabled);
  const publicationReview = enabled ? flow?.polishPublication : null;
  const publication = publicationReview?.item;
  const publicationDraft = publicationReview?.successorId && draft?.draft_id === publicationReview.successorId
    ? draft : null;
  const descriptionOnly = enabled && !!(publicationDraft || draft?.base_listing_version_id);
  const editorIdentity=useRef({draftId:draft?.draft_id,generation:0});
  // Assigning the first ID keeps in-flight edits; replacing an existing draft starts a fresh editor.
  if(!lock.current&&!pending&&editorIdentity.current.draftId&&draft?.draft_id&&editorIdentity.current.draftId!==draft.draft_id)editorIdentity.current.generation+=1;
  editorIdentity.current.draftId=draft?.draft_id;
  useEffect(()=>{if(active)requestLoad();},[active,requestLoad]);
  if (!loaded && !lock.current && !pending && !publication) return <div className="rounded-xl border border-gray-200 bg-white p-6">
    {error ? <><p role="alert">Your saved draft could not be loaded. Try again before editing.</p><button type="button" className="mt-3 text-indigo-700 underline" onClick={retry}>Try loading draft again</button></> : <p role="status">Loading your saved draft…</p>}
  </div>;
  async function save(fields: ListingDraftContent, baseline?: number) {
    try{const version=await saveListingFields(fields,baseline,descriptionOnly);setReplacementNotice(false);return version;}
    catch(failure){if(authorityCode(failure)==='DRAFT_SUPERSEDED')setReplacementNotice(true);throw failure;}
  }
  const sharedPolish = { reload, lock, sharedBusy: flow?.polishBusy, onBusy: flow?.setPolishBusy };
  const draftEditor = <SellerListingEditor key={editorIdentity.current.generation} active={active && !publication}
    assistant={assistant} initialContent={draft?.content} savedVersion={draft?.version??0}
    descriptionOnly={descriptionOnly}
    listingPolish={enabled ? { ...sharedPolish, draft } : undefined} reportListingDirty={!publicationReview?.successorId} onSave={save} />;
  return <>{replacementNotice&&<p role="alert">{DRAFT_SUPERSEDED_MESSAGE}</p>}
    {enabled ? <div hidden={!!publication} inert={!!publication}>{draftEditor}</div> : draftEditor}
    {publication && <>
      <button type="button" disabled={flow?.polishBusy} className="text-sm text-indigo-700 underline"
        onClick={flow?.closePublicationPolish}>{copy.returnToDraft}</button>
      <SellerListingEditor key={publication.listing_version_id} active={active} assistant={assistant}
        initialContent={publicationDraft?.content} savedVersion={publicationDraft?.version??0} reportListingDirty={!!publicationReview?.successorId}
        listingPolish={{ ...sharedPolish, draft: publicationDraft, onPublishedDraft: flow?.setPolishSuccessor,
          publishedTitle: publication.title, published: {
            listing_id: publication.listing_id, expected_base_version_id: publication.listing_version_id,
          } }} onSave={save} />
    </>}
  </>;
}

export function EstateTermsEditor({draft, onSaved}: {draft: SavedListingDraft; onSaved: (draft: SavedListingDraft) => void}) {
  const [price, setPrice] = useState(draft.content.price);
  const [category, setCategory] = useState(draft.content.category);
  const [buyerApproval, setBuyerApproval] = useState(draft.content.buyer_approval_required === true);
  const [categories, setCategories] = useState<SellerCategory[] | null>(null);
  const [licenses, setLicenses] = useState<boolean | null>(null);
  const [identity, setIdentity] = useState<SellerLegalIdentity | null>(null);
  const [selection, setSelection] = useState(draft.content.license_selection ?? createStandardSelection(false));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const request = useRef<{key: string; fingerprint: string} | null>(null);
  const action = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const same = sessionLifecycle();
    void Promise.all([readSellerCategories(controller.signal), getSellerWorkspaceCapabilities()]).then(async ([list, capabilities]) => {
      if (!same() || controller.signal.aborted) return;
      setCategories(list);
      setLicenses(capabilities.listing_licenses === true);
      if (capabilities.listing_licenses === true) {
        const value = await getSellerLegalIdentity();
        if (same() && !controller.signal.aborted) setIdentity(value);
      }
    }).catch(() => {if (same() && !controller.signal.aborted) setError('We could not load your listing choices. Try again.');});
    return () => {controller.abort();action.current?.abort();};
  }, [retry]);
  const licenseReady = licenses === false || licenses === true && identity?.status === 'known' && selection.kind === 'standard' && isSignableLicenseSelection(selection);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (action.current || !licenseReady || !categories?.some(item => item.slug === category)) return;
    const controller = new AbortController();
    const same = sessionLifecycle();
    action.current = controller;
    setBusy(true);
    setError('');
    const content = {price, category, buyer_approval_required: buyerApproval,
      ...(identity?.status === 'known' && licenses === true ? {license_selection: {...selection, identity_version: identity.version}} : {})};
    const fingerprint = JSON.stringify([draft.draft_id, draft.version, content]);
    if (request.current?.fingerprint !== fingerprint) request.current = {key: crypto.randomUUID(), fingerprint};
    try {
      const updated = await saveEstateTerms(draft, content, request.current.key, controller.signal);
      if (same() && !controller.signal.aborted) onSaved(updated);
    } catch (failure) {
      if (same() && !controller.signal.aborted) setError(estateMessage(failure));
    } finally {
      if (action.current === controller) action.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <details>
    <summary className="cursor-pointer">Edit listing terms</summary>
    <EstateEditLink />
    <form className="space-y-3" onSubmit={save}>
      <fieldset disabled={busy || categories === null || licenses === null} className="space-y-3">
        <label className="block">Price (USD) <input className="rounded border" type="number" step="0.01" min="0" max="999999.99" required value={price} onChange={event => setPrice(event.target.value)} /></label>
        <label className="block">Category <select className="rounded border" required value={category} onChange={event => setCategory(event.target.value)}>
          {(categories ?? []).map(item => <option key={item.slug} value={item.slug}>{item.name}</option>)}
        </select></label>
        <label className="block"><input type="checkbox" checked={buyerApproval} onChange={event => setBuyerApproval(event.target.checked)}/> Review requests from buyers before they can purchase</label>
        {licenses && <>
          <p>Standard Data Licence</p>
          <label className="block"><input type="checkbox" checked={selection.ai_training} onChange={event => setSelection({
            ...createStandardSelection(event.target.checked), seller_acceptance: {...selection.seller_acceptance, authority_confirmed: false},
          })}/> Allow AI training</label>
          <p><Link className="underline" href={licenseDocumentPath('standard', selection.ai_training)} target="_blank">Read the licence</Link>{' · '}
            <Link className="underline" href={licenseDocumentPath('covenant')} target="_blank">Read the listing covenant</Link></p>
          {identity?.status === 'known' ? <p>Seller {identity.legal_name} · {identity.jurisdiction}</p> :
            <p>Confirm your legal name and country before saving the licence. <Link className="underline" href="/dashboard/seller-workspace?view=license">Open licence setup</Link></p>}
          <label className="block">Signer name <input className="rounded border" maxLength={255} value={selection.seller_acceptance.signer_name}
            onChange={event => setSelection({...selection, seller_acceptance: {...selection.seller_acceptance, signer_name: event.target.value, authority_confirmed: false}})} /></label>
          <label className="block">Signer title <input className="rounded border" maxLength={255} value={selection.seller_acceptance.signer_title}
            onChange={event => setSelection({...selection, seller_acceptance: {...selection.seller_acceptance, signer_title: event.target.value, authority_confirmed: false}})} /></label>
          <label className="block"><input type="checkbox" checked={selection.seller_acceptance.authority_confirmed}
            onChange={event => setSelection({...selection, seller_acceptance: {...selection.seller_acceptance, authority_confirmed: event.target.checked}})} /> {COVENANT_CONFIRMATION}</label>
        </>}
        <button type="submit" className="rounded bg-indigo-700 px-3 py-2 text-white disabled:opacity-50" disabled={!licenseReady}>Save listing terms</button>
      </fieldset>
      {error && <p role="alert">{error} <button type="button" className="underline" onClick={() => {setError('');setRetry(value => value + 1);}}>Reload choices</button></p>}
    </form>
  </details>;
}
