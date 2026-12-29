import { createHmac } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse, type NextFetchEvent } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config, middleware } from './middleware';
import { LISTING_DATA_HEADER } from './lib/listing-http-status';

describe('AI crawler middleware', () => {
  const fetchMock = vi.fn();
  const waitUntil = vi.fn();
  const event = { waitUntil } as unknown as NextFetchEvent;
  const versionQuery = '?version=edcae881-b66a-4d3e-abbe-1fb8984954ee';
  const dispositionUrl = `https://backend.example/api/v1/public/listing-disposition/some-slug${versionQuery}`;
  const fullReadUrl = 'https://backend.example/api/v1/public/listings/some-slug';
  const request = (path = '/listings', userAgent = 'GPTBot/1.0', ip?: string) =>
    new NextRequest(`https://ai.market${path}`, {
      headers: { 'user-agent': userAgent, ...(ip ? { 'x-forwarded-for': ip } : {}) },
    });
  const expectNext = (response: Response) => {
    expect(response).toBeInstanceOf(NextResponse);
    expect(response.status).toBe(200);
    expect([...response.headers]).toEqual([...NextResponse.next().headers]);
    expect(response.body).toBeNull();
  };

  beforeEach(() => {
    fetchMock.mockReset().mockImplementation(async (url: string) =>
      url.includes('/public/listings/') ? Response.json({title: 'Public listing'}) : new Response(null, {status: 204}));
    waitUntil.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('API_URL', 'https://backend.example');
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://public-backend.example');
    vi.stubEnv('AI_CRAWL_BEACON_KEY', 'test-beacon-key');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(['x', 'li', 'rd', 'bs', 'wa', 'tg', 'em'])('resolves and attributes a %s share link', async (network) => {
    const url = `https://ai.market/l/AbC123/${network}`;
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url })).toBe(true);
    fetchMock.mockResolvedValueOnce(Response.json({ slug: 'public-listing', cookie_value: 'signed-cookie' }));

    const result = await middleware(new NextRequest(url, {
      headers: { 'user-agent': 'Mozilla/5.0', 'x-forwarded-for': '203.0.113.7, 10.0.0.1', cookie: 'aim_ref=existing' },
    }), event);

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      'https://backend.example/api/v1/internal/share-resolve',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AI-Crawl-Beacon-Key': 'test-beacon-key' },
        body: JSON.stringify({ code: 'AbC123', net: network, crawler: false, visitor_ip: '203.0.113.7', cookie: 'existing' }),
      }),
    );
    expect(result.status).toBe(302);
    expect(result.headers.get('Location')).toBe('https://ai.market/listings/public-listing');
    expect(result.headers.get('Cache-Control')).toBe('private, no-store');
    expect(result.headers.get('Set-Cookie')?.split('; ')).toEqual(expect.arrayContaining([
      'aim_ref=signed-cookie', 'Path=/', 'Domain=.ai.market', 'Max-Age=604800', 'Secure', 'HttpOnly', 'SameSite=lax',
    ]));
  });

  it('serves the share card preview to crawlers without counting an open', async () => {
    const result = await middleware(request('/l/AbC123/li', 'LinkedInBot/1.0'), event);
    expect(result.headers.get('x-middleware-rewrite')).toBe('https://ai.market/l/AbC123');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to the original share page when the resolver fails', async () => {
    fetchMock.mockRejectedValueOnce(new Error('resolver unavailable'));
    const result = await middleware(request('/l/AbC123/tg', 'Mozilla/5.0'), event);
    expect(result.headers.get('x-middleware-rewrite')).toBe('https://ai.market/l/AbC123');
    expect(result.headers.get('Set-Cookie')).toBeNull();
  });

  it.each(['/l/AbC123', '/l/AbC123/card.png', '/l/AbC123/unknown'])('leaves %s to the existing routing', async (path) => {
    expectNext(await middleware(request(path, 'Mozilla/5.0'), event));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends exactly one POST for GPTBot and returns next before the beacon settles', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({title: 'Public listing'})).mockReturnValue(new Promise(() => {}));
    const response = await middleware(request('/listings/some-slug?source=bot', 'GPTBot/1.0', '203.0.113.7, 10.0.0.1'), event);
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(2,
      'https://backend.example/api/v1/internal/ai-crawl-event',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-ai-crawl-beacon-key': 'test-beacon-key' },
        body: JSON.stringify({ user_agent: 'GPTBot/1.0', path: '/listings/some-slug', ip: '203.0.113.7', status_code: 200 }),
        keepalive: true,
      },
    );
    expect(waitUntil).toHaveBeenCalledExactlyOnceWith(expect.any(Promise));
  });

  it('does not send a beacon for Chrome', async () => {
    expectNext(await middleware(request('/listings', 'Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36'), event));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it.each(['.md', '.MD', '%2Emd'])('redirects a listing Markdown URL with suffix %s to the public API', async (suffix) => {
    const path = `/listings/some%2Bslug${suffix}`;
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path })).toBe(true);

    const response = await middleware(request(`${path}${versionQuery}&source=bot`), event);

    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe('https://public-backend.example/api/v1/public/listings/some%2Bslug.md');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it('falls back to the server API URL and strips its trailing slash for listing Markdown', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', undefined);
    vi.stubEnv('API_URL', 'http://backend.example/prefix/');

    const response = await middleware(request('/listings/some-slug.md'), event);

    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe('http://backend.example/prefix/api/v1/public/listings/some-slug.md');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['backend.example', '/relative', 'ftp://backend.example', 'https://'])('returns fixed 503 for invalid Markdown API base %s', async (base) => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', base);

    const response = await middleware(request('/listings/some-slug.md'), event);

    expect(response.status).toBe(503);
    expect(response.headers.get('location')).toBeNull();
    expect(await response.text()).toContain('This listing is temporarily unavailable.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['some-slug', 'some.md-slug'])('keeps a direct link to %s on the listing read path', async (slug) => {
    const response = await middleware(request(`/listings/${slug}?type=models`, 'Chrome'), event);
    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`https://backend.example/api/v1/public/listings/${slug}`, expect.any(Object));
  });

  it('permanently redirects a direct UUID listing request and preserves its version', async () => {
    const uuid = 'edcae881-b66a-4d3e-abbe-1fb8984954ee';
    fetchMock.mockResolvedValueOnce(new Response(null, {status: 204}))
      .mockResolvedValueOnce(Response.json({slug: 'canonical-slug'}));

    const response = await middleware(request(`/listings/${uuid}?version=2`, 'Chrome'), event);

    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe('https://ai.market/listings/canonical-slug?version=2');
    expect(response.headers.get('x-middleware-next')).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `https://backend.example/api/v1/public/listing-disposition/${uuid}?version=2`,
      `https://backend.example/api/v1/public/listings/resolve/${uuid}`,
    ]);
  });

  describe('listing ?lang= (J7-03)', () => {
    const plain = {id: 'listing-1', slug: 'some-slug', title: 'Sales data', available_locales: ['es', 'zh'], active_locale: null};
    const translated = (locale: string) => ({...plain, title: `Sales data ${locale}`, active_locale: locale});
    const snapshotOf = (response: Response) =>
      JSON.parse(decodeURIComponent(response.headers.get(`x-middleware-request-${LISTING_DATA_HEADER}`)!));
    // As backend PR #1513: only a listed language is applied; any other value gets the original.
    beforeEach(() => {
      fetchMock.mockImplementation(async (url: string) => {
        if (!url.includes('/public/listings/')) return new Response(null, {status: 204});
        const lang = new URL(url).searchParams.get('lang');
        return Response.json(lang && plain.available_locales.includes(lang) ? translated(lang) : plain);
      });
    });
    const readUrls = () => fetchMock.mock.calls.map(([url]) => url as string).filter(url => url.includes('/public/listings/'));

    it.each([
      ['the plain address', '', '', plain],
      ['a listed language', '?lang=es', '?lang=es', translated('es')],
      ['a well-formed language the listing lacks', '?lang=fr', '?lang=fr', plain],
      ['a case variant', '?lang=ES', '?lang=ES', plain],
      ['a 16-character tag', '?lang=es-abcdefgh-abcd', '?lang=es-abcdefgh-abcd', plain],
      ['a malformed value', '?lang=es%22%3E%3Cscript%3E', '', plain],
      ['a 17-character tag the backend would reject', '?lang=es-abcdefgh-abcde', '', plain],
      ['an empty value', '?lang=', '', plain],
      ['a repeated value', '?lang=es&lang=zh', '', plain],
      ['a repeated identical value', '?lang=es&lang=es', '', plain],
    ])('makes one read for %s and forwards its answer, uncached', async (_, query, sent, snapshot) => {
      const response = await middleware(request(`/listings/some-slug${query}`, 'Chrome'), event);
      expect(readUrls()).toEqual([fullReadUrl + sent]);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(snapshotOf(response)).toEqual(snapshot);
    });

    it.each(['', '?lang=es'])('retries the one read after a network error exactly as the plain address does (%j)', async query => {
      mockListingTimeouts();
      fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
      const pending = middleware(request(`/listings/some-slug${query}`, 'Chrome'), event);
      await vi.advanceTimersByTimeAsync(250);
      const response = await pending;
      expect(readUrls()).toEqual([fullReadUrl + query, fullReadUrl + query]);
      expect(snapshotOf(response).active_locale).toBe(query ? 'es' : null);
    });

    it.each([
      ['another language than requested', '?lang=es', translated('zh')],
      ['an unlisted language', '?lang=fr', translated('fr')],
      ['a language with no list', '?lang=es', {...translated('es'), available_locales: null}],
      ['a language on the plain address', '', translated('es')],
    ])('never shows content claiming %s as the original page', async (_, query, answer) => {
      fetchMock.mockImplementation(async () => Response.json(answer));
      const response = await middleware(request(`/listings/some-slug${query}`, 'Chrome'), event);
      expect(response.status).toBe(503);
      expect(response.headers.get(`x-middleware-request-${LISTING_DATA_HEADER}`)).toBeNull();
      expect(readUrls()).toHaveLength(1);
    });

    it.each([[undefined], [null], [[]]])('forwards the page as on main when available_locales is %j', async available_locales => {
      const answer = {title: 'Public listing', ...(available_locales === undefined ? {} : {available_locales})};
      fetchMock.mockImplementation(async () => Response.json(answer));
      for (const query of ['', '?lang=es']) {
        expect(snapshotOf(await middleware(request(`/listings/some-slug${query}`, 'Chrome'), event))).toEqual(answer);
      }
    });

    it.each([
      ['a well-formed', '&lang=fr', '&lang=fr'], ['a malformed', '&lang=es%22%3E', ''], ['a repeated', '&lang=es&lang=zh', ''],
    ])('keeps %s ?lang= on the UUID redirect and never sends it to the resolver', async (_, query, kept) => {
      const uuid = 'edcae881-b66a-4d3e-abbe-1fb8984954ee';
      // The real resolver answer: SlugResolveResponse carries only the slug.
      fetchMock.mockImplementation(async (url: string) =>
        url.includes('/public/listings/resolve/') ? Response.json({slug: 'some-slug'}) : new Response(null, {status: 204}));
      const response = await middleware(request(`/listings/${uuid}?version=2${query}`, 'Chrome'), event);
      expect(response.status).toBe(308);
      expect(response.headers.get('location')).toBe(`https://ai.market/listings/some-slug?version=2${kept}`);
      expect(readUrls()).toEqual([`https://backend.example/api/v1/public/listings/resolve/${uuid}`]);
    });
  });

  it.each(['/listings-private', '/requests-private'])('excludes %s even for GPTBot', async (path) => {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path })).toBe(false);
    expectNext(await middleware(request(path), event));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['/dashboard', '/dashboard/orders/purchase', '/dashboard/orders/purchase/license-record', '/dashboard/listings/owned', '/dashboard/sales/purchase/license-record', '/dashboard/settings'])('keeps %s private and outside crawler reporting', async path => {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path })).toBe(true);
    expect((await middleware(request(path), event)).headers.get('cache-control')).toBe('private, no-store');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['/', '/listings', '/listings/some-slug', '/requests', '/requests/some-slug', '/llms.txt', '/llms-full.txt', '/sitemap.xml', '/sitemap-listings.xml'])
    ('matches and reports public route %s', async (path) => {
      expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path })).toBe(true);
      expect((await middleware(request(path), event)).status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(path === '/listings/some-slug' ? 2 : 1);
      expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body)).toEqual({
        user_agent: 'GPTBot/1.0', path, ip: null, status_code: 200,
      });
    });

  it('uses the server-side API URL fallback', async () => {
    vi.stubEnv('API_URL', '');
    expectNext(await middleware(request(), event));
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      'https://public-backend.example/api/v1/internal/ai-crawl-event', expect.any(Object),
    );
  });

  it.each(['key', 'base'])('skips the beacon when the %s is missing', async (missing) => {
    if (missing === 'key') vi.stubEnv('AI_CRAWL_BEACON_KEY', undefined);
    else {
      vi.stubEnv('API_URL', undefined);
      vi.stubEnv('NEXT_PUBLIC_API_URL', undefined);
    }
    expectNext(await middleware(request(), event));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it('does not use the internal API key when the beacon key is unset', async () => {
    vi.stubEnv('AI_CRAWL_BEACON_KEY', undefined);
    vi.stubEnv('INTERNAL_API_KEY', 'test-internal-key');
    expectNext(await middleware(request('/listings', 'GPTBot/1.0'), event));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it('swallows a rejected beacon', async () => {
    fetchMock.mockRejectedValue(new Error('backend unavailable'));
    expectNext(await middleware(request(), event));
    await expect(waitUntil.mock.calls[0][0]).resolves.toBeUndefined();
  });

  it('swallows a synchronous fetch failure', async () => {
    fetchMock.mockImplementation(() => { throw new Error('fetch failed'); });
    expectNext(await middleware(request(), event));
  });

  it.each([410, 451, 503])('returns a fixed no-store %i before SSR or crawler reporting', async status => {
    fetchMock.mockResolvedValue(new Response('private title', {status}));
    const original = new NextRequest(`https://ai.market/listings/some-slug${versionQuery}`, {
      headers: {RSC: '1', 'Next-Router-Prefetch': '1', 'User-Agent': 'GPTBot/1.0'},
    });
    const response = await middleware(original, event);
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('retry-after')).toBe(status === 503 ? '60' : null);
    expect(await response.text()).not.toContain('private title');
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      dispositionUrl,
      expect.objectContaining({cache: 'no-store'}),
    );
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it('fails closed on a disposition redirect without following or retrying it', async () => {
    fetchMock.mockResolvedValueOnce(Response.redirect('https://backend.example/elsewhere', 302));
    const response = await middleware(request(`/listings/some-slug${versionQuery}`), event);
    expect(response.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      dispositionUrl,
      expect.objectContaining({redirect: 'manual'}),
    );
  });

  const mockListingTimeouts = () => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'performance']});
    // Use fake timers for the native timeout signal as well as for the retry delay.
    return vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms);
      return controller.signal;
    });
  };

  const stallUntilAborted = (_url: string, {signal}: {signal: AbortSignal}) =>
    new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {once: true});
    });

  it('serves the full listing even when the disposition endpoint would time out', async () => {
    mockListingTimeouts();
    const listing = {title: 'Public listing'};
    fetchMock.mockImplementation((url: string, options: {signal: AbortSignal}) =>
      url === fullReadUrl ? Promise.resolve(Response.json(listing)) : stallUntilAborted(url, options));
    const pending = middleware(request('/listings/some-slug', 'Chrome'), event);
    await vi.advanceTimersByTimeAsync(15_000);

    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(response.headers.get('x-middleware-request-x-aim-listing-data')).toBe(encodeURIComponent(JSON.stringify(listing)));
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(fullReadUrl, expect.any(Object));
  });

  const stallBodyUntilAborted = (response: Response) => {
    const readBody = vi.spyOn(response, 'json');
    fetchMock.mockImplementationOnce(async (url: string, options: {signal: AbortSignal}) => {
      readBody.mockImplementation(() => stallUntilAborted(url, options));
      return response;
    });
    return readBody;
  };

  it('retries a timed-out disposition check before reading the listing', async () => {
    const timeout = mockListingTimeouts();
    fetchMock.mockImplementationOnce(stallUntilAborted);
    const pending = middleware(request(`/listings/some-slug${versionQuery}`, 'Chrome'), event);

    await vi.advanceTimersByTimeAsync(10_249);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);

    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.headers.get('x-middleware-request-x-aim-listing-data')).toBe(
      encodeURIComponent(JSON.stringify({title: 'Public listing'})),
    );
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      dispositionUrl,
      dispositionUrl,
      fullReadUrl,
    ]);
    expect(timeout.mock.calls).toEqual([[10_000], [4_750], [4_750]]);
  });

  it.each([
    ['versioned', versionQuery, dispositionUrl],
    ['unversioned', '', fullReadUrl],
  ])('fails closed at 15 seconds when every fetch stalls for a %s request', async (_kind, query, url) => {
    const timeout = mockListingTimeouts();
    fetchMock.mockImplementation(stallUntilAborted);
    const settled = vi.fn();
    const pending = middleware(request(`/listings/some-slug${query}`), event).then(response => {
      settled(response);
      return response;
    });

    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).not.toHaveBeenCalled();
    expect(timeout.mock.calls).toEqual([[10_000], [4_750]]);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledTimes(1);

    const response = await pending;
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('60');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toContain('This listing is temporarily unavailable.');
    expect(fetchMock.mock.calls.map(([calledUrl]) => calledUrl)).toEqual([url, url]);
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it.each([
    ['disposition', 410, 'This listing was withdrawn.'],
    ['disposition', 451, 'This listing is unavailable for legal reasons.'],
    ['full read', 410, 'This listing was withdrawn.'],
    ['full read', 451, 'This listing is unavailable for legal reasons.'],
  ])('fails closed when the %s times out and then returns %i', async (read, status, message) => {
    mockListingTimeouts();
    if (read === 'full read') fetchMock.mockResolvedValueOnce(new Response(null, {status: 204}));
    fetchMock.mockImplementationOnce(stallUntilAborted).mockResolvedValueOnce(
      Response.json({detail: 'Listing has been withdrawn', title: 'private title'}, {status}),
    );
    const pending = middleware(request(`/listings/some-slug${versionQuery}`), event);
    await vi.advanceTimersByTimeAsync(10_250);

    const response = await pending;
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('retry-after')).toBeNull();
    expect(response.headers.get('x-middleware-next')).toBeNull();
    expect(response.headers.get('x-middleware-request-x-aim-listing-data')).toBeNull();
    expect(await response.text()).toBe(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Listing unavailable</title><h1>${message}</h1><a href="/">Back to ai.market</a></html>`);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(read === 'disposition'
      ? [dispositionUrl, dispositionUrl]
      : [dispositionUrl, fullReadUrl, fullReadUrl]);
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it('retries a full listing read after a network error without rechecking disposition', async () => {
    const timeout = mockListingTimeouts();
    fetchMock.mockResolvedValueOnce(new Response(null, {status: 204}))
      .mockRejectedValueOnce(new TypeError('fetch failed'));
    const pending = middleware(request(`/listings/some-slug${versionQuery}`, 'Chrome'), event);

    await vi.advanceTimersByTimeAsync(250);

    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.headers.get('x-middleware-request-x-aim-listing-data')).toBe(
      encodeURIComponent(JSON.stringify({title: 'Public listing'})),
    );
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      dispositionUrl,
      fullReadUrl,
      fullReadUrl,
    ]);
    expect(timeout.mock.calls).toEqual([[10_000], [10_000], [10_000]]);
  });

  it.each(['TypeError', 'TimeoutError', 'AbortError'])('retries a %s from another realm', async name => {
    mockListingTimeouts();
    const error: unknown = runInNewContext('Object.assign(new Error("fetch failed"), {name})', {name});
    expect(error).not.toBeInstanceOf(Error);
    fetchMock.mockRejectedValueOnce(error);
    const pending = middleware(request(`/listings/some-slug${versionQuery}`, 'Chrome'), event);
    await vi.advanceTimersByTimeAsync(250);

    expect((await pending).status).toBe(200);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      dispositionUrl,
      dispositionUrl,
      fullReadUrl,
    ]);
  });

  it('retries a full read when 200 headers arrive and the body stalls until abort', async () => {
    const timeout = mockListingTimeouts();
    fetchMock.mockResolvedValueOnce(new Response(null, {status: 204}));
    const readBody = stallBodyUntilAborted(new Response(null, {status: 200}));
    const pending = middleware(request(`/listings/some-slug${versionQuery}`, 'Chrome'), event);
    await vi.advanceTimersByTimeAsync(10_249);
    expect(readBody).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);

    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.headers.get('x-middleware-request-x-aim-listing-data')).toBe(
      encodeURIComponent(JSON.stringify({title: 'Public listing'})),
    );
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      dispositionUrl,
      fullReadUrl,
      fullReadUrl,
    ]);
    expect(timeout.mock.calls).toEqual([[10_000], [10_000], [4_750]]);
  });

  it('fails closed when the deadline expires while reading a 410 detail body', async () => {
    mockListingTimeouts();
    fetchMock.mockImplementationOnce(stallUntilAborted);
    const readBody = stallBodyUntilAborted(new Response(null, {status: 410}));
    const pending = middleware(request(`/listings/some-slug${versionQuery}`), event);
    await vi.advanceTimersByTimeAsync(15_000);

    const response = await pending;
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('60');
    expect(readBody).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it('fails closed when both full reads fail', async () => {
    mockListingTimeouts();
    fetchMock.mockResolvedValueOnce(new Response(null, {status: 204}))
      .mockRejectedValue(new TypeError('fetch failed'));
    const pending = middleware(request(`/listings/some-slug${versionQuery}`), event);
    await vi.advanceTimersByTimeAsync(250);

    const response = await pending;
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('60');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      dispositionUrl,
      fullReadUrl,
      fullReadUrl,
    ]);
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it('fails closed without retrying malformed JSON in a full read', async () => {
    mockListingTimeouts();
    fetchMock.mockResolvedValueOnce(new Response(null, {status: 204}))
      .mockResolvedValueOnce(new Response('{', {status: 200}));
    const pending = middleware(request(`/listings/some-slug${versionQuery}`), event);
    await vi.advanceTimersByTimeAsync(250);

    const response = await pending;
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('60');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      dispositionUrl,
      fullReadUrl,
    ]);
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it('shares the deadline across both reads and skips a full-read retry with too little time left', async () => {
    const timeout = mockListingTimeouts();
    fetchMock.mockImplementationOnce(stallUntilAborted)
      .mockImplementationOnce(() => new Promise(resolve => {
        setTimeout(() => resolve(new Response(null, {status: 204})), 3_350);
      }))
      .mockRejectedValue(new TypeError('fetch failed'));
    const pending = middleware(request(`/listings/some-slug${versionQuery}`), event);
    await vi.advanceTimersByTimeAsync(13_600);
    expect(timeout.mock.calls).toEqual([[10_000], [4_750], [1_400]]);

    const response = await pending;
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('60');
    await vi.advanceTimersByTimeAsync(250);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      dispositionUrl,
      dispositionUrl,
      fullReadUrl,
    ]);
  });

  it('sends missing and hidden requests to the same framework 404', async () => {
    const responses = [];
    for (const ref of ['hidden', 'absent']) {
      fetchMock.mockResolvedValueOnce(new Response(null, {status: 404}));
      const response = await middleware(request(`/listings/${ref}${versionQuery}`, 'Chrome'), event);
      expect(response.headers.get('x-middleware-rewrite')).toBe('https://ai.market/_listing-not-found');
      responses.push([...response.headers]);
    }
    expect(responses[0]).toEqual(responses[1]);
  });

  it.each([
    [410, 'This listing was withdrawn.'],
    [451, 'This listing is unavailable for legal reasons.'],
    [503, 'This listing is temporarily unavailable.'],
  ])('returns the full read’s %i after disposition returns 204', async (status, message) => {
    fetchMock.mockResolvedValueOnce(new Response(null, {status: 204})).mockResolvedValueOnce(
      Response.json({detail: 'Listing has been withdrawn', title: 'private title'}, {status}),
    );
    const response = await middleware(request(`/listings/some-slug${versionQuery}`), event);
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('retry-after')).toBe(status === 503 ? '60' : null);
    expect(await response.text()).toBe(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Listing unavailable</title><h1>${message}</h1><a href="/">Back to ai.market</a></html>`);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['versioned', versionQuery],
    ['unversioned', ''],
  ])('sends the full read’s 404 for a %s request to the framework without forwarding any listing data', async (_kind, query) => {
    if (query) fetchMock.mockResolvedValueOnce(new Response(null, {status: 204}));
    fetchMock.mockResolvedValueOnce(Response.json({title: 'private title'}, {status: 404}));
    const original = request(`/listings/hidden${query}`, 'Chrome');
    original.headers.set('x-aim-listing-data', 'spoofed');
    const response = await middleware(original, event);
    expect(response.headers.get('x-middleware-rewrite')).toBe('https://ai.market/_listing-not-found');
    expect(response.headers.get('x-middleware-request-x-aim-listing-data')).toBeNull();
    const hiddenUrl = 'https://backend.example/api/v1/public/listings/hidden';
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(query
      ? [`https://backend.example/api/v1/public/listing-disposition/hidden${query}`, hiddenUrl]
      : [hiddenUrl]);
  });

  it.each(['some-slug', 'some-slug.md'])('returns fixed 503 for %s when no API base is configured', async (slug) => {
    vi.stubEnv('API_URL', undefined);
    vi.stubEnv('NEXT_PUBLIC_API_URL', undefined);
    const response = await middleware(request(`/listings/${slug}`), event);
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('This listing is temporarily unavailable.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [410, 'Listing has been withdrawn', 'This listing was withdrawn.'],
    [410, undefined, 'This listing was removed.'],
    [451, undefined, 'This listing is unavailable for legal reasons.'],
  ])('returns the unversioned full read’s %i with detail %s', async (status, detail, message) => {
    fetchMock.mockResolvedValueOnce(Response.json({detail, title: 'private title'}, {status}));
    const response = await middleware(request('/listings/some-slug', 'Chrome'), event);
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('retry-after')).toBeNull();
    expect(response.headers.get('x-middleware-next')).toBeNull();
    expect(response.headers.get('x-middleware-request-x-aim-listing-data')).toBeNull();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(fullReadUrl, expect.any(Object));
    expect(await response.text()).toBe(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Listing unavailable</title><h1>${message}</h1><a href="/">Back to ai.market</a></html>`);
  });

  it('preserves Keystatic header rewriting without a beacon', async () => {
    const path = '/api/keystatic/github/oauth/callback';
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path })).toBe(true);
    const original = request(path);
    const headers = new Headers(original.headers);
    headers.set('x-forwarded-host', 'ai.market');
    headers.set('x-forwarded-proto', 'https');
    headers.set('host', 'ai.market');
    const response = await middleware(original, event);
    expect([...response.headers]).toEqual([...NextResponse.next({ request: { headers } }).headers]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
describe('AI referral landing middleware', () => {
  const agent = 'Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36';
  const listing = 'edcae881-b66a-4d3e-abbe-1fb8984954ee';
  const second = '0b837233-77bc-4ac4-9db3-89a1776ceb0a';
  const fetchMock = vi.fn();
  const waitUntil = vi.fn();
  const event = { waitUntil } as unknown as NextFetchEvent;
  const listenerOrigin = 'https://localhost:3000';
  const visit = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
    middleware(new NextRequest(`${listenerOrigin}/listings/${path}`, {method, headers: {
      host: 'ai.market', 'x-forwarded-proto': 'https',
      'user-agent': agent, 'x-forwarded-for': '203.0.113.7, 10.0.0.1',
      ...headers,
    }}), event);
  const beaconBody = () => JSON.parse(fetchMock.mock.calls.at(-1)![1].body);

  beforeEach(() => {
    vi.stubEnv('API_URL', 'https://backend.example');
    vi.stubEnv('RAILWAY_PROJECT_ID', 'disposable-railway-project');
    vi.stubEnv('AI_CRAWL_BEACON_KEY', 'test-beacon-key');
    fetchMock.mockReset().mockImplementation(async (url: string) => {
      if (url.endsWith('ai-referral-open')) return Response.json({cookie_value: 'signed.enum'});
      if (url.includes('/resolve/')) return Response.json({id: listing, slug: 'first'});
      return Response.json({id: url.endsWith('/second') ? second : listing});
    });
    vi.stubGlobal('fetch', fetchMock);
    waitUntil.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('beacons and sets the handoff cookie with the public Host on the Next listener URL', async () => {
    const response = await visit('first', {referer: 'https://labs.perplexity.ai/private?query=secret'});
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe('https://backend.example/api/v1/internal/ai-referral-open');
    expect(fetchMock.mock.calls[1][1].headers).toEqual({
      'content-type': 'application/json', 'x-ai-crawl-beacon-key': 'test-beacon-key',
    });
    expect(beaconBody()).toEqual({
      listing_id: listing,
      source: 'perplexity',
      visitor_key: createHmac('sha256', 'test-beacon-key').update('promote-ai-visitor:203.0.113.7').digest('hex'),
      crawler: false,
    });
    const setCookie = response.headers.get('set-cookie');
    expect(setCookie).toContain('aim_ai_ref=signed.enum');
    for (const attr of ['Domain=ai.market', 'Path=/', 'Max-Age=86400', 'Secure', 'HttpOnly', 'SameSite=lax']) {
      expect(setCookie).toContain(attr);
    }
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect([...response.headers].flat().join(' ')).not.toContain('test-beacon-key');
  });

  it.each(['unrelated.example', 'frontend.railway.internal'])('rejects Host %s even with a forwarded public host', async host => {
    const response = await visit('first?utm_source=chatgpt', {host, 'x-forwarded-host': 'ai.market'});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.headers.has('set-cookie')).toBe(false);
  });

  it('rejects a request Next resolved as HTTP even with the public Host', async () => {
    const response = await middleware(new NextRequest('http://localhost:3000/listings/first?utm_source=chatgpt', {
      headers: {host: 'ai.market', 'x-forwarded-proto': 'http', 'user-agent': agent,
        'x-forwarded-for': '203.0.113.7, 10.0.0.1'},
    }), event);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.headers.has('set-cookie')).toBe(false);
  });

  it('keys the canonical caller in the Railway caller-and-edge forwarding pair', async () => {
    await visit('first?utm_source=chatgpt', {'x-forwarded-for': '2001:0DB8:0:0:0:0:0:7, 10.0.0.1'});
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(beaconBody()).toEqual({
      listing_id: listing,
      source: 'chatgpt',
      visitor_key: createHmac('sha256', 'test-beacon-key').update('promote-ai-visitor:2001:db8::7').digest('hex'),
      crawler: false,
    });
  });

  it('keeps the IP budget stable across listings, sources, cookies and equivalent IP spellings', async () => {
    await visit('first?utm_source=chatgpt', {'x-visitor-key': 'arbitrary', cookie: 'visitor=first'});
    const first = beaconBody();
    await visit('second?utm_source=gemini', {
      'x-forwarded-for': '::ffff:cb00:7107, 10.0.0.1',
      'cf-connecting-ip': '203.0.113.8', 'x-visitor-key': 'changed',
      cookie: 'visitor=second; aim_ai_ref=signed.enum',
    });
    expect(beaconBody()).toEqual({
      listing_id: second, source: 'gemini', visitor_key: first.visitor_key, crawler: false, cookie: 'signed.enum',
    });
    await visit('first?utm_source=chatgpt', {'x-forwarded-for': '203.0.113.8, 10.0.0.1'});
    expect(beaconBody().visitor_key).not.toBe(first.visitor_key);
  });

  it.each([
    'GPTBot', 'Claude-SearchBot', 'Claude-User', 'AhrefsBot', 'SemrushBot', 'Go-http-client',
    'DuckDuckBot', 'YandexBot', 'Baiduspider', 'Bytespider', 'HeadlessChrome', 'python-requests',
    'curl', 'wget', 'Web Crawler', 'Search Spider', 'ai-market-e2e-harness',
  ])('does not forward a tagged automated landing from %s', async userAgent => {
    const response = await visit('first?utm_source=chatgpt', {'user-agent': userAgent});
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith('ai-referral-open'))).toBe(false);
    expect(response.headers.has('set-cookie')).toBe(false);
  });

  it.each([
    'Twitterbot/1.0', 'LinkedInBot/1.0', 'facebookexternalhit', 'Slackbot-LinkExpanding 1.0',
    'TelegramBot/1.0', 'WhatsApp', 'Discordbot/2.0', 'redditbot/1.0', 'Bluesky', 'Cardyb',
    'Googlebot', 'Bingbot', 'Applebot',
  ])('excludes preview agent %s from tagged landings and UUID tag handoffs', async userAgent => {
    const headers = {'user-agent': userAgent};
    const landing = await visit('first?utm_source=chatgpt', headers);
    const redirect = await visit(`${listing}?utm_source=chatgpt`, headers);
    expect(landing.headers.has('set-cookie')).toBe(false);
    expect(redirect.status).toBe(308);
    expect(redirect.headers.get('location')).toBe(`${listenerOrigin}/listings/first`);
    expect(redirect.headers.has('set-cookie')).toBe(false);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://backend.example/api/v1/public/listings/first', expect.stringContaining('/resolve/'),
    ]);
  });

  it('keeps tagged crawler UUID redirects and the crawl beacon unchanged', async () => {
    const response = await visit(`${listing}?utm_source=Claude`, {'user-agent': 'GPTBot'});
    expect(response.headers.get('location')).toBe(`${listenerOrigin}/listings/first`);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      expect.stringContaining('/resolve/'), expect.stringContaining('/ai-crawl-event'),
    ]);
    expect(beaconBody()).toMatchObject({user_agent: 'GPTBot', status_code: 308});
    expect(waitUntil).toHaveBeenCalledExactlyOnceWith(expect.any(Promise));
  });

  it.each([
    ['https://CHATGPT.com/c/private?secret=value', '', 'chatgpt'],
    ['https://www.chatgpt.com/', '', 'chatgpt'],
    ['https://chatgpt.com./', '', 'chatgpt'],
    ['https://chat.openai.com/', '', 'chatgpt'],
    ['https://www.perplexity.ai/', '', 'perplexity'],
    ['https://claude.ai/chat/private', '', 'claude'],
    ['https://gemini.google.com:443/', '', 'gemini'],
    ['https://copilot.microsoft.com/', '', 'copilot'],
    ['https://ai.market/listings/corpus', '?utm_source=Gemini', 'gemini'],
    ['', '?utm_source=chatgpt.com', 'chatgpt'],
    ['', '?utm_source=perplexity.ai', 'perplexity'],
    ['', '?utm_source=copilot.microsoft.com', 'copilot'],
    ['https://chatgpt.com.evil.example/', '', null],
    ['https://fakechatgpt.com/', '', null],
    ['https://evil.example/?next=https://chatgpt.com', '', null],
    ['https://chatgpt.com@evil.example/', '', null],
    ['https://evil.example@chatgpt.com/', '', null],
    ['https://@chatgpt.com/', '?utm_source=chatgpt', null],
    ['https://%63hatgpt.com/', '', null],
    ['https:///chatgpt.com/', '?utm_source=chatgpt', null],
    ['https://chatgpt.com:invalid/', '?utm_source=chatgpt', null],
    ['https://[chatgpt.com/', '?utm_source=chatgpt', null],
    ['https://bing.com/search', '', null],
    ['android-app://chatgpt.com/', '', null],
    ['https://chatgpt.com/', '?utm_source=claude', null],
    ['https://chatgpt.com/, https://claude.ai/', '', null],
    ['', '?utm_source=chatgpt&utm_source=claude', null],
    ['', '?utm_source=chatgpt.com.evil.example', null],
    ['', '?utm_source=https%3A%2F%2Fchatgpt.com', null],
    ['', '', null],
  ])('classifies referrer %s and query %s as %s', async (referer, query, expected) => {
    await visit(`first${query}`, referer ? {referer} : {});
    expect(fetchMock.mock.calls.length).toBe(expected ? 2 : 1);
    if (expected) expect(beaconBody().source).toBe(expected);
    else expect(waitUntil).not.toHaveBeenCalled();
  });

  it.each([
    ['x-forwarded-for', '203.0.113.7'],
    ['x-forwarded-for', '203.0.113.9, 203.0.113.7, 10.0.0.1'],
    ['x-forwarded-for', 'fake, 10.0.0.1'],
    ['x-forwarded-for', '203.0.113.7, fake'],
    ['next-router-prefetch', '1'],
    ['sec-purpose', 'prefetch;prerender'],
    ['sec-fetch-dest', 'image'],
    ['rsc', '1'],
  ])('ignores a non-navigation or a request without ingress IP evidence (%s: %s)', async (name, value) => {
    const response = await visit('first?utm_source=chatgpt', {[name]: value});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.headers.has('set-cookie')).toBe(false);
  });

  it('ignores forwarded IP headers outside Railway ingress', async () => {
    vi.stubEnv('RAILWAY_PROJECT_ID', '');
    await visit('first?utm_source=chatgpt');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['HEAD', 'POST'])('ignores a tagged %s request', async method => {
    const response = await visit('first?utm_source=chatgpt', {}, method);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.headers.has('set-cookie')).toBe(false);
  });

  it('carries the tag through the UUID redirect and beacons on the canonical landing', async () => {
    const response = await visit(`${listing}?utm_source=Claude`);
    expect(response.headers.get('location')).toBe(`${listenerOrigin}/listings/first?utm_source=claude`);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await visit('first?utm_source=claude');
    expect(beaconBody().source).toBe('claude');
  });

  it('does not forward unclassified tag values and preserves duplicate tag exclusion', async () => {
    const unknown = await visit(`${listing}?utm_source=someone%40example.test`);
    expect(unknown.headers.get('location')).toBe(`${listenerOrigin}/listings/first`);
    const duplicate = await visit(`${listing}?utm_source=chatgpt&utm_source=someone%40example.test`);
    const url = new URL(duplicate.headers.get('location')!);
    expect(url.searchParams.getAll('utm_source')).toEqual(['', '']);
    await visit(`first${url.search}`, {referer: 'https://chatgpt.com/'});
    expect(fetchMock.mock.calls.some(([target]) => target.endsWith('ai-referral-open'))).toBe(false);
  });

  it('keeps the visit usable when the beacon fails', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({id: listing})).mockRejectedValueOnce(new Error('unavailable'));
    const response = await visit('first?utm_source=chatgpt');
    expect(response.status).toBe(200);
    expect(response.headers.has('set-cookie')).toBe(false);
  });

  it.each([
    () => new Response(null, {status: 503}),
    () => new Response('broken JSON'),
    () => Response.json({cookie_value: null}),
    () => Response.json({cookie_value: 'unsigned'}),
  ])('continues normally when the beacon supplies no usable cookie (%#)', async beaconResponse => {
    fetchMock.mockResolvedValueOnce(Response.json({id: listing})).mockImplementationOnce(beaconResponse);
    const response = await visit('first?utm_source=chatgpt', {cookie: 'aim_ai_ref=previous.value'});
    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(response.headers.has('set-cookie')).toBe(false);
  });

  it('aborts a slow beacon and lets the listing continue', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({id: listing})).mockImplementationOnce(
      (_url, {signal}) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {once: true});
      }),
    );
    const response = await visit('first?utm_source=chatgpt');
    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true);
  });

  it('sets no-store on 308 canonical redirects and keeps version and utm_source', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, {status: 204}))
      .mockResolvedValueOnce(Response.json({id: listing, slug: 'canonical-keyword-12345678'}));
    const response = await visit(`seller-${listing}?version=v2&utm_source=chatgpt`);
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe(`${listenerOrigin}/listings/canonical-keyword-12345678?version=v2&utm_source=chatgpt`);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-robots-tag')).toBeNull();
  });

  it('sets private, no-store and X-Robots-Tag: noindex on 308 redirects for noindex listings', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({id: listing, slug: 'unlisted-keyword-12345678', noindex: true}));
    const response = await visit(`seller-${listing}`);
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe(`${listenerOrigin}/listings/unlisted-keyword-12345678`);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-robots-tag')).toBe('noindex');
  });

  it('refuses dot-segment canonical slugs in 308 redirects', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({id: listing, slug: '..'}));
    const response = await visit(`seller-${listing}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBeNull();
  });
});
