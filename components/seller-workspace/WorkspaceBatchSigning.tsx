'use client';
import { useEffect, useRef, useState } from 'react';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import { useSellerSwitches, type SellerSwitchReport } from '@/hooks/useSellerSwitches';
import { nativeClient, nativeSession } from '@/api/connector-seller-settings';
import {
  aiUseModeDisplaySummary, COVENANT_CONFIRMATION, evaluationOnlyStockDocuments, hasEvaluationOnlySelection,
  isCompleteLicenseSelection, isCurrentLicenseSelection, licenseSelectionInvalid, LICENSE_SELECTION_INVALID,
  standardLicenseHash, type LicenseSelection,
} from '@/api/listingLicenses';
import {covenantLicenseHash, evaluationOnlyLicenceEnabled, fetchVerifiedStockLicense, licenseDocumentPath, type StockLicenseDocument} from '@/lib/licenseStock';
import {canonicalizeCustomText, sha256, verifyCustomText} from '@/lib/customLicenseVerification';
import {EVALUATION_ONLY_SELLER_SUMMARY} from '@/lib/evaluationOnlyLicenceCopy';
import {getSellerWorkspaceCapabilities} from '@/api/sellerWorkspace';
import { readSigningInstruments, signInstruments, type SigningInstrument, type SigningRequest, type PreparationView } from '@/api/seller-batch-signing';
import NativeSellerAuth from '@/components/NativeSellerAuth';
import CustomLicenseMarkdown from '@/components/CustomLicenseMarkdown';

function stockPaths(selection: LicenseSelection): string[] | undefined {
  if (hasEvaluationOnlySelection(selection)) {
    return evaluationOnlyStockDocuments(selection)?.map(document => document.path);
  }
  const {kind, version, ai_training, covenant_version} = selection;
  return [
    kind === 'standard' ? licenseDocumentPath('standard', ai_training, version) :
      licenseDocumentPath('rider', ai_training, '1.0'),
    licenseDocumentPath('covenant', undefined, covenant_version),
  ];
}

