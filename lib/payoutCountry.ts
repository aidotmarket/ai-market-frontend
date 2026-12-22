// Seller-only: whether our US Stripe platform can transfer to the seller's Stripe
// account country. Backend field `payout_country` on GET /seller/payouts and
// GET /connect/status. Never render this on buyer or public surfaces.
export interface PayoutCountry {
  country: string | null;
  supported: boolean | null;
  support: 'yes' | 'no' | 'unknown';
  code: 'STRIPE_COUNTRY_NOT_SUPPORTED' | null;
  action_code: 'REQUEST_INTERNATIONAL_PAYOUT' | null;
}

/** True only when the backend asks the seller to request an international payout. */
export function needsInternationalPayout(field: unknown): boolean {
  return !!field && typeof field === 'object' &&
    (field as { action_code?: unknown }).action_code === 'REQUEST_INTERNATIONAL_PAYOUT';
}

const regionNames = new Intl.DisplayNames(['en'], { type: 'region', style: 'short' });

// Countries whose English name takes "the" in a sentence ("in the Philippines").
const WITH_ARTICLE = new Set([
  'AE', 'BS', 'CF', 'CK', 'DO', 'FK', 'FO', 'GB', 'GM', 'KY', 'MH', 'MV', 'NL', 'PH', 'SB', 'US', 'VG',
]);

/** English country name for an ISO code, ready for "in …", or null when it cannot be named. */
export function payoutCountryName(code: unknown): string | null {
  if (typeof code !== 'string' || !/^[A-Za-z]{2}$/.test(code.trim())) return null;
  const upper = code.trim().toUpperCase();
  try {
    const name = regionNames.of(upper);
    if (!name || name === upper || name === 'Unknown Region') return null;
    return WITH_ARTICLE.has(upper) ? `the ${name}` : name;
  } catch {
    return null;
  }
}

export const PAYOUT_COUNTRY_REQUEST = 'You can request an international payout instead.';

/** First sentence of the seller notice; the caller adds the request or support sentence. */
export function payoutCountryNotice(field: unknown): string {
  const country = field && typeof field === 'object' ? (field as { country?: unknown }).country : null;
  const name = payoutCountryName(country);
  return `Stripe can't send payouts from our US account to a Stripe account in ${name ?? 'your country'}.`;
}
