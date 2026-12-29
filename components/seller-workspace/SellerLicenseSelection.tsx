'use client';

import {useEffect,useId,useRef,useState} from 'react';
import {
  AI_USE_MODE_EVALUATION_ONLY,
  LICENSE_HASHES,
  LICENSE_SELECTION_INVALID,
  hasEvaluationOnlySelection,
  licenseSelectionInvalid,
  CURRENT_STANDARD_VERSION,
  CURRENT_COVENANT_VERSION,
  COVENANT_CONFIRMATION,
  aiUseModeFromSelection,
  createStandardSelection,
  isCurrentLicenseSelection,
  licenseDocumentPath,
  riderLicenseHash,
  standardLicenseHash,
  submitCustomLicenseText,
  type AiUseMode,
  type LicenseSelection,
} from '@/api/listingLicenses';
import {MAX_CUSTOM_LICENSE_CODEPOINTS,canonicalizeCustomText} from '@/lib/customLicenseVerification';
import {getSellerLegalIdentity,refreshSellerLegalIdentity,saveSellerLegalIdentity,readLatestSellerSigner,legalIdentityFailure,LEGAL_IDENTITY_SUPPORT_PATH,type SellerLegalIdentity} from '@/api/sellerLegalIdentity';
import {authSessionIdentity,useAuthStore} from '@/store/auth';
import {authSessionOwner,isAuthSessionOwner} from '@/lib/auth-session-owner';
import LicenseReadingDialog from '@/components/LicenseReadingDialog';
import CustomLicenseMarkdown from '@/components/CustomLicenseMarkdown';
import CustomLicenseEditor from './CustomLicenseEditor';
import CountrySelect from '@/components/CountrySelect';
import {EVALUATION_ONLY_LABEL, EVALUATION_ONLY_SELLER_SUMMARY} from '@/lib/evaluationOnlyLicenceCopy';
import {useEvaluationOnlyStockVerification} from '@/hooks/useEvaluationOnlyStockVerification';

const AI_USE_OPTIONS: {mode: AiUseMode; label: string}[] = [
  {mode: 'ai_training_allowed', label: 'Full AI use'},
  {mode: AI_USE_MODE_EVALUATION_ONLY, label: EVALUATION_ONLY_LABEL},
  {mode: 'no_ai_training', label: 'No AI use'},
];

export type IdentityState = {kind:'checking'|'conflict'|'unavailable'} | {kind:'known'|'required';value:SellerLegalIdentity};

export const STANDARD_SELLER_SUMMARY = `Not the contract — read the full licence before choosing it.
You remain the owner and licensor of the delivered dataset version.
The buyer may use it internally and commercialise models, outputs and derived work that do not expose or reconstruct the raw data.
The buyer may not redistribute or resell the dataset itself, and AI/ML training follows your displayed switch.
You promise that you have the rights, sourced the data lawfully and stated the listing facts accurately. If the data includes personal data, you also promise that you have a lawful basis to sell and transfer it, hold the consent and provenance records the law requires, and disclose any sensitive personal data in the listing.
A material mismatch reported within seven days is remedied by fix or refund; liability is capped as the full licence states.
ai.market is not a party and gives no legal advice; New York law governs.`;

export const CUSTOM_NOTICE = "The seller's own terms. ai.market did not write these; review them before you accept. The separate ai.market AI-Training Rider and Marketplace Listing Covenant also form part of your record. ai.market is not a party and gives no legal advice.";

