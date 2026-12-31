import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest, type NextFetchEvent } from 'next/server';
import { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig } from 'next/experimental/testing/server';
import nextConfig from '@/next.config';
import { middleware, config } from '@/middleware';
import * as agents from './agent-pages';
import { validateRedirect } from './redirect';

const claim = '/agent-claims/abcdef12-abcd-4abc-8def-abcdef123456';
const mixedCaseClaim = '/agent-claims/AbCdEf12-aBcD-4AbC-8dEf-AbCdEf123456';
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([undefined, 'false', 'true'])('limits private redirect headers to exact agent routes with switch %s', async value => {
  vi.stubEnv('NEXT_PUBLIC_PROVISIONAL_AGENTS_UI_ENABLED', value);
  const targets = [claim, mixedCaseClaim, '/dashboard/agents'];
  const unrelated = ['/dashboard/agents-extra', '/dashboard/agents/extra', '/other/dashboard/agents',
    claim + '?extra=1', claim + '#fragment', claim + '/extra', '/agent-claims/wrong', '/other' + claim];
  for (const target of [...targets, ...unrelated, '/checkout/h/example', '/confirm/example']) {
    const url = 'https://ai.market/login?redirect=' + encodeURIComponent(target);
    const response = await unstable_getResponseFromNextConfig({ url, nextConfig });
    const privateTarget = (value === 'true' && targets.includes(target)) || target.startsWith('/checkout/h/') || target.startsWith('/confirm/');
    expect(response.headers.get('Cache-Control')).toBe(privateTarget ? 'no-store' : null);
    expect(response.headers.get('Referrer-Policy')).toBe(privateTarget ? 'no-referrer' : 'strict-origin-when-cross-origin');
  }
});

it('only enables the exact string true', () => {
  for (const value of ['', 'false', 'TRUE', ' true', 'true ', '1']) {
    expect(agents.agentPagesEnabled(value)).toBe(false);
  }
  expect(agents.agentPagesEnabled('true')).toBe(true);
});

it.each([undefined, 'false', 'true', 'true '])('only applies private headers to seller inquiries when enabled with %s', async value => {
  vi.stubEnv('NEXT_PUBLIC_PROVISIONAL_AGENTS_UI_ENABLED', value === 'true' ? 'false' : 'true');
  vi.stubEnv('NEXT_PUBLIC_PROVISIONAL_RELAY_UI_ENABLED', value);
  expect(agents.sellerQuestionsEnabled()).toBe(value === 'true');
  for (const path of ['/dashboard/seller/inquiries', '/dashboard/inquiries']) {
    const response = await unstable_getResponseFromNextConfig({ url: 'https://ai.market' + path, nextConfig });
    const enabled = value === 'true' && path === '/dashboard/seller/inquiries';
    expect(response.headers.get('Cache-Control')).toBe(enabled ? 'no-store' : null);
    expect(response.headers.get('Referrer-Policy')).toBe(enabled ? 'no-referrer' : 'strict-origin-when-cross-origin');
  }
});

it('defaults to off in a browser bundle without process', () => {
  vi.stubGlobal('process', undefined);
  const enabled = agents.agentPagesEnabled();
  const questions = agents.sellerQuestionsEnabled();
  const listing = validateRedirect('/listings/alpha', '');
  const redirect = validateRedirect(claim, '');
  vi.unstubAllGlobals();
  expect(enabled).toBe(false);
  expect(questions).toBe(false);
  expect(listing).toBe('/listings/alpha');
  expect(redirect).toBe('');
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
  expect(validateRedirect(mixedCaseClaim, '')).toBe(mixedCaseClaim);
  for (const path of [claim + '?code=x', claim + '#x', claim + '/other', '/agent-claims/wrong']) {
    expect(validateRedirect(path, '')).toBe('');
  }
});
