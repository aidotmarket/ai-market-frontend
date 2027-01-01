import { NextRequest, NextResponse, type NextFetchEvent } from 'next/server';
import { LISTING_DATA_HEADER, LISTING_HASH_COUNT_HEADER, LISTING_UUID, listingHttpStatus, listingIsWithdrawn, listingUnavailableResponse } from './lib/listing-http-status';
import { listingLocales, requestPublicListing, requestedLocale } from './lib/public-listing-read';
import { DISPLAY_HASH_LIMIT, readProvenanceCard } from './lib/provenanceCard';
import { detectAiBot } from './lib/aiBot';
import { agentPagesEnabled, isAgentPage } from './lib/agent-pages';
import { attributeAIVisit, carryAIReferralTag } from './lib/ai-referral';
import { detectPreviewBot } from './lib/previewBot';
import { isSafeCanonicalSlug } from './lib/listingSeo';
import { trustedClientIp } from './lib/trustedClientIp';
import { isSupportPrivatePath, supportAccountCsp, SUPPORT_ACCOUNT_PATH } from './lib/support-private-policy';

const PROMOTE_SHARE_PATH = /^\/l\/([A-Za-z0-9_-]{1,16})\/(x|li|rd|bs|wa|tg|em)\/?$/;

function isPublicHttpsRequest(request: NextRequest) {
  // Next uses the listener hostname in nextUrl and derives its protocol from ingress.
  return request.headers.get('host') === 'ai.market' && request.nextUrl.protocol === 'https:';
}

