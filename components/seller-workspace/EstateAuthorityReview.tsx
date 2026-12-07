'use client';

import {useEffect, useRef, useState, type ReactNode} from 'react';
import Link from 'next/link';
import ReactMarkdown from 'react-markdown';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {EstateHashDetails} from '@/components/orders/PurchaseEvidence';
import {ESTATE_ATTESTATION, type EstateSample} from '@/api/listingAuthority';
import {changeEstateMandate, getSellerWorkspaceCapabilities, SAMPLE_MAX_FILE_BYTES, uploadEstateSample, type AuthorityReview, type EstateReconfirmationReceipt} from '@/api/sellerWorkspace';
import {sessionLifecycle} from '@/api/connector-seller-settings';
import {saveEstateTerms, type SavedListingDraft} from '@/api/sellerListingDraft';
import {readSellerCategories, type SellerCategory} from '@/api/sellerListingSource';
import {getSellerLegalIdentity, saveSellerLegalIdentity, LEGAL_IDENTITY_SUPPORT_PATH, type SellerLegalIdentity} from '@/api/sellerLegalIdentity';
import CountrySelect from '@/components/CountrySelect';
import {createStandardSelection, COVENANT_CONFIRMATION, isSignableLicenseSelection, licenseDocumentPath} from '@/api/listingLicenses';
import {estateMessage, validateEstateCard} from '@/lib/vectoraizHandoff';

const primary = 'rounded bg-indigo-700 px-3 py-2 text-white disabled:opacity-50';
const fallback = '/support';

export function EstateEditLink({renew = false}: {renew?: boolean}) {
  return <div>
    <p>{renew ? 'Open vectorAIz and review the renewed mandate. If the app does not open, launch it and reopen the saved review.' :
      'This text was reviewed in vectorAIz. Open vectorAIz to edit it and review the listing again.'}</p>
    <Link href={fallback} className="underline">{renew ? 'Renew in vectorAIz' : 'Edit in vectorAIz'}</Link>
  </div>;
}

const categoryLabels: Record<string, string> = {
  person: 'Names', email: 'Email addresses', phone: 'Phone numbers', national_id: 'National IDs', iban: 'IBANs', address: 'Addresses',
};

