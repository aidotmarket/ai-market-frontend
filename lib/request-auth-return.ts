import { PENDING_ACTION_CONTINUATION, validateListingRedirect, validateRedirect } from '@/lib/redirect';

import { CHECKOUT_HANDOFF_PATH } from '@/lib/checkout-domain';

type Method = 'oauth' | 'email';
const KEY = 'request_auth_return';
const TTL = 30 * 60_000;

/** Explicit login query marker that opts a canonical listing redirect into this return slot. */
export const LISTING_LOGIN_CONTINUATION_PARAM = 'continuation';
export const LISTING_LOGIN_CONTINUATION_VALUE = 'listing';
const LISTING_SCOPE = 'listing';
const CANONICAL_LISTING_PATH = /^\/listings\/[a-z0-9](?:[a-z0-9-]{0,198}[a-z0-9])?$/;

const listingContinuationEnabled = () => process.env.NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED === 'true';

/** One canonical `/listings/{slug}` path only: no query, hash, encoding, controls or extra segment. */
function safeListingPath(path?: string | null): string {
  return listingContinuationEnabled() && typeof path === 'string' && CANONICAL_LISTING_PATH.test(path)
    && validateListingRedirect(path) === path ? path : '';
}

/**
 * Carry an explicit listing marker between `/login` and `/register` (sign-up
 * hop and its way back). Returns '' unless the marker is exactly present and the
 * path is canonical with the flag on; callers then keep their existing link.
 */
export function listingAuthContinuationHref(page: '/login' | '/register', path?: string | null, continuation?: string | null): string {
  const target = continuation === LISTING_LOGIN_CONTINUATION_VALUE ? safeListingPath(path) : '';
  return target ? `${page}?${new URLSearchParams({
    redirect: target, [LISTING_LOGIN_CONTINUATION_PARAM]: LISTING_LOGIN_CONTINUATION_VALUE,
  })}` : '';
}

/** Build the listing-local login URL; returns '' when the flag is off or the path is not canonical. */
export function listingLoginContinuationHref(path: string): string {
  return listingAuthContinuationHref('/login', path, LISTING_LOGIN_CONTINUATION_VALUE);
}

function safeRequestPath(path?: string | null): string {
  if (path && (PENDING_ACTION_CONTINUATION.test(path) || CHECKOUT_HANDOFF_PATH.test(path))) return path;
  const validated = validateRedirect(path, '');
  if (!validated || !path?.startsWith('/') || /[\u0000-\u001f\u007f-\u009f]/u.test(validated)) return '';
  // Validate a decoded copy, but keep encoded query delimiters and values intact.
  const decodedUrl = new URL(validated, 'https://ai.market');
  const url = new URL(path, 'https://ai.market');
  return url.origin === 'https://ai.market' && /^\/requests(?:\/|$)/.test(url.pathname)
    && /^\/requests(?:\/|$)/.test(decodedUrl.pathname)
    ? `${url.pathname}${url.search}${url.hash}` : '';
}

// Email links may open in a new tab. Confirmation tokens still require the owner session.
const storage = (method: Method) => method === 'email' ? localStorage : sessionStorage;

export function saveRequestAuthReturn(method: Method, path?: string | null, continuation?: string | null): void {
  try {
    const listing = continuation === LISTING_LOGIN_CONTINUATION_VALUE ? safeListingPath(path) : '';
    const target = listing || safeRequestPath(path);
    if (target) {
      storage(method).setItem(KEY, JSON.stringify(listing
        ? { path: target, deadline: Date.now() + TTL, scope: LISTING_SCOPE }
        : { path: target, deadline: Date.now() + TTL }));
    } else storage(method).removeItem(KEY);
  } catch { /* Unavailable browser storage must not block sign-in. */ }
}

export function consumeRequestAuthReturn(method: Method, fallback: string): string {
  try {
    const saved = JSON.parse(storage(method).getItem(KEY) || 'null');
    storage(method).removeItem(KEY);
    if (saved && Number.isFinite(saved.deadline) && saved.deadline > Date.now()
      && saved.deadline <= Date.now() + TTL) {
      return (saved.scope === LISTING_SCOPE ? safeListingPath(saved.path) : safeRequestPath(saved.path)) || fallback;
    }
  } catch { /* Invalid or unavailable storage uses the existing continuation. */ }
  return fallback;
}
