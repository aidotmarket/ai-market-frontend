// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { consumeRequestAuthReturn, listingLoginContinuationHref, saveRequestAuthReturn } from './request-auth-return';

const path = '/requests/i-need-an-entirely-synthetic-retail-sales-dataset-to-test-a-sales-292929f3?reply=1#respond';
beforeEach(() => { sessionStorage.clear(); localStorage.clear(); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it.each(['oauth', 'email'] as const)('preserves and consumes the customer request for %s', (method) => {
  saveRequestAuthReturn(method, path);
  expect(consumeRequestAuthReturn(method, '/listings')).toBe(path);
  expect(consumeRequestAuthReturn(method, '/listings')).toBe('/listings');
});

it('resumes email in a new tab without sharing the OAuth nonce', () => {
  sessionStorage.setItem('oauth_nonce', 'test-nonce');
  saveRequestAuthReturn('email', path);
  sessionStorage.clear();
  expect(consumeRequestAuthReturn('email', '/listings')).toBe(path);
  expect(sessionStorage.getItem('oauth_nonce')).toBeNull();
});

it.each(['a%26b', 'a%23b', 'retail%20sales', '%2526', '%E2%82%AC'])
  ('preserves encoded query value %s verbatim', (value) => {
    const target = `/requests/test?source=${value}&reply=1#respond`;
    saveRequestAuthReturn('email', target);
    expect(consumeRequestAuthReturn('email', '/listings')).toBe(target);
  });

it.each(['https://evil.test/requests/stolen', '//evil.test/requests/stolen', '%252F%252Fevil.test/requests/stolen', '/requests/\\evil.test', '/requests/../login', '/requests-x', '/requests/test%0d%0a', '/requests/test?x=%E0%A4%A'])
  ('rejects unsafe or unrelated return %s', (target) => {
    saveRequestAuthReturn('email', target);
    expect(consumeRequestAuthReturn('email', '/listings')).toBe('/listings');
  });

it.each(['oauth', 'email'] as const)('preserves the Terms acceptance return with its nested redirect for %s', (method) => {
  const terms = '/legal/terms/accept?context=seller&redirect=%2Fdashboard%3Ftab%3Da%26b%3D1';
  saveRequestAuthReturn(method, terms);
  expect(consumeRequestAuthReturn(method, '/listings')).toBe(terms);
});

it.each(['/legal/terms', '/legal/terms/accept-other', '/legal/terms/accept/', '/legal/terms/accept/../../x', '/legal/terms/accept%2F..%2F..%2Fx',
  '/legal/terms/accept#x', '/legal/terms/accept?x=%0A', '//evil.test/legal/terms/accept', '/legal/terms/accept?redirect=https%3A%2F%2Fevil.test'])
  ('rejects a Terms near miss or hostile return %s', (target) => {
    saveRequestAuthReturn('oauth', target);
    expect(consumeRequestAuthReturn('oauth', '/listings')).toBe('/listings');
  });

it('rejects expired and tampered paths', () => {
  localStorage.setItem('request_auth_return', JSON.stringify({ path, deadline: Date.now() - 1 }));
  expect(consumeRequestAuthReturn('email', '/listings')).toBe('/listings');
  localStorage.setItem('request_auth_return', JSON.stringify({ path: '//evil.test', deadline: Date.now() + 1000 }));
  expect(consumeRequestAuthReturn('email', '/listings')).toBe('/listings');
});

it('keeps auth usable when storage is unavailable', () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('disabled'); }, setItem: () => { throw new Error('disabled'); } });
  expect(() => saveRequestAuthReturn('email', path)).not.toThrow();
  expect(consumeRequestAuthReturn('email', '/listings')).toBe('/listings');
});