async function resolvePromoteShare(request: NextRequest, code: string, network: string) {
  const preview = () => NextResponse.rewrite(new URL(`/l/${code}`, request.url));
  const agent = request.headers.get('user-agent');
  const apiBase = process.env.API_URL || process.env.NEXT_PUBLIC_API_URL;
  const key = process.env.AI_CRAWL_BEACON_KEY;
  if (!apiBase || !key || detectAiBot(agent) || detectPreviewBot(agent)) return preview();

  try {
    const result = await fetch(`${apiBase}/api/v1/internal/share-resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AI-Crawl-Beacon-Key': key },
      body: JSON.stringify({
        code,
        net: network,
        crawler: false,
        visitor_ip: trustedClientIp(request.headers),
        cookie: request.cookies.get('aim_ref')?.value ?? null,
      }),
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(300),
    });
    if (!result.ok) return preview();
    const { slug, cookie_value } = await result.json();
    if (typeof slug !== 'string' || !slug || slug === '.' || slug === '..') return preview();

    const response = NextResponse.redirect(new URL(`/listings/${encodeURIComponent(slug)}`, request.url), 302);
    response.headers.set('Cache-Control', 'private, no-store');
    if (typeof cookie_value === 'string' && cookie_value) {
      response.cookies.set('aim_ref', cookie_value, {
        domain: '.ai.market', path: '/', httpOnly: true,
        secure: true, sameSite: 'lax', maxAge: 604800,
      });
    }
    return response;
  } catch {
    return preview();
  }
}

const LISTING_BACKEND_TIMEOUT_MS = 10_000;
const LISTING_DEADLINE_MS = 15_000;
const LISTING_RETRY_DELAY_MS = 250;
const LISTING_MIN_RETRY_TIME_MS = 1_500;

async function readListingWithRetry<T>(deadline: number, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const remaining = () => deadline - performance.now();
  const attempt = async () => {
    const timeout = Math.min(LISTING_BACKEND_TIMEOUT_MS, Math.ceil(remaining()));
    if (timeout <= 0) throw new Error('Listing deadline exhausted');
    const result = await read(AbortSignal.timeout(timeout));
    if (remaining() <= 0) throw new Error('Listing deadline exhausted');
    return result;
  };

  try {
    return await attempt();
  } catch (error) {
    const name = (error as {name?: unknown} | null | undefined)?.name;
    if ((name === 'TypeError' || name === 'TimeoutError' || name === 'AbortError') &&
        remaining() >= LISTING_RETRY_DELAY_MS + LISTING_MIN_RETRY_TIME_MS) {
      await new Promise(resolve => setTimeout(resolve, LISTING_RETRY_DELAY_MS));
      if (remaining() >= LISTING_MIN_RETRY_TIME_MS) return attempt();
    }
    throw error;
  }
}

export async function middleware(request: NextRequest, event: NextFetchEvent) {
  // Return a real 404 before a streaming layout or the auth hydrator can run.
  if (isAgentPage(request.nextUrl.pathname)) {
    const response = agentPagesEnabled() ? NextResponse.next() : new NextResponse(
      '<!doctype html><html lang="en"><title>Page not found</title><h1>Page not found</h1></html>',
      { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
    response.headers.set('Cache-Control', 'private, no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return response;
  }
  if (/^\/dashboard(?:\/|$)/.test(request.nextUrl.pathname)) {
    const response = NextResponse.next();
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }
  if (isSupportPrivatePath(request.nextUrl.pathname)) {
    // Never canonicalize a bearer-bearing private URL through a redirect.
    if (!isPublicHttpsRequest(request)) {
      return new NextResponse('Support recovery unavailable on this origin.', { status: 400,
        headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' } });
    }
    if (request.nextUrl.pathname.replace(/\/$/, '') === SUPPORT_ACCOUNT_PATH) {
      const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))));
      const policy = supportAccountCsp(nonce, process.env.NEXT_PUBLIC_API_URL || process.env.API_URL);
      const headers = new Headers(request.headers);
      // Next15 extracts the script nonce from the request CSP for its bootstrap.
      headers.set('Content-Security-Policy', policy);
      const response = NextResponse.next({ request: { headers } });
      response.headers.set('Content-Security-Policy', policy);
      response.headers.set('Cache-Control', 'private, no-store');
      response.headers.set('Referrer-Policy', 'no-referrer');
      return response;
    }
    // Next's external rewrite copies the original Origin/Cookie and backend
    // Set-Cookie. Do not substitute an API Origin or rewrite cookie attributes.
    return NextResponse.next();
  }
  // Keystatic uses a fixed public OAuth callback even if Railway supplies an
  // internal Host. These overrides apply only to Keystatic's downstream request.
  if (request.nextUrl.pathname.startsWith('/api/keystatic')) {
    const headers = new Headers(request.headers);
    headers.set('x-forwarded-host', 'ai.market');
    headers.set('x-forwarded-proto', 'https');
    headers.set('host', 'ai.market');

    return NextResponse.next({
      request: { headers },
    });
  }

  const path = request.nextUrl.pathname;
  const promoteShare = PROMOTE_SHARE_PATH.exec(path);
  if (promoteShare && request.method === 'HEAD') {
    return NextResponse.rewrite(new URL(`/l/${promoteShare[1]}`, request.url));
  }
  if (promoteShare && request.method === 'GET') {
    return resolvePromoteShare(request, promoteShare[1], promoteShare[2]);
  }

  const isPublicRoute = path === '/' ||
    /^\/(listings|requests)(\/|$)/.test(path) ||
    ['/llms.txt', '/llms-full.txt', '/sitemap.xml'].includes(path) ||
    path.startsWith('/sitemap-');
  const userAgent = request.headers.get('user-agent');
  const apiBase = process.env.API_URL || process.env.NEXT_PUBLIC_API_URL;
  const listingRef = /^\/listings\/([^/]+)\/?$/.exec(path)?.[1];
  let listingStatus = 204;
  let listingData: string | undefined;
  let hashCount: number | undefined;
  let listingId: unknown;
  let targetUrl: URL | undefined;
  let targetNoindex = false;
  if (listingRef) {
    // Both reads, their response bodies, and any retries share a worst-case wait of about 15 s.
    const deadline = performance.now() + LISTING_DEADLINE_MS;
    let decodedRef: string;
    try {
      decodedRef = decodeURIComponent(listingRef);
    } catch {
      return NextResponse.rewrite(new URL('/_listing-not-found', request.url));
    }
    if (!apiBase) return listingUnavailableResponse(503);
    if (decodedRef.length > 3 && decodedRef.toLowerCase().endsWith('.md')) {
      const slug = encodeURIComponent(decodedRef.slice(0, -3));
      try {
        const url = new URL(process.env.NEXT_PUBLIC_API_URL || apiBase);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return listingUnavailableResponse(503);
        url.pathname = `${url.pathname.replace(/\/$/, '')}/api/v1/public/listings/${slug}.md`;
        url.search = '';
        url.hash = '';
        return NextResponse.redirect(url, 308);
      } catch {
        return listingUnavailableResponse(503);
      }
    }
    try {
      const version = request.nextUrl.searchParams.get('version');
      if (version !== null) {
        const query = `?${new URLSearchParams({version})}`;
        const {status, withdrawn} = await readListingWithRetry(deadline, async signal => {
          const response = await fetch(`${apiBase}/api/v1/public/listing-disposition/${listingRef}${query}`, {
            // Keep redirects fail-closed and let their HTTP status bypass the retry.
            cache: 'no-store', redirect: 'manual', signal,
          });
          const status = listingHttpStatus(response.status);
          return {status, withdrawn: status === 410 && await listingIsWithdrawn(response)};
        });
        listingStatus = status;
        if (listingStatus === 410 || listingStatus === 451 || listingStatus === 503) {
          return listingUnavailableResponse(listingStatus, withdrawn);
        }
      }
      if (listingStatus === 204) {
        // Resolve the page's full read before App Router can commit response headers.
        // Pass only a successful snapshot to the renderer so metadata uses the same read.
        // One read per page load: a well-formed ?lang= rides on it (J7-03).
        const lang = requestedLocale(request.nextUrl.searchParams.getAll('lang'));
        const {status, payload, withdrawn} = await readListingWithRetry(deadline, async signal => {
          const response = await requestPublicListing(apiBase, decodedRef, userAgent, signal, lang);
          const {status} = response;
          const payload: unknown = status === 200 ? await response.json() : undefined;
          return {status, payload, withdrawn: status === 410 && await listingIsWithdrawn(response)};
        });
        if (status === 200) {
          if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return listingUnavailableResponse(503);
          const slug = 'slug' in payload ? payload.slug : undefined;
          // Id-form and legacy/historical slugs (e.g. seller-<uuid> after the keyword-slug
          // upgrade) 308 to the canonical slug before any streaming starts.
          if (isSafeCanonicalSlug(slug) && slug !== decodedRef) {
            targetUrl = new URL(`/listings/${encodeURIComponent(slug)}`, request.url);
            if (version !== null) targetUrl.searchParams.set('version', version);
            // J7-03: a full read lists the listing's own languages, and only one of those rides along.
            // The UUID resolver answers with the slug alone, so there ?lang= is shape-checked only
            // and the slug page's own read decides the language.
            if (lang && (LISTING_UUID.test(decodedRef) || listingLocales(payload).includes(lang))) {
              targetUrl.searchParams.set('lang', lang);
            }
            carryAIReferralTag(request, targetUrl);
            targetNoindex = 'noindex' in payload && payload.noindex === true;
          } else {
            // Original content, or the requested translation that the listing itself lists.
            const active = 'active_locale' in payload ? payload.active_locale : null;
            if (active != null && !(typeof active === 'string' && active === lang && listingLocales(payload).includes(active))) {
              return listingUnavailableResponse(503);
            }
            if ('provenance_card' in payload) {
              // Validate the entire public card, including hashes beyond the display limit.
              const card = readProvenanceCard(payload);
              if (!card) delete payload.provenance_card;
              else if (card.platform_checked_facts.file_hashes.length > DISPLAY_HASH_LIMIT) {
                const facts = card.platform_checked_facts;
                hashCount = facts.file_hashes.length;
                payload.provenance_card = {
                  ...card,
                  platform_checked_facts: { ...facts, file_hashes: facts.file_hashes.slice(0, DISPLAY_HASH_LIMIT) },
                };
              }
            }
            listingData = encodeURIComponent(JSON.stringify(payload));
            listingId = 'id' in payload ? payload.id : undefined;
          }
        } else {
          const mappedStatus = listingHttpStatus(status);
          if (mappedStatus !== 404) {
            return listingUnavailableResponse(mappedStatus === 204 ? 503 : mappedStatus, withdrawn);
          }
          listingStatus = 404;
        }
      }
    } catch {
      return listingUnavailableResponse(503);
    }
  }
  const aiCrawlBeaconKey = process.env.AI_CRAWL_BEACON_KEY;

  if (isPublicRoute && detectAiBot(userAgent) && apiBase && aiCrawlBeaconKey) {
    try {
      event.waitUntil(fetch(`${apiBase}/api/v1/internal/ai-crawl-event`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-ai-crawl-beacon-key': aiCrawlBeaconKey,
        },
        body: JSON.stringify({
          user_agent: userAgent,
          path,
          ip: request.headers.get('x-forwarded-for')?.split(',')[0].trim() || null,
          status_code: targetUrl ? 308 : listingStatus === 404 ? 404 : 200,
        }),
        keepalive: true,
      }).catch(() => {}));
    } catch {
      // Beacon failures must never affect the visitor's response.
    }
  }

  // Return the HTTP redirect before the listing loading boundary can start streaming.
  if (targetUrl) {
    const redirectResponse = NextResponse.redirect(targetUrl, 308);
    redirectResponse.headers.set('Cache-Control', targetNoindex ? 'private, no-store' : 'no-store');
    if (targetNoindex) redirectResponse.headers.set('X-Robots-Tag', 'noindex');
    return redirectResponse;
  }

  if (listingRef) {
    // The framework's unmatched-route response sets 404 before rendering,
    // including for Flight requests whose page-level notFound() can stream a 200.
    if (listingStatus === 404) return NextResponse.rewrite(new URL('/_listing-not-found', request.url));
    const headers = new Headers(request.headers);
    headers.delete(LISTING_DATA_HEADER);
    headers.delete(LISTING_HASH_COUNT_HEADER);
    if (hashCount !== undefined) headers.set(LISTING_HASH_COUNT_HEADER, String(hashCount));
    // next start applies this override in-process. A network hop to the renderer
    // would subject the full listing snapshot to HTTP header size limits.
    if (listingData !== undefined) headers.set(LISTING_DATA_HEADER, listingData);
    const response = NextResponse.next({request: {headers}});
    response.headers.set('Cache-Control', 'no-store');
    if (apiBase && aiCrawlBeaconKey && isPublicHttpsRequest(request)) {
      // The signed cookie must be installed before middleware returns its headers.
      await attributeAIVisit(request, response, apiBase, aiCrawlBeaconKey, listingId);
    }
    return response;
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    '/agent-claims/:path*',
    '/dashboard/:path*',
    '/support/mailbox-account',
    '/api/v1/support/mailbox-confirm/:path*',
    '/api/v1/support/email-visit/:path*',
    '/api/keystatic/:path*',
    '/l/:path*',
    '/',
    '/listings/:path*',
    '/requests/:path*',
    '/llms.txt',
    '/llms-full.txt',
    '/sitemap.xml',
    '/sitemap-:path(.*)',
  ],
};
