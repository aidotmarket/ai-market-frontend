'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import Link from 'next/link';
import { getSellerPayouts, submitSellerPayoutRequest, type SellerPayoutRequestInput, type SellerPayoutRequestStatus } from '@/api/seller';
import { getSellerLegalIdentity } from '@/api/sellerLegalIdentity';
import type { TermsAcceptResponse } from '@/api/legal';
import TermsAcceptanceForm from '@/components/legal/TermsAcceptanceForm';
import { getTermsPartyContext } from '@/components/legal/termsContext';
import { useAuthStore } from '@/store/auth';

type RequestFlow =
  | { kind: 'idle' | 'checking' | 'identity-required' | 'submitting' | 'failed' }
  | { kind: 'retryable'; payload: SellerPayoutRequestInput }
  | { kind: 'review'; eventId: string; version: number; legalName: string; jurisdiction: string; signal: AbortSignal };

type PayoutOptions = Awaited<ReturnType<typeof getSellerPayouts>>['data'];

function canRequestPayout(options: PayoutOptions) {
  return options.request_enabled === true && options.seller_payout_method === 'connect' &&
    !options.requests.some(request => request.status === 'pending');
}

export default function InternationalPayoutRequest({ isOwner }: { isOwner: () => boolean }) {
  const user = useAuthStore(state => state.user);
  const context = getTermsPartyContext(user);
  const [options, setOptions] = useState<PayoutOptions | 'failed' | null>(null);
  const [submittedStatus, setSubmittedStatus] = useState<SellerPayoutRequestStatus>();
  const [flow, setFlow] = useState<RequestFlow>({ kind: 'idle' });
  const lifetime = useRef<AbortController | null>(null);
  const checking = useRef(false);
  const submitting = useRef(false);

  const isCurrent = useCallback((signal: AbortSignal) => !signal.aborted && isOwner(), [isOwner]);

  const loadOptions = useCallback(async (signal: AbortSignal) => {
    if (!isCurrent(signal)) return;
    setOptions(null);
    try {
      const { data } = await getSellerPayouts(signal);
      if (!isCurrent(signal)) return;
      if (!canRequestPayout(data)) {
        setFlow(current => current.kind === 'retryable' ? { kind: 'idle' } : current);
      }
      setOptions(data);
      setSubmittedStatus(undefined);
    } catch {
      if (isCurrent(signal)) setOptions('failed');
    }
  }, [isCurrent]);

  useEffect(() => {
    if (!isOwner()) return;
    const request = new AbortController();
    lifetime.current = request;
    void loadOptions(request.signal);
    return () => request.abort();
  }, [isOwner, loadOptions]);

  const startRequest = async () => {
    const signal = lifetime.current?.signal;
    if (!signal || !isCurrent(signal) || checking.current) return;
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

  const postRequest = async (payload: SellerPayoutRequestInput, signal: AbortSignal) => {
    if (!isCurrent(signal) || submitting.current) return;
    submitting.current = true;
    setFlow({ kind: 'submitting' });
    try {
      const { data } = await submitSellerPayoutRequest(payload, signal);
      if (!isCurrent(signal)) return;
      setSubmittedStatus(data.status);
      setFlow({ kind: 'idle' });
      if (data.status !== 'pending') void loadOptions(signal);
    } catch (error) {
      if (!isCurrent(signal)) return;
      const httpStatus = isAxiosError(error) ? error.response?.status : undefined;
      if (httpStatus && httpStatus >= 400 && httpStatus < 500 && ![401, 408, 425, 429].includes(httpStatus)) {
        setFlow({ kind: 'failed' });
        void loadOptions(signal);
      } else {
        setFlow({ kind: 'retryable', payload });
      }
    } finally {
      submitting.current = false;
    }
  };

  const submitRequest = (acceptance: TermsAcceptResponse) => {
    if (flow.kind !== 'review' || !isCurrent(flow.signal) || submitting.current) return;
    if (!acceptance.id) {
      setFlow({ kind: 'failed' });
      return;
    }
    const payload = {
      id: crypto.randomUUID(),
      reason: 'Seller outside Stripe-supported countries',
      terms_acceptance_id: acceptance.id,
      identity_event_id: flow.eventId,
      identity_version: flow.version,
    };
    void postRequest(payload, flow.signal);
  };

  const payoutOptions = options === 'failed' ? null : options;
  const enabled = payoutOptions?.request_enabled === true;
  const status = submittedStatus ?? payoutOptions?.requests[0]?.status;
  const eligible = payoutOptions && canRequestPayout(payoutOptions) && status !== 'pending';
  const signal = lifetime.current?.signal;
  const canReload = signal && (options === 'failed' || (options !== null && flow.kind === 'retryable'));

  if (!enabled && options !== 'failed' && !submittedStatus && flow.kind !== 'failed' && flow.kind !== 'retryable') return null;

  return (
    <div className="space-y-2">
      {enabled && <p className="text-gray-600">International payout is for sellers Stripe can&apos;t pay. It is paid in USDC on Solana, with a 30-day hold.</p>}
      {options === 'failed' && <p role="status" className="text-gray-600">Couldn&apos;t load international payout options.</p>}
      {status && (enabled || submittedStatus) && <p role="status" className="text-gray-900">International payout request status <strong>{status}</strong></p>}
      {eligible && context && (flow.kind === 'idle' || flow.kind === 'failed') && (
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
      {(flow.kind === 'failed' || flow.kind === 'retryable') && <p role="alert" className="text-red-700">Could not complete your international payout request.</p>}
      {options !== null && signal && flow.kind === 'retryable' && (
        <button type="button" onClick={() => postRequest(flow.payload, signal)} className="min-h-11 font-medium text-indigo-700 underline">
          Retry payout request
        </button>
      )}
      {canReload && (
        <button type="button" onClick={() => loadOptions(signal)} disabled={flow.kind === 'submitting'} className="ml-2 min-h-11 font-medium text-indigo-700 underline">
          Reload payout options
        </button>
      )}
    </div>
  );
}