const handoff = `/checkout/h/${'a'.repeat(42)}A`;
it.each(['oauth', 'email'] as const)('consumes the exact handoff once for %s', method => {
  saveRequestAuthReturn(method, handoff);
  expect(consumeRequestAuthReturn(method, '/listings')).toBe(handoff);
  expect(consumeRequestAuthReturn(method, '/listings')).toBe('/listings');
});
it.each([`${handoff}?x=1`, `${handoff}#fragment`, `${handoff}/`, `${handoff}\n`,
  `/checkout/h/${'a'.repeat(43)}`, `/checkout/h/${'a'.repeat(42)}`, `/checkout/h/${'a'.repeat(44)}`,
  `https://ai.market${handoff}`, `https://evil.test${handoff}`, `//evil.test${handoff}`,
  handoff.replace('A', '%41'), '/checkout/h/../listings'])('rejects malformed handoff %s', target => {
  saveRequestAuthReturn('email', target);
  expect(consumeRequestAuthReturn('email', '/listings')).toBe('/listings');
});

describe('opt-in listing-local continuation', () => {
  const listing = '/listings/retail-sales-2026';
  const FLAG = 'NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED';
  beforeEach(() => vi.stubEnv(FLAG, 'true'));

  it.each(['oauth', 'email'] as const)('stores only the canonical path, scope and expiry for %s and consumes once', (method) => {
    saveRequestAuthReturn(method, listing, 'listing');
    const saved = JSON.parse((method === 'email' ? localStorage : sessionStorage).getItem('request_auth_return')!);
    expect(saved).toEqual({ path: listing, deadline: expect.any(Number), scope: 'listing' });
    expect((method === 'email' ? sessionStorage : localStorage).length).toBe(0);
    expect(consumeRequestAuthReturn(method, '/listings')).toBe(listing);
    expect(consumeRequestAuthReturn(method, '/listings')).toBe('/listings');
  });

  it('resumes an email listing continuation in a new tab', () => {
    saveRequestAuthReturn('email', listing, 'listing');
    sessionStorage.clear();
    expect(consumeRequestAuthReturn('email', '/listings')).toBe(listing);
  });

  it.each([undefined, 'false', 'TRUE', '1', ' true', ''])('is off unless the flag is literally "true" (%j)', (flag) => {
    vi.stubEnv(FLAG, flag);
    saveRequestAuthReturn('email', listing, 'listing');
    expect(localStorage.getItem('request_auth_return')).toBeNull();
    expect(consumeRequestAuthReturn('email', '/listings')).toBe('/listings');
    expect(listingLoginContinuationHref(listing)).toBe('');
  });

  it('refuses a saved listing continuation when the flag is off at consumption', () => {
    saveRequestAuthReturn('oauth', listing, 'listing');
    vi.stubEnv(FLAG, 'false');
    expect(consumeRequestAuthReturn('oauth', '/listings')).toBe('/listings');
    expect(sessionStorage.getItem('request_auth_return')).toBeNull();
  });

  it.each([null, undefined, '', 'Listing', 'listings', 'request'])('requires the explicit marker (%j)', (marker) => {
    saveRequestAuthReturn('email', listing, marker);
    expect(consumeRequestAuthReturn('email', '/listings')).toBe('/listings');
  });

  it.each([
    `${listing}?tab=pricing`, `${listing}?`, `${listing}#buy`, `${listing}#`, `${listing}/`, `${listing}/files`,
    '/listings/retail%2Fsales', '/listings/retail%252Fsales', '/listings/%72etail', '/listings/retail%20sales',
    '/listings/retail\\sales', '/listings/retail%5Csales', '/listings/retail%0d%0a', '/listings/retail\n', '/listings/retail\u0000',
    '/listings/Retail-Sales', '/listings/retail.sales', '/listings/retail_sales', '/listings/retail~sales',
    '/listings/-retail', '/listings/retail-', '/listings/..', '/listings/../dashboard', '/listings/./retail',
    '/listings/', '/listings', '/listings//retail', `/listings/${'a'.repeat(201)}`,
    'https://ai.market/listings/retail', '//evil.test/listings/retail', 'https://evil.test/listings/retail',
    'javascript:/listings/retail', ' /listings/retail', '/listings/retail ', '/dashboard', '/checkout/listing',
  ])('rejects malformed or unrelated listing continuation %j', (target) => {
    saveRequestAuthReturn('email', target, 'listing');
    expect(consumeRequestAuthReturn('email', '/listings')).toBe('/listings');
    expect(listingLoginContinuationHref(target)).toBe('');
  });

  it('accepts the maximum single segment length', () => {
    const longest = `/listings/${'a'.repeat(200)}`;
    saveRequestAuthReturn('oauth', longest, 'listing');
    expect(consumeRequestAuthReturn('oauth', '/listings')).toBe(longest);
  });

  it('re-validates scope and path when consuming', () => {
    const deadline = Date.now() + 1000;
    for (const saved of [
      { path: listing, deadline },
      { path: `${listing}?x=1`, deadline, scope: 'listing' },
      { path: '/listings/retail%2Fsales', deadline, scope: 'listing' },
      { path: '//evil.test/listings/retail', deadline, scope: 'listing' },
      { path, deadline, scope: 'listing' },
      { path: listing, deadline: Date.now() - 1, scope: 'listing' },
      { path: listing, deadline: Date.now() + 31 * 60_000, scope: 'listing' },
    ]) {
      localStorage.setItem('request_auth_return', JSON.stringify(saved));
      expect(consumeRequestAuthReturn('email', '/listings')).toBe('/listings');
      expect(localStorage.getItem('request_auth_return')).toBeNull();
    }
  });

  it('leaves unrelated returns and an unmarked listing redirect on their existing behavior', () => {
    saveRequestAuthReturn('email', path, 'listing');
    expect(JSON.parse(localStorage.getItem('request_auth_return')!)).toEqual({ path, deadline: expect.any(Number) });
    expect(consumeRequestAuthReturn('email', '/listings')).toBe(path);
    saveRequestAuthReturn('oauth', handoff, 'listing');
    expect(consumeRequestAuthReturn('oauth', '/listings')).toBe(handoff);
    saveRequestAuthReturn('oauth', listing);
    expect(sessionStorage.getItem('request_auth_return')).toBeNull();
    expect(consumeRequestAuthReturn('oauth', '/listings')).toBe('/listings');
  });

  it('replaces an earlier return slot with a listing continuation and vice versa', () => {
    saveRequestAuthReturn('email', path);
    saveRequestAuthReturn('email', listing, 'listing');
    expect(consumeRequestAuthReturn('email', '/listings')).toBe(listing);
    saveRequestAuthReturn('email', listing, 'listing');
    saveRequestAuthReturn('email', `${listing}?x=1`, 'listing');
    expect(consumeRequestAuthReturn('email', '/listings')).toBe('/listings');
  });

  it('builds the exact caller URL for initial sign-in and terminal refusal', () => {
    expect(listingLoginContinuationHref(listing)).toBe('/login?redirect=%2Flistings%2Fretail-sales-2026&continuation=listing');
  });
});

