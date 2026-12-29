'use client';
import {DescribeListingAction} from './GuidedListingFlow';
import { useEffect, useRef, useState } from 'react';
import type {SamplePreviewChoice} from '@/api/sellerListingReview';
import { useAuthStore } from '@/store/auth';
import { newDecision, nativeSession, readPreview, reviewRevokePreview, revokePreview, type PreviewStatus, type PreviewRevoke, type DecisionReview } from '@/api/connector-seller-settings';
import NativeSellerAuth from '@/components/NativeSellerAuth';
import TechnicalDetails from '@/components/TechnicalDetails';

export const PREVIEW_CONSENT_WORDING = 'Allow AI preview of this exact approved public sample for the selected grants and Claude profile (at most 5 rows / 2 KB).';
// Saved consent names one publication version and one sample set. The status
// line above (from the server) says whether it still applies to the current one.
export const CONSENT_SCOPE = 'Consent applies to one exact publication and sample. If either changes, the saved consent no longer applies.';
const buttonClass = 'rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium disabled:opacity-50';
export default function SellerPreviewConsent({ listingId, amendmentAvailable = false }: { listingId: string; amendmentAvailable?: boolean }) {
  const { user, token } = useAuthStore();
  if (!user || !token) return null;
  return <PreviewConsentScreen key={`${user.id}:${listingId}`} listingId={listingId} amendmentAvailable={amendmentAvailable} />;
}
export function PreviewConsentScreen({ listingId, amendmentAvailable = false }: { listingId: string; amendmentAvailable?: boolean }) {
  const token = useAuthStore(s => s.token);
  const active = useRef(true);
  const decision = useRef<PreviewRevoke | null>(null);
  const [review, setReview] = useState<{ body: PreviewRevoke; result: DecisionReview<PreviewRevoke> } | null>(null);
  const [status, setStatus] = useState<PreviewStatus | null>(null); const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0); const [busy, setBusy] = useState(false);
  useEffect(() => { let current = true; active.current = true; setStatus(null); setReview(null);
    readPreview(listingId).then(s => { if (current) { setStatus(s); setError(null); } }).catch(e => { if (current) setError(e); });
    return () => { current = false; active.current = false; };
  }, [listingId, retry, token]);
  const revoke = async () => {
    if (!status || busy || !status.consent_publication_version_id || !status.consent_sample_set_hash) return;
    setBusy(true); setError(null); setReview(null);
    try {
      if (decision.current?.expected_version !== status.version) decision.current = null;
      const retained = decision.current ?? { ...newDecision(status.version), listing_id: listingId, publication_version_id: status.consent_publication_version_id, sample_set_hash: status.consent_sample_set_hash };
      const csrf = nativeSession().csrf;
      const body = { ...retained, csrf };
      decision.current = body;
      const result = await reviewRevokePreview(body); if (active.current) setReview({ body, result });
    } catch(e) { if (active.current) setError(e); } finally { if (active.current) setBusy(false); }
  };
  const confirmRevoke = async () => {
    if (!review || busy) return;
    setBusy(true); setError(null);
    try { await revokePreview({ ...review.body, review_hash: review.result.review_hash });
      if (active.current) { decision.current = null; setReview(null); setRetry(n => n + 1); }
    } catch(e) { if (active.current) { setError(e); setReview(null); } }
    finally { if (active.current) setBusy(false); }
  };
  return <section aria-label="Public sample and AI preview consent" className="space-y-4 rounded-xl border border-gray-200 bg-white p-5 sm:p-6">
    <h3 className="text-xl font-semibold text-gray-900">Public sample and AI preview consent</h3>
    {!amendmentAvailable && <><div className="space-y-3 border-t border-gray-200 pt-4">
      <label className="flex items-start gap-3 font-semibold text-gray-900"><input className="mt-1 h-4 w-4 shrink-0" type="checkbox" checked={false} disabled /><span>Approve a new or replaced public sample</span></label>
      <p className="text-sm text-gray-600">Sample approval is not enabled here yet. Continue preparing your listing in Describe and price. Approving a sample, allowing AI previews and accepting a licence are separate choices.</p>
    </div>
    <div className="space-y-3 border-t border-gray-200 pt-4">
      <label className="flex items-start gap-3 font-semibold text-gray-900"><input className="mt-1 h-4 w-4 shrink-0" type="checkbox" checked={false} disabled /><span>{PREVIEW_CONSENT_WORDING}</span></label>
      <p className="text-sm text-gray-600">AI previews of sample values are not enabled here yet. Buyers can still see column descriptions and summary statistics. Continue preparing your listing without enabling previews. <DescribeListingAction/></p>
    </div>
    </>}
    {status && <><p className="text-sm text-gray-600">Saved consent: {status.enabled ? 'On for the current sample' : 'Off, revoked or stale'} · Version {status.version}</p>
      <p className="text-sm text-gray-600">{CONSENT_SCOPE}</p>
      <TechnicalDetails items={[
        { label: 'Publication version ID', value: status.publication_version_id },
        { label: 'Current sample SHA-256', value: status.sample_set_hash ?? 'Unavailable' },
        { label: 'Consented publication version ID', value: status.consent_publication_version_id ?? 'None' },
        { label: 'Consented sample SHA-256', value: status.consent_sample_set_hash ?? 'None' },
      ]} />
      <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="text-gray-600">Current grants</dt><dd className="break-all font-mono text-xs text-gray-900">{status.grant_ids.join(', ') || 'None reported'}</dd>
        <dt className="text-gray-600">Current profiles</dt><dd className="break-all text-gray-900">{status.profiles.join(', ') || 'None reported'}</dd>
      </dl></>}
    <div className="flex flex-wrap gap-2">
      {status && <button className={buttonClass} disabled={busy || !status.consent_publication_version_id || !status.consent_sample_set_hash} onClick={() => void revoke()}>Revoke AI preview consent</button>}
      <button className={buttonClass} onClick={() => { decision.current = null; setRetry(n => n + 1); }}>Refresh consent status</button>
    </div>
    {review && <section aria-label="Exact server preview withdrawal review" className="space-y-3 rounded-lg border border-indigo-200 p-4"><p className="text-sm text-gray-700">Confirm to revoke AI preview consent for the publication and sample you consented to. Confirm applies only to this exact review.</p><details><summary className="cursor-pointer text-sm font-medium text-gray-700">Technical details</summary><pre className="mt-2 max-h-64 overflow-auto rounded-lg border border-gray-200 bg-gray-50 p-3 font-mono text-xs text-gray-900">{JSON.stringify(review.result, null, 2)}</pre></details><button className={buttonClass} disabled={busy} onClick={() => void confirmRevoke()}>Confirm revoke AI preview consent</button></section>}
    <NativeSellerAuth error={error} />
  </section>;
}