export default function SellerLicenseSelection({value, onChange, disabled = false,onIdentityStateChange,onLegalDirtyChange,legalIdentityEnabled=false,evaluationOnlyEnabled=false}: {
  value: LicenseSelection; onChange: (value: LicenseSelection) => void; disabled?: boolean;
  onIdentityStateChange?:(state:IdentityState)=>void;onLegalDirtyChange?:(dirty:boolean)=>void;legalIdentityEnabled?:boolean; evaluationOnlyEnabled?:boolean;
}) {
  const [legalState,setLegalState]=useState<IdentityState>({kind:'checking'});
  const [legalName,setLegalName]=useState('');
  const [country,setCountry]=useState('');
  const [editingLegal,setEditingLegal]=useState(false);
  const [savingLegal,setSavingLegal]=useState(false);
  const [legalError,setLegalError]=useState('');
  const current=useRef({value,onChange,onIdentityStateChange});
  current.current={value,onChange,onIdentityStateChange};
  const account=useAuthStore(authSessionIdentity);
  const signerEdited=useRef(false);
  const needsSigner=(!legalIdentityEnabled||legalState.kind==='known')&&
    !value.seller_acceptance.signer_name&&!value.seller_acceptance.signer_title&&!value.seller_acceptance.authority_confirmed;
  useEffect(()=>{
    if(!account||!needsSigner||signerEdited.current)return;
    const owner=authSessionOwner();
    const controller=new AbortController();
    void readLatestSellerSigner(controller.signal).then(signer=>{
      if(!signer||controller.signal.aborted||signerEdited.current||!isAuthSessionOwner(owner)||
          authSessionIdentity(useAuthStore.getState())!==account)return;
      const {value:selection,onChange:change}=current.current;
      const acceptance=selection.seller_acceptance;
      if(acceptance.signer_name||acceptance.signer_title||acceptance.authority_confirmed)return;
      change({...selection,seller_acceptance:{...signer,authority_confirmed:false}});
    }).catch(()=>{ /* Signer details can be entered manually. */ });
    return()=>controller.abort();
  },[account,needsSigner]);
  const mounted=useRef(true);
  const setIdentityState=(state:IdentityState)=>{if(mounted.current){setLegalState(state);current.current.onIdentityStateChange?.(state);}};
  const applyIdentity=(result:SellerLegalIdentity)=>{
    setIdentityState({kind:result.status,value:result});
    setLegalName(result.legal_name??'');setCountry(result.jurisdiction??'');setEditingLegal(false);
    const selection=current.current.value;
    const version=result.status==='known'?result.version:undefined;
    if(selection.identity_version!==version)
      current.current.onChange({...selection,identity_version:version,seller_acceptance:{...selection.seller_acceptance,authority_confirmed:false}});
  };
  async function checkIdentity(){
    setIdentityState({kind:'checking'});setLegalError('');
    try {
      let refreshFailed:unknown;
      try {await refreshSellerLegalIdentity();} catch(error){refreshFailed=error;}
      // GET is authoritative even when refresh failed: a stored row remains usable during a Stripe outage.
      const result=await getSellerLegalIdentity();
      if(refreshFailed && result.status!=='known') throw refreshFailed;
      applyIdentity(result);
      if(refreshFailed) setLegalError('We could not refresh your Stripe details right now. Your saved legal details are still available.');
    } catch(error){
      const kind=legalIdentityFailure(error);
      setIdentityState({kind:kind==='conflict'?'conflict':'unavailable'});
    }
  }
  useEffect(()=>{mounted.current=true;if(legalIdentityEnabled)void checkIdentity();return()=>{mounted.current=false;};},[legalIdentityEnabled]);
  async function saveLegal(){
    if(legalState.kind!=='required'&&legalState.kind!=='known')return;
    if(legalState.kind==='known'&&legalState.value.seller_editable!==true)return;
    if(!legalName.trim()||!country||legalName.trim().length>255)return;
    setSavingLegal(true);setLegalError('');
    try {
      await saveSellerLegalIdentity(legalName.trim(),country,legalState.value.version??0);
      applyIdentity(await getSellerLegalIdentity());
    } catch(error){
      const kind=legalIdentityFailure(error);
      if(kind==='conflict')setIdentityState({kind:'conflict'});
      else if(kind==='unavailable')setIdentityState({kind:'unavailable'});
      else if(kind==='invalid')setLegalError('Check the legal name and country');
      else {
        setLegalError((kind==='required'?'Your legal name and country are not saved. Check them and try again.':'Your legal details could not be changed. They may already be used in a licence acceptance. Contact support if they need correction.'));
      }
    } finally {setSavingLegal(false);}
  }
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [customPreview,setCustomPreview]=useState<{id:string;title:string;text:string}|null>(null);
  const verifiedTitles = useRef(new Map<string, string>());
  const submissionVersion = useRef(0);
  const identity = value.seller_acceptance;
  const stale = !isCurrentLicenseSelection(value);
  const evaluationOnly = value.ai_use_mode === AI_USE_MODE_EVALUATION_ONLY;
  const invalidMode = hasEvaluationOnlySelection(value) && (!evaluationOnlyEnabled || !evaluationOnly ||
    value.ai_training !== false || (value.kind === 'standard' ? value.version !== '1.1' : value.version !== '1'));
  const stock = useEvaluationOnlyStockVerification(value, evaluationOnlyEnabled && !invalidMode);
  const evaluationOnlyUnavailable = hasEvaluationOnlySelection(value) && !evaluationOnlyEnabled;
  const updateIdentity = (field: 'signer_name' | 'signer_title' | 'authority_confirmed', next: string | boolean) => {
    if(field!=='authority_confirmed')signerEdited.current=true;
    onChange({...value, seller_acceptance: {...identity, [field]: next}});
  };
  const invalidateCustom = (changes: Partial<LicenseSelection> = {}) => {
    submissionVersion.current += 1;
    setCustomPreview(null);
    setSubmitError('');
    onChange({...value, ...changes, license_document_id: null, license_sha256: '',
      seller_acceptance: {...identity, authority_confirmed: false}});
  };
  const currentAiUseMode: AiUseMode = aiUseModeFromSelection(value);
  const chooseKind = (kind: LicenseSelection['kind']) => {
    if (invalidMode) return;
    submissionVersion.current += 1;
    setCustomPreview(null);
    setSubmitError('');
    const invalidatedIdentity={...identity,authority_confirmed:false};
    // Keep the verified legal identity version across licence-kind changes; only authority is re-confirmed.
    if (kind === 'standard') onChange({...createStandardSelection(value.ai_training, value.ai_use_mode), seller_acceptance: invalidatedIdentity,
      ...(value.identity_version === undefined ? {} : {identity_version: value.identity_version})});
    else onChange({...value, kind: 'custom', version: evaluationOnly ? '1' : '1.0', covenant_version: CURRENT_COVENANT_VERSION, covenant_sha256: LICENSE_HASHES.covenant, license_document_id: null, license_sha256: '',
      rider_sha256: riderLicenseHash(value.ai_training, value.ai_use_mode),seller_acceptance:invalidatedIdentity});
  };
  const setAiUseMode = (mode: AiUseMode) => {
    if (mode === AI_USE_MODE_EVALUATION_ONLY && !evaluationOnlyEnabled) {
      setSubmitError(LICENSE_SELECTION_INVALID);
      return;
    }
    const aiTraining = mode === 'ai_training_allowed';
    const nextAiUseMode = mode === AI_USE_MODE_EVALUATION_ONLY ? AI_USE_MODE_EVALUATION_ONLY : undefined;
    const baseWithoutMode: LicenseSelection = {...value};
    delete baseWithoutMode.ai_use_mode;
    const modePatch = nextAiUseMode ? {ai_use_mode: nextAiUseMode} : {};
    if (value.kind === 'standard') {
      const targetVersion = nextAiUseMode ? CURRENT_STANDARD_VERSION : value.version;
      onChange({
        ...baseWithoutMode,
        ...modePatch,
        version: targetVersion,
        ...(nextAiUseMode ? {
          covenant_code: 'marketplace-listing' as const, covenant_version: CURRENT_COVENANT_VERSION,
          covenant_sha256: LICENSE_HASHES.covenant, license_document_id: null, rider_sha256: null,
        } : {}),
        ai_training: aiTraining,
        license_sha256: standardLicenseHash(targetVersion, aiTraining, nextAiUseMode),
        seller_acceptance: {...identity, authority_confirmed: false},
      });
    } else {
      submissionVersion.current += 1;
      setCustomPreview(null);
      setSubmitError('');
      onChange({
        ...baseWithoutMode,
        ...modePatch,
        ai_training: aiTraining,
        version: nextAiUseMode ? '1' : '1.0',
        license_document_id: null,
        license_sha256: '',
        rider_sha256: riderLicenseHash(aiTraining, nextAiUseMode),
        seller_acceptance: {...identity, authority_confirmed: false},
      });
    }
  };
  async function submit() {
    if (invalidMode) return;
    const version = ++submissionVersion.current;
    setSubmitting(true); setSubmitError(''); setCustomPreview(null);
    const submittedTitle = title;
    const submittedText = text;
    const submittedTraining = value.ai_training;
    const submittedMode = value.ai_use_mode;
    try {
      const result = await submitCustomLicenseText(submittedTitle, submittedText, submittedTraining, submittedMode);
      if (version !== submissionVersion.current) return;
      setCustomPreview({id:result.id,title:result.title,text:result.text});
      verifiedTitles.current.set(JSON.stringify([result.text, submittedTraining, submittedMode ?? null]), result.title);
      onChange({...value, kind: 'custom', version: submittedMode ? '1' : '1.0', license_document_id: result.id,
        license_sha256: result.license_sha256, rider_sha256: riderLicenseHash(submittedTraining, submittedMode),
        covenant_version: CURRENT_COVENANT_VERSION, covenant_sha256: LICENSE_HASHES.covenant, seller_acceptance: {...identity, authority_confirmed: false}});
    } catch (error) {
      if (version !== submissionVersion.current) return;
      const code = (error as {response?: {data?: {detail?: {code?: string}}}})?.response?.data?.detail?.code ??
        (error instanceof Error ? error.message : undefined);
      const storedTitle = verifiedTitles.current.get(JSON.stringify([canonicalizeCustomText(submittedText), submittedTraining, submittedMode ?? null]));
      const messages: Record<string,string> = {
        LICENSE_SIZE_INVALID: 'Enter nonempty terms of at most 65,536 Unicode characters.',
        LICENSE_DOCUMENT_INVALID: `The licence was refused. Check the title and characters.${storedTitle && storedTitle !== submittedTitle.trim() ? ` A previously verified submission used title “${storedTitle}” for the same terms and training choice.` : ''}`,
        LICENSE_LANGUAGE_NOT_ENGLISH: 'Use English terms with at least 200 letters.',
        LICENSE_SECRET_DETECTED: 'Remove secrets or credentials from the terms.',
        LICENSE_PROHIBITED_TERMS: 'Remove terms that conflict with marketplace rules.',
        LICENSE_TEXT_INVALID_UTF8: 'The licence text is not valid UTF-8.',
      };
      setSubmitError(licenseSelectionInvalid(error) ? LICENSE_SELECTION_INVALID : messages[code ?? ''] ?? 'The custom licence could not be submitted or verified. Please try again.');
    } finally { if (version === submissionVersion.current) setSubmitting(false); }
  }
  const [customPreviewUrl,setCustomPreviewUrl]=useState('');
  useEffect(()=>{
    if(!customPreview){setCustomPreviewUrl('');return;}
    const url=URL.createObjectURL(new Blob([customPreview.text],{type:'text/plain;charset=utf-8'}));setCustomPreviewUrl(url);
    return()=>URL.revokeObjectURL(url);
  },[customPreview]);
  const knownLegal=legalState.kind==='known'&&legalState.value.status==='known'?legalState.value:null;
  const known=!legalIdentityEnabled||knownLegal!==null;
  const legalIdentityHintId=useId();
  const showLegalIdentityHint=legalIdentityEnabled&&legalState.kind==='required'&&!disabled&&!submitting;
  const legalChanged=legalState.kind==='required'?Boolean(legalName.trim()||country):Boolean(knownLegal&&(legalName.trim()!==knownLegal.legal_name||country!==knownLegal.jurisdiction));
  const legalDirty=Boolean(knownLegal&&editingLegal&&legalChanged);
  useEffect(()=>{onLegalDirtyChange?.(legalDirty);},[legalDirty,onLegalDirtyChange]);
  const standardPath = invalidMode ? undefined : licenseDocumentPath('standard', value.ai_training,
    value.kind === 'standard' ? value.version : CURRENT_STANDARD_VERSION, value.ai_use_mode);
  const riderPath = invalidMode ? undefined : licenseDocumentPath('rider', value.ai_training, '1.0', value.ai_use_mode);
  return <div className="space-y-4">
    {legalIdentityEnabled&&<section aria-label="Legal details for the licence" className="space-y-3 rounded-xl border border-gray-200 bg-white p-5">
      {legalState.kind==='checking'&&<p role="status">Checking your legal details…</p>}
      {knownLegal&&<><p>Legal name on the licence: {knownLegal.legal_name} ({knownLegal.jurisdiction})</p><p className="text-sm text-gray-600">{knownLegal.source==='stripe_connect'?'from your Stripe account':'saved by you'}</p></>}
      {knownLegal?.seller_editable===true&&!editingLegal&&<button type="button" className="text-sm text-indigo-700 underline" onClick={()=>setEditingLegal(true)}>Edit legal details</button>}
      {(legalState.kind==='required'||knownLegal?.seller_editable===true&&editingLegal)&&<div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium">Legal name<input aria-label="Legal name" value={legalName} maxLength={255} onChange={event=>setLegalName(event.target.value)} className="mt-2 block w-full rounded-lg border border-gray-300 px-3 py-2" /></label>
        <label className="text-sm font-medium">Country<CountrySelect aria-label="Country" value={country} onChange={setCountry} className="mt-2 block w-full rounded-lg border border-gray-300 px-3 py-2" /></label>
        {legalChanged&&<div className="sm:col-span-2"><button type="button" disabled={savingLegal||disabled||!legalName.trim()||!country} onClick={()=>void saveLegal()} className="rounded-lg bg-indigo-700 px-4 py-2 text-sm text-white disabled:opacity-50">{savingLegal?'Saving legal details…':'Save legal details'}</button></div>}
      </div>}
      {legalState.kind==='required'&&<p role="status" className="text-sm text-amber-900">Your legal name and country are not saved. Save them before saving the licence choice or publishing.</p>}
      {legalState.kind==='conflict'&&<p role="alert">Your legal details need a quick check by our support team before you can publish. <a className="underline" href={LEGAL_IDENTITY_SUPPORT_PATH}>Contact support</a></p>}
      {legalState.kind==='unavailable'&&<p role="alert">We could not check your legal details right now. <button type="button" className="underline" onClick={()=>void checkIdentity()}>Retry</button></p>}
      {legalError&&<p role="alert" className="text-sm text-red-800">{legalError}</p>}
    </section>}
  <fieldset disabled={disabled || submitting || !known || evaluationOnlyUnavailable} aria-describedby={showLegalIdentityHint ? legalIdentityHintId : undefined} className="space-y-5 rounded-xl border border-gray-200 bg-white p-5 disabled:[&_:is(input,select,textarea,button):disabled]:cursor-not-allowed disabled:[&_:is(input,select,textarea,button):disabled]:opacity-50">
    <legend className="px-1 text-lg font-semibold text-gray-900">How can buyers use this data?</legend>
    {showLegalIdentityHint&&<p id={legalIdentityHintId} className="text-sm text-amber-900">Save your legal name and country first to sign a licence</p>}
    {invalidMode && <p role="alert" className="text-sm text-red-800">{LICENSE_SELECTION_INVALID}</p>}
    {stock.failed && <p role="alert" className="text-sm text-red-800">The licence documents could not be verified.</p>}
    {stale && !invalidMode && <p role="alert">This saved licence selection is out of date. Re-select the licence and covenant at the current version, then sign again. <button type="button" onClick={() => chooseKind(value.kind)}>Re-select at current version</button></p>}
    <div className="grid gap-4 sm:grid-cols-2">
      <label className={`rounded-xl border p-4 ${value.kind === 'standard' ? 'border-indigo-500 bg-indigo-50' : 'border-gray-200'}`}>
        <span className="flex items-center gap-2 font-semibold"><input type="radio" disabled={invalidMode} name="listing-license-kind" checked={value.kind === 'standard'} onChange={() => chooseKind('standard')} />Standard <span className="text-xs font-medium text-indigo-700">Recommended</span>{standardPath && <a className="text-sm font-medium text-indigo-700 underline" href={standardPath} target="_blank" rel="noopener noreferrer" onClick={event=>event.stopPropagation()}>Read licence</a>}</span>
        <span className="mt-2 block text-sm text-gray-600">Balanced ai.market terms. Buyers may not redistribute or resell the dataset.</span>
      </label>
      <label className={`rounded-xl border p-4 ${value.kind === 'custom' ? 'border-indigo-500 bg-indigo-50' : 'border-gray-200'}`}>
        <span className="flex items-center gap-2 font-semibold"><input type="radio" disabled={invalidMode} name="listing-license-kind" checked={value.kind === 'custom'} onChange={() => chooseKind('custom')} />My own licence</span>
        <span className="mt-2 block text-sm text-gray-600">Type or paste your own English licence terms.</span>
      </label>
    </div>
    {evaluationOnlyEnabled ? <fieldset className="space-y-2 rounded-lg border border-gray-200 p-4">
      <legend className="px-1 text-sm font-semibold text-gray-900">AI and machine learning use</legend>
      {AI_USE_OPTIONS.map(({mode, label}) => <label key={mode} className="flex items-center gap-3 text-sm text-gray-900">
        <input type="radio" name="listing-ai-use-mode" checked={!invalidMode && currentAiUseMode === mode}
          onChange={() => setAiUseMode(mode)} className="h-4 w-4 accent-indigo-700" />
        {label}
      </label>)}
    </fieldset> : !evaluationOnlyUnavailable && <label className="flex items-center justify-between gap-4 rounded-lg border border-gray-200 p-4 text-sm font-medium text-gray-900">
      <span>Allow AI/ML training <span className="block text-xs font-normal text-gray-500">{value.ai_training ? 'Allow' : 'Do not allow'}</span></span>
      <input aria-label="Allow AI/ML training" type="checkbox" checked={value.ai_training}
        onChange={event => setAiUseMode(event.target.checked ? 'ai_training_allowed' : 'no_ai_training')} className="h-5 w-5 accent-indigo-700" />
    </label>}
    {evaluationOnly && <p className="text-sm leading-6 text-gray-700">{EVALUATION_ONLY_SELLER_SUMMARY}</p>}
    {value.kind === 'custom' && <div className="space-y-3">
      <p className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">{CUSTOM_NOTICE}</p>
      <label className="block text-sm font-medium text-gray-900">Licence title
        <input aria-label="Licence title" value={title} onChange={event => {setTitle(event.target.value); invalidateCustom();}} className="mt-2 block w-full rounded-lg border border-gray-300 px-3 py-2" />
      </label>
      <CustomLicenseEditor text={text} onChange={next=>{setText(next); invalidateCustom();}} />
      <p role="status" className="text-xs text-gray-600">{(text ? Array.from(canonicalizeCustomText(text)).length : 0).toLocaleString()} / {MAX_CUSTOM_LICENSE_CODEPOINTS.toLocaleString()} Unicode characters after normalization</p>
      <p className="text-xs text-gray-600">Use English terms with at least 200 letters. Do not include passwords, private keys or terms that conflict with marketplace rules. Your text is stored as plain text.</p>
      {(title.trim()||text.trim())&&!(customPreview?.title===title&&customPreview.text===canonicalizeCustomText(text))&&<button type="button" disabled={!title.trim() || !text.trim() || Array.from(canonicalizeCustomText(text)).length > MAX_CUSTOM_LICENSE_CODEPOINTS || customPreview?.title===title && customPreview.text===canonicalizeCustomText(text)} onClick={() => void submit()} className="rounded-lg bg-indigo-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">Save custom licence text</button>}
      {!title.trim()||!text.trim()?<p className="text-xs text-gray-600">Enter a title and licence text to save it.</p>:Array.from(canonicalizeCustomText(text)).length>MAX_CUSTOM_LICENSE_CODEPOINTS?<p className="text-xs text-red-800">Shorten the licence text before saving.</p>:customPreview?.title===title&&customPreview.text===canonicalizeCustomText(text)?<p className="text-xs text-green-800">Custom licence text saved.</p>:null}
      {customPreview?.id === value.license_document_id && <section aria-label="Verified custom licence preview" className="rounded-lg border border-green-300 p-4"><h3 className="font-medium">{customPreview.title}</h3><p role="status" className="text-sm text-green-800">Custom licence text saved and verified.</p><div className="mt-3 max-h-96 overflow-auto"><CustomLicenseMarkdown text={customPreview.text}/></div></section>}
      {submitError && <p role="alert" className="text-sm text-red-800">{submitError}</p>}
    </div>}
    {!evaluationOnly && <details className="rounded-lg border border-gray-200 p-4">
      <summary className="cursor-pointer font-medium text-indigo-700">Read the summary and full terms</summary>
      <p className="mt-3 whitespace-pre-line text-sm leading-6 text-gray-700">{value.kind === 'standard' ? STANDARD_SELLER_SUMMARY : CUSTOM_NOTICE}</p>
      {value.kind==='custom'&&customPreview?.id===value.license_document_id&&<div className="mt-3 max-h-96 overflow-auto"><CustomLicenseMarkdown text={customPreview.text}/></div>}
    </details>}
    <div className="flex flex-wrap gap-4 text-sm">{value.kind==='standard'?<LicenseReadingDialog label="Read full licence" href={standardPath} text={standardPath ? stock.texts?.[standardPath] : undefined}/>:customPreview?.id===value.license_document_id?<LicenseReadingDialog label="Read full licence" href={customPreviewUrl} text={customPreview.text} customMarkdown/>:<span>Save your custom licence text first to read the verified full licence.</span>}
      {value.kind==='custom'&&<LicenseReadingDialog label="Read AI-Training Rider" href={riderPath} text={riderPath ? stock.texts?.[riderPath] : undefined} />}
      <LicenseReadingDialog label="Read Marketplace Listing Covenant" href={licenseDocumentPath('covenant',undefined,value.covenant_version)} /></div>
    <div className="grid gap-4 sm:grid-cols-2">
      <label className="text-sm font-medium text-gray-900">Signer full name<input aria-label="Signer full name" value={identity.signer_name} onChange={event => updateIdentity('signer_name', event.target.value)} className="mt-2 block w-full rounded-lg border border-gray-300 px-3 py-2" /></label>
      <label className="text-sm font-medium text-gray-900">Signer title<input aria-label="Signer title" value={identity.signer_title} onChange={event => updateIdentity('signer_title', event.target.value)} className="mt-2 block w-full rounded-lg border border-gray-300 px-3 py-2" /></label>
    </div>
    <label className="flex items-start gap-3 text-sm leading-6 text-gray-700"><input aria-label="Confirm covenant and authority" type="checkbox" checked={identity.authority_confirmed && !stale} disabled={stale || invalidMode || !stock.ready || value.kind === 'custom' && !value.license_document_id} onChange={event => updateIdentity('authority_confirmed', event.target.checked)} className="mt-1 h-4 w-4 accent-indigo-700" /><span>{COVENANT_CONFIRMATION}</span></label>
    {value.kind==='custom'&&!value.license_document_id&&<p className="text-xs text-gray-600">Save your custom licence text before confirming.</p>}
  </fieldset></div>;
}
