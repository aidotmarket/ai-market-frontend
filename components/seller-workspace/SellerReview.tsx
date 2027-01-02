'use client';
import {editionCopy} from '@/lib/i18n/workspace-editions';
import {DescribeListingAction} from './GuidedListingFlow';
import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import ReactMarkdown from 'react-markdown';
import {useListingFlow,StepNext} from './GuidedListingFlow';
import {belowPublicListingFloor,publicListingPriceCopy,publicPriceRefusal} from '@/lib/public-listing-price';
import {reviewRefusal} from './listingSteps';
import { listingLanguageCopy, listingLanguageNames, parseListingLanguage } from '@/lib/i18n/listing-language';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import SellerProvenance from '@/components/seller/provenance/SellerProvenance';
import ApprovedListingPreview from '@/components/ApprovedListingPreview';
import SellerApproval from './SellerApproval';
import { listingReviewErrorReason, readListingReview, readReviewSourcePage, type ListingReview, type ReviewSourcePage, type SampleAmendmentReview } from '@/api/sellerListingReview';
import type {SellerWorkspaceConnection} from '@/api/sellerWorkspace';
import type {SourceRead} from "@/api/sellerListingSource";
import type {PublicationReceipt} from "@/api/sellerListingPublication";
import {formatBytes} from "@/lib/formatBytes";
import {useSellerListingDraftStatus} from './SellerListingDraftStore';
import {aiUseModeDisplaySummary,hasEvaluationOnlySelection} from '@/api/listingLicenses';
import {EVALUATION_ONLY_SELLER_SUMMARY} from '@/lib/evaluationOnlyLicenceCopy';
import {CUSTOM_NOTICE,STANDARD_SELLER_SUMMARY} from './SellerLicenseSelection';

