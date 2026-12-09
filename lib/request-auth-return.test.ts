// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  beginRequestIntent, clearRequestPrefill, consumeRequestAuthReturn, discardRequestIntent, finishMagicRequestIntent, finishRequestIntent,
  oauthRequestEmail, oauthRequestIntent, prepareRequestIntent, requestAuthHref, requestIntentRef,
  saveRequestAuthReturn, takeRequestPrefill,
} from './request-auth-return';
import { readRequestPrefillTarget, requestPrefillHref } from './request-prefill';
import { validateRedirect } from './redirect';

const email = 'buyer@example.test';
const path = '/requests/i-need-an-entirely-synthetic-retail-sales-dataset-to-test-a-sales-292929f3?reply=1#respond';
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  let queue = Promise.resolve();
  vi.stubGlobal('navigator', { locks: { request: vi.fn((_name: string, callback: () => unknown) => {
    const operation = queue.then(callback);
    queue = operation.then(() => undefined, () => undefined);
    return operation;
  }) } });
});
afterEach(() => {
  clearRequestPrefill();
  vi.unstubAllGlobals();
});

it.each(['oauth', 'email'] as const)('preserves and consumes the customer request for %s', (method) => {
  saveRequestAuthReturn(method, path, email);
  expect(consumeRequestAuthReturn(method, '/listings', email)).toBe(path);
  expect(consumeRequestAuthReturn(method, '/listings', email)).toBe('/listings');
});

it('resumes email in a new tab without sharing the OAuth nonce', () => {
  sessionStorage.setItem('oauth_nonce', 'test-nonce');
  saveRequestAuthReturn('email', path, email);
  sessionStorage.clear();
  expect(consumeRequestAuthReturn('email', '/listings', email)).toBe(path);
  expect(sessionStorage.getItem('oauth_nonce')).toBeNull();
});

it.each(['a%26b', 'a%23b', 'retail%20sales', '%2526', '%E2%82%AC'])
  ('preserves encoded query value %s verbatim', (value) => {
    const target = `/requests/test?source=${value}&reply=1#respond`;
    saveRequestAuthReturn('email', target, email);
    expect(consumeRequestAuthReturn('email', '/listings', email)).toBe(target);
  });

it.each(['https://evil.test/requests/stolen', '//evil.test/requests/stolen', '%252F%252Fevil.test/requests/stolen', '/requests/\\evil.test', '/requests/../login', '/requests-x', '/requests/test%0d%0a', '/requests/test?x=%E0%A4%A'])
  ('rejects unsafe or unrelated return %s', (target) => {
    saveRequestAuthReturn('email', target, email);
    expect(consumeRequestAuthReturn('email', '/listings', email)).toBe('/listings');
  });

it('rejects expired and tampered paths', () => {
  localStorage.setItem(`request_auth_return:${email}`, JSON.stringify({ path, deadline: Date.now() - 1 }));
  expect(consumeRequestAuthReturn('email', '/listings', email)).toBe('/listings');
  localStorage.setItem(`request_auth_return:${email}`, JSON.stringify({ path: '//evil.test', deadline: Date.now() + 1000 }));
  expect(consumeRequestAuthReturn('email', '/listings', email)).toBe('/listings');
});

it('keeps auth usable when storage is unavailable', () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('disabled'); }, setItem: () => { throw new Error('disabled'); } });
  expect(() => saveRequestAuthReturn('email', path, email)).not.toThrow();
  expect(consumeRequestAuthReturn('email', '/listings', email)).toBe('/listings');
});

const handoff = `/checkout/h/${'a'.repeat(42)}A`;
it.each(['oauth', 'email'] as const)('consumes the exact handoff once for %s', method => {
  saveRequestAuthReturn(method, handoff, email);
  expect(consumeRequestAuthReturn(method, '/listings', email)).toBe(handoff);
  expect(consumeRequestAuthReturn(method, '/listings', email)).toBe('/listings');
});
it.each([`${handoff}?x=1`, `${handoff}#fragment`, `${handoff}/`, `${handoff}\n`,
  `/checkout/h/${'a'.repeat(43)}`, `/checkout/h/${'a'.repeat(42)}`, `/checkout/h/${'a'.repeat(44)}`,
  `https://ai.market${handoff}`, `https://evil.test${handoff}`, `//evil.test${handoff}`,
  handoff.replace('A', '%41'), '/checkout/h/../listings'])('rejects malformed handoff %s', target => {
  saveRequestAuthReturn('email', target, email);
  expect(consumeRequestAuthReturn('email', '/listings', email)).toBe('/listings');
});

