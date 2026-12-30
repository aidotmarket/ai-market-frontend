import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig } from 'next/experimental/testing/server';
import { SUPPORT_ACCOUNT_PATH, SUPPORT_RECOVERY_PATHS } from './lib/support-private-policy';
import { config as middlewareConfig } from './middleware';

describe('outer security headers', () => {
  it.each(['/', '/requests/example', '/.well-known/security.txt'])('protects public %s', async path => {
    const { default: nextConfig } = await import('./next.config');
    const response = await unstable_getResponseFromNextConfig({ url: `https://ai.market${path}`, nextConfig });
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect(response.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(response.headers.get('Permissions-Policy')).toBe('camera=(), microphone=(), geolocation=()');
    expect(response.headers.get('Strict-Transport-Security')).toBe('max-age=31536000; includeSubDomains');
    expect(response.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
  });

  it('keeps other support API paths private', async () => {
    const { default: nextConfig } = await import('./next.config');
    const response = await unstable_getResponseFromNextConfig({ url: 'https://ai.market/api/v1/support/example', nextConfig });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
  });

  it.each([SUPPORT_ACCOUNT_PATH, ...SUPPORT_RECOVERY_PATHS])('leaves CSP to the support handler for %s', async source => {
    const { default: nextConfig } = await import('./next.config');
    const path = source.replace(':ticket', '11111111-1111-4111-8111-111111111111');
    for (const query of ['', '?redirect=%2Fconfirm%2Fexample']) {
      const response = await unstable_getResponseFromNextConfig({ url: `https://ai.market${path}${query}`, nextConfig });
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
      expect(response.headers.get('Content-Security-Policy')).toBeNull();
    }
  });
});

it('publishes a current security.txt outside middleware', () => {
  const path = '/.well-known/security.txt';
  expect(unstable_doesMiddlewareMatch({ config: middlewareConfig, nextConfig: {}, url: path })).toBe(false);
  const lines = readFileSync(`public${path}`, 'utf8').trim().split(/\r?\n/);
  expect(lines).toContain('Contact: mailto:support@ai.market');
  expect(lines).toContain('Preferred-Languages: en, es, zh');
  expect(lines).toContain(`Canonical: https://ai.market${path}`);
  const expires = lines.find(line => line.startsWith('Expires: '))?.slice('Expires: '.length) ?? '';
  expect(expires).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const expiry = new Date(expires);
  expect(expiry.toISOString()).toBe(expires);
  const now = new Date();
  expect(expiry.getTime()).toBeGreaterThan(now.getTime());
  expect(expiry.getTime()).toBeLessThan(now.setUTCFullYear(now.getUTCFullYear() + 1));
});

describe('public AI catalog', () => {
  const source = '/.well-known/ai-catalog.json';

  it('publishes the ARD 1.0 catalog with an inline MCP server card', () => {
    const catalog = JSON.parse(readFileSync(`public${source}`, 'utf8'));
    expect(catalog.specVersion).toBe('1.0');
    expect(catalog.host.identifier).toBe('did:web:ai.market');
    expect(catalog.entries[0].identifier).toBe('urn:air:ai.market:mcp:connect');
    expect(catalog.entries[0].type).toBe('application/mcp-server-card+json');
    expect(catalog.entries[0].data.remotes[0].url).toBe('https://connect.ai.market');

    const content = JSON.stringify(catalog);
    expect(content).not.toMatch(/verified buyers/i);
    expect(content).not.toMatch(/<[^>]+>|!\[|badge/i);
  });

  it('allows public caching and cross-origin reads without a rewrite', async () => {
    const { default: nextConfig } = await import('./next.config');
    expect(await nextConfig.headers!()).toContainEqual({
      source,
      headers: [
        { key: 'Cache-Control', value: 'public, max-age=3600' },
        { key: 'Access-Control-Allow-Origin', value: '*' },
      ],
    });
    expect(await nextConfig.rewrites!()).not.toContainEqual(expect.objectContaining({ source }));
  });
});

describe('canonical auth origin', () => {
  const request = '/requests/i-need-an-entirely-synthetic-retail-sales-dataset-to-test-a-sales-292929f3';
  it.each([`${request}?source=customer&campaign=t943`, `/login?redirect=${encodeURIComponent(request + '?reply=1')}`, '/auth/oauth/google/callback?code=test&state=test'])
    ('redirects www before auth with path and query intact: %s', async (path) => {
      const { default: nextConfig } = await import('./next.config');
      const response = await unstable_getResponseFromNextConfig({ url: `https://www.ai.market${path}`, nextConfig });
      expect(response.status).toBe(308);
      expect(response.headers.get('location')).toBe(`https://ai.market${path}`);
    });

  it.each(['ai.market', 'localhost:3000', '127.0.0.1:3000', 'preview.example.test', 'wwwXaiXmarket'])
    ('keeps %s on its own origin', async (host) => {
      const { default: nextConfig } = await import('./next.config');
      const response = await unstable_getResponseFromNextConfig({ url: `http://${host}/login?redirect=${encodeURIComponent(request)}`, nextConfig });
      expect(response.status).toBe(200);
      expect(response.headers.get('location')).toBeNull();
    });
});

describe('next.config listing redirects', () => {
  it('permanently redirects the branded listing slug to the neutral slug', async () => {
    const { default: config } = await import('./next.config');

    const redirects = await config.redirects!();

    expect(redirects).toContainEqual({
      source: '/listings/eolymp-problem-dataset-5ab53e16',
      destination: '/listings/competitive-programming-problems-5ab53e16',
      permanent: true,
    });
  });
});

describe('next.config request discovery rewrites', () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    delete process.env.NEXT_PUBLIC_API_URL;
    delete process.env.API_URL;
  });

  it('proxies root and well-known requests.txt when API URL is configured', async () => {
    process.env.NEXT_PUBLIC_API_URL = 'https://api.example.test';
    const { default: config } = await import('./next.config');

    const rewrites = await config.rewrites!();

    expect(rewrites).toContainEqual({
      source: '/requests.txt',
      destination: 'https://api.example.test/requests.txt',
    });
    expect(rewrites).toContainEqual({
      source: '/.well-known/requests.txt',
      destination: 'https://api.example.test/.well-known/requests.txt',
    });
  });

  it('keeps canonical licence URLs on the readable Next page', async () => {
    process.env.NEXT_PUBLIC_API_URL = 'https://api.example.test';
    const { default: config } = await import('./next.config');

    const rewrites = await config.rewrites!();

    if (!Array.isArray(rewrites)) throw new Error('Expected flat rewrites');
    expect(rewrites.filter(rewrite=>rewrite.source==='/licenses/:path*')).toEqual([
      {source:'/licenses/:path*',has:[{type:'query',key:'download',value:'1'}],destination:'https://api.example.test/api/v1/licenses/:path*'},
    ]);
  });

  it('uses localhost fallback for requests.txt outside production', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const { default: config } = await import('./next.config');

    const rewrites = await config.rewrites!();

    expect(rewrites).toContainEqual({
      source: '/requests.txt',
      destination: 'http://localhost:8000/requests.txt',
    });
    expect(rewrites).toContainEqual({
      source: '/.well-known/requests.txt',
      destination: 'http://localhost:8000/.well-known/requests.txt',
    });
  });

  it.each(['NEXT_PUBLIC_API_URL', 'API_URL'])('proxies mcp.json in production using %s', async (apiEnv) => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_API_URL', undefined);
    vi.stubEnv('API_URL', undefined);
    vi.stubEnv(apiEnv, 'https://api.example.test');
    const { default: config } = await import('./next.config');

    const rewrites = await config.rewrites!();

    expect(rewrites).toContainEqual({
      source: '/.well-known/mcp.json',
      destination: 'https://api.example.test/.well-known/mcp.json',
    });
  });

  it('uses localhost fallback for mcp.json outside production', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('NEXT_PUBLIC_API_URL', undefined);
    vi.stubEnv('API_URL', undefined);
    const { default: config } = await import('./next.config');

    const rewrites = await config.rewrites!();

    expect(rewrites).toContainEqual({
      source: '/.well-known/mcp.json',
      destination: 'http://localhost:8000/.well-known/mcp.json',
    });
  });

  it.each([
    ['production', 'https://api.example.test', 'https://api.example.test'],
    ['development', undefined, 'http://localhost:8000'],
  ] as const)('proxies the public full catalog in %s beside the compact catalog', async (nodeEnv, apiUrl, backend) => {
    vi.stubEnv('NODE_ENV', nodeEnv);
    vi.stubEnv('NEXT_PUBLIC_API_URL', apiUrl);
    vi.stubEnv('API_URL', undefined);
    const { default: config } = await import('./next.config');

    const rewrites = await config.rewrites!();

    if (!Array.isArray(rewrites)) throw new Error('Expected flat rewrites');
    const compactIndex = rewrites.findIndex(rewrite => rewrite.source === '/llms.txt');
    expect(compactIndex).toBeGreaterThanOrEqual(0);
    expect(rewrites.slice(compactIndex, compactIndex + 2)).toEqual([
      { source: '/llms.txt', destination: `${backend}/llms.txt` },
      { source: '/llms-full.txt', destination: `${backend}/llms-full.txt` },
    ]);
  });

  it('keeps local licence URLs on the readable Next page', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const { default: config } = await import('./next.config');

    const rewrites = await config.rewrites!();

    expect(rewrites).toContainEqual({source:'/licenses/:path*',has:[{type:'query',key:'download',value:'1'}],destination:'http://localhost:8000/api/v1/licenses/:path*'});
  });

  it('proxies the share card image to the backend when API URL is configured', async () => {
    process.env.NEXT_PUBLIC_API_URL = 'https://api.example.test';
    const { default: config } = await import('./next.config');

    const rewrites = await config.rewrites!();

    expect(rewrites).toContainEqual({
      source: '/l/:code/card.png',
      destination: 'https://api.example.test/api/v1/public/share/:code/card.png',
    });
  });

  it('uses localhost fallback for the share card image outside production', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const { default: config } = await import('./next.config');

    const rewrites = await config.rewrites!();

    expect(rewrites).toContainEqual({
      source: '/l/:code/card.png',
      destination: 'http://localhost:8000/api/v1/public/share/:code/card.png',
    });
  });
});


describe('checkout handoff token privacy', () => {
  it.each([`/checkout/h/${'a'.repeat(43)}`, `/confirm/11111111-1111-4111-8111-111111111111?t=${'a'.repeat(43)}`,
    `/login?redirect=${encodeURIComponent('/checkout/h/' + 'a'.repeat(43))}`,
    '/login?redirect=%2Fconfirm%2Fexample'])('protects %s from cache, referrers and framing', async path => {
    const { default: nextConfig } = await import('./next.config');
    const response = await unstable_getResponseFromNextConfig({ url: `https://ai.market${path}`, nextConfig });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
  });
});
