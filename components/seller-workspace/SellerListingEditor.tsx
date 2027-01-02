'use client';
import {editionCopy,editionError} from '@/lib/i18n/workspace-editions';
import {EditionFields,validateEdition} from './EditionFields';
import {authSessionIdentity,useAuthStore} from '@/store/auth';
import {listingDraftError} from '@/lib/listing-action-error';

import ListingLanguageSelect from '@/components/listing/ListingLanguageSelect';
import { parseListingLanguage, type ListingLanguage } from '@/lib/i18n/listing-language';
import ListingDocumentsEditor from '@/components/listing/ListingDocumentsEditor';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import axios from 'axios';
import type { ListingDraftContent, SavedListingDraft } from '@/api/sellerListingDraft';
import {EVALUATION_ONLY_SELLER_SUMMARY} from '@/lib/evaluationOnlyLicenceCopy';
import {useEvaluationOnlyStockVerification} from '@/hooks/useEvaluationOnlyStockVerification';
import { aiUseModeDisplaySummary, hasEvaluationOnlySelection, licenseSelectionInvalid, LICENSE_SELECTION_INVALID } from '@/api/listingLicenses';
import {StartAnotherListingAction,useListingFlow} from './GuidedListingFlow';
import {belowPublicListingFloor,publicListingPriceCopy} from '@/lib/public-listing-price';
import {useAllAILocale} from '@/components/allai/AllAIContext';
import {admissiblePrice,draftPriceReason} from './listingSteps';
import type {SellerCategory} from '@/api/sellerListingSource';
import GrowingTextarea from './GrowingTextarea';
import SellerListingTags from './SellerListingTags';
import { MAX_DRAFT_TAGS_TEXT_LENGTH, normalizeListingTags, tagTooLong } from '@/lib/listing-tags';
import ListingPreview from './ListingPreview';
import ListingMarkdown from '@/components/ListingMarkdown';
import MarkdownTextField,{descriptionTooLong} from '@/components/listing/MarkdownTextField';
import { useListingPolish, type ListingPolishOptions } from './useListingPolish';
import { listingPolish as polishCopy } from '@/lib/i18n/listing-polish';
import { WorkspaceConfirmation } from './WorkspacePanel';
import { pendingPolishAccept } from './pendingPolishAccept';

const fields = [
  ['title', 'Title'], ['description', 'Description'], ['category', 'Category'], ['tags', 'Tags'],
] as const;
type DraftField = typeof fields[number][0];
type Draft = Record<DraftField, string>;
interface FieldProposalEvent { field: string; value: string; reasoning: string }
export type ListingAssistant = (request: {
  brief: string; draft: Draft; reviewing: DraftField; instruction: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}, signal: AbortSignal) => Promise<{ source_version?: number | null; message: string; proposals: FieldProposalEvent[] }>;
function savedBaseline(content: ListingDraftContent | undefined, descriptionOnly: boolean) {
  const tags = content?.tags ?? '';
  return JSON.stringify({ brief: content?.brief ?? '', title: content?.title ?? '', description: content?.description ?? '',
    category: content?.category ?? '', tags: descriptionOnly ? tags : normalizeDraftTags([tags]).join(', '), price: content?.price ?? '', license: content?.license ?? '',
    description_source_version: content?.description_source_version ?? null,
    listing_language: parseListingLanguage(content?.listing_language),
    edition_name: content?.edition_name, whats_changed: content?.whats_changed });
}

function normalizeDraftTags(values: readonly string[]) {
  return normalizeListingTags(values, { keepOverlong: true });
}

const emptyDraft: Draft = { title: '', description: '', category: '', tags: '' };
const limits: Record<DraftField, number> = { title: 255, description: 10000, category: 200, tags: MAX_DRAFT_TAGS_TEXT_LENGTH };
const fieldClass = 'mt-2 block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-[#3F51B5] focus:outline-none focus:ring-1 focus:ring-[#3F51B5]';
const buttonClass = 'rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50';

