'use client';

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import { primaryButtonClass } from './ui/button-styles';
import LicenseReadingDialog from './LicenseReadingDialog';
import type { ListingLicenseDetails } from '@/types';
import { api } from '@/api/client';
import { AI_USE_MODE_EVALUATION_ONLY, LICENSE_HASHES_1_0, aiUseParams, licenseDocumentPath } from '@/lib/licenseStock';
import { EVALUATION_ONLY_BUYER_SUMMARY, EVALUATION_ONLY_CUSTOM_ADDENDUM, EVALUATION_ONLY_CUSTOM_BUYER_SUMMARY } from '@/lib/evaluationOnlyLicenceCopy';
import {hasEvaluationOnlyBinding, isListingLicenseDetails, validEvaluationOnlyBinding} from '@/lib/listingLicense';
import {hashLicenseComponentBytes, sha256, verifyCustomText} from '@/lib/customLicenseVerification';
export {hashLicenseComponentBytes} from '@/lib/customLicenseVerification';

const STANDARD_NOTICE = 'ai.market standard terms — the same balanced terms every seller on ai.market uses. ai.market is not a party and gives no legal advice.';
const CUSTOM_NOTICE = "The seller's own terms. ai.market did not write these; review them before you accept. The separate ai.market AI-Training Rider and Marketplace Listing Covenant also form part of your record. ai.market is not a party and gives no legal advice.";
const VERIFICATION_EXPLANATION = 'Verified by ai.market: this is the exact, unaltered licence signed by the seller for this dataset, locked so terms cannot change.';
const VERIFICATION_MESSAGES = {
  loading: 'Checking the licence…',
  mismatch: 'We couldn’t confirm that the licence documents match the seller’s signed terms.',
  sign_in: 'Sign in to verify the licence.',
  error: 'We couldn’t verify the licence.',
};

type ComponentKind = 'license' | 'covenant' | 'rider';

interface DocumentReference {
  kind: ComponentKind;
  label: string;
  canonicalUrl: string;
  downloadUrl: string;
  sha256: string;
  code: string;
  version: string;
  params: Record<string, string | boolean>;
  requireDigestHeader?: boolean;
}

interface LoadedDocument extends DocumentReference {
  state: 'loading' | 'matched' | 'mismatch' | 'sign_in' | 'error';
  text: string | null;
  objectUrl?: string;
  verifiedMediaType?: 'text/plain' | 'application/pdf';
}

const CUSTOM_TEXT_CONTENT_TYPE = 'text/plain; charset=utf-8';

