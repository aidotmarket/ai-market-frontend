import { CookieJar } from 'jsdom';
import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { middleware } from './middleware';

afterEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('carries the HttpOnly landing cookie to the existing credentialed inquiry request', async () => {
  const listing = 'edcae881-b66a-4d3e-abbe-1fb8984954ee';
  const listingPath = '/listings/corpus?utm_source=perplexity';
  const landingUrl = `https://ai.market${listingPath}`;
  vi.stubEnv('API_URL', 'https://api.ai.market');
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.ai.market');
  vi.stubEnv('AI_CRAWL_BEACON_KEY', 'test-beacon-key');
  vi.stubEnv('RAILWAY_PROJECT_ID', 'test-railway-project');
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({id: listing}))
    .mockResolvedValueOnce(Response.json({cookie_value: 'signed.enum'})));
  const landing = await middleware(new NextRequest(`https://localhost:3000${listingPath}`, {
    headers: {
      host: 'ai.market', 'x-forwarded-proto': 'https',
      'user-agent': 'Mozilla/5.0', 'x-forwarded-for': '203.0.113.7, 10.0.0.1',
    },
  }), {waitUntil: vi.fn()});

  const jar = new CookieJar();
  jar.setCookieSync(landing.headers.get('set-cookie'), landingUrl);
  expect(jar.getCookieStringSync(landingUrl, {http: false})).toBe('');
  expect(jar.getCookieStringSync('https://unrelated.example')).toBe('');
  expect(jar.getCookieStringSync('http://api.ai.market/api/v1/conversations/')).toBe('');

  const { api } = await import('./api/client');
  const { createInquiry } = await import('./api/conversations');
  api.defaults.adapter = async config => {
    const url = api.getUri(config);
    expect(url).toBe('https://api.ai.market/api/v1/conversations/');
    expect(config.method).toBe('post');
    expect(config.withCredentials).toBe(true);
    expect(jar.getCookieStringSync(url)).toBe('aim_ai_ref=signed.enum');
    expect(config.headers.has('x-ai-crawl-beacon-key')).toBe(false);
    expect(JSON.parse(config.data)).toEqual({listing_id: listing, question: 'Freshness?', request_seller: false});
    return {data: {listing_id: listing}, status: 201, statusText: 'Created', headers: {}, config};
  };
  await expect(createInquiry(listing, 'Freshness?')).resolves.toEqual({listing_id: listing});
});
