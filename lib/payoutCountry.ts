// Seller-only: whether our US Stripe platform can transfer to the seller's Stripe
// account country. Backend field `payout_country` on GET /seller/payouts and
// GET /connect/status. Never render this on buyer or public surfaces.
export interface PayoutCountry {
  country: string | null;
  supported: boolean | null;
  support: 'yes' | 'no' | 'unknown';
  check_mode: 'off' | 'shadow' | 'enforce';
  code: 'STRIPE_COUNTRY_NOT_SUPPORTED' | null;
  action_code: 'REQUEST_INTERNATIONAL_PAYOUT' | null;
}

export const STRIPE_PAYOUT_COUNTRIES =
  'Stripe can pay sellers with a Stripe account in the US, Canada, the UK, Switzerland, Australia, Singapore and most of Europe.';

/** True only when the backend asks the seller to request an international payout. */
export function needsInternationalPayout(field: unknown): boolean {
  return !!field && typeof field === 'object' &&
    (field as { action_code?: unknown }).action_code === 'REQUEST_INTERNATIONAL_PAYOUT';
}

const regionNames = new Intl.DisplayNames(['en'], { type: 'region', style: 'short' });

/** English country name for an ISO code, or null when it cannot be named. */
export function payoutCountryName(code: unknown): string | null {
  if (typeof code !== 'string' || !/^[A-Za-z]{2}$/.test(code.trim())) return null;
  const upper = code.trim().toUpperCase();
  try {
    const name = regionNames.of(upper);
    return name && name !== upper && name !== 'Unknown Region' ? name : null;
  } catch {
    return null;
  }
}

export const PAYOUT_COUNTRY_REQUEST = 'You can request an international payout instead.';
export const PAYOUT_COUNTRY_SUPPORT = 'Contact support@ai.market and we will help you.';

/** First sentence of the seller notice; the caller adds the request or support sentence. */
export function payoutCountryNotice(field: unknown): string {
  const country = field && typeof field === 'object' ? (field as { country?: unknown }).country : null;
  const name = payoutCountryName(country);
  return `Stripe can't send payouts from our US account to a Stripe account in ${name ?? 'your country'}.`;
}
