import { listingCategoryNames } from './marketplaceCategories';

export const sponsoredCategories = listingCategoryNames;

export function sponsoredCategoryKey(category?: string) {
  const key = (category ?? '').toLowerCase().replace(/\band\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return Object.hasOwn(sponsoredCategories, key) ? key : '';
}

export function isSponsoredSlotsEnabled(): boolean {
  return process.env.NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED === 'true';
}

export interface SlotRequest {
  listing_id: string;
  scope_key: string;
  slot_position: 1 | 2;
  duration_days: 7 | 14 | 30;
}

export interface Availability {
  start: string | null;
}

export interface Quote extends SlotRequest {
  token: string;
  seller_id: string;
  scope_type: 'global' | 'category';
  quoted_start: string;
  expires_at: string;
  rate_card_version: string;
  terms_version: string;
  disclosure_version: string;
  net_cents: number;
  tax_cents: number;
  gross_cents: number;
  currency: 'USD';
  receipt: string;
  refund_terms: string;
}

export interface CheckoutRequest {
  token: string;
  request_key: string;
}

export interface CheckoutStatus {
  state: 'checkout' | 'active' | 'closed' | 'void';
  message: string | null;
}

export interface Checkout {
  booking_id: string;
  state: CheckoutStatus['state'];
  url: string | null;
}

export interface SponsoredBooking extends SlotRequest {
  booking_id: string;
  seller_id: string;
  scope_type: 'global' | 'category';
  paid_seconds: number;
  created_at: string;
  net_cents: number;
  tax_cents: number;
  gross_cents: number;
  currency: string;
  rate_card_version: string;
  terms_version: string;
  disclosure_version: string;
  quoted_start: string;
  withdrawn_at: string | null;
  closed_at: string | null;
  override_at: string | null;
  state: string;
  range_seconds: Record<string, number>;
  captured_cents: number;
  refunded_cents: number;
  disputed_cents: number;
  metrics: { impressions: number; clicks: number; inquiries: number };
}

export function isStripeCheckoutUrl(value: string): boolean {
  if (!/^https:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password &&
      (url.hostname === 'checkout.stripe.com' || url.hostname.endsWith('.stripe.com'));
  } catch {
    return false;
  }
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function formatCents(cents: number): string {
  return usd.format(cents / 100);
}

const referenceRates = {
  category: { 1: { 7: 129, 14: 229, 30: 399 }, 2: { 7: 89, 14: 159, 30: 279 } },
  global: { 1: { 7: 249, 14: 449, 30: 799 }, 2: { 7: 179, 14: 319, 30: 579 } },
};

export function referencePrice(scope: Quote['scope_type'], slot: SlotRequest['slot_position'], days: SlotRequest['duration_days']) {
  return `$${referenceRates[scope][slot][days]}`;
}

export function sponsoredError(error: unknown) {
  const response = (error as { response?: { status?: number; data?: { detail?: string | { suggestion: Quote | null } } } })?.response;
  const detail = response?.data?.detail;
  return {
    status: response?.status,
    message: typeof detail === 'string' ? detail : undefined,
    suggestion: typeof detail === 'object' ? detail?.suggestion : undefined,
  };
}
