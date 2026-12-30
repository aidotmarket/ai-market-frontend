import { LISTING_UUID } from './listing-http-status';
import type { CheckoutRequest } from './sponsoredSlots';

export interface SavedCheckout extends CheckoutRequest {
  submitted?: boolean;
  booking_id: string | null;
  expires_at: string;
}

const prefix = 'aim.sponsored-checkout:';
const sellerPrefix = (sellerId: string) => prefix + encodeURIComponent(sellerId) + ':';

export function checkoutStorageKey(sellerId: string, listingId: string) {
  return sellerPrefix(sellerId) + encodeURIComponent(listingId);
}

export function readCheckout(key: string): SavedCheckout | null | undefined {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const saved: SavedCheckout = JSON.parse(raw);
    const bookingId = saved?.booking_id ?? null;
    if (typeof saved?.token === 'string' && saved.token &&
      typeof saved.request_key === 'string' && LISTING_UUID.test(saved.request_key) &&
      (bookingId === null ? saved.submitted === true : typeof bookingId === 'string' && LISTING_UUID.test(bookingId)) &&
      Date.parse(saved.expires_at) > Date.now()) return { ...saved, booking_id: bookingId };
    sessionStorage.removeItem(key);
  } catch {
    return undefined;
  }
  return null;
}

export function saveCheckout(key: string, saved: SavedCheckout | null) {
  try {
    if (saved) sessionStorage.setItem(key, JSON.stringify(saved));
    else sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function clearMatching(predicate: (key: string) => boolean) {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(prefix) && predicate(key)) sessionStorage.removeItem(key);
    }
  } catch {
    // Storage may be inaccessible during logout.
  }
}

export function clearSponsoredBooking(bookingId: string) {
  clearMatching(key => readCheckout(key)?.booking_id === bookingId);
}

export function clearSponsoredCheckouts(keepSellerId?: string) {
  clearMatching(key => !keepSellerId || !key.startsWith(sellerPrefix(keepSellerId)));
}
