import { isRequestId } from './buyer-request-publication';
import { readRequestPrefillTarget } from './request-prefill';
import { LISTING_UUID } from './listing-http-status';
import { agentPagesEnabled } from './agent-pages';

export const AIM_DATA_CONTINUATION = /^\/oauth\/authorize\?request=([A-Za-z0-9_-]{43})(?![\s\S])/;
export const CONNECTOR_REQUEST_ID = /^[A-Za-z0-9_-]{43}(?![\s\S])/;
export const CONNECTOR_CONTINUATION = /^\/oauth\/connect\?request=([A-Za-z0-9_-]{43})(?:&provisional_guest=1)?(?![\s\S])/;
export const connectorRequestPath = (request: string) => `/oauth/connect?request=${request}`;

export function connectorReturnPath(path: string | null | undefined) {
  const request = CONNECTOR_CONTINUATION.exec(path ?? '')?.[1];
  return request ? connectorRequestPath(request) : null;
}

export const PENDING_ACTION_CONTINUATION = /^\/confirm\/([a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12})\?t=([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])(?![\s\S])/;

const ALLOWED_PREFIXES = ['/listings', '/dashboard', '/checkout', '/requests'];
/** Exactly the Terms acceptance page, with an optional query and no fragment or control characters. */
export const TERMS_ACCEPT_REDIRECT = /^\/legal\/terms\/accept(?:\?[^#\u0000-\u001F\u007F-\u009F\u2028\u2029]*)?$/u;
const LISTING_DETAIL_REDIRECT = /^\/listings\/[a-z0-9](?:[a-z0-9._~-]*[a-z0-9])?(?:[?#][^\r\n]*)?$/i;
const REDIRECT_CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/u;

export function canonicalRequestResponsePath(requestId: string, responseId: string | string[] | undefined): string | null {
  if (!isRequestId(requestId) || typeof responseId !== 'string' || !isRequestId(responseId)) return null;
  return `/requests/${requestId}?response_id=${responseId}`;
}

/**
 * Validate a redirect URL to prevent open redirect attacks.
 * Decodes iteratively to handle double/triple encoding, blocks protocol-relative
 * and absolute URLs, and enforces an allowlist of path prefixes.
 * Returns the decoded safe path.
 */
export function validateRedirect(
  redirect: string | null | undefined,
  fallback: string = '/dashboard'
): string {
  if (!redirect || typeof redirect !== 'string') return fallback;

  if (AIM_DATA_CONTINUATION.test(redirect)) return redirect;
  const connector = connectorReturnPath(redirect);
  if (connector) return connector;
  if (PENDING_ACTION_CONTINUATION.test(redirect)) return redirect;
  // A single-encoded `/requests/new#q=<component>` draft prefill is already
  // strictly validated (fixed path, one URI component, byte cap). Return it
  // verbatim: iterative decoding below would strip the encoding of `%`, `:`,
  // `/`, `,`, `+`, `&` … and make readRequestPrefill() reject the fragment.
  if (readRequestPrefillTarget(redirect)) return redirect;
  // Decode iteratively to handle double-encoding
  let decoded = redirect;
  let prev = '';
  for (let i = 0; i < 5 && decoded !== prev; i++) {
    prev = decoded;
    try { decoded = decodeURIComponent(decoded); } catch { return fallback; }
  }

  // Block protocol-relative URLs, backslashes, and protocol schemes
  if (decoded.includes('://') || decoded.startsWith('//') || decoded.includes('\\')) {
    return fallback;
  }

  // Must start with /
  if (!decoded.startsWith('/')) return fallback;
  if (decoded === '/docs/seller-ai') return decoded;
  if (decoded.startsWith('/promote/') && LISTING_UUID.test(decoded.slice('/promote/'.length))) return decoded;
  if (decoded.startsWith('/agent-claims/') && agentPagesEnabled() && LISTING_UUID.test(decoded.slice('/agent-claims/'.length))) return decoded;

  // Allowlist prefixes
  if (!ALLOWED_PREFIXES.some((p) => decoded.startsWith(p)) && !TERMS_ACCEPT_REDIRECT.test(decoded)) return fallback;

  // Reject decoded control characters in canonical request redirects with a query.
  const queryStart = redirect.indexOf('?');
  if (queryStart !== -1 && queryStart < redirect.length - 1
    && redirect.startsWith('/requests/') && isRequestId(redirect.slice('/requests/'.length, queryStart))
    && REDIRECT_CONTROL_CHARACTERS.test(decoded)) {
    return fallback;
  }

  return decoded;
}

/** Return only a validated, single-listing detail redirect. */
export function validateListingRedirect(
  redirect: string | null | undefined
): string {
  try {
    const validated = validateRedirect(redirect, '');
    return !REDIRECT_CONTROL_CHARACTERS.test(validated) && LISTING_DETAIL_REDIRECT.test(validated)
      ? validated
      : '';
  } catch {
    return '';
  }
}