export default function SellerReview({active, enabled, showSample}: {active: boolean; enabled: boolean; showSample?: boolean}) {
  const flow=useListingFlow();
  const locale=useAllAILocale();
  const priceCopy=publicListingPriceCopy[locale];
  const draftStatus=useSellerListingDraftStatus();
  const [localReview, setReview] = useState<ListingReview | null>(null);
  const [localError, setError] = useState<string | null>(null);
  const [localLoading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const [filesReady, setFilesReady] = useState(true);
  const [loadedRender, setLoadedRender] = useState<string | null>(null);
  const review=flow?flow.review:localReview;
  const error=flow?null:localError;
  const loading=flow?flow.reviewLoading:localLoading;
  const descriptionBlocked=!!flow&&flow.steps.slice(0,4).some(s=>s.state!=='done'&&s.state!=='skipped');
  const selectionBlocked=(draftStatus.selectionSavePending||draftStatus.selectionSaveFailed);
  useEffect(() => {
    if (flow || !active || !enabled) return;
    if(selectionBlocked){setReview(null);setLoading(false);return;}
    const request = new AbortController();
    setLoading(true); setError(null); setReview(null); setLoadedRender(null); setFilesReady(true);
    const loadingReview = readListingReview(request.signal,draftStatus.draft_id);
    loadingReview.then(result => { if (!request.signal.aborted) setReview(result); }).catch(error => {
      if (request.signal.aborted) return;
      const detail=axios.isAxiosError(error)?error.response?.data?.detail:undefined;
      const code=typeof detail==='string'?detail:detail?.code;
      setError(publicPriceRefusal(error,priceCopy) ?? (['source_required','draft_required','source_connection_changed','listing_language_conflicts_with_unchanged_copy','sample_set_unchanged','sample_consent_changed'].includes(code)?listingReviewErrorReason(error):"We couldn't load your saved review. Try again."));
    }).finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [active, enabled, retry,selectionBlocked,draftStatus.draft_id,priceCopy]);
  if (!enabled) return <p className="rounded-xl border border-gray-200 bg-white p-6 text-sm text-gray-600">Saved reviews are not enabled here yet. Open Describe and price to keep preparing your listing with allAI. <DescribeListingAction/></p>;
  return <section aria-label="Review saved listing" className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-semibold text-gray-900">Review your saved listing</h2><p className="mt-2 text-sm text-gray-600">This review uses your saved file choices and listing edits. Publication status appears below your approved review.</p></div><button type="button" disabled={!active||loading||selectionBlocked} onClick={() => flow?flow.refreshReview():setRetry(value => value + 1)} className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm disabled:opacity-50">Refresh saved review</button></div>
    {descriptionBlocked&&!flow?.reviewError&&<p role="status" className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">{flow?.steps.find(s=>s.next)?.reason}</p>}
    {selectionBlocked&&<p role="alert" className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">{draftStatus.selectionSavePending?'Review is disabled while your file choice is being saved.':'Review is disabled because your last file choice was not saved. Retry that choice before reviewing.'}</p>}
    {loading && <p role="status" className="text-sm text-gray-600">Loading your saved listing and file selection…</p>}
    {flow?.polishNotice && <p role="status" className="text-sm text-green-900">{flow.polishNotice}</p>}
    {error && <p role="alert" className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">{error}</p>}
    {review && (flow || !review.approval) && !review.base_listing_version_id && !review.approval?.base_listing_version_id && !review.sample_amendment &&
      !flow?.publication?.publication && belowPublicListingFloor(review.fields?.price ?? '') &&
      <p role="status" className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">{priceCopy.publish} <DescribeListingAction/></p>}
    {review && <><ReviewFields review={review}/>{review.source_page && <ReviewFiles key={`files:${review.review_hash}`} review={review} active={active} onReady={setFilesReady} />}{review.sample_decision==='member_files'&&<SampleReview review={review}/>}<section aria-label="Saved listing preview" className="space-y-4 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 sm:p-6"><p className="text-sm text-gray-600">This review uses your saved listing fields. Your brief, conversation and unaccepted suggestions are private.</p><ApprovedListingPreview key={review.render_hash} onLoad={() => setLoadedRender(review.render_hash)} title="Saved original seller review" html={review.rendered_html} /></section>{review.missing_fields.length > 0 && <p role="status" className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">{reviewRefusal(review,locale)}</p>}<p className="text-sm text-gray-600">Approval keeps a fixed record of this original review. The current public display is separate and may carry a platform licence correction.</p>{review.approval_available && review.missing_fields.length === 0 && <SellerApproval key={`approval:${review.review_hash}`} review={review} showSample={showSample} active={active} rendered={filesReady && loadedRender === review.render_hash} disabled={flow?.editionLocked||descriptionBlocked||selectionBlocked||(draftStatus.available&&JSON.stringify(review.sample_object_indices??[])!==JSON.stringify(draftStatus.sampleIndices))} />}</>}
    {flow && draftStatus.draft_id && <SellerProvenance active={active} listingTitle={review?.fields?.title} legalCountry={flow.legalCountry} onDirty={flow.setProvenanceDirty}
      target={{ kind: 'workspace_draft', draft_id: draftStatus.draft_id }} />}
    {flow?.publication?.publication && <a className="block text-sm text-indigo-700 underline" href={`/listings/${encodeURIComponent(flow.publication.publication.slug)}`}>View separately attributed current public display</a>}
    <StepNext from="review" />
  </section>;
}

// Parse HTML in an inert document, then unwrap Markdown into text only.
function PlainDescription({description}:{description:string}) {
  const [text,setText]=useState('');
  useEffect(()=>{
    const document=new DOMParser().parseFromString(description,'text/html');
    document.querySelectorAll('script,style,template').forEach(node=>node.remove());
    document.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,br').forEach(node=>node.append('\n'));
    setText(document.body.textContent??'');
  },[description]);
  return <div className="whitespace-pre-wrap break-words text-sm text-gray-700"><ReactMarkdown allowedElements={[]} unwrapDisallowed>{text}</ReactMarkdown></div>;
}

function ReviewFields({review}:{review:ListingReview}) {
  const fields=review.fields;
  const language = parseListingLanguage(fields?.listing_language);
  const locale = useAllAILocale();
  const copy = editionCopy(locale);
  const languageLabel = listingLanguageCopy[locale].label;
  const price=fields?.price && /^\d+(\.\d{1,2})?$/.test(fields.price) && Number.isFinite(Number(fields.price))
    ? new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(fields.price)) : null;
  return <section aria-label="What you're confirming" className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
    <h3 className="font-semibold text-gray-900">What you're confirming</h3>
    <h4 className="break-words text-lg font-semibold text-gray-900">{fields?.title || 'No title set'}</h4>
    {review.new_edition && <dl className="space-y-2 break-words">
      <dt className="font-medium">{copy.name}</dt>
      <dd>{review.new_edition.edition_name}</dd>
      <dt className="font-medium">{copy.note}</dt>
      <dd className="whitespace-pre-wrap">{review.new_edition.whats_changed}</dd>
    </dl>}
    {fields?.description ? <PlainDescription description={fields.description}/> : <p>No description set</p>}
    {review.sample_amendment && <p>AI preview for these sample files is {review.sample_amendment.ai_preview.enabled ? 'enabled' : 'disabled'}.</p>}
    {language && <dl><dt>{languageLabel}</dt><dd lang={language}>{listingLanguageNames[language]}</dd></dl>}
    <p>Price: {price ?? 'No price set'}</p>
    {review.license_selection ? <LicenseReview review={review}/> : <p>Licence: {fields?.license || 'No licence set'}</p>}
  </section>;
}

function LicenseReview({review}:{review:ListingReview}) {
  const selection=review.license_selection;
  if(!selection)return null;
  return <section aria-label="Licence selection in this review" className="rounded-xl border border-gray-200 bg-white p-5"><h3 className="font-semibold text-gray-900">Licence choice</h3><p className="mt-2 text-sm text-gray-700">{selection.kind==='standard'?'Standard (recommended)':'My own licence'} · {aiUseModeDisplaySummary(selection)}</p>{selection.kind==='custom'&&<p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{CUSTOM_NOTICE}</p>}<details className="mt-3"><summary className="cursor-pointer text-sm text-indigo-700">Review licence summary</summary><p className="mt-2 whitespace-pre-line text-sm text-gray-700">{hasEvaluationOnlySelection(selection)?EVALUATION_ONLY_SELLER_SUMMARY:selection.kind==='standard'?STANDARD_SELLER_SUMMARY:CUSTOM_NOTICE}</p></details></section>;
}

function SampleReview({review}:{review:ListingReview}) {
  const files=typeof review.sample_status==='object'?review.sample_status.files:[];
  return <section aria-label="Free sample confirmation" className="rounded-xl border border-indigo-200 bg-white p-5"><h3 className="font-semibold text-gray-900">Free sample files</h3><p className="mt-2 text-sm text-gray-700">{review.confirmation_statements.sample_files_confirmed}</p><ul className="mt-3 divide-y divide-gray-100">{files.map(file=><li key={file.index} className="flex flex-wrap justify-between gap-2 py-2 text-sm"><span>{file.key_basename}</span><span>{file.size.toLocaleString('en')} bytes · index {file.index}</span></li>)}</ul></section>;
}

function ReviewFiles({review, active, onReady}:{review:ListingReview; active:boolean; onReady:(ready:boolean)=>void}) {
  const [page,setPage]=useState<ReviewSourcePage>(review.source_page!);
  const [history,setHistory]=useState<Array<{cursor:string|null;offset:number}>>([{cursor:null,offset:0}]);
  const [index,setIndex]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>{controller.current?.abort();},[]);
  useEffect(()=>{if(!active) {controller.current?.abort();controller.current=null;setBusy(false);}},[active]);
  async function load(target:number) {
    if(!active || controller.current || error) return;
    const next=history[target] ?? {cursor:page.next_cursor,offset:page.offset+page.files.length};
    if(!next.cursor && target!==0) return;
    const request=new AbortController();controller.current=request;setBusy(true);onReady(false);
    try {
      // Returning to the first page also revalidates the entire saved review.
      const result=next.cursor ? await readReviewSourcePage(review,next.cursor,next.offset,request.signal) :
        (await readListingReview(request.signal,review.draft_id)).source_page;
      if(request.signal.aborted) return;
      if(!result || result.review_hash!==review.review_hash || result.source_hash!==review.source_hash ||
        result.source_version!==review.source_version || result.total_count!==review.source_page!.total_count ||
        result.total_size_bytes!==review.source_page!.total_size_bytes) throw new Error('Review changed');
      setPage(result);setIndex(target);setHistory(values=>values[target] ? values : [...values,next]);onReady(true);
    } catch(failure) {
      if(request.signal.aborted) return;
      const stale=axios.isAxiosError(failure) && failure.response?.status===409;
      setError(stale ? 'The listing or files changed. Refresh the saved review before continuing.' :
        'This file page could not be verified. Refresh the saved review before continuing.');
      onReady(false);
    } finally {if(controller.current===request) {controller.current=null;setBusy(false);}}
  }
  return <section aria-label="Files included in this review" className="rounded-xl border border-gray-200 bg-white p-5">
    <h3 className="font-semibold text-gray-900">Files included</h3>
    <p className="mt-2 text-sm text-gray-900">{page.total_count.toLocaleString('en')} files · {page.total_size_bytes.toLocaleString('en')} bytes</p>
    <p className="mt-2 text-sm text-gray-600">These filenames are private and do not appear in your public listing. The files stay in your cloud account. Approval includes all files across every preview page.</p>
    {!error && <ul className="mt-3 max-h-96 overflow-y-auto divide-y divide-gray-100">{page.files.map(file=><li key={JSON.stringify([file.key,file.version_id])} className="flex flex-wrap justify-between gap-2 py-2 text-sm"><span className="min-w-0 break-all text-gray-900">{file.key}</span><span className="text-gray-500">{file.size.toLocaleString('en')} bytes</span></li>)}</ul>}
    {(page.next_cursor || index>0) && <div className="mt-3 flex items-center gap-3 text-sm"><button type="button" disabled={!active || busy || !!error || index===0} onClick={()=>void load(index-1)}>Previous review files</button><span>Showing {page.offset+1}–{page.offset+page.files.length} of {page.total_count.toLocaleString('en')}</span><button type="button" disabled={!active || busy || !!error || !page.next_cursor} onClick={()=>void load(index+1)}>Next review files</button></div>}
    {busy && <p role="status" className="mt-3 text-sm">Loading review files…</p>}
    {error && <p role="alert" className="mt-3 text-sm text-amber-900">{error}</p>}
  </section>;
}

export function SampleAmendmentConfirmation({review, source, connection, onPublished, onDisabled}: {
  connection?: SellerWorkspaceConnection;
  review: SampleAmendmentReview;
  source?: SourceRead | null;
  onPublished: (receipt: PublicationReceipt) => void;
  onDisabled: () => void;
}) {
  const [rendered, setRendered] = useState(false);
  const locale = useAllAILocale();
  const preview = review.sample_amendment.ai_preview;
  return <section aria-label="Review sample change" className="space-y-5">
    <ReviewFields review={review}/>
    <section className="rounded-xl border border-indigo-200 bg-white p-5 space-y-3">
      <h3 className="font-semibold text-gray-900">Resulting free sample</h3>
      {review.sample_files.length ? <ul className="divide-y divide-gray-100 text-sm">
        {review.sample_files.map(file => <li key={file.index} className="break-all py-2">
          {file.key_basename} · {formatBytes(file.size)} · {review.sample_changes.retained.includes(file.index)
            ? "Retained" : review.sample_amendment.before.some(member => member.index === file.index) ? "Replaced" : "Added"}
          {file.binding === "size_only" && <span> · Matched by size</span>}
        </li>)}
      </ul> : <p className="text-sm text-gray-700">This listing will have no public sample files.</p>}
      {review.sample_changes.removed.length > 0 && <div>
        <h4 className="text-sm font-semibold">Removed from the free sample</h4>
        <ul className="text-sm">{review.sample_changes.removed.map(index => <li key={index} className="break-all">
          {source?.content.objects[index]?.key.split("/").filter(Boolean).at(-1) ?? `File ${index + 1}`}
        </li>)}</ul>
      </div>}
      <p className="text-sm text-gray-700">Removed and replaced copies stop being public when you publish. They remain private for 30 days and count toward your sample storage quota until deleted.</p>
      <p className="text-sm text-gray-700">AI preview: {preview.enabled ? "Allowed for the selected grants on Claude" : "Off for the resulting sample"}</p>
      {preview.enabled && <ul className="break-all font-mono text-xs">{preview.grant_ids.map(id => <li key={id}>{id}</li>)}</ul>}
    </section>
    <ApprovedListingPreview title="Saved sample change review" html={review.rendered_html} onLoad={() => setRendered(true)} />
    {review.approval_available && !review.missing_fields.length
      ? <SellerApproval review={review} connection={connection} standalone active rendered={rendered} onPublished={onPublished} onDisabled={onDisabled} />
      : <p role="alert">{reviewRefusal(review,locale)}</p>}
  </section>;
}
