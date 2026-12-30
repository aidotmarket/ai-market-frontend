import type { AxiosRequestConfig } from 'axios';
import { api, type OwnedRequest } from '@/api/client';
import { privateReadOptions } from '@/api/privateReads';
import {
  isSponsoredSlotsEnabled,
  type Availability, type Checkout, type CheckoutRequest, type CheckoutStatus,
  type Quote, type SlotRequest, type SponsoredBooking,
} from '@/lib/sponsoredSlots';

export async function checkAvailability(request: SlotRequest) {
  return (await api.post<Availability>('/sponsored-slots/availability', request)).data;
}

export async function getQuote(request: SlotRequest) {
  return (await api.post<Quote | null>('/sponsored-slots/quote', request)).data;
}

export async function startCheckout(request: CheckoutRequest) {
  const options: AxiosRequestConfig & Pick<OwnedRequest, 'skipAuthReplay' | 'refreshAuthWithoutReplay'> = {
    skipAuthReplay: true, refreshAuthWithoutReplay: true,
  };
  return (await api.post<Checkout>('/sponsored-slots/checkout', request, options)).data;
}

export async function getCheckoutStatus(bookingId: string, signal: AbortSignal) {
  return (await api.get<CheckoutStatus>(`/sponsored-slots/checkout/${encodeURIComponent(bookingId)}`, {
    ...privateReadOptions, signal,
  })).data;
}

const bookingReadOptions = {
  ...privateReadOptions,
  headers: { 'Cache-Control': 'no-store' },
};

export async function getSponsoredBookings({ limit = 20, offset = 0, signal }: {
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
} = {}) {
  return (await api.get<SponsoredBooking[]>('/sponsored-slots/bookings', {
    ...bookingReadOptions, params: { limit, offset }, signal,
  })).data;
}

export async function getSponsoredBooking(bookingId: string, signal: AbortSignal) {
  return (await api.get<SponsoredBooking>(`/sponsored-slots/bookings/${encodeURIComponent(bookingId)}`, {
    ...bookingReadOptions, signal,
  })).data;
}

export async function reportSponsoredEvent(serve_token: string, kind: 'impression' | 'click') {
  if (!isSponsoredSlotsEnabled()) return;
  const options: AxiosRequestConfig & Pick<OwnedRequest, 'skipAuthReplay'> = {
    adapter: 'fetch',
    withCredentials: true,
    fetchOptions: { cache: 'no-store', credentials: 'include', keepalive: kind === 'click' },
    skipAuthReplay: true,
  };
  try {
    await api.post('/sponsored-slots/events', { serve_token, kind }, options);
  } catch {
    // Attribution is best-effort, including when a serve token has expired.
  }
}
