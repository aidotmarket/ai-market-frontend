import { LISTING_UUID } from './listing-http-status';

const SYNTHETIC_HARNESS_USER_AGENT_TOKEN = 'ai-market-e2e-harness';

export function syntheticListingFetchOptions(userAgent?: string | null) {
  // Match the backend's should_count_view; never forward the full incoming UA.
  if (!userAgent?.toLowerCase().includes(SYNTHETIC_HARNESS_USER_AGENT_TOKEN)) return undefined;
  return {
    headers: { 'User-Agent': SYNTHETIC_HARNESS_USER_AGENT_TOKEN },
    cache: 'no-store' as const,
  };
}

export function requestPublicListing(apiBase: string | undefined, ref: string, userAgent?: string | null, signal?: AbortSignal, lang?: string | null) {
  const path = LISTING_UUID.test(ref) ? 'resolve/' : '';
  const query = lang ? `?lang=${encodeURIComponent(lang)}` : '';
  return fetch(`${apiBase}/api/v1/public/listings/${path}${encodeURIComponent(ref)}${query}`, {
    cache: 'no-store',
    ...syntheticListingFetchOptions(userAgent),
    ...(signal ? {signal} : {}),
  });
}

// A language tag that fits the backend's 16-character ?lang= limit.
const LISTING_LOCALE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/;

// The listing's own translations (J7-03); absent, null, empty or junk entries give none.
export function listingLocales(listing: unknown): string[] {
  const locales = (listing as {available_locales?: unknown} | null)?.available_locales;
  if (!Array.isArray(locales)) return [];
  return [...new Set(locales.filter((locale): locale is string =>
    typeof locale === 'string' && locale.length <= 16 && LISTING_LOCALE.test(locale)))];
}

// A single ?lang= value naming one of the listing's translations; anything else is ignored.
export function listedLocale(listing: unknown, requested: readonly string[]): string | undefined {
  return requested.length === 1 && listingLocales(listing).includes(requested[0]) ? requested[0] : undefined;
}