export function EstateCardView({fields}: {fields: Record<string, unknown>}) {
  let card;
  try { card = validateEstateCard(fields.estate_card); }
  catch { return <p role="status">We could not verify the data card. Refresh the listing to try again.</p>; }
  const lines: [string, ReactNode][] = [
    ['Source', <ReactMarkdown disallowedElements={['img']} key="source">{card.source_description}</ReactMarkdown>],
    ['Documents', card.document_count], ['Tables', card.table_count], ['Derived bytes', card.derived_bytes],
    ['Reviewed start date', card.date_from ?? ''],
    ['Reviewed end date', card.date_until ?? ''],
    ...(!card.date_from && !card.date_until ? [['Reviewed dates', 'No dates provided'] as [string, string]] : []),
    ['Source formats', card.formats.join(', ')],
    ['Personal data scan', card.scan_outcome === 'no_findings' ? 'No findings in scanned content' : 'Findings reviewed'],
    ['Finding categories', card.finding_categories.map(category => categoryLabels[category]).join(', ')],
    ['Findings', card.findings], ['Redactions', card.redactions], ['Exclusions', card.exclusions],
    ['Retained in the package', card.retentions],
    ['CSV formula protection', 'Values that could be read as formulas get an apostrophe at the start so spreadsheets treat them as text.'],
    ['CSV cells protected', card.csv_transform_count],
    ['Role', card.role], ['Authority statement', <ReactMarkdown disallowedElements={['img']} key="authority">{card.authority_statement}</ReactMarkdown>],
    ['Public sample', fields.sample_decision === 'standalone' && (fields.sample_name === 'sample.csv' || fields.sample_name === 'sample.txt')
      ? fields.sample_name : 'None'],
  ];
  return <section aria-label="Estate data card" className="space-y-3">
    <h3 className="font-semibold">Data card</h3>
    <ReactMarkdown disallowedElements={['img']}>{card.description}</ReactMarkdown>
    {typeof fields.seller_label === 'string' && <ReactMarkdown disallowedElements={['img']}>{fields.seller_label}</ReactMarkdown>}
    {typeof fields.display_text === 'string' && <ReactMarkdown disallowedElements={['img']}>{fields.display_text}</ReactMarkdown>}
    <dl>{lines.filter(([, value]) => value !== '').map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <p>{ESTATE_ATTESTATION}</p>
    <EstateHashDetails document={card.authority_document_sha256} zip={fields.estate_zip_sha256} />
  </section>;
}

export function EstatePrivateNames({value, onChange, disabled = false}: {value: string; onChange: (value: string) => void; disabled?: boolean}) {
  return <><label className="block">Names to keep private (one per line)
    <textarea className="block w-full rounded border" value={value} disabled={disabled} maxLength={16384} onChange={event => onChange(event.target.value)} />
  </label><p>These names stay in this browser.</p></>;
}

type StandaloneSample = Extract<EstateSample, {mode: 'standalone'}>;
// Keep cell state across decoded chunks. The back end independently validates the
// raw stream and its exact digest before recording a custody reference.
function csvSampleValidator() {
  let phase: 'start' | 'bare' | 'quoted' | 'closed' = 'start';
  let atFirstCharacter = true;
  let checkingPrefix = true;
  const fail = () => {throw new Error('AUTHORITY_SAMPLE_FORMAT');};
  function cellText(token: string) {
    if (!checkingPrefix) return;
    if (atFirstCharacter && /^[\t\r]/.test(token)) fail();
    atFirstCharacter = false;
    const value = token.replace(/^[\p{White_Space}\p{Cc}\p{Cf}]+/u, '');
    if (/^[=+@-]/.test(value)) fail();
    if (value) checkingPrefix = false;
  }
  return {
    add(text: string) {
      for (const match of text.matchAll(/[^",\r\n]+|[",\r\n]/g)) {
        const token = match[0];
        if (phase === 'quoted') {
          if (token === '"') phase = 'closed';
          else cellText(token);
        } else if (phase === 'closed' && token === '"') {
          cellText(token);
          phase = 'quoted';
        } else if (token === ',' || token === '\r' || token === '\n') {
          phase = 'start';
          atFirstCharacter = true;
          checkingPrefix = true;
        } else if (phase === 'start' && token === '"') {
          phase = 'quoted';
        } else if (token === '"' || phase === 'closed') {
          fail();
        } else {
          phase = 'bare';
          cellText(token);
        }
      }
    },
    finish() {if (phase === 'quoted') fail();},
  };
}

export async function checkEstateSample(file: File, sample: StandaloneSample, signal?: AbortSignal) {
  if (file.size > SAMPLE_MAX_FILE_BYTES) throw new Error('AUTHORITY_SAMPLE_TOO_LARGE');
  if (file.name !== sample.name || file.size !== sample.size) throw new Error('AUTHORITY_SAMPLE_MISMATCH');
  const hash = sha256.create();
  const utf8 = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
  const csv = sample.name === 'sample.csv' ? csvSampleValidator() : null;
  let invalidFormat = false;
  function verifyFormat(bytes?: Uint8Array) {
    if (invalidFormat) return;
    try {
      const decoded = utf8.decode(bytes, {stream: !!bytes});
      // C0/C1 controls other than HT, LF and CR are not transferable text.
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(decoded)) throw new Error();
      csv?.add(decoded);
      if (!bytes) csv?.finish();
    } catch {invalidFormat = true;}
  }
  const reader = file.stream().getReader();
  try {
    for (;;) {
      signal?.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      hash.update(chunk.value);
      verifyFormat(chunk.value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  verifyFormat();
  if (bytesToHex(hash.digest()) !== sample.sha256) throw new Error('AUTHORITY_SAMPLE_MISMATCH');
  if (invalidFormat) throw new Error('AUTHORITY_SAMPLE_FORMAT');
}

export function EstateSampleReview({sample, importId, onVerified}: {sample: StandaloneSample; importId: string; onVerified?: () => void}) {
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const action = useRef<AbortController | null>(null);
  const key = useRef<string | null>(null);
  useEffect(() => () => {action.current?.abort();}, []);
  async function upload() {
    if (!file || action.current || saved) return;
    const controller = new AbortController();
    const same = sessionLifecycle();
    action.current = controller;
    setBusy(true);
    setError('');
    try {
      await checkEstateSample(file, sample, controller.signal);
      if (!same()) return;
      key.current ??= crypto.randomUUID();
      const receipt = await uploadEstateSample(importId, file, sample.name === 'sample.csv' ? 'text/csv' : 'text/plain', key.current, controller.signal);
      if (!same() || controller.signal.aborted) return;
      if (!receipt.receipt || receipt.sha256 !== sample.sha256 || receipt.size !== sample.size)
        throw new Error('AUTHORITY_ENFORCEMENT_UNAVAILABLE');
      setSaved(true);
      setFile(null);
      onVerified?.();
    } catch (failure) {
      if (same() && !controller.signal.aborted) setError(estateMessage(failure));
    } finally {
      if (action.current === controller) action.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  if (saved) return <p role="status">Reviewed sample uploaded.</p>;
  return <section aria-label="Reviewed public sample" className="space-y-2">
    <p>Choose the {sample.name} file you reviewed in vectorAIz. This file will be available to anyone when the listing is live.</p>
    <label className="block">Choose reviewed sample
      <input type="file" className="block" accept={sample.name === 'sample.csv' ? '.csv,text/csv' : '.txt,text/plain'}
        disabled={busy} onChange={event => {
          setFile(event.target.files?.[0] ?? null);
          setError('');
        }} />
    </label>
    {error && <p role="alert">{error}</p>}
    <button className={primary} type="button" disabled={!file || busy} onClick={() => void upload()}>
      {busy ? 'Checking and uploading…' : error ? 'Try again' : 'Upload reviewed sample'}
    </button>
  </section>;
}

export function EstateMandateReview({review, onReconfirmed}: {review: AuthorityReview; onReconfirmed: (receipt: EstateReconfirmationReceipt) => void | Promise<void>}) {
  const published = review.published;
  const mandate = published?.estate;
  const [choice, setChoice] = useState<'withdraw' | 'reconfirm' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [withdrawn, setWithdrawn] = useState(false);
  const key = useRef<{action: 'withdraw' | 'reconfirm'; value: string} | null>(null);
  const active = useRef(false);
  useEffect(() => {active.current = true; return () => {active.current = false;};}, []);
  if (!published || !mandate) return null;
  const stopped = withdrawn || published.state === 'stopped' || published.stop_sequence > 0;
  const current = published.state === 'current' && !stopped;
  const deadline = new Date(mandate.effective_deadline);
  async function run() {
    if (!choice || !published || busy || !current || choice === 'reconfirm' && !mandate?.open_ended) return;
    const same = sessionLifecycle();
    if (key.current?.action !== choice) key.current = {action: choice, value: crypto.randomUUID()};
    setBusy(true);
    setError('');
    try {
      const receipt = await changeEstateMandate(review.authority_version_id, published.listing_version_id, key.current.value, choice);
      if (!same() || !active.current) return;
      if ('draft_id' in receipt && choice === 'reconfirm') await onReconfirmed(receipt);
      else if ('cutoff_at' in receipt && choice === 'withdraw') setWithdrawn(true);
      else throw new Error('AUTHORITY_ENFORCEMENT_UNAVAILABLE');
      setChoice(null);
    } catch (failure) {
      if (same() && active.current) setError(estateMessage(failure));
    } finally {
      if (same() && active.current) setBusy(false);
    }
  }
  return <section className="space-y-3" aria-label="Estate mandate">
    <h3 className="font-semibold">Estate mandate</h3>
    {stopped ? <p role="status">The mandate has been withdrawn or the listing has been stopped.</p> :
      mandate.expired ? <p role="status">The mandate has expired. New buyers cannot purchase this listing.</p> :
      Number.isFinite(deadline.valueOf()) && <p>Current until <time dateTime={mandate.effective_deadline}>{deadline.toUTCString()}</time>.</p>}
    <EstateHashDetails document={mandate.authority_document_sha256} zip={mandate.estate_zip_sha256}/>
    {(stopped || (current && !mandate.open_ended)) && <EstateEditLink renew />}
    {current && (choice ? <>
      <p>{choice === 'withdraw' ? 'Withdraw this mandate and stop new purchases? Buyers who already paid keep their download access.' :
        'Confirm that the same mandate still authorises you to sell this data. You will review a new draft before publishing again.'}</p>
      <button type="button" className={primary} disabled={busy} onClick={() => void run()}>{error ? 'Try again' : choice === 'withdraw' ? 'Withdraw mandate' : 'Confirm mandate again'}</button>
      <button type="button" className="ml-3 underline" disabled={busy} onClick={() => {setChoice(null);setError('');}}>Cancel</button>
    </> : <>
      {mandate.open_ended && <button type="button" className={primary} onClick={() => setChoice('reconfirm')}>Confirm mandate again</button>}
      <button type="button" className="ml-3 underline" onClick={() => setChoice('withdraw')}>Withdraw mandate</button>
    </>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}

export default function EstateAuthorityReview({fields, sample, importId, onVerified}: {
  fields?: Record<string, unknown>;
  sample?: EstateSample;
  importId?: string;
  onVerified?: () => void;
}) {
  return <>
    {fields && <EstateCardView fields={fields} />}
    {sample?.mode === 'standalone' && importId && <EstateSampleReview key={importId} sample={sample} importId={importId} onVerified={onVerified} />}
  </>;
}
export function EstateTermsEditor({draft, onSaved, reviewStale = false}: {
  draft: SavedListingDraft;
  onSaved: (draft: SavedListingDraft) => void;
  reviewStale?: boolean;
}) {
  const [price, setPrice] = useState(draft.content.price ?? '');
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
  const licenseReady = licenses === false || licenses === true && selection.kind === 'standard' && isSignableLicenseSelection(selection);
  async function confirmLegalDetails(name: string, country: string) {
    if (busy || action.current || !identity || identity.status !== 'required') return;
    const controller = new AbortController();
    const same = sessionLifecycle();
    action.current = controller;
    setBusy(true);
    setError('');
    try {
      const updated = await saveSellerLegalIdentity(name.trim(), country, identity.version ?? 0);
      if (same() && !controller.signal.aborted) {
        setIdentity(updated);
        setSelection(previous => ({...previous, seller_acceptance: {...previous.seller_acceptance, authority_confirmed: false}}));
      }
    } catch {
      if (same() && !controller.signal.aborted) setError('We could not save your legal name and country. Check them and try again.');
    } finally {
      if (action.current === controller) action.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (action.current || !licenseReady || !categories?.some(item => item.slug === category)) return;
    const controller = new AbortController();
    const same = sessionLifecycle();
    action.current = controller;
    setBusy(true);
    setError('');
    const content = {price, category, buyer_approval_required: buyerApproval,
      ...(licenses === true ? {license_selection: {...selection,
        identity_version: identity?.status === 'known' ? identity.version : null}} : {})};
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
  const missingTerms = [
    !draft.content.price?.trim() ? 'a price' : '',
    licenses === true && !draft.content.license_selection ? 'a standard licence' : '',
  ].filter(Boolean);
  return <>
    {reviewStale && (missingTerms.length > 0
      ? <p role="status">This draft needs {missingTerms.join(' and ')}. Open Edit listing terms to add {missingTerms.length === 1 ? 'it' : 'them'}.</p>
      : licenses !== null && <p role="status">{estateMessage(new Error('AUTHORITY_REVIEW_STALE'))}</p>)}
    <details>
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
            identity?.status === 'required' ? <EstateLegalDetails disabled={busy} onSave={confirmLegalDetails}/> :
              <p>We could not check your legal details. <Link className="underline" href={LEGAL_IDENTITY_SUPPORT_PATH}>Contact support about legal details</Link></p>}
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
    </details>
  </>;
}

function EstateLegalDetails({disabled, onSave}: {disabled: boolean; onSave: (name: string, country: string) => Promise<void>}) {
  const [name, setName] = useState('');
  const [country, setCountry] = useState('');
  return <div className="space-y-2">
    <p>If you sell under your own name, save your legal name and country before approving the listing.</p>
    <label className="block">Legal name <input className="rounded border" maxLength={255} value={name} onChange={event => setName(event.target.value)} /></label>
    <label className="block">Country <CountrySelect aria-label="Country" value={country} onChange={setCountry} className="rounded border"/></label>
    <button type="button" className="underline" disabled={disabled || !name.trim() || !country} onClick={() => void onSave(name, country)}>Save legal details</button>
  </div>;
}
