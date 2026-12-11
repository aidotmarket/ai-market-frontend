'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import Link from 'next/link';
import { getSellerPayouts, submitSellerPayoutRequest, type SellerPayoutRequestInput, type SellerPayoutRequestStatus } from '@/api/seller';
import { getSellerLegalIdentity } from '@/api/sellerLegalIdentity';
import type { TermsAcceptResponse } from '@/api/legal';
import TermsAcceptanceForm from '@/components/legal/TermsAcceptanceForm';
import { getTermsPartyContext } from '@/components/legal/termsContext';
import { INTERNATIONAL_PAYOUT_REQUEST_PREFIX, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';

type RequestFlow =
  | { kind: 'idle' | 'checking' | 'identity-required' | 'submitting' | 'failed' }
  | { kind: 'review'; eventId: string; version: number; legalName: string; jurisdiction: string; signal: AbortSignal };

type PayoutOptions = Awaited<ReturnType<typeof getSellerPayouts>>['data'];

function canRequestPayout(options: PayoutOptions) {
  return options.request_enabled === true && options.seller_payout_method === 'connect' &&
    !options.requests.some(request => request.status === 'pending');
}

function readSavedRequest(key: string, sessionId: string | null) {
  try {
    const saved: { sessionId: string; payload: SellerPayoutRequestInput } | null = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    const payload = saved?.payload;
    if (sessionId && saved?.sessionId === sessionId && payload &&
        typeof payload.id === 'string' && typeof payload.reason === 'string' &&
        typeof payload.terms_acceptance_id === 'string' && typeof payload.identity_event_id === 'string' &&
        Number.isInteger(payload.identity_version) && payload.identity_version > 0) return payload;
  } catch {
    // The stored request can be unreadable.
  }
  return null;
}

export default function InternationalPayoutRequest({ isOwner, sessionId }: { isOwner: () => boolean; sessionId: string | null }) {
  const user = useAuthStore(state => state.user);
  const context = getTermsPartyContext(user);
  const storageKey = user?.id ? `${INTERNATIONAL_PAYOUT_REQUEST_PREFIX}${user.id}` : null;
  const [savedRequest, setSavedRequest] = useState<SellerPayoutRequestInput | null>(null);
  const savedRequestRef = useRef(savedRequest);
  const [options, setOptions] = useState<PayoutOptions | 'failed' | null>(null);
  const [submittedStatus, setSubmittedStatus] = useState<SellerPayoutRequestStatus>();
  const [flow, setFlow] = useState<RequestFlow>({ kind: 'idle' });
  const lifetime = useRef<AbortController | null>(null);
  const checking = useRef(false);
  const submitting = useRef(false);

  const isCurrent = useCallback((signal: AbortSignal) => !signal.aborted && isOwner(), [isOwner]);

  const storeRequest = useCallback((payload: SellerPayoutRequestInput | null) => {
    savedRequestRef.current = payload;
    setSavedRequest(payload);
    if (!storageKey) return;
    try {
      if (payload && sessionId) sessionStorage.setItem(storageKey, JSON.stringify({ sessionId, payload }));
      else sessionStorage.removeItem(storageKey);
    } catch {
      // The request can still be retried from component state.
    }
  }, [sessionId, storageKey]);

  useLayoutEffect(() => {
    if (!storageKey || !isOwner()) return;
    const payload = readSavedRequest(storageKey, sessionId);
    if (!payload) {
      storeRequest(null);
      return;
    }
    savedRequestRef.current = payload;
    setSavedRequest(payload);
  }, [isOwner, sessionId, storageKey, storeRequest]);

  useLayoutEffect(() => subscribeAuthSessionOwner(change => {
    if (change !== 'logout') return;
    lifetime.current?.abort();
    storeRequest(null);
    setFlow({ kind: 'idle' });
  }), [storeRequest]);

  const loadOptions = useCallback(async (signal: AbortSignal) => {
    if (!isCurrent(signal)) return;
    setOptions(null);
    try {
      const { data } = await getSellerPayouts(signal);
      if (!isCurrent(signal)) return;
      if (!canRequestPayout(data) && savedRequestRef.current) {
        storeRequest(null);
        setFlow(current => current.kind === 'failed' ? { kind: 'idle' } : current);
      }
      setOptions(data);
      setSubmittedStatus(undefined);
    } catch {
      if (isCurrent(signal)) setOptions('failed');
    }
  }, [isCurrent, storeRequest]);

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
      storeRequest(null);
      setSubmittedStatus(data.status);
      setFlow({ kind: 'idle' });
      if (data.status !== 'pending') void loadOptions(signal);
    } catch (error) {
      if (!isCurrent(signal)) return;
      setFlow({ kind: 'failed' });
      const httpStatus = isAxiosError(error) ? error.response?.status : undefined;
      if (httpStatus && httpStatus >= 400 && httpStatus < 500 && ![401, 408, 425, 429].includes(httpStatus)) {
        storeRequest(null);
        void loadOptions(signal);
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
    storeRequest(payload);
    void postRequest(payload, flow.signal);
  };

  const payoutOptions = options === 'failed' ? null : options;
  const enabled = payoutOptions?.request_enabled === true;
  const status = submittedStatus ?? payoutOptions?.requests[0]?.status;
  const eligible = payoutOptions && canRequestPayout(payoutOptions) && status !== 'pending';
  const signal = lifetime.current?.signal;
  const canRetry = options !== null && savedRequest && signal && flow.kind !== 'submitting';

  if (!enabled && options !== 'failed' && !savedRequest && !submittedStatus && flow.kind !== 'failed') return null;

  return (
    <div className="space-y-2">
      {enabled && <p className="text-gray-600">International payout is for sellers Stripe can&apos;t pay. It is paid in USDC on Solana, with a 30-day hold.</p>}
      {options === 'failed' && signal && (
        <p role="status" className="text-gray-600">
          Couldn&apos;t load international payout options.{' '}
          <button type="button" onClick={() => loadOptions(signal)} disabled={flow.kind === 'submitting'} className="min-h-11 font-medium text-indigo-700 underline">
            Reload payout options
          </button>
        </p>
      )}
      {status && (enabled || submittedStatus) && <p role="status" className="text-gray-900">International payout request status <strong>{status}</strong></p>}
      {eligible && context && !savedRequest && (flow.kind === 'idle' || flow.kind === 'failed') && (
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
      {(flow.kind === 'failed' || canRetry) && <p role="alert" className="text-red-700">Could not complete your international payout request.</p>}
      {canRetry && (
        <button type="button" onClick={() => postRequest(savedRequest, signal)} className="min-h-11 font-medium text-indigo-700 underline">
          Retry payout request
        </button>
      )}
    </div>
  );
}
