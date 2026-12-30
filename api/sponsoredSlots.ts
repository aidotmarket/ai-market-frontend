import type { AxiosRequestConfig } from 'axios';
import { api, type OwnedRequest } from '@/api/client';
import { bindActorRequest, privateReadOptions } from '@/api/privateReads';
import { useAuthStore } from '@/store/auth';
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

async function readBookings<T extends SponsoredBooking | SponsoredBooking[]>(
  seller: string, path: string, signal?: AbortSignal, params?: { limit: number; offset: number },
) {
  const { assertActor, options } = bindActorRequest({
    actor: seller, isCurrent: () => useAuthStore.getState().isAuthenticated,
  }, signal);
  assertActor();
  const { data } = await api.get<T>(path, {
    ...options, headers: { 'Cache-Control': 'no-store' }, params,
  });
  assertActor();
  const bookings = Array.isArray(data) ? data : [data];
  if (bookings.some(booking => booking.seller_id !== seller)) throw new Error('Booking seller mismatch');
  return data;
}

export function getSponsoredBookings(seller: string, { limit = 20, offset = 0, signal }: {
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
} = {}) {
  return readBookings<SponsoredBooking[]>(seller, '/sponsored-slots/bookings', signal, { limit, offset });
}

export function getSponsoredBooking(seller: string, bookingId: string, signal: AbortSignal) {
  return readBookings<SponsoredBooking>(seller, `/sponsored-slots/bookings/${encodeURIComponent(bookingId)}`, signal);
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