const form = '/requests/new';
const account = { id: 'buyer-1', email: 'buyer@example.test' };
const text = 'LiDAR & Terrain? %2F';
const target = requestPrefillHref(text);

it('matches backend whitespace and UTF-8 truncation on a complete code-point boundary', () => {
  const clean = 'LiDAR Maps café';
  expect(readRequestPrefillTarget(requestPrefillHref('  LiDAR\u0000\u007f\tMaps\u0085café '))).toBe(clean);
  const fitting = '界'.repeat(64);
  expect(readRequestPrefillTarget(requestPrefillHref(fitting))).toBe(fitting);
  const over = 'x' + '🚀'.repeat(60);
  const bounded = 'x' + '🚀'.repeat(47) + '…';
  expect(readRequestPrefillTarget(requestPrefillHref(over))).toBe(bounded);
  expect(new TextEncoder().encode(bounded).length).toBe(192);
  expect(readRequestPrefillTarget(form + '#q=' + encodeURIComponent('界'.repeat(65)))).toBe('');
  expect(readRequestPrefillTarget(target)).toBe(text);
});

it('carries only a validated opaque reference and consumes password prefill once for its owner', async () => {
  const ref = beginRequestIntent(target)!;
  const href = requestAuthHref('/login', ref);
  expect(href).not.toContain('LiDAR');
  expect(new URL(href, location.origin).searchParams.get('request_intent')).toBe(ref);
  expect(requestIntentRef('//other.test/requests/new', ref)).toBeUndefined();
  expect(requestIntentRef(form + '#q=lidar', ref)).toBeUndefined();
  expect(requestIntentRef(form, text)).toBeUndefined();
  expect(validateRedirect(target)).toBe(form);
  expect(await finishRequestIntent(ref, 'password', account, form, ' BUYER@example.test ')).toBe(form);
  expect(takeRequestPrefill(account.id)).toBe(text);
  await finishRequestIntent(ref, 'password', account, form, account.email);
  expect(takeRequestPrefill(account.id)).toBe('');
});

it('never returns ready text to a different authenticated account', async () => {
  const ref = beginRequestIntent(target);
  await finishRequestIntent(ref, 'password', account, form, account.email);
  expect(takeRequestPrefill('buyer-2')).toBe('');
  expect(takeRequestPrefill(account.id)).toBe('');
});

it('requires the OAuth attempt nonce and a matching entered email', async () => {
  const ref = beginRequestIntent(target);
  await prepareRequestIntent(ref, 'oauth', { email: account.email, nonce: 'issued-nonce' });
  expect(oauthRequestIntent('other-nonce')).toBeUndefined();
  expect(oauthRequestIntent('issued-nonce')).toBe(ref);
  await finishRequestIntent(ref, 'oauth', account, form, 'other-nonce');
  expect(takeRequestPrefill(account.id)).toBe('');
  await finishRequestIntent(ref, 'oauth', { ...account, email: 'other@example.test' }, form, 'issued-nonce');
  expect(takeRequestPrefill(account.id)).toBe('');
  await finishRequestIntent(ref, 'oauth', account, form, 'issued-nonce');
  expect(takeRequestPrefill(account.id)).toBe(text);
});

it('opens a blank form after OAuth starts without a bound email', async () => {
  const ref = beginRequestIntent(target)!;
  const emailAtStart = await oauthRequestEmail(ref, ' ');
  expect(emailAtStart).toBeUndefined();
  await prepareRequestIntent(ref, 'magic', { email: account.email, issuedAt: Date.now() });
  await prepareRequestIntent(ref, 'oauth', { email: emailAtStart, nonce: 'provider-nonce' });
  expect(oauthRequestIntent('provider-nonce')).toBeUndefined();
  expect(await finishRequestIntent(ref, 'oauth', account, form, 'provider-nonce')).toBe(form);
  expect(takeRequestPrefill(account.id)).toBe('');
});

