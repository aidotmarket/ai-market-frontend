import type { AxiosRequestConfig } from 'axios';
import { api, type OwnedRequest } from '@/api/client';
import { privateReadOptions } from '@/api/privateReads';
import type { Availability, Checkout, CheckoutRequest, CheckoutStatus, Quote, SlotRequest } from '@/lib/sponsoredSlots';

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