export function SampleAmendmentPreviewConsent({status, choice, onChange}: {
  status: Pick<PreviewStatus, 'eligible_grant_ids'>;
  choice: SamplePreviewChoice;
  onChange: (choice: SamplePreviewChoice) => void;
}) {
  const grantIds = status.eligible_grant_ids && [...new Set(status.eligible_grant_ids)].sort();
  return <fieldset className="space-y-3 rounded-xl border border-gray-200 bg-white p-5">
    <legend className="px-1 font-semibold text-gray-900">AI preview consent</legend>
    <label className="flex items-start gap-3 text-sm text-gray-900">
      <input type="checkbox" className="mt-1" checked={choice.enabled} disabled={!grantIds?.length}
        onChange={event => onChange({...choice, enabled: event.target.checked, grant_ids: [], profile: event.target.checked ? 'claude' : null})} />
      <span>{PREVIEW_CONSENT_WORDING}</span>
    </label>
    {!grantIds && <p role="status" className="text-sm text-gray-600">The AI preview audience is unavailable. You can continue with AI preview off.</p>}
    {grantIds?.length === 0 && <p className="text-sm text-gray-600">No eligible Claude grants are available for this listing.</p>}
    {choice.enabled && grantIds && <>
      <p className="text-sm text-gray-700">Profile: Claude</p>
      <p className="text-sm font-medium text-gray-900">Select the grants that may use AI preview</p>
      <ul className="space-y-2">{grantIds.map(id => <li key={id}>
        <label className="flex gap-2 break-all text-sm">
          <input type="checkbox" checked={choice.grant_ids.includes(id)}
            disabled={!choice.grant_ids.includes(id) && choice.grant_ids.length >= 50}
            onChange={event => onChange({...choice, grant_ids: event.target.checked
              ? [...choice.grant_ids, id].sort()
              : choice.grant_ids.filter(grantId => grantId !== id)})} />
          <span className="font-mono">{id}</span>
        </label>
      </li>)}</ul>
    </>}
  </fieldset>;
}