export default function SellerListingEditor({ assistant: providedAssistant, active = true, initialContent, savedVersion, onSave, sourceVersion: providedSourceVersion, categories: providedCategories, licensesEnabled: providedLicensesEnabled = false, onNext, listingPolish, reportListingDirty = true, descriptionOnly: successor = false, editionDraftId }: { editionDraftId?: string; sourceVersion?: number | null; categories?: SellerCategory[]; licensesEnabled?: boolean; onNext?:()=>void; assistant?: ListingAssistant; active?: boolean; initialContent?: ListingDraftContent; savedVersion?: number; onSave?: (content: ListingDraftContent, baselineVersion?: number) => Promise<number | void>; listingPolish?: ListingPolishOptions; reportListingDirty?: boolean; descriptionOnly?: boolean }) {
  const flow=useListingFlow();
  const locale=useAllAILocale();
  const priceCopy=publicListingPriceCopy[locale];
  const copy = editionCopy(locale);
  const account = editionDraftId ? authSessionIdentity(useAuthStore.getState()) : null;
  const editionKey = editionDraftId && account ? `workspace-edition-edit:${account}:${editionDraftId}` : undefined;
  const [recovered] = useState(() => {
    if (!editionKey) return;
    try {
      const value = JSON.parse(sessionStorage.getItem(editionKey) ?? 'null');
      if (typeof value?.edition_name === 'string' && typeof value.whats_changed === 'string' &&
          typeof value.description === 'string') return value as ListingDraftContent;
    } catch { /* Tab storage can be unavailable. */ }
  });
  const [edition, setEdition] = useState(() => editionDraftId ? {
    edition_name: recovered?.edition_name ?? initialContent?.edition_name ?? '',
    whats_changed: recovered?.whats_changed ?? initialContent?.whats_changed ?? '',
  } : undefined);
  const priceReason=draftPriceReason(locale);
  const descriptionOnly = !!edition || successor || !!listingPolish?.published;
  const assistant = descriptionOnly ? undefined : providedAssistant;
  const sourceVersion=flow?flow.source?.version??null:providedSourceVersion;
  const currentRevision=useRef(flow?.fileRevision);currentRevision.current=flow?.fileRevision;
  const currentSource=useRef(sourceVersion);currentSource.current=sourceVersion;
  const categories=providedCategories??flow?.categories??[];
  const licensesEnabled=flow?.licensesEnabled??providedLicensesEnabled;
  const licenseSelection=initialContent?.license_selection;
  const evaluationOnly = hasEvaluationOnlySelection(licenseSelection);
  const evaluationOnlyEnabled = flow?.evaluationOnlyEnabled === true;
  const licenceStock = useEvaluationOnlyStockVerification(licenseSelection, active && evaluationOnlyEnabled);
  const [descriptionSourceVersion,setDescriptionSourceVersion]=useState(initialContent?.description_source_version??null);
  const [proposalSourceVersion,setProposalSourceVersion]=useState<number|null>(null);
  const [messages, setMessages] = useState<Array<{ role: 'user' | 'assistant'; content: string }>>([]);
  const completedHistory = useRef<Array<{ role: 'user' | 'assistant'; content: string }>>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [draft, setDraft] = useState<Draft>(initialContent ? { title: initialContent.title, description: recovered?.description ?? initialContent.description, category: initialContent.category, tags: initialContent.tags } :
    { ...emptyDraft, title: listingPolish?.publishedTitle ?? '' });
  const [tagInput, setTagInput] = useState('');
  const tags = normalizeDraftTags([draft.tags]);
  const currentTags = normalizeDraftTags([...tags, tagInput]);
  const tagsForSave = descriptionOnly ? draft.tags : currentTags.join(', ');
  const tagsOverTotalLimit = !descriptionOnly && [...tagsForSave].length > limits.tags;
  const hasOverlongTag = !descriptionOnly && currentTags.some(tagTooLong);
  const tagsInvalid = hasOverlongTag || tagsOverTotalLimit;
  const [languageChoice, setLanguageChoice] = useState<{ code?: ListingLanguage; title: string; description: string }>();
  const [activeField, setActiveField] = useState<DraftField>('title');
  const activeFieldEditor = useRef<HTMLDivElement>(null);
  const reviewHintId = useId();
  const editorSection = useRef<HTMLElement>(null);
  const looksGood = useRef<HTMLButtonElement>(null);
  const reviewCard = useRef<HTMLDivElement>(null);
  const refocusReview = useRef(false);
  // A press on a field makes it active when the button is released, so the review card does not move under the pointer.
  const press = useRef<{ field: DraftField; focused: boolean; stop: () => void } | null>(null);
  // Mirrors the @min-[65rem] container query: when allAI sits below the form, the review card follows the active field.
  const [stacked, setStacked] = useState(false);
  const activeFieldEmpty = !(activeField === 'tags' ? tagsForSave : draft[activeField]).trim();
  const [brief, setBrief] = useState(initialContent?.brief ?? '');
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [proposals, setProposals] = useState<Partial<Record<DraftField, FieldProposalEvent>>>({});
  const [reviewed, setReviewed] = useState<DraftField[]>([]);
  const [price, setPrice] = useState(initialContent?.price ?? '');
  const descriptionInvalid = descriptionTooLong(draft.description);
  const priceDraftNotice = !descriptionOnly && belowPublicListingFloor(price);
  const priceInvalid = !descriptionOnly && price !== '' && !admissiblePrice(price);
  const [license, setLicense] = useState(initialContent?.license ?? '');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState(() => savedBaseline(initialContent ??
    (listingPolish?.publishedTitle ? { ...emptyDraft, title: listingPolish.publishedTitle, brief: '', price: '', license: '' } : undefined), descriptionOnly));
  const savedContent: ListingDraftContent = JSON.parse(savedSnapshot);
  const savedLanguage = parseListingLanguage(savedContent.listing_language);
  const isSavedCopy = draft.title === savedContent.title && draft.description === savedContent.description;
  const listingLanguage = languageChoice?.title === draft.title && languageChoice.description === draft.description
    ? languageChoice.code ?? (isSavedCopy ? savedLanguage : undefined)
    : isSavedCopy ? savedLanguage : undefined;
  const draftPrice = descriptionOnly || priceInvalid ? price : price.replace(',', '.');
  const snapshot = JSON.stringify({ brief, ...draft, tags: tagsForSave, price: draftPrice, license, description_source_version: descriptionSourceVersion,
    listing_language: listingLanguage, ...edition });
  const [baselineVersion,setBaselineVersion]=useState(savedVersion);
  const draftId = listingPolish?.draft?.draft_id;
  const [baselineDraftId, setBaselineDraftId] = useState(draftId);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [alreadyPublished,setAlreadyPublished]=useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveConfirmation, setSaveConfirmation] = useState<"save" | "next" | null>(null);
  const dirty = snapshot !== savedSnapshot;
  const polish = useListingPolish(listingPolish, active, dirty, saving, { id: baselineDraftId, version: baselineVersion }, (saved, publishedDescription) => {
    adoptContent(saved?.content, saved?.version ?? 0, saved?.draft_id, publishedDescription);
  });
  const publicationOnly = !!listingPolish?.published && !draftId;
  const adoptingDraft = !!listingPolish && !dirty && (savedVersion !== baselineVersion || draftId !== baselineDraftId);
  const editorReadOnly = polish.busy || publicationOnly || adoptingDraft || (!!edition && !!flow?.editionLocked);
  useEffect(() => {
    if (!editionKey) return;
    try {
      if (dirty) sessionStorage.setItem(editionKey, JSON.stringify({...edition,description:draft.description}));
      else sessionStorage.removeItem(editionKey);
    } catch { /* Keep edits in the mounted editor. */ }
  }, [editionKey,dirty,edition,draft.description]);
  const editBlocked = () => (!!edition && (editorReadOnly || saving)) || !!listingPolish && (!active || editorReadOnly || listingPolish.lock.current || !!pendingPolishAccept());
  const save = async () => {
    if (!onSave || savingRef.current || editBlocked() || priceInvalid || descriptionInvalid || tagsInvalid) return false;
    if(!dirty)return true;
    if (edition) {
      const invalid = validateEdition(edition,copy);
      if (invalid) {
        setSaveError(invalid);
        return false;
      }
    }
    savingRef.current = true; setSaving(true); setSaveError(null);
    const submitted = edition ? JSON.stringify({...JSON.parse(snapshot),edition_name:edition.edition_name.trim()}) : snapshot;
    try {
      const version=await onSave(JSON.parse(submitted),baselineVersion);
      if (mounted.current) {
        if (edition) setEdition({...edition,edition_name:edition.edition_name.trim()});
        setSavedSnapshot(submitted);
        if(typeof version==='number')setBaselineVersion(version);
        if (polish.hasRemaining) polish.end();
      }
      return true;
    } catch (error) {
      if (edition) {
        if (mounted.current) setSaveError(editionError(error,copy));
        return false;
      }
      const draftFailure=listingDraftError(error);setAlreadyPublished(draftFailure?.alreadyPublished??false);
      if (mounted.current) setSaveError(licenseSelectionInvalid(error) ? LICENSE_SELECTION_INVALID : draftFailure?.message??(axios.isAxiosError(error) && error.response?.status === 409
        ? 'This draft was saved elsewhere. Your edits are still here. Copy any changes you want to keep, then reload the Workspace to open the saved version.'
        : 'Saving could not be confirmed. Your edits are still here. Try saving again.'));
    } finally { savingRef.current = false; if (mounted.current) setSaving(false); }
  };
  const finishSave = async (destination: "save" | "next") => {
    if (destination === 'next' && evaluationOnly && !licenceStock.ready) {
      setSaveError(evaluationOnlyEnabled ? 'The licence documents could not be verified.' : LICENSE_SELECTION_INVALID);
      return;
    }
    if (!await save() || destination === "save") return;
    if (flow) {
      const missing = flow.stepsForContent(JSON.parse(snapshot)).slice(0,4).find(s=>s.state!=='done'&&s.state!=='skipped');
      if (missing) { setSaveError(missing.reason); return; }
      flow.navigate('review');
    } else onNext?.();
  };
  const requestSave = (destination: "save" | "next") => {
    if (editBlocked()) return;
    if (dirty && polish.hasRemaining) setSaveConfirmation(destination);
    else void finishSave(destination);
  };
  function adoptContent(content: ListingDraftContent | undefined, version: number, id?: string | null, publishedDescription?: string) {
    const nextDraft = content ? { title: content.title, description: content.description, category: content.category, tags: content.tags } :
      { ...emptyDraft, title: listingPolish?.publishedTitle ?? '', description: publishedDescription ?? '' };
    const next = { ...content, ...nextDraft, brief: content?.brief ?? '', price: content?.price ?? '', license: content?.license ?? '' };
    setLanguageChoice(undefined);
    setTagInput('');
    setDraft(nextDraft);setBrief(next.brief);setPrice(next.price);setLicense(next.license);setDescriptionSourceVersion(next.description_source_version ?? null);
    if (editionDraftId) setEdition({edition_name: next.edition_name ?? '', whats_changed: next.whats_changed ?? ''});
    setSavedSnapshot(savedBaseline(next, descriptionOnly));setBaselineVersion(version);setBaselineDraftId(id);setSaveError(null);
    setProposals({});setReviewed([]);setMessages([]);completedHistory.current=[];setRequested(false);setProposalSourceVersion(null);
    controller.current?.abort();requesting.current=false;setIsStreaming(false);
  }
  // Adopt content only while pristine; dirty edits can follow non-editor version changes.
  useEffect(()=>{
    if(savedVersion===undefined||savedVersion===baselineVersion&&draftId===baselineDraftId||saving||polish.ownBusy)return;
    const content=initialContent;
    if(snapshot!==savedSnapshot){
      if(draftId===baselineDraftId&&savedBaseline(content, descriptionOnly)===savedSnapshot)setBaselineVersion(savedVersion);
      return;
    }
    adoptContent(content,savedVersion,draftId);
  },[initialContent,savedVersion,baselineVersion,draftId,baselineDraftId,snapshot,savedSnapshot,saving,polish.ownBusy,descriptionOnly]);
  const flowRef=useRef(flow);flowRef.current=flow;
  useEffect(()=>{
    if (reportListingDirty) flowRef.current?.setListingDirty(snapshot!==savedSnapshot);
  },[snapshot,savedSnapshot,reportListingDirty]);
  const requesting = useRef(false);
  const [requested, setRequested] = useState(false);
  const mounted = useRef(true);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!active) {
      controller.current?.abort();
      requesting.current = false;
      setIsStreaming(false);
    }
  }, [active]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; controller.current?.abort(); };
  }, []);
  useEffect(() => () => { press.current?.stop(); press.current = null; }, []);
  useEffect(() => {
    if (!active || descriptionOnly) return;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    activeFieldEditor.current?.scrollIntoView?.({ block: 'nearest', behavior: reducedMotion ? 'instant' : 'smooth' });
  }, [active, activeField, descriptionOnly]);
  useLayoutEffect(() => {
    const section = editorSection.current;
    if (!section || descriptionOnly || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const next = section.clientWidth < 65 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
      const card = reviewCard.current;
      // Crossing the breakpoint remounts the card in its other place; keep keyboard focus with it.
      if (card?.contains(document.activeElement) && next === !!card.closest('aside')) refocusReview.current = true;
      setStacked(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(section);
    return () => observer.disconnect();
  }, [descriptionOnly]);
  useEffect(() => {
    if (!refocusReview.current) return;
    refocusReview.current = false;
    const target = looksGood.current && !looksGood.current.disabled ? looksGood.current : reviewCard.current;
    target?.focus({ preventScroll: true });
  }, [activeField, stacked]);

  useEffect(()=>{
    setProposals({});setMessages([]);completedHistory.current=[];setRequested(false);setProposalSourceVersion(null);
    // Keep the request alive so a late reply can be discarded with the source-change explanation.
  },[sourceVersion,flow?.fileRevision]);
  const update = (field: DraftField, value: string) => {
    if (editBlocked() || descriptionOnly && field !== 'description') return;
    if (edition) setSaveError(null);
    if ((field === 'title' || field === 'description') && draft[field] !== value) setLanguageChoice(undefined);
    if(field==='description' && !descriptionOnly)setDescriptionSourceVersion(null);
    setDraft((current) => ({ ...current, [field]: value }));
    setReviewed((current) => current.filter((item) => item !== field));
  };
  const ask = async (instruction: string) => {
    if (!active || !assistant || isStreaming || requesting.current || editBlocked()) return;
    requesting.current = true;
    setRequested(true); setError(null); setIsStreaming(true);
    setMessages((current) => [...current, { role: 'user', content: instruction }]);
    const requestRevision=currentRevision.current;
    const requestController = new AbortController();
    controller.current = requestController;
    try {
      const result = await assistant({ brief, draft: { ...draft, tags: tagsForSave }, reviewing: activeField, instruction,
        history: completedHistory.current.slice(-6).map((item) => ({ role: item.role, content: item.content.slice(0, 4000) })),
      }, requestController.signal);
      if (!mounted.current || requestController.signal.aborted) return;
      if(currentSource.current!==undefined && (result.source_version!==currentSource.current || sourceVersion!==currentSource.current || requestRevision!==currentRevision.current)){
        setProposals({});setError('Your files changed while allAI was drafting. Ask again.');return;
      }
      setProposalSourceVersion(result.source_version??null);
      if (typeof result.message !== 'string' || result.message.length > 12000 || !Array.isArray(result.proposals)) throw new Error('Invalid assistant response');
      completedHistory.current = [...completedHistory.current.slice(-4), { role: 'user', content: instruction }, { role: 'assistant', content: result.message }];
      setMessages((current) => [...current, { role: 'assistant', content: result.message }]);
      for (const proposal of result.proposals.slice(0, 4)) {
        if (!proposal || !fields.some(([field]) => field === proposal.field)) continue;
        const field = proposal.field as DraftField;
        if (typeof proposal.value !== 'string' || !proposal.value.trim() || proposal.value.length > limits[field]) continue;
        setProposals((current) => ({ ...current, [field]: { ...proposal, reasoning: typeof proposal.reasoning === 'string' ? proposal.reasoning.slice(0, 2000) : '' } }));
      }
    } catch (error) { if (mounted.current && !requestController.signal.aborted) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      setError(status === 402 && axios.isAxiosError(error) && error.response?.data?.detail === 'starter_credits_unavailable' ? 'This account has no starter credits for allAI. Your draft is saved. Edit your description and price below to continue.' : status === 402 ? 'There are not enough starter credits for this request. Your draft is still here and you can continue editing.' : status === 409 || status === 429 ? 'allAI is already working or receiving too many requests. Your draft is still here. Try again shortly.' : 'allAI could not respond. Your draft is still here. Try again.');
    } }
    finally { if (controller.current === requestController) { requesting.current = false; if (mounted.current) setIsStreaming(false); } }
  };
  const accept = (field: DraftField) => {
    if (editBlocked()) return;
    const proposal = proposals[field];
    if (!proposal) return;
    if(sourceVersion!==undefined && proposalSourceVersion!==sourceVersion){setProposals({});setError('Your files changed while allAI was drafting. Ask again.');return;}
    if(field==='category'&&!categories.some(c=>c.slug===proposal.value)){setError('Choose a category from the list.');return;}
    if (field === 'tags') setTagInput('');
    update(field, proposal.value);
    if(field==='description' && typeof sourceVersion==='number' && proposalSourceVersion===sourceVersion)setDescriptionSourceVersion(sourceVersion);
    setProposals((current) => { const next = { ...current }; delete next[field]; return next; });
  };
  // The press ends at its release, or at a key, context menu or change when the release never comes (native select
  // popup, context menu). A new press replaces it without activating it.
  const endPress = (activate: boolean) => {
    const current = press.current;
    if (!current) return;
    press.current = null;
    current.stop();
    if (activate && current.focused) setActiveField(current.field);
  };
  const startPress = (field: DraftField) => {
    endPress(false);
    const events = ['pointerup', 'pointercancel', 'keydown', 'contextmenu', 'change', 'pointerdown'] as const;
    const end = (event: Event) => { if (event.type !== 'change' || press.current?.focused) endPress(event.type !== 'pointerdown'); };
    events.forEach(type => window.addEventListener(type, end, true));
    press.current = { field, focused: false, stop: () => events.forEach(type => window.removeEventListener(type, end, true)) };
  };
  const focusField = (field: DraftField) => {
    if (press.current?.field === field) { press.current.focused = true; return; }
    endPress(false);
    setActiveField(field);
  };
  const EditorFields = listingPolish ? 'fieldset' : 'div';
  const idSuffix = listingPolish?.published ? '-publication' : '';
  const headingId = `listing-editor-title${idSuffix}`;
  const briefId = `seller-listing-brief${idSuffix}`;
  const priceErrorId = `seller-price-error${idSuffix}`;
  const messageId = `seller-allai-message${idSuffix}`;
  const previewId = `seller-listing-preview${idSuffix}`;
  const label = fields.find(([field]) => field === activeField)![1];
  const reviewCardElement = (
    <div ref={reviewCard} tabIndex={-1} className="rounded-xl border border-indigo-200 bg-indigo-50 p-4 focus:outline-none">
      <p className="font-semibold text-indigo-950">Review {label.toLowerCase()} with allAI</p>
      <p className="mt-2 text-sm text-indigo-900">Ask her to change the wording, refine the tags, or explain a suggestion.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button ref={looksGood} type="button" disabled={activeFieldEmpty} aria-describedby={activeFieldEmpty ? reviewHintId : undefined}
          onClick={(event) => {
            setReviewed((current) => [...new Set([...current, activeField])]);
            const index = fields.findIndex(([field]) => field === activeField);
            const next = fields[Math.min(index + 1, fields.length - 1)][0];
            // In the stacked layout the card remounts under the next field; keep keyboard focus with it.
            refocusReview.current = stacked && next !== activeField && document.activeElement === event.currentTarget;
            setActiveField(next);
          }} className={buttonClass}>Looks good</button>
        <button type="button" disabled={!assistant || isStreaming || !brief.trim()} onClick={() => ask(`Help me improve the ${label.toLowerCase()}. Ask what I would like changed if needed.`)} className={buttonClass}>Change it with allAI</button>
      </div>
      {activeFieldEmpty && <p id={reviewHintId} className="mt-2 text-xs text-indigo-900">Add or accept {label.toLowerCase()} text before marking it reviewed.</p>}
    </div>
  );

  return (
    <>
    <section ref={editorSection} className="@container space-y-5" aria-labelledby={headingId}>
      <div><h2 id={headingId} className="text-xl font-semibold text-gray-900">{edition ? copy.edit : 'Describe and price'}</h2><p className="mt-2 max-w-3xl text-sm leading-6 text-gray-600">{edition ? copy.locked : descriptionOnly ? polishCopy.successorDescription : "allAI, our assistant, can draft this for you from your files. Review her suggestions, ask for changes, and decide what buyers will see."}</p></div>
      {assistant && <p className="text-sm text-gray-600">allAI requests use your existing starter credits. Editing and saving your draft do not use credits.</p>}
      {polish.panel}
      <EditorFields disabled={listingPolish || edition ? editorReadOnly || (!!edition && saving) : undefined} className={descriptionOnly ? "grid gap-5" : "grid items-start gap-5 @min-[65rem]:grid-cols-[minmax(0,1fr)_360px]"}>
        <div className="min-w-0 space-y-5 rounded-xl border border-gray-200 bg-white p-4 sm:p-6 [&_:is(input,select,textarea)]:text-base">
          {!descriptionOnly && <div className="rounded-lg bg-indigo-50 p-4"><label htmlFor={briefId} className="text-sm font-semibold text-indigo-950">Give allAI a starting point</label><p className="mt-1 text-xs leading-5 text-indigo-900">Tell her what the data covers and who it helps. Share information you want her to use for the listing.</p><textarea id={briefId} rows={3} maxLength={4000} value={brief} onChange={(event) => { if (!editBlocked()) setBrief(event.target.value); }} className={`${fieldClass} min-h-44`} placeholder="For example: weekly retail sales by region, covering 2024–2026…" /><p className="mt-3 text-xs text-indigo-900">allAI reads your file names and sizes to write the draft. It never opens your files.</p><button type="button" disabled={!assistant || isStreaming || !brief.trim()} onClick={() => ask('Draft my listing title, description, category and tags.')} className="mt-3 rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{isStreaming ? 'allAI is working…' : 'Ask allAI to draft my listing'}</button>{assistant&&!brief.trim()&&<p className="mt-2 text-xs text-indigo-900">Describe your data above to ask allAI for a draft.</p>}</div>}
          {edition && <EditionFields value={edition} onChange={value => {
            setEdition(value);
            setSaveError(null);
          }} error={saveError ?? ''} disabled={editorReadOnly || saving} />}
          {!descriptionOnly && <nav aria-label="Listing fields" className="flex flex-wrap gap-2">{fields.map(([field, fieldLabel]) => <button key={field} type="button" onClick={() => setActiveField(field)} aria-current={activeField === field ? 'step' : undefined} className={`${buttonClass} ${activeField === field ? 'border-indigo-300 bg-indigo-50 text-indigo-800' : ''}`}>{fieldLabel}{reviewed.includes(field) ? ' ✓' : ''}</button>)}</nav>}
          {Object.keys(proposals).length > 0 && <button type="button" onClick={() => fields.forEach(([field]) => accept(field))} className={buttonClass}>Use all allAI suggestions</button>}
          {fields.map(([field, fieldLabel]) => <div key={field} ref={activeField === field ? activeFieldEditor : undefined} onPointerDown={() => startPress(field)}
            className={`rounded-lg border p-4 ${activeField !== field ? 'border-gray-100' :
              activeFieldEmpty && !descriptionOnly ? 'border-amber-300 bg-amber-50' : 'border-indigo-200 bg-indigo-50/30'}`}>
            <label htmlFor={`seller-listing-${field}${idSuffix}`} className="text-sm font-semibold text-gray-900">{fieldLabel}</label>
            {field === 'category' ? <div className="relative mt-2 rounded-lg border border-gray-300 bg-white focus-within:ring-1 focus-within:ring-indigo-500"><span aria-hidden="true" className="pointer-events-none flex items-start justify-between gap-3 px-3 py-2 text-base text-gray-900"><span className="min-w-0 whitespace-normal break-words">{categories.find(c=>c.slug===draft.category)?.name??(descriptionOnly ? draft.category : 'Choose a category from the list')}</span><span>⌄</span></span><select disabled={descriptionOnly} id={`seller-listing-${field}${idSuffix}`} value={categories.some(c=>c.slug===draft.category)?draft.category:''} onFocus={()=>focusField(field)} onChange={event=>update(field,event.target.value)} className="absolute inset-0 h-full w-full opacity-0"><option value="">Choose a category from the list</option>{categories.map(c=><option key={c.slug} value={c.slug}>{c.name}</option>)}</select></div> : field === 'description' ? <MarkdownTextField readOnly={editorReadOnly} id={`seller-listing-${field}${idSuffix}`} value={draft[field]} onFocus={() => focusField(field)} onChange={value => update(field, value)} /> : field === 'tags' && !descriptionOnly ? (
              <SellerListingTags id={`seller-listing-${field}${idSuffix}`} tags={tags} input={tagInput}
                onInput={value => { if (!editBlocked()) setTagInput(value); }}
                onTags={value => update('tags', normalizeDraftTags(value).join(', '))} onFocus={() => focusField(field)}
                className={fieldClass} tooManyCharacters={tagsOverTotalLimit} overlong={hasOverlongTag} />
            ) : <GrowingTextarea readOnly={descriptionOnly} id={`seller-listing-${field}${idSuffix}`} maxLength={limits[field]} value={draft[field]} onFocus={() => focusField(field)} onChange={(event) => update(field, event.target.value)} className={fieldClass} />}
            {field === 'description' && <p className="mt-2 text-xs text-gray-500">Anything you keep here, including file names, will be public.</p>}
            {proposals[field] && <div className="mt-3 rounded-lg border border-indigo-200 bg-white p-3"><p className="text-xs font-semibold text-indigo-800">allAI suggests</p>{field==='description'?<ListingMarkdown text={proposals[field]!.value}/>:<p className="mt-2 whitespace-pre-wrap break-words text-sm text-gray-800">{proposals[field]!.value}</p>}{proposals[field]!.reasoning && <p className="mt-2 text-xs text-gray-500">{proposals[field]!.reasoning}</p>}<div className="mt-3 flex gap-2"><button type="button" onClick={() => accept(field)} className={buttonClass}>Use suggestion</button><button type="button" onClick={() => setProposals((current) => { const next = { ...current }; delete next[field]; return next; })} className={buttonClass}>Keep mine</button></div></div>}
            {stacked && !descriptionOnly && activeField === field && <div className="mt-3">{reviewCardElement}</div>}
          </div>)}
          <ListingLanguageSelect value={listingLanguage} allowUnknown={!isSavedCopy || !savedLanguage} disabled={saving || editorReadOnly} className={fieldClass}
            onChange={code => {
              if (!editBlocked()) setLanguageChoice({ code, title: draft.title, description: draft.description });
            }} />
          <div className="grid gap-4 sm:grid-cols-2"><label className="text-sm font-semibold text-gray-900">Your price (USD)<input type="text" inputMode="decimal" readOnly={descriptionOnly} aria-invalid={priceInvalid} aria-describedby={priceInvalid || priceDraftNotice ? priceErrorId : undefined} value={price} onChange={(event) => { if (!descriptionOnly && !editBlocked()) setPrice(event.target.value); }} className={fieldClass} /></label>{!licensesEnabled&&<label className="text-sm font-semibold text-gray-900">Your license<input readOnly={descriptionOnly} value={license} onChange={(event) => { if (!descriptionOnly && !editBlocked()) setLicense(event.target.value); }} maxLength={500} className={fieldClass} /></label>}</div>
          {priceInvalid && <p id={priceErrorId} role="alert" className="text-sm text-red-800">{priceReason}</p>}
          {!priceInvalid && priceDraftNotice && <p id={priceErrorId} className="text-sm text-amber-900">{priceCopy.draft}</p>}
          {edition && licensesEnabled && <p className="text-sm text-gray-700">{initialContent?.license}
            {licenseSelection && <> · {aiUseModeDisplaySummary(licenseSelection)}</>}</p>}
          {edition ? <div className="space-y-3">
            {dirty && <button type="button" disabled={saving || editorReadOnly || descriptionInvalid}
              onClick={()=>requestSave('save')} className={buttonClass}>{saving ? copy.saving : copy.save}</button>}
            <p role="status" className="text-sm text-gray-600">{dirty ? copy.unsaved : copy.saved}</p>
          </div> : onSave ? <div className="space-y-3">{snapshot!==savedSnapshot&&<button type="button" disabled={saving || priceInvalid || descriptionInvalid || tagsInvalid || snapshot === savedSnapshot} onClick={()=>requestSave("save")} className={buttonClass}>{saving ? 'Saving draft…' : 'Save private draft'}</button>}<p role="status" className="text-sm text-gray-600">{snapshot === savedSnapshot ? 'Draft saved to your account.' : 'You have unsaved changes.'} Saving does not publish your listing.</p>{saveError && <p role="alert" className="text-sm text-red-800">{saveError}{alreadyPublished&&<> <StartAnotherListingAction/></>}</p>}<p className="text-xs text-gray-500">{descriptionOnly ? "Saves your description to your private draft." : "Saves your listing fields, brief, price and license. Chat and unaccepted suggestions stay in this Workspace only. Save your file choices separately in Choose your files."}</p></div> : <p className="text-xs leading-5 text-gray-500">Your edits stay here when you switch Workspace sections. They are not saved to your account yet and will be lost if you reload or leave the Workspace. Save your draft and file choices before reviewing and publishing.</p>}
        </div>
        {!descriptionOnly && <aside className="min-w-0 space-y-4 @min-[65rem]:sticky @min-[65rem]:top-5" aria-label="allAI listing assistant">
          {!stacked && reviewCardElement}
          <p className="text-sm text-gray-600">See allAI’s suggested changes in your listing form, under each field.</p><div className="overflow-hidden rounded-xl bg-[#18234B] text-white"><div className="border-b border-white/10 px-4 py-4"><h3 className="font-semibold">allAI</h3><p className="mt-1 text-xs text-indigo-200">Your listing assistant</p></div><div className="max-h-[480px] space-y-4 overflow-y-auto p-4" aria-live="polite">{!requested && <p className="text-sm leading-6 text-indigo-100">Tell me about your offering. I can draft the description and tags, then work through each field with you.</p>}{messages.map((item, index) => <p key={index} className={`whitespace-pre-wrap break-words rounded-lg p-3 text-sm leading-6 ${item.role === "user" ? "bg-indigo-500/30" : "border border-white/15"}`}>{item.content}</p>)}{isStreaming && <p role="status" className="text-sm text-indigo-200">allAI is preparing suggestions…</p>}{!assistant && <p className="text-sm leading-6 text-indigo-200">allAI listing assistance is not connected yet. You can edit the draft here while this is being completed.</p>}</div><form onSubmit={(event) => { event.preventDefault(); const text = message.trim(); if (text) { setMessage(''); void ask(text); } }} className="border-t border-white/10 p-4"><label htmlFor={messageId} className="sr-only">Message allAI about your listing</label><textarea id={messageId} rows={3} maxLength={4000} value={message} onChange={(event) => setMessage(event.target.value)} className="w-full rounded-lg border border-white/20 bg-white/5 p-3 text-sm text-white placeholder:text-indigo-200" placeholder="Make the description more concise…" /><button type="submit" disabled={!assistant || isStreaming || !message.trim()} className="mt-2 rounded-lg bg-white px-4 py-2 text-sm font-semibold text-[#18234B] disabled:opacity-50">Send to allAI</button></form></div>
          {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        </aside>}
      </EditorFields>
      {!descriptionOnly && sourceVersion!==undefined && (sourceVersion===null || descriptionSourceVersion!==sourceVersion) && <div role="status" className="space-y-3 rounded-lg bg-amber-50 p-4 text-sm text-amber-900"><p>Your files changed after this description was written</p><div className="flex flex-wrap gap-3"><button type="button" disabled={editorReadOnly||!assistant||isStreaming||!brief.trim()||sourceVersion===null} onClick={()=>void ask('Update my description to match my current saved files.')} className={buttonClass}>Ask allAI to update it</button><button type="button" disabled={editorReadOnly||sourceVersion===null||!draft.description.trim()} onClick={()=>setDescriptionSourceVersion(sourceVersion??null)} className={buttonClass}>This description matches my files</button></div>{sourceVersion===null?<p>Choose and save your files before confirming this description.</p>:!draft.description.trim()?<p>Add a description before confirming it.</p>:!assistant?<p>allAI is unavailable. Edit the description and confirm it matches your files.</p>:!brief.trim()?<p>Add a brief above before asking allAI to update it.</p>:null}</div>}
      {onSave&&(flow||onNext)&&<><button type="button" disabled={editorReadOnly||saving||priceInvalid||descriptionInvalid||tagsInvalid || !licenceStock.ready} onClick={()=>requestSave("next")} className="rounded-lg bg-indigo-700 px-4 py-2 text-sm font-semibold text-white">{edition ? copy.review : 'Next: Review →'}</button>{priceInvalid&&<p className="text-sm text-amber-900">{priceReason}</p>}</>}
      <button type="button" aria-expanded={previewOpen} aria-controls={previewId} onClick={() => setPreviewOpen(current => !current)} className={buttonClass}>{previewOpen ? 'Hide listing preview' : 'Preview my listing'}</button>
      {evaluationOnly && !evaluationOnlyEnabled && <p role="alert" className="text-sm text-red-800">{LICENSE_SELECTION_INVALID}</p>}
      {licenceStock.failed && <p role="alert" className="text-sm text-red-800">The licence documents could not be verified.</p>}
      {previewOpen && <div id={previewId}>{evaluationOnly && <p className="mb-3 text-sm text-gray-700">{EVALUATION_ONLY_SELLER_SUMMARY}</p>}<ListingPreview draft={{ ...draft, tags: tagsForSave, price, license:licensesEnabled?(licenseSelection?`${licenseSelection.kind==='standard'?`ai.market Standard Data Licence v${licenseSelection.version}`:"Seller's own licence"} · ${aiUseModeDisplaySummary(licenseSelection)}`:'Choose a licence'):license }} /></div>}
      {saveConfirmation && <WorkspaceConfirmation label={polishCopy.confirmSave}>
        <p>{polishCopy.confirmSave}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={buttonClass} disabled={polish.busy || saving}
            onClick={() => { const destination = saveConfirmation; setSaveConfirmation(null); void finishSave(destination); }}>
            {polishCopy.save}
          </button>
          <button type="button" className={buttonClass} onClick={() => setSaveConfirmation(null)}>{polishCopy.cancel}</button>
        </div>
      </WorkspaceConfirmation>}
    </section>
    {!edition && !listingPolish?.published && (listingPolish ? <fieldset disabled={editorReadOnly} className="contents">
      <ListingDocumentsEditor listingId={flow?.publication?.publication?.listing_id}/>
    </fieldset> : <ListingDocumentsEditor listingId={flow?.publication?.publication?.listing_id}/>)}
    </>
  );
}
