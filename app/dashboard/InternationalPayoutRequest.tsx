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
import {
  needsInternationalPayout,
  PAYOUT_COUNTRY_REQUEST,
  payoutCountryNotice,
} from '@/lib/payoutCountry';
import { STRIPE_PAYS_SELLERS } from '@/lib/stripeSellerCountries';

type RequestFlow =
  | { kind: 'idle' | 'checking' | 'identity-required' | 'submitting' | 'failed' }
  | { kind: 'retryable'; payload: SellerPayoutRequestInput }
  | { kind: 'review'; eventId: string; version: number; legalName: string; jurisdiction: string; signal: AbortSignal };

type PayoutOptions = Awaited<ReturnType<typeof getSellerPayouts>>['data'];

function canRequestPayout(options: PayoutOptions) {
  return options.request_enabled === true && options.seller_payout_method === 'connect' &&
    !options.requests.some(request => request.status === 'pending');
}

// Shown only to the signed-in seller: never put this on buyer or public pages.
function showCountryNotice(options: PayoutOptions | null, submittedStatus?: SellerPayoutRequestStatus) {
  return !!options && options.seller_payout_method === 'connect' && needsInternationalPayout(options.payout_country) &&
    submittedStatus !== 'pending' && !options.requests.some(request => request.status === 'pending');
}

const REQUEST_ANCHOR = 'international-payout-request';

/**
 * `setup`: the seller setup card, before and during Stripe setup.
 * `notice`: elsewhere; renders only when Stripe cannot pay the seller's country
 * or the seller has a request open.
 * `knownPayoutCountry`: the field the caller already read, used when our own read fails.
 */
export default function InternationalPayoutRequest({ isOwner, variant = 'setup', className, knownPayoutCountry }: {
  isOwner: () => boolean;
  variant?: 'setup' | 'notice';
  className?: string;
  knownPayoutCountry?: unknown;
}) {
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
  const openRequest = submittedStatus === 'pending' || !!payoutOptions?.requests.some(request => request.status === 'pending');
  const onInternationalPayout = payoutOptions?.seller_payout_method === 'held';
  const canRequestNow = !!payoutOptions && canRequestPayout(payoutOptions) && status !== 'pending' && !!context;
  const signal = lifetime.current?.signal;
  const canReload = signal && (options === 'failed' || (options !== null && flow.kind === 'retryable'));

  // When our read fails, fall back to the country the caller already knows.
  const countryNotice = showCountryNotice(payoutOptions, submittedStatus) ||
    (options === 'failed' && !openRequest && needsInternationalPayout(knownPayoutCountry));
  const requestDetails = enabled || options === 'failed' || !!submittedStatus || openRequest ||
    flow.kind === 'failed' || flow.kind === 'retryable';
  const requestLink = canRequestNow && (flow.kind === 'idle' || flow.kind === 'failed');

  if (variant === 'notice' && !countryNotice && !submittedStatus && !openRequest && flow.kind === 'idle') return null;

  const supportLink = <a href="mailto:support@ai.market" className="underline">support@ai.market</a>;
  const notice = countryNotice && (
    <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
      {payoutCountryNotice(payoutOptions ? payoutOptions.payout_country : knownPayoutCountry)}{' '}
      {canRequestNow ? PAYOUT_COUNTRY_REQUEST : <>Contact {supportLink} and we will help you.</>}
    </p>
  );
  // No second sentence while loading, with a request open, or on international payout.
  const elsewhere = options === null || openRequest || onInternationalPayout ? null
    : canRequestNow
      ? <>If your business is registered elsewhere,{' '}
        {requestLink
          ? <a href={`#${REQUEST_ANCHOR}`} className="text-indigo-700 underline">request an international payout</a>
          : 'request an international payout'}{' '}
        instead.</>
      : <>If your business is registered elsewhere, contact {supportLink}.</>;
  const countriesLine = variant === 'setup' && !countryNotice && (
    <p className="text-gray-600">{STRIPE_PAYS_SELLERS}{elsewhere && <> {elsewhere}</>}</p>
  );

  const Frame = variant === 'notice' ? 'section' : 'div';
  const frame = {
    'aria-label': variant === 'notice' ? 'International payout' : undefined,
    className: ['space-y-2', className].filter(Boolean).join(' '),
  };
  if (!requestDetails) {
    return notice || countriesLine ? <Frame {...frame}>{countriesLine}{notice}</Frame> : null;
  }

  return (
    <Frame {...frame}>
      {countriesLine}
      {notice}
      {enabled && <p className="text-gray-600">International payout is for sellers Stripe can&apos;t pay. It is paid in USDC on Solana, with a 30-day hold.</p>}
      {options === 'failed' && <p role="status" className="text-gray-600">Couldn&apos;t load international payout options.</p>}
      {status && (enabled || submittedStatus || openRequest) && <p role="status" className="text-gray-900">International payout request status <strong>{status}</strong></p>}
      {requestLink && (
        <button id={REQUEST_ANCHOR} type="button" onClick={startRequest} className="min-h-11 rounded-lg border border-indigo-300 px-4 font-medium text-indigo-700 hover:bg-indigo-50">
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
    </Frame>
  );
}