export default function WorkspaceBatchSigning({preparation,onSigned}:{preparation?: SigningInstrument;onSigned?:(rows:PreparationView[])=>void}) {
  const switches = useSellerSwitches(); const sessionIdentity = useAuthStore(authSessionIdentity);
  if (!sessionIdentity) return <p role="status">Licence signing is currently unavailable.</p>;
  const mode = switches?.profiles?.openai?.seller_mode;
  return <>
    {mode && <p>ChatGPT seller tools: {mode === 'full' ? 'Full.' : `${mode === 'fallback' ? 'Limited mode' : 'Paused'} (publishing and signing stay available here on ai.market).`}</p>}
    <BatchSigningScreen key={JSON.stringify([sessionIdentity,preparation?.id,preparation?.coverage_hash])} switches={switches ?? {seller:false,bulk:false,effects:false}} preparation={preparation} onSigned={onSigned} />
  </>;
}
export function BatchSigningScreen({ switches, preparation, onSigned }: { switches: SellerSwitchReport; preparation?: SigningInstrument; onSigned?:(rows:PreparationView[])=>void }) {
  const [ids, setIds] = useState(''); const [instruments, setInstruments] = useState<SigningInstrument[]>([]);
  const [texts, setTexts] = useState<Record<string, string>>({}); const [consent, setConsent] = useState(false);
  const [verifiedCustom, setVerifiedCustom] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>(null); const [done, setDone] = useState(false);
  const request = useRef<SigningRequest | null>(null); const active = useRef(true);
  const action = useRef<AbortController | null>(null);
  useEffect(() => { active.current = true; return () => { active.current = false; action.current?.abort(); }; }, []);
  const load = async (preloaded?: SigningInstrument) => {
    if (busy) return;
    setBusy(true); setError(null); setInstruments([]); setTexts({}); setVerifiedCustom({}); setConsent(false); setDone(false); request.current = null;
    try {
      const rows = preloaded ? [preloaded] : await readSigningInstruments(ids.split(/\s+/).filter(Boolean));
      if (!active.current) return;
      setInstruments(rows);
      const session = nativeSession();
      const evaluationOnly = rows.some(row => hasEvaluationOnlySelection(row.license_selection));
      if (evaluationOnly && !evaluationOnlyLicenceEnabled(await getSellerWorkspaceCapabilities().catch(() => null))) {
        throw new Error('LICENSE_SELECTION_INVALID');
      }
      const paths = new Map<string, StockLicenseDocument | null>();
      for (const {license_selection: selection} of rows) {
        if (!isCurrentLicenseSelection(selection)) throw new Error('LICENSE_ACCEPTANCE_STALE');
        if (hasEvaluationOnlySelection(selection)) {
          const documents = evaluationOnlyStockDocuments(selection);
          if (!documents || !isCompleteLicenseSelection(selection)) throw new Error('LICENSE_SELECTION_INVALID');
          for (const document of documents) paths.set(document.path, document);
        } else {
          if (selection.kind !== 'standard' || selection.license_sha256 !== standardLicenseHash(selection.version, selection.ai_training) ||
              selection.covenant_sha256 !== covenantLicenseHash(selection.covenant_version)) {
            throw new Error('FULL_INSTRUMENT_UNAVAILABLE');
          }
          const documents = stockPaths(selection);
          if (!documents) throw new Error('FULL_INSTRUMENT_UNAVAILABLE');
          for (const path of documents) if (!paths.has(path)) paths.set(path, null);
        }
      }
      const loaded = await Promise.all([...paths].map(async ([path, document]) => {
        if (document) return [path, await fetchVerifiedStockLicense(document)] as const;
        const {data} = await nativeClient.get(`${path}?format=json`, {headers: session.headers});
        if (typeof data?.full_text !== 'string' || !data.full_text.trim()) throw new Error('FULL_INSTRUMENT_UNAVAILABLE');
        return [path, data.full_text] as const;
      }));
      if (nativeSession().token !== session.token) throw new Error('SESSION_CHANGED');
      if (active.current) setTexts(Object.fromEntries(loaded));
    } catch(e) { if (active.current) setError(e); } finally { if (active.current) setBusy(false); }
  };
  const loadedPreparation = useRef<SigningInstrument | null>(null);
  const enabled = switches.seller && switches.bulk && switches.effects;
  // Revalidation may temporarily hide the screen, but must retain the displayed action.
  useEffect(() => {
    if (preparation && enabled && loadedPreparation.current !== preparation && !busy) {
      loadedPreparation.current = preparation;
      void load(preparation);
    }
  }, [preparation, enabled]);
  const ready = switches.seller && switches.bulk && switches.effects && !error && (preparation ? instruments[0]===preparation : consent)
    && instruments.length > 0 && instruments.length <= 50
    && instruments.every(({id, status, signing_required, license_selection: selection}) =>
      status === 'prepared' && signing_required && isCurrentLicenseSelection(selection) &&
      selection.seller_acceptance.authority_confirmed &&
      (selection.kind === 'standard' || !!verifiedCustom[id]) &&
      stockPaths(selection)?.every(path => !!texts[path]));
  const detail = (error as {response?: {data?: {detail?: string | {code?: string}}}})?.response?.data?.detail;
  const stale = instruments.some(i => !isCurrentLicenseSelection(i.license_selection)) ||
    (error instanceof Error && error.message === 'LICENSE_ACCEPTANCE_STALE') ||
    (typeof detail === 'string' ? detail : detail?.code) === 'LICENSE_ACCEPTANCE_STALE';
  const sign = async () => {
    if (stale || !ready || busy || done || !switches.effects) return;
    setBusy(true); setError(null);
    const controller = new AbortController(); action.current = controller;
    try {
      if (instruments.some(row => hasEvaluationOnlySelection(row.license_selection)) &&
          !evaluationOnlyLicenceEnabled(await getSellerWorkspaceCapabilities().catch(() => null))) {
        throw new Error('LICENSE_SELECTION_INVALID');
      }
      if (controller.signal.aborted) return;
      request.current ??= { request_id: crypto.randomUUID(), csrf: nativeSession().csrf,
        instruments: instruments.map(i => ({ preparation_id: i.id, coverage_hash: i.coverage_hash, selection: i.license_selection })) };
      request.current.csrf = nativeSession().csrf;
      const rows = await signInstruments(request.current, controller.signal); if (active.current) {setDone(true);onSigned?.(rows);}
    } catch(e) { if (active.current) setError(e); } finally { if (active.current) setBusy(false); }
  };
  if (!enabled) return <><p role="status">Licence signing is currently unavailable.</p>{!!error&&<p role="alert">Licence signing could not be confirmed. Refresh and review again before signing.</p>}</>;
  return <section aria-label="Workspace batch licence signing" className="space-y-4 rounded-xl border bg-white p-6">
    <h2 className="text-xl font-semibold">Sign your licence</h2>
    <p>{preparation ? 'Sign the saved licence choice for this listing.' : 'Read each licence and covenant below, then confirm and sign the batch.'} Signing saves the signature. Nothing is published by signing.</p>
    {!preparation && <><label>Listing preparation IDs (one per line)<textarea className="block w-full rounded border p-2" value={ids} disabled={busy} onChange={e => { setIds(e.target.value); setInstruments([]); setTexts({}); setVerifiedCustom({}); setConsent(false); setDone(false); setError(null); request.current = null; }} /></label>
    <button type="button" className="rounded-lg bg-indigo-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-800 disabled:cursor-not-allowed disabled:bg-gray-300 disabled:text-gray-600" disabled={busy || !switches.effects} onClick={() => void load()}>Load licences</button></>}
    {(instruments.length > 50 || (!preparation && ids.split(/\s+/).filter(Boolean).length > 50)) && <p role="alert">You can sign up to 50 listings at once.</p>}
    {stale && <p role="alert">This saved licence choice is out of date. Go back to Choose a licence, choose the current licence and covenant, then prepare and sign again.</p>}
    {licenseSelectionInvalid(error) && <p role="alert">{LICENSE_SELECTION_INVALID}</p>}
    {error instanceof Error && error.message === 'FULL_INSTRUMENT_UNAVAILABLE' &&
      <p role="alert">The full licence documents could not be verified.</p>}
    {instruments.map((instrument, index) => {
      const selection = instrument.license_selection;
      const isEvaluationOnly = hasEvaluationOnlySelection(selection);
      const [instrumentPath, covenantPath] = stockPaths(selection) ?? [];
      return <section key={instrument.id} aria-label={`Licence ${index + 1}`} className="space-y-3 border-t pt-4">
        <h3>{selection.kind === 'standard' ? 'Standard licence' : 'Custom licence'}</h3>
        <p>Signer: {selection.seller_acceptance.signer_name} · {selection.seller_acceptance.signer_title}</p>
        <p>{isEvaluationOnly ? aiUseModeDisplaySummary(selection) : `AI/ML training: ${selection.ai_training ? 'Allowed' : 'Not allowed'}`}</p>
        {isEvaluationOnly && <p className="text-sm leading-6 text-gray-700">{EVALUATION_ONLY_SELLER_SUMMARY}</p>}
        {selection.kind === 'custom' && !isEvaluationOnly ?
          <p role="alert">The saved custom licence and rider cannot be fully displayed by this contract. Signing is disabled for the whole batch.</p> :
          <>
            {selection.kind === 'custom' && instrumentPath && texts[instrumentPath] &&
              <CustomTermsForSigning selection={selection} disabled={busy || done}
                onVerified={text => {setConsent(false); setVerifiedCustom(current => ({...current, [instrument.id]: text}));}} />}
            <h4>{selection.kind === 'standard' ? `Full licence (version ${selection.version})` : 'AI-Training Rider v1.0'}</h4>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap font-sans">{instrumentPath && texts[instrumentPath] || 'Full licence unavailable'}</pre>
            <h4>Marketplace Listing Covenant (version {selection.covenant_version})</h4>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap font-sans">{covenantPath && texts[covenantPath] || 'Covenant unavailable'}</pre>
          </>}
      </section>;
    })}
    {!preparation&&<label className="flex items-start gap-3"><input className="mt-1 h-4 w-4 shrink-0" type="checkbox" checked={consent} disabled={busy || done || stale || !instruments.length} onChange={e => setConsent(e.target.checked)} /><span>{COVENANT_CONFIRMATION}</span></label>}
    <button type="button" className="block rounded-lg bg-indigo-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-800 disabled:cursor-not-allowed disabled:bg-gray-300 disabled:text-gray-600" disabled={!ready || busy || done} onClick={() => void sign()}>{instruments.length === 1 ? 'Sign licence' : `Sign ${instruments.length} licences`}</button>
    {!preparation && !consent && !done && instruments.length > 0 && <p className="text-sm text-gray-600">Tick the box above to sign.</p>}
    {done && <p role="status">Licence signed. Your listing is not published yet. Go back to the review step and publish when ready.</p>}
    {!switches.effects && <p>Seller effects are off. Signing is unavailable.</p>}
    <NativeSellerAuth error={stale || licenseSelectionInvalid(error) ? null : error} />
  </section>;
}


