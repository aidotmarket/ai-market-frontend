'use client';

import {useEffect, useRef, useState, type ReactNode} from 'react';
import Link from 'next/link';
import ReactMarkdown from 'react-markdown';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {ESTATE_ATTESTATION, type EstateSample} from '@/api/listingAuthority';
import {changeEstateMandate, SAMPLE_MAX_FILE_BYTES, uploadEstateSample, type AuthorityReview, type EstateReconfirmationReceipt} from '@/api/sellerWorkspace';
import {sessionLifecycle} from '@/api/connector-seller-settings';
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

export function EstateHashDetails({document, zip}: {document?: unknown; zip?: unknown}) {
  const values = [['Authority document SHA-256', document], ['Estate ZIP SHA-256', zip]] as const;
  const [feedback, setFeedback] = useState('');
  const hashes = values.filter((entry): entry is readonly [typeof values[number][0], string] =>
    typeof entry[1] === 'string' && /^[a-f0-9]{64}$/.test(entry[1]));
  if (!hashes.length) return null;
  return <details>
    <summary className="cursor-pointer">Show details</summary>
    <dl>{hashes.map(([label, hash]) => <div key={label}>
      <dt>{label}</dt>
      <dd className="break-all"><code>{hash}</code> <button type="button" className="underline" aria-label={`Copy ${label}`}
        onClick={async () => {
          try { await navigator.clipboard.writeText(hash); setFeedback('Copied.'); }
          catch { setFeedback('Copy did not work. Select the value and copy it manually.'); }
        }}>Copy</button></dd>
    </div>)}</dl>
    {feedback && <p role="status">{feedback}</p>}
  </details>;
}

const categoryLabels: Record<string, string> = {
  person: 'Names', email: 'Email addresses', phone: 'Phone numbers', national_id: 'National IDs', iban: 'IBANs', address: 'Addresses',
};

export function EstateCardView({fields}: {fields: Record<string, unknown>}) {
  let card;
  try { card = validateEstateCard(fields.estate_card); }
  catch { return <p role="status">We could not verify the data card. Refresh the listing to try again.</p>; }
  const lines: [string, ReactNode][] = [
    ['Source', <ReactMarkdown key="source">{card.source_description}</ReactMarkdown>],
    ['Documents', card.document_count], ['Tables', card.table_count], ['Derived bytes', card.derived_bytes],
    ['Reviewed dates', [card.date_from, card.date_until].filter(Boolean).join(' – ')],
    ['Source formats', card.formats.join(', ')],
    ['Personal data scan', card.scan_outcome === 'no_findings' ? 'No findings in scanned content' : 'Findings reviewed'],
    ['Finding categories', card.finding_categories.map(category => categoryLabels[category]).join(', ')],
    ['Findings', card.findings], ['Redactions', card.redactions], ['Exclusions', card.exclusions],
    ['Retained in the package', card.retentions], ['CSV cells protected', card.csv_transform_count],
    ['Role', card.role], ['Authority statement', <ReactMarkdown key="authority">{card.authority_statement}</ReactMarkdown>],
    ['Public sample', fields.sample_decision === 'standalone' && (fields.sample_name === 'sample.csv' || fields.sample_name === 'sample.txt')
      ? fields.sample_name : 'None'],
  ];
  return <section aria-label="Estate data card" className="space-y-3">
    <h3 className="font-semibold">Data card</h3>
    <ReactMarkdown>{card.description}</ReactMarkdown>
    {typeof fields.seller_label === 'string' && <ReactMarkdown>{fields.seller_label}</ReactMarkdown>}
    {typeof fields.display_text === 'string' && <ReactMarkdown>{fields.display_text}</ReactMarkdown>}
    <dl>{lines.filter(([, value]) => value !== '').map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <p>{ESTATE_ATTESTATION}</p>
    <EstateHashDetails document={card.authority_document_sha256} zip={fields.estate_zip_sha256} />
  </section>;
}

export function EstatePrivateNames({value, onChange}: {value: string; onChange: (value: string) => void}) {
  return <><label className="block">Names to keep private (one per line)
    <textarea className="block w-full rounded border" value={value} maxLength={16384} onChange={event => onChange(event.target.value)} />
  </label><p>These names stay in this browser.</p></>;
}

type StandaloneSample = Extract<EstateSample, {mode: 'standalone'}>;
export async function checkEstateSample(file: File, sample: StandaloneSample, signal?: AbortSignal) {
  if (file.size > SAMPLE_MAX_FILE_BYTES) throw new Error('AUTHORITY_SAMPLE_TOO_LARGE');
  if (file.name !== sample.name || file.size !== sample.size) throw new Error('AUTHORITY_SAMPLE_MISMATCH');
  const hash = sha256.create();
  const reader = file.stream().getReader();
  try {
    for (;;) {
      signal?.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      hash.update(chunk.value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  if (bytesToHex(hash.digest()) !== sample.sha256) throw new Error('AUTHORITY_SAMPLE_MISMATCH');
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

export function EstateMandateReview({review, onReconfirmed}: {review: AuthorityReview; onReconfirmed: (receipt: EstateReconfirmationReceipt) => void}) {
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
      if ('draft_id' in receipt && choice === 'reconfirm') onReconfirmed(receipt);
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