it('preserves the magic-link account when OAuth starts with an empty email after reload', async () => {
  const ref = beginRequestIntent(target)!;
  await prepareRequestIntent(ref, 'magic', { email: account.email, issuedAt: Date.now() });
  await prepareRequestIntent(ref, 'oauth', { email: await oauthRequestEmail(ref, ''), nonce: 'provider-nonce' });
  const other = { id: 'buyer-2', email: 'other@example.test' };
  await finishRequestIntent(ref, 'oauth', other, form, 'provider-nonce');
  expect(takeRequestPrefill(other.id)).toBe('');
  await finishRequestIntent(ref, 'oauth', account, form, 'provider-nonce');
  expect(takeRequestPrefill(account.id)).toBe(text);
  await finishRequestIntent(ref, 'oauth', account, form, 'provider-nonce');
  expect(takeRequestPrefill(account.id)).toBe('');
});

it.each(['restores', 'cancels'])('opens a blank form in a duplicated login tab after the original %s', async (action) => {
  const ref = beginRequestIntent(target);
  const copiedSession = Object.entries(sessionStorage);
  expect(copiedSession.map(([, value]) => value)).toEqual([ref]);
  if (action === 'restores') {
    await finishRequestIntent(ref, 'password', account, form, account.email);
    expect(takeRequestPrefill(account.id)).toBe(text);
  } else {
    await discardRequestIntent(ref);
  }

  sessionStorage.clear();
  for (const [key, value] of copiedSession) sessionStorage.setItem(key, value);
  const other = { id: 'buyer-2', email: 'other@example.test' };
  for (const buyer of [other, account]) {
    await finishRequestIntent(ref, 'password', buyer, form, buyer.email);
    expect(takeRequestPrefill(buyer.id)).toBe('');
  }
});

it('lets only one concurrent callback restore a matching magic-link intent', async () => {
  const ref = beginRequestIntent(target);
  const issuedAt = Date.now();
  await prepareRequestIntent(ref, 'magic', { email: account.email, issuedAt });
  sessionStorage.clear();
  expect(await Promise.all([
    finishMagicRequestIntent(account, issuedAt),
    finishMagicRequestIntent(account, issuedAt),
  ])).toEqual([true, false]);
  expect(takeRequestPrefill(account.id)).toBe(text);
  expect(takeRequestPrefill(account.id)).toBe('');
});

it('allows a matching password sign-in after OAuth was abandoned', async () => {
  const ref = beginRequestIntent(target);
  await prepareRequestIntent(ref, 'oauth', { email: account.email, nonce: 'abandoned-nonce' });
  await finishRequestIntent(ref, 'password', account, form, account.email);
  expect(takeRequestPrefill(account.id)).toBe(text);
});

it('removes corrupt intent records and falls back without restoring', async () => {
  const ref = beginRequestIntent(target);
  const key = 'request_prefill_intent:' + ref;
  localStorage.setItem(key, '{');
  await finishRequestIntent(ref, 'password', account, form, account.email);
  expect(takeRequestPrefill(account.id)).toBe('');
  expect(localStorage.getItem(key)).toBeNull();
});

it('keeps auth available with no cross-tab lock', () => {
  vi.stubGlobal('navigator', {});
  expect(beginRequestIntent(target)).toBeUndefined();
});

it.each(['expired', 'abandoned', 'connector took precedence'])('falls back after %s', async (reason) => {
  const ref = beginRequestIntent(target);
  let redirect = form;
  if (reason === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30 * 60_000);
  if (reason === 'abandoned') await discardRequestIntent(ref);
  if (reason === 'connector took precedence') redirect = '/oauth/connect?request=fixture';
  try {
    expect(await finishRequestIntent(ref, 'password', account, redirect, account.email)).toBe(redirect);
    expect(takeRequestPrefill(account.id)).toBe('');
  } finally { vi.restoreAllMocks(); }
});

it('falls back with blocked storage', async () => {
  vi.stubGlobal('sessionStorage', {
    getItem: () => { throw new Error('disabled'); },
    setItem: () => { throw new Error('disabled'); },
  });
  const ref = beginRequestIntent(target);
  expect(ref).toBeUndefined();
  expect(await finishRequestIntent(ref, 'password', account, form, account.email)).toBe(form);
  expect(takeRequestPrefill(account.id)).toBe('');
});
