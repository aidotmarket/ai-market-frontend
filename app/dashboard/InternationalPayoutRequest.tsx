'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { getSellerPayouts, submitSellerPayoutRequest, type SellerPayoutRequestStatus } from '@/api/seller';
import { getSellerLegalIdentity } from '@/api/sellerLegalIdentity';
import type { TermsAcceptResponse } from '@/api/legal';
import TermsAcceptanceForm from '@/components/legal/TermsAcceptanceForm';
import { getTermsPartyContext } from '@/components/legal/termsContext';
import { useAuthStore } from '@/store/auth';

type RequestFlow =
  | { kind: 'idle' | 'checking' | 'identity-required' | 'submitting' | 'failed' }
  | { kind: 'review'; eventId: string; version: number; legalName: string; jurisdiction: string; signal: AbortSignal };

export default function InternationalPayoutRequest({ isOwner }: { isOwner: () => boolean }) {
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState<SellerPayoutRequestStatus>();
  const [hasOpenRequest, setHasOpenRequest] = useState(false);
  const [flow, setFlow] = useState<RequestFlow>({ kind: 'idle' });
  const lifetime = useRef<AbortController | null>(null);
  const checking = useRef(false);
  const user = useAuthStore(state => state.user);
  const context = getTermsPartyContext(user);

  useEffect(() => {
    if (!isOwner()) return;
    const request = new AbortController();
    lifetime.current = request;
    void getSellerPayouts(request.signal).then(({ data }) => {
      if (request.signal.aborted || !isOwner()) return;
      setEnabled(data.request_enabled === true);
      setStatus(data.requests[0]?.status);
      setHasOpenRequest(data.requests.some(({ status }) => status === 'pending' || status === 'approved'));
    }).catch(() => {
      // The publishing link is available even when the optional payout read fails.
    });
    return () => request.abort();
  }, [isOwner]);

  const isCurrent = (signal: AbortSignal) => !signal.aborted && isOwner();

  const startRequest = async () => {
    const signal = lifetime.current?.signal;
    if (!signal || !isCurrent(signal) || checking.current || flow.kind !== 'idle') return;
    checking.current = true;
    setFlow({ kind: 'checking' });
    try {
      const identity = await getSellerLegalIdentity();
      if (!isCurrent(signal)) return;
      if (identity.status !== 'known' || !identity.identity_event_id) {
        setFlow({ kind: 'identity-required' });
        return;
      }
      setFlow({
        kind: 'review',
        eventId: identity.identity_event_id,
        version: identity.version,
        legalName: identity.legal_name,
        jurisdiction: identity.jurisdiction,
        signal,
      });
    } catch {
      if (isCurrent(signal)) setFlow({ kind: 'failed' });
    } finally {
      checking.current = false;
    }
  };

  const submitRequest = async (acceptance: TermsAcceptResponse) => {
    if (flow.kind !== 'review' || !isCurrent(flow.signal)) return;
    const { eventId, version, signal } = flow;
    setFlow({ kind: 'submitting' });
    try {
      if (!acceptance.id) throw new Error('Terms acceptance ID missing');
      const { data } = await submitSellerPayoutRequest({
        id: crypto.randomUUID(),
        reason: 'Seller outside Stripe-supported countries',
        terms_acceptance_id: acceptance.id,
        identity_event_id: eventId,
        identity_version: version,
      }, signal);
      if (!isCurrent(signal)) return;
      setStatus(data.status);
      setHasOpenRequest(data.status === 'pending' || data.status === 'approved');
      setFlow({ kind: 'idle' });
    } catch {
      if (isCurrent(signal)) setFlow({ kind: 'failed' });
    }
  };

  if (!enabled) return null;

  return (
    <div className="space-y-2">
      <p className="text-gray-600">International payout is for sellers Stripe can&apos;t pay. It is paid in USDC on Solana, with a 30-day hold.</p>
      {status && <p role="status" className="text-gray-900">International payout request status <strong>{status}</strong></p>}
      {!hasOpenRequest && context && flow.kind === 'idle' && (
        <button type="button" onClick={startRequest} className="min-h-11 rounded-lg border border-indigo-300 px-4 font-medium text-indigo-700 hover:bg-indigo-50">
          Request international payout
        </button>
      )}
      {flow.kind === 'checking' && <p role="status">Checking your legal identity…</p>}
      {flow.kind === 'identity-required' && (
        <p role="status"><Link href="/dashboard/seller-workspace" className="text-indigo-700 underline">Add your legal identity in Seller Workspace first.</Link></p>
      )}
      {flow.kind === 'review' && context && (
        <TermsAcceptanceForm
          compact
          context={context}
          acceptanceContext="seller"
          documentKind="held_seller"
          prefill={{ businessLegalName: flow.legalName, jurisdiction: flow.jurisdiction }}
          isCurrent={() => isCurrent(flow.signal)}
          onAccepted={submitRequest}
        />
      )}
      {flow.kind === 'submitting' && <p role="status">Submitting your international payout request…</p>}
      {flow.kind === 'failed' && <p role="alert" className="text-red-700">Could not complete your international payout request.</p>}
    </div>
  );
}