export function customTextMetadataMatches(headers: Record<string, unknown>, reference: DocumentReference): boolean {
  // Cross-origin reads depend on the backend exposing Content-Disposition,
  // X-License-Sha256 and X-License-Source-Sha256 through CORS expose_headers.
  // Missing browser-visible headers must fail closed, even when bytes match.
  const listingId = reference.downloadUrl.match(/\/listings\/([^/?#]+)\/license-document\?download=1$/)?.[1];
  return headers['content-type'] === CUSTOM_TEXT_CONTENT_TYPE &&
    headers['x-content-type-options'] === 'nosniff' &&
    headers['cache-control'] === 'private, no-store' &&
    Boolean(listingId) &&
    headers['content-disposition'] === `attachment; filename="listing-${listingId}-licence.txt"` &&
    headers['x-license-source-sha256'] === reference.params.source_sha256 &&
    headers['x-license-sha256'] === reference.sha256;
}

function canonicalJson(value: Record<string, string | boolean>): string {
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key.normalize('NFC'))}:${JSON.stringify(
    typeof value[key] === 'string' ? value[key].normalize('NFC') : value[key],
  )}`).join(',')}}`;
}

export async function fetchedBytesMatch(
  bytes: Uint8Array,
  contentType: string,
  reference: DocumentReference,
): Promise<boolean> {
  let canonicalBytes = bytes;
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  const sourceSha256 = reference.params.source_sha256;
  if ((reference.requireDigestHeader || reference.params.ai_use_mode === AI_USE_MODE_EVALUATION_ONLY) && mediaType !== 'text/plain') return false;
  if (reference.kind === 'license' && reference.code === 'custom' && mediaType === 'text/plain') {
    const aiUseMode = reference.params.ai_use_mode === AI_USE_MODE_EVALUATION_ONLY ? AI_USE_MODE_EVALUATION_ONLY : undefined;
    return typeof sourceSha256 === 'string' && typeof reference.params.ai_training === 'boolean' &&
      await verifyCustomText(bytes, sourceSha256, reference.sha256, reference.params.ai_training, aiUseMode) !== null;
  }
  const pdfCanonicalBytes = typeof sourceSha256 === 'string' && /^[a-f0-9]{64}$/.test(sourceSha256)
    ? new TextEncoder().encode(`${canonicalJson({content_type: 'application/pdf', source_sha256: sourceSha256})}\n`)
    : null;
  const expectsPdf = reference.kind === 'license' && reference.code === 'custom' && pdfCanonicalBytes !== null &&
    await hashLicenseComponentBytes(pdfCanonicalBytes, {...reference, version: '1'}) === reference.sha256;
  if (expectsPdf && mediaType === 'application/pdf') {
    if (typeof sourceSha256 !== 'string' ||
      await sha256(bytes) !== sourceSha256) return false;
    canonicalBytes = pdfCanonicalBytes!;
  } else if (expectsPdf || mediaType === 'application/pdf') {
    return false;
  }
  const hashReference = reference.code === 'custom' ? {...reference, version: '1'} : reference;
  return await hashLicenseComponentBytes(canonicalBytes, hashReference) === reference.sha256;
}

function documentLocation(url: string): { href: string; apiPath?: string } {
  try {
    const parsed = new URL(url, 'https://ai.market');
    if (parsed.pathname.startsWith('/api/v1/') && (url.startsWith('/api/v1/') || parsed.origin === 'https://ai.market')) {
      return {
        href: `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}${parsed.pathname}${parsed.search}`,
        apiPath: `${parsed.pathname.slice('/api/v1'.length)}${parsed.search}`,
      };
    }
    if (parsed.origin === 'https://ai.market' && parsed.pathname.startsWith('/licenses/')) {
      return { href: `${parsed.pathname}${parsed.search}` };
    }
  } catch {
    // The fetch below owns invalid URL handling and reports a verification error.
  }
  return { href: url };
}

function licenceHeading(license: ListingLicenseDetails): string {
  if (license.code === 'custom') return "Seller's own licence";
  if (license.code === 'standard' && typeof license.version === 'string') return `ai.market Standard Data Licence v${license.version}`;
  return 'Licence terms';
}

function referencesFor(license: ListingLicenseDetails): DocumentReference[] {
  const {ai_training: aiTraining, ai_use_mode: mode} = license.params;
  const evaluationOnly = mode === AI_USE_MODE_EVALUATION_ONLY;
  // Only the pinned historical hash identifies a covenant whose version was omitted.
  const covenantVersion = license.covenant_version ??
    (license.covenant_sha256 === LICENSE_HASHES_1_0.covenant ? '1.0' : '');
  const covenantCode = license.covenant_code ?? 'marketplace-listing';
  const references: DocumentReference[] = [{
    kind: 'license',
    label: licenceHeading(license),
    canonicalUrl: license.full_text_url,
    downloadUrl: license.download_url,
    sha256: license.sha256,
    code: license.code,
    version: license.version,
    params: license.params,
  }, {
    kind: 'covenant',
    label: `ai.market Marketplace Listing Covenant${covenantVersion ? ` v${covenantVersion}` : ' (version unavailable)'}`,
    canonicalUrl: covenantVersion ? `/licenses/${covenantCode}/${covenantVersion}` : '',
    downloadUrl: covenantVersion ? `/licenses/${covenantCode}/${covenantVersion}?download=1` : '',
    sha256: license.covenant_sha256,
    code: covenantCode,
    version: covenantVersion,
    params: {},
  }];
  if (license.rider_sha256) {
    const path = licenseDocumentPath('rider', aiTraining, '1.0', mode);
    const riderLabel = evaluationOnly ? 'Evaluation only' : aiTraining ? 'Permitted' : 'Not permitted';
    references.push({
      kind: 'rider',
      label: `ai.market AI-Training Rider v1.0 — ${riderLabel}`,
      canonicalUrl: path,
      downloadUrl: `${path}?download=1`,
      sha256: license.rider_sha256,
      code: 'ai-training',
      version: '1.0',
      params: aiUseParams(aiTraining, mode),
    });
  }
  return evaluationOnly ? references.map(reference => ({...reference, requireDigestHeader: true})) : references;
}

function VerifiedLicenceBadge() {
  const [popover, setPopover] = useState<'closed' | 'preview' | 'pinned'>('closed');
  const badge = useRef<HTMLDivElement>(null);
  const id = useId();
  const open = popover !== 'closed';

  useEffect(() => {
    if (!open) return;
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPopover('closed');
    };
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !badge.current?.contains(event.target)) setPopover('closed');
    };
    document.addEventListener('keydown', dismissOnEscape);
    document.addEventListener('pointerdown', dismissOutside);
    return () => {
      document.removeEventListener('keydown', dismissOnEscape);
      document.removeEventListener('pointerdown', dismissOutside);
    };
  }, [open]);

  const preview = () => setPopover((current) => current === 'closed' ? 'preview' : current);

  return (
    <div
      ref={badge}
      className="relative inline-flex items-center gap-1 self-start rounded-full bg-green-100 py-1 pl-3 pr-1 text-sm font-medium text-green-900"
      onMouseEnter={preview}
      onMouseLeave={() => {
        if (!badge.current?.contains(document.activeElement)) {
          setPopover((current) => current === 'preview' ? 'closed' : current);
        }
      }}
    >
      <span role="status">Verified licence</span>
      <button
        type="button"
        aria-label="About licence verification"
        aria-controls={id}
        aria-describedby={id}
        aria-expanded={open}
        className="inline-flex size-6 items-center justify-center rounded-full text-base hover:bg-green-200 focus-visible:outline-2 focus-visible:outline-offset-1"
        onFocus={preview}
        onBlur={() => setPopover('closed')}
        onClick={() => setPopover((current) => current === 'pinned' ? 'closed' : 'pinned')}
      >
        <span aria-hidden="true">ⓘ</span>
      </button>
      <div id={id} hidden={!open} className="absolute left-0 top-full z-10 w-64 max-w-[calc(100vw-4rem)] pt-2">
        <p className="rounded-lg border border-gray-200 bg-white p-3 text-sm font-normal text-gray-800 shadow-lg">
          {VERIFICATION_EXPLANATION}
        </p>
      </div>
    </div>
  );
}

