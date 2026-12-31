import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest, type NextFetchEvent } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { middleware, config } from '@/middleware';
import * as agents from './agent-pages';
import { validateRedirect } from './redirect';

const claim = '/agent-claims/11111111-1111-4111-8111-111111111111';
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('only enables the exact string true', () => {
  for (const value of ['', 'false', 'TRUE', ' true', 'true ', '1']) {
    expect(agents.agentPagesEnabled(value)).toBe(false);
  }
  expect(agents.agentPagesEnabled('true')).toBe(true);
});

it.each([claim, '/dashboard/agents'])('protects %s before the app or any network request', async path => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const gate = vi.spyOn(agents, 'agentPagesEnabled');
  expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path })).toBe(true);
  for (const enabled of [false, true]) {
    gate.mockReturnValue(enabled);
    const response = await middleware(new NextRequest('https://ai.market' + path), {} as NextFetchEvent);
    expect(response.status).toBe(enabled ? 200 : 404);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(response.headers.get('X-Robots-Tag')).toContain('noindex');
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('allows just the claim locator as a sign-in return path', () => {
  const gate = vi.spyOn(agents, 'agentPagesEnabled').mockReturnValue(false);
  expect(validateRedirect(claim, '')).toBe('');
  gate.mockReturnValue(true);
  expect(validateRedirect(encodeURIComponent(claim), '')).toBe(claim);
  for (const path of [claim + '?code=x', claim + '#x', claim + '/other', '/agent-claims/wrong']) {
    expect(validateRedirect(path, '')).toBe('');
  }
});