describe('inquiry thread return from a message email', () => {
  const uuid = '3f2c8a51-9b7e-4d10-a6c2-5e8f0b1d7a94';
  const thread = `/dashboard/inquiries/${uuid}`;

  const alice = 'alice@example.test';
  const bob = 'bob@example.test';
  const inquirySlots = () => Object.keys(localStorage).filter((key) => key.startsWith('request_auth_return:inquiry:'));

  it('keeps exactly /dashboard/inquiries/{uuid} for oauth, once', () => {
    saveRequestAuthReturn('oauth', thread);
    expect(JSON.parse(sessionStorage.getItem('request_auth_return')!)).toEqual({ path: thread, deadline: expect.any(Number) });
    expect(consumeRequestAuthReturn('oauth', '/listings')).toBe(thread);
    expect(consumeRequestAuthReturn('oauth', '/listings')).toBe('/listings');
  });

  it('keeps an email thread return only in the slot of the requesting address, with no readable address, once', () => {
    saveRequestAuthReturn('email', thread, null, alice);
    expect(localStorage.getItem('request_auth_return')).toBeNull();
    expect(inquirySlots()).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(inquirySlots()[0])!)).toEqual({ path: thread, deadline: expect.any(Number) });
    expect(JSON.stringify(localStorage).toLowerCase()).not.toContain('alice');
    expect(consumeRequestAuthReturn('email', '/listings', alice)).toBe(thread);
    expect(inquirySlots()).toEqual([]);
    expect(consumeRequestAuthReturn('email', '/listings', alice)).toBe('/listings');
  });

  it('compares the address without regard to case or surrounding spaces', () => {
    saveRequestAuthReturn('email', thread, null, ' Alice@Example.TEST ');
    expect(consumeRequestAuthReturn('email', '/listings', 'aLiCe@example.test')).toBe(thread);
  });

  it.each([
    ['Alice confirms first', [alice, bob]], ['Bob confirms first', [bob, alice]],
  ] as const)('two people in one browser each reach only their own thread: %s', (_, order) => {
    const threadOf = { [alice]: thread, [bob]: `/dashboard/inquiries/${'b'.repeat(8)}-9b7e-4d10-a6c2-5e8f0b1d7a94` };
    saveRequestAuthReturn('email', threadOf[alice], null, alice);
    saveRequestAuthReturn('email', threadOf[bob], null, bob);
    expect(inquirySlots()).toHaveLength(2);
    expect(consumeRequestAuthReturn('email', '/listings', order[0])).toBe(threadOf[order[0]]);
    expect(inquirySlots()).toHaveLength(1);
    expect(consumeRequestAuthReturn('email', '/listings', order[1])).toBe(threadOf[order[1]]);
    expect(inquirySlots()).toEqual([]);
  });

  it('another account, or an unknown one, gets the usual page and leaves the slot for its owner', () => {
    saveRequestAuthReturn('email', thread, null, bob);
    expect(consumeRequestAuthReturn('email', '/listings', alice)).toBe('/listings');
    expect(consumeRequestAuthReturn('email', '/listings')).toBe('/listings');
    expect(consumeRequestAuthReturn('email', '/listings', '')).toBe('/listings');
    expect(inquirySlots()).toHaveLength(1);
    expect(consumeRequestAuthReturn('email', '/listings', bob)).toBe(thread);
  });

  it('saves no email thread return without an address', () => {
    saveRequestAuthReturn('email', thread);
    expect(localStorage.length).toBe(0);
    expect(consumeRequestAuthReturn('email', '/listings', alice)).toBe('/listings');
  });

  it('a newer request by the same address replaces only its own thread return', () => {
    const other = `/dashboard/inquiries/${'c'.repeat(8)}-9b7e-4d10-a6c2-5e8f0b1d7a94`;
    saveRequestAuthReturn('email', thread, null, bob);
    saveRequestAuthReturn('email', thread, null, alice);
    saveRequestAuthReturn('email', other, null, 'ALICE@example.test');
    expect(inquirySlots()).toHaveLength(2);
    saveRequestAuthReturn('email', path, null, alice);
    expect(inquirySlots()).toHaveLength(1);
    expect(consumeRequestAuthReturn('email', '/listings', alice)).toBe(path);
    expect(consumeRequestAuthReturn('email', '/listings', bob)).toBe(thread);
  });

  it('the shared email slot never yields a thread return, even if one is written there', () => {
    localStorage.setItem('request_auth_return', JSON.stringify({ path: thread, deadline: Date.now() + 1000 }));
    expect(consumeRequestAuthReturn('email', '/listings', alice)).toBe('/listings');
    expect(localStorage.getItem('request_auth_return')).toBeNull();
  });

  it('keeps an upper-case UUID verbatim', () => {
    saveRequestAuthReturn('oauth', thread.toUpperCase().replace('/DASHBOARD/INQUIRIES/', '/dashboard/inquiries/'));
    expect(consumeRequestAuthReturn('oauth', '/listings')).toBe(`/dashboard/inquiries/${uuid.toUpperCase()}`);
  });

  it('keeps the 30 minute limit and removes expired slots of any address', () => {
    vi.useFakeTimers();
    try {
      saveRequestAuthReturn('email', thread, null, alice);
      vi.advanceTimersByTime(30 * 60_000 - 1);
      expect(consumeRequestAuthReturn('email', '/listings', alice)).toBe(thread);
      saveRequestAuthReturn('email', thread, null, alice);
      vi.advanceTimersByTime(10 * 60_000);
      saveRequestAuthReturn('email', thread, null, bob);
      vi.advanceTimersByTime(20 * 60_000);
      // Alice's slot expired: removed by Bob's sign-in, which still finds his own.
      expect(inquirySlots()).toHaveLength(2);
      expect(consumeRequestAuthReturn('email', '/listings', bob)).toBe(thread);
      expect(inquirySlots()).toEqual([]);
      expect(consumeRequestAuthReturn('email', '/listings', alice)).toBe('/listings');
    } finally { vi.useRealTimers(); }
  });

  it.each([
    '/dashboard', '/dashboard/inquiries', '/dashboard/inquiries/', `/dashboard/orders/${uuid}`,
    `/dashboard/seller/inquiries/${uuid}`, `/dashboard/inquiries/${uuid}/`, `/dashboard/inquiries/${uuid}/edit`,
    `/dashboard/inquiries/${uuid}/../../orders`, `/dashboard/inquiries/../orders/${uuid}`,
    `/dashboard/inquiries/${uuid}?x=1`, `/dashboard/inquiries/${uuid}?`, `/dashboard/inquiries/${uuid}#reply`,
    '/dashboard/inquiries/not-a-uuid', '/dashboard/inquiries/3f2c8a51-9b7e-4d10-a6c2-5e8f0b1d7a9',
    '/dashboard/inquiries/3f2c8a51-9b7e-4d10-a6c2-5e8f0b1d7a940', '/dashboard/inquiries/3f2c8a519b7e4d10a6c25e8f0b1d7a94',
    '/dashboard/inquiries/3f2c8a51-9b7e-4d10-a6c2-5e8f0b1d7a9g', '/dashboard/inquiries/{3f2c8a51-9b7e-4d10-a6c2-5e8f0b1d7a94}',
    '/dashboard/inquiries/%33f2c8a51-9b7e-4d10-a6c2-5e8f0b1d7a94', `/dashboard%2Finquiries%2F${uuid}`,
    `%2Fdashboard%2Finquiries%2F${uuid}`, `/dashboard/inquiries/${uuid}%0A`, `/dashboard/inquiries/${uuid}%00`,
    `/dashboard/inquiries/${uuid}\n`, `/dashboard/inquiries/${uuid}\r`, `/dashboard/inquiries/${uuid}\u0000`,
    `/dashboard/inquiries/${uuid} `, `/dashboard/inquiries/${uuid}\t`, ` /dashboard/inquiries/${uuid}`,
    `/dashboard/inquiries/${uuid} `, `https://evil.test/dashboard/inquiries/${uuid}`, `https://ai.market/dashboard/inquiries/${uuid}`,
    `//evil.test/dashboard/inquiries/${uuid}`, `/\\evil.test/dashboard/inquiries/${uuid}`, `javascript:/dashboard/inquiries/${uuid}`,
    `dashboard/inquiries/${uuid}`, `/DASHBOARD/inquiries/${uuid}`, `/dashboard/Inquiries/${uuid}`,
  ])('refuses %j for both sign-in methods', (target) => {
    for (const method of ['oauth', 'email'] as const) {
      saveRequestAuthReturn(method, thread, null, alice);
      saveRequestAuthReturn(method, target, null, alice);
      expect(storageFor(method).getItem('request_auth_return')).toBeNull();
      expect(inquirySlots()).toEqual([]);
      expect(consumeRequestAuthReturn(method, '/listings', alice)).toBe('/listings');
    }
  });

  it('refuses a tampered stored path even with a valid deadline', () => {
    saveRequestAuthReturn('email', thread, null, alice);
    const [slot] = inquirySlots();
    localStorage.setItem(slot, JSON.stringify({ path: `${thread}/x`, deadline: Date.now() + 1000 }));
    expect(consumeRequestAuthReturn('email', '/listings', alice)).toBe('/listings');
    localStorage.setItem(slot, JSON.stringify({ path: thread, deadline: Date.now() + 31 * 60_000 }));
    expect(consumeRequestAuthReturn('email', '/listings', alice)).toBe('/listings');
    expect(inquirySlots()).toEqual([]);
  });
});

function storageFor(method: 'oauth' | 'email') {
  return method === 'email' ? localStorage : sessionStorage;
}