export default function ListingLicenseDisclosure({
  license,
  compact = false,
  listingId,
  onVerificationChange,
}: {
  license: ListingLicenseDetails;
  compact?: boolean;
  listingId?: string;
  onVerificationChange?: (verified: boolean) => void;
}) {
  const valid = isListingLicenseDetails(license);
  const evaluationOnly = valid && hasEvaluationOnlyBinding(license);
  const references = useMemo(() => valid && (!evaluationOnly || validEvaluationOnlyBinding(license, listingId))
    ? referencesFor(license) : [], [license, listingId, valid, evaluationOnly]);
  const [verification, setVerification] = useState<{references: DocumentReference[]; documents: LoadedDocument[]}>();
  const documents: LoadedDocument[] = verification?.references === references ? verification.documents :
    references.map(reference => ({...reference, state: 'loading', text: null}));

  // Retire the previous heading and badge together before painting an invalid binding.
  useLayoutEffect(() => {
    if (!references.length) setVerification(undefined);
  }, [references, verification]);

  useEffect(() => {
    onVerificationChange?.(false);
    if (!references.length) return;
    let cancelled = false;
    const objectUrls: string[] = [];
    void Promise.all(references.map(async (reference): Promise<LoadedDocument> => {
      try {
        if (!reference.version) return { ...reference, state: 'error', text: null };
        const location = documentLocation(reference.downloadUrl);
        let bytes: Uint8Array;
        let contentType: string;
        let responseHeaders: Record<string, unknown>;
        if (location.apiPath) {
          const response = await api.get<ArrayBuffer>(location.apiPath, { responseType: 'arraybuffer', headers: { 'Cache-Control': 'no-store' } });
          if (reference.requireDigestHeader && response.status !== 200) throw new Error('document fetch failed');
          bytes = new Uint8Array(response.data);
          responseHeaders = response.headers as Record<string, unknown>;
          contentType = String(responseHeaders['content-type'] ?? '');
        } else {
          const response = await fetch(location.href, { credentials: 'include', cache: 'no-store' });
          if (response.status === 401 || response.status === 403) {
            return { ...reference, state: 'sign_in', text: null };
          }
          if (!response.ok || (reference.requireDigestHeader && response.status !== 200)) throw new Error('document fetch failed');
          bytes = new Uint8Array(await response.arrayBuffer());
          responseHeaders = Object.fromEntries(response.headers.entries());
          contentType = String(responseHeaders['content-type'] ?? '');
        }
        const customText = reference.kind === 'license' && reference.code === 'custom' && contentType !== 'application/pdf';
        const digestHeader = responseHeaders['x-license-sha256'];
        const headerMatches = (!reference.requireDigestHeader && digestHeader === undefined) || digestHeader === reference.sha256;
        const matched = headerMatches && (!customText || customTextMetadataMatches(responseHeaders, reference)) &&
          await fetchedBytesMatch(bytes, contentType, reference);
        const verifiedMediaType = matched && reference.kind === 'license' && reference.code === 'custom'
          ? contentType.split(';')[0].trim().toLowerCase() as 'text/plain' | 'application/pdf'
          : undefined;
        const objectUrl = matched && !cancelled && reference.kind === 'license' && reference.code === 'custom'
          ? URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: contentType }))
          : undefined;
        if (objectUrl) objectUrls.push(objectUrl);
        return {
          ...reference,
          state: matched ? 'matched' : 'mismatch',
          text: matched && !contentType.toLowerCase().includes('application/pdf') ? new TextDecoder('utf-8', {fatal: true}).decode(bytes) : null,
          objectUrl,
          verifiedMediaType,
        };
      } catch (error) {
        const status = isAxiosError(error) ? error.response?.status : undefined;
        return { ...reference, state: status === 401 || status === 403 ? 'sign_in' : 'error', text: null };
      }
    })).then((loaded) => {
      if (cancelled) return;
      setVerification({references, documents: loaded});
      onVerificationChange?.(loaded.every((document) => document.state === 'matched'));
    });
    return () => {
      cancelled = true;
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [onVerificationChange, references]);

  const [primary, ...related] = documents;
  if (!primary) {
    const previous = verification?.documents.every(document => document.state === 'matched') ? verification.documents[0] : undefined;
    return (
      <section aria-label="Licence terms" className="rounded-xl border border-gray-200 p-4">
        <h2 className={`${compact ? 'text-base' : 'text-lg'} font-semibold text-gray-900`}>{previous?.label ?? licenceHeading(license)}</h2>
        {previous ? <VerifiedLicenceBadge /> : <p role="status" className="text-sm text-red-800">{VERIFICATION_MESSAGES.mismatch}</p>}
      </section>
    );
  }
  const standard = license.code === 'standard';
  const trainingNotice = evaluationOnly ? (standard ? EVALUATION_ONLY_BUYER_SUMMARY : EVALUATION_ONLY_CUSTOM_BUYER_SUMMARY) :
    `AI/ML training is ${license.params.ai_training ? 'permitted' : 'not permitted'} for this listing.`;
  const summary = evaluationOnly ? [] :
    [...new Set(license.summary.map(line => line.trim()))].filter(line => line && line !== trainingNotice);
  const customDocument = primary.code === 'custom';
  const canonicalHref = customDocument ? primary.objectUrl : documentLocation(primary.canonicalUrl).href;
  const downloadHref = customDocument ? primary.objectUrl : documentLocation(primary.downloadUrl).href;
  const pendingStates = [...new Set(documents.map(({ state }) => state))].filter((state) => state !== 'matched');
  return (
    <section aria-label="Licence terms" className={`flex flex-col gap-3 rounded-xl border border-gray-200 ${compact ? 'p-4' : 'p-5'}`}>
      <h2 className={`${compact ? 'text-base' : 'text-lg'} font-semibold text-gray-900`}>{primary.label}</h2>
      <p className={`text-sm ${evaluationOnly ? 'text-gray-700' : license.params.ai_training ? 'font-medium text-green-900' : 'font-medium text-amber-950'}`}>
        {trainingNotice}
      </p>
      {evaluationOnly && !standard && <p className="text-sm text-gray-700">{EVALUATION_ONLY_CUSTOM_ADDENDUM}</p>}
      {pendingStates.length === 0 ? <VerifiedLicenceBadge /> : (
        <div role="status" className="space-y-1 text-sm">
          {pendingStates.map((state) => (
            <p key={state} className={state === 'mismatch' || state === 'error' ? 'text-red-800' : 'text-gray-700'}>
              {VERIFICATION_MESSAGES[state]}
            </p>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        {pendingStates.includes('sign_in') && (
          <a
            href={`/login?redirect=${encodeURIComponent(window.location.pathname + window.location.search + window.location.hash)}`}
            className={primaryButtonClass}
          >Sign in</a>
        )}
        <LicenseReadingDialog
          label="Read licence"
          href={primary.state === 'matched' ? canonicalHref : undefined}
          text={primary.text ?? undefined}
          customMarkdown={customDocument}
          pdf={primary.verifiedMediaType === 'application/pdf'}
          disabled={pendingStates.includes('loading')}
        >
          <div className="mt-5 space-y-4 border-t border-gray-200 pt-4 text-sm text-gray-700">
            {related.map((document) => (
              <details key={document.kind}>
                <summary className="cursor-pointer font-medium text-indigo-700">{document.label}</summary>
                {document.text !== null ? (
                  <div className="mt-3 space-y-2">
                    <pre dir="auto" className="whitespace-pre-wrap break-words font-sans leading-6">{document.text}</pre>
                    <div className="flex flex-wrap gap-4">
                      <a href={documentLocation(document.canonicalUrl).href} target="_blank" rel="noreferrer" className="text-indigo-700 underline">Open {document.kind} in new tab</a>
                      <a href={documentLocation(document.downloadUrl).href} download className="text-indigo-700 underline">Download {document.kind}</a>
                    </div>
                  </div>
                ) : <p className="mt-2">{document.state === 'matched' ? 'The verified text is unavailable.' : VERIFICATION_MESSAGES[document.state]}</p>}
              </details>
            ))}
            <details>
              <summary className="cursor-pointer font-medium text-indigo-700">Technical details</summary>
              <p className="mt-3">These are the SHA-256 values of our licence records. They are different from the checksum of a downloaded file.</p>
              <dl className="mt-3 space-y-2">
                {documents.map((document) => (
                  <div key={document.kind}>
                    <dt>{document.label}</dt>
                    <dd className="break-all font-mono text-xs">{document.sha256}</dd>
                  </div>
                ))}
              </dl>
            </details>
            <p>{standard ? STANDARD_NOTICE : CUSTOM_NOTICE}</p>
            {summary.length > 0 && (
              <div>
                <h3 className="font-semibold text-gray-900">Licence summary — not the contract</h3>
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  {summary.map((line) => <li key={line}>{line}</li>)}
                </ul>
              </div>
            )}
          </div>
        </LicenseReadingDialog>
        {primary.state === 'matched' && downloadHref && (
          <a href={downloadHref} download={customDocument ? `custom-licence.${primary.verifiedMediaType === 'application/pdf' ? 'pdf' : 'txt'}` : true} className="font-medium text-indigo-700 underline">Download copy</a>
        )}
      </div>
    </section>
  );
}
