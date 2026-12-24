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

/** Build the listing-local login URL; returns '' when the flag is off or the path is not canonical. */
export function listingLoginContinuationHref(path: string): string {
  const target = safeListingPath(path);
  return target ? `/login?${new URLSearchParams({
    redirect: target, [LISTING_LOGIN_CONTINUATION_PARAM]: LISTING_LOGIN_CONTINUATION_VALUE,
  })}` : '';
}

/** Explicit, listing-only "Sign in again" marker; never added by any other caller. */
export const LISTING_REAUTH_PARAM = 'reauth';
export const LISTING_REAUTH_VALUE = 'listing';

/**
 * The listing login URL plus the explicit re-authentication marker, for a
 * deliberate "Sign in again" click only. Returns '' when the flag is off or the
 * path is not canonical.
 */
export function listingReauthLoginHref(path: string): string {
  const target = safeListingPath(path);
  return target ? `/login?${new URLSearchParams({
    redirect: target, [LISTING_LOGIN_CONTINUATION_PARAM]: LISTING_LOGIN_CONTINUATION_VALUE,
    [LISTING_REAUTH_PARAM]: LISTING_REAUTH_VALUE,
  })}` : '';
}

/**
 * True only for the exact marker set `listingReauthLoginHref` builds: the
 * re-authentication marker, the listing continuation and one canonical listing
 * redirect, with the flag on. Anything else keeps ordinary login handling.
 */
export function isListingReauthLogin(params: { get(name: string): string | null }): boolean {
  const redirect = params.get('redirect');
  return params.get(LISTING_REAUTH_PARAM) === LISTING_REAUTH_VALUE
    && params.get(LISTING_LOGIN_CONTINUATION_PARAM) === LISTING_LOGIN_CONTINUATION_VALUE
    && !!redirect && safeListingPath(redirect) === redirect;
}

// Customer requests, plus the Terms acceptance page (whose own query is checked by validateRedirect).
const RETURN_PATHNAME = /^\/(?:requests(?:\/|$)|legal\/terms\/accept$)/;

/**
 * The one dashboard page a sign-in may return to: an inquiry thread opened from
 * a message email. Exactly `/dashboard/inquiries/{uuid}` as the backend builds
 * it, with no query, hash, encoding, control character or extra segment.
 */
export const INQUIRY_THREAD_RETURN = /^\/dashboard\/inquiries\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![\s\S])/;

function safeRequestPath(path?: string | null): string {
  if (path && (PENDING_ACTION_CONTINUATION.test(path) || CHECKOUT_HANDOFF_PATH.test(path)
    || INQUIRY_THREAD_RETURN.test(path))) return path;
  const validated = validateRedirect(path, '');
  if (!validated || !path?.startsWith('/') || /[\u0000-\u001f\u007f-\u009f]/u.test(validated)) return '';
  // Validate a decoded copy, but keep encoded query delimiters and values intact.
  const decodedUrl = new URL(validated, 'https://ai.market');
  const url = new URL(path, 'https://ai.market');
  return url.origin === 'https://ai.market' && RETURN_PATHNAME.test(url.pathname)
    && RETURN_PATHNAME.test(decodedUrl.pathname)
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