// Preparations carry the saved Custom digest and document ID. The seller supplies
// the canonical terms for reading without a second upload or a new binding.
function CustomTermsForSigning({selection, disabled, onVerified}: {
  selection: LicenseSelection; disabled: boolean; onVerified: (text: string) => void;
}) {
  const [input, setInput] = useState('');
  const [result, setResult] = useState<{text: string | null}>();
  const [busy, setBusy] = useState(false);

  async function verify() {
    setBusy(true);
    try {
      const bytes = new TextEncoder().encode(canonicalizeCustomText(input));
      const text = await verifyCustomText(bytes, await sha256(bytes), selection.license_sha256, false, selection.ai_use_mode);
      setResult({text});
      onVerified(text ?? '');
    } catch {
      setResult({text: null});
      onVerified('');
    } finally {setBusy(false);}
  }
  return <div className="space-y-2">
    <label className="block text-sm">Paste the saved Custom licence text
      <textarea className="block w-full rounded border p-2" value={input} disabled={busy || disabled}
        onChange={event => {setInput(event.target.value); setResult(undefined); onVerified('');}} />
    </label>
    <button type="button" className="underline" disabled={busy || disabled || !input.trim()}
      onClick={() => void verify()}>Verify saved Custom licence text</button>
    {result?.text && <div aria-label="Verified Custom licence text" className="max-h-96 overflow-auto">
      <CustomLicenseMarkdown text={result.text} />
    </div>}
    {result?.text === null && <p role="alert">The text does not match the saved Custom licence.</p>}
  </div>;
}
