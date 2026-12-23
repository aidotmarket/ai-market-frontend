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

export function requestPublicListing(apiBase: string | undefined, ref: string, userAgent?: string | null, signal?: AbortSignal, lang?: string) {
  const path = LISTING_UUID.test(ref) ? 'resolve/' : '';
  // The UUID resolver returns only a slug, so ?lang= goes to the slug read alone.
  const query = lang && !path ? `?lang=${encodeURIComponent(lang)}` : '';
  return fetch(`${apiBase}/api/v1/public/listings/${path}${encodeURIComponent(ref)}${query}`, {
    cache: 'no-store',
    ...syntheticListingFetchOptions(userAgent),
    ...(signal ? {signal} : {}),
  });
}

// A language tag within the backend's 16-character ?lang= limit (a longer value gets 422).
const LISTING_LOCALE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/;
const isLocaleTag = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 16 && LISTING_LOCALE.test(value);

// The listing's own translations (J7-03); absent, null, empty or junk entries give none.
export function listingLocales(listing: unknown): string[] {
  const locales = (listing as {available_locales?: unknown} | null)?.available_locales;
  return Array.isArray(locales) ? [...new Set(locales.filter(isLocaleTag))] : [];
}

// A single well-formed ?lang= value; the backend's answer decides whether the listing has it.
export const requestedLocale = (requested: readonly string[]) =>
  requested.length === 1 && isLocaleTag(requested[0]) ? requested[0] : undefined;
