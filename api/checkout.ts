import { api, type OwnedRequest } from './client';
import axios, { type AxiosRequestConfig } from 'axios';
import { sessionCsrf as checkoutCsrf } from '@/lib/session-csrf';
import { useAuthStore } from '@/store/auth';
import { checkoutDomainEnabled, validHandoffToken } from '@/lib/checkout-domain';
import { isCheckoutHash } from '@/lib/checkout-held-agreement';
import type { CheckoutCreateResponse, CheckoutVerifyResponse, LicenseAcceptanceFields } from '@/types';

export { checkoutCsrf };

export type DomainCheckoutOptions =
  | { handoffToken: string; checkoutRequestId?: never }
  | { checkoutRequestId: string; handoffToken?: never };

export interface CheckoutHandoff {
  handoff_id: string;
  listing_id: string;
  version_id: string;
  status: 'open' | 'consumed' | 'expired' | 'superseded';
  expires_at: string;
  price_cents: number;
  currency: string;
  license_sha256: string;
  covenant_sha256: string;
  rider_sha256: string | null;
  held_agreement: unknown;
  checkout_status?: 'reserved' | 'provider_unknown' | 'finalised' | 'failed' | 'payment_conflict' | 'refunded';
  checkout_url?: string | null;
  transaction_id?: string;
  order_id?: string;
}

// No shared-client refresh/replay: the session and its CSRF must stay together.
const web = axios.create({
  baseURL: `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/v1`,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});

function session() {
  const token = useAuthStore.getState().token;
  if (!token) throw new Error('FIRST_PARTY_SESSION_REQUIRED');
  return { csrf: checkoutCsrf(token), headers: { Authorization: `Bearer ${token}` } };
}

export async function getCheckoutHandoff(token: string): Promise<CheckoutHandoff> {
  if (!checkoutDomainEnabled()) throw new Error('CHECKOUT_UNAVAILABLE');
  if (!validHandoffToken(token)) throw new Error('INVALID_HANDOFF');
  const { csrf, headers } = session();
  const { data } = await web.get<CheckoutHandoff>(`/checkout-handoffs/${token}`, {
    headers: { ...headers, 'X-CSRF-Token': csrf },
  });
  if (!data || !['open', 'consumed', 'expired', 'superseded'].includes(data.status)
    || ![data.handoff_id, data.listing_id, data.version_id].every(id => typeof id === 'string' && id.trim())
    || typeof data.expires_at !== 'string' || !Number.isFinite(Date.parse(data.expires_at))
    || !Number.isSafeInteger(data.price_cents) || data.price_cents < 0
    || typeof data.currency !== 'string' || data.currency.length !== 3 || !/^[A-Z]{3}$/.test(data.currency)
    || !isCheckoutHash(data.license_sha256) || !isCheckoutHash(data.covenant_sha256)
    || (data.rider_sha256 !== null && !isCheckoutHash(data.rider_sha256))
    || (data.status === 'open' && [data.checkout_status, data.checkout_url, data.transaction_id, data.order_id]
      .some(field => field !== undefined))
    || (data.status === 'consumed' && !['reserved', 'provider_unknown', 'finalised', 'failed', 'payment_conflict', 'refunded']
      .includes(data.checkout_status ?? ''))) throw new Error('INVALID_RESPONSE');
  return data;
}

export async function createCheckout(
  listingId: string,
  versionId?: string,
  acceptance?: LicenseAcceptanceFields,
  options?: DomainCheckoutOptions,
): Promise<CheckoutCreateResponse> {
  if (checkoutDomainEnabled()) {
    if (!options || (!options.handoffToken && !options.checkoutRequestId)) throw new Error('CHECKOUT_REQUEST_ID_REQUIRED');
    if (options.handoffToken && !validHandoffToken(options.handoffToken)) throw new Error('INVALID_HANDOFF');
    if (options.checkoutRequestId && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(options.checkoutRequestId)) throw new Error('INVALID_CHECKOUT_REQUEST_ID');
    if (!acceptance || acceptance.authority_confirmed !== true || !/^[A-Za-z]{2}$/.test(acceptance.jurisdiction)
      || !acceptance.typed_name.trim() || !acceptance.signer_title.trim() || !acceptance.business_legal_name.trim()) throw new Error('LICENSE_AUTHORITY_REQUIRED');
    const { csrf, headers } = session();
    const { data } = await web.post<CheckoutCreateResponse>('/checkout/create', {
      listing_id: listingId,
      ...(versionId ? { version_id: versionId } : {}),
      ...(options.handoffToken ? { handoff_token: options.handoffToken } : { checkout_request_id: options.checkoutRequestId }),
      ...acceptance,
      csrf,
    }, { headers });
    return data;
  }
  const frontendUrl = typeof window !== 'undefined' ? window.location.origin : '';
  const payload = {
    listing_id: listingId,
    ...(versionId ? { version_id: versionId } : {}),
    ...(acceptance ?? {}),
    success_url: `${frontendUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${frontendUrl}/checkout/cancel`,
  };
  const noReplay: AxiosRequestConfig & Pick<OwnedRequest, 'skipAuthReplay' | 'refreshAuthWithoutReplay'> = {
    skipAuthReplay: true, refreshAuthWithoutReplay: true,
  };
  const res = acceptance?.held_agreement_accepted
    ? await api.post<CheckoutCreateResponse>('/checkout/create', payload, noReplay)
    : await api.post<CheckoutCreateResponse>('/checkout/create', payload);
  return res.data;
}

export async function verifyCheckout(sessionId: string, signal?: AbortSignal): Promise<CheckoutVerifyResponse> {
  const res = await api.get<CheckoutVerifyResponse>(`/checkout/verify/${encodeURIComponent(sessionId)}`, { signal });
  return res.data;
}
