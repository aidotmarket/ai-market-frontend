// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const scope = { buyerId: 'private-buyer', listingId: 'listing-one', versionId: 'version-one' };
const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const replaySlot = 'test-current-replay';
const unrestricted = { replayBlock: undefined, replacementBlock: undefined };
const heldScope = { replayBlock: undefined, replacementBlock: 'operator-hold' };

function loadFreshModule() {
  vi.resetModules();
  return import('./direct-checkout-restrictions');
}

function storageFailure(): never {
  throw new Error('Storage unavailable');
}

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('direct checkout restrictions', () => {
  it.each(['hold first', 'terminal first'])('keeps A held across reload when B terminates (%s)', async order => {
    let helper = await loadFreshModule();
    sessionStorage.setItem(replaySlot, b);
    if (order === 'hold first') helper.holdDirectCheckoutRequest(scope, a);

    helper = await loadFreshModule();
    expect(sessionStorage.getItem(replaySlot)).toBe(b);
    expect(helper.readDirectCheckoutRestrictions(scope, b)).toEqual(order === 'hold first' ? heldScope : unrestricted);

    helper.retireDirectCheckoutRequest(scope, b);
    sessionStorage.removeItem(replaySlot);
    if (order === 'terminal first') helper.holdDirectCheckoutRequest(scope, a);

    helper = await loadFreshModule();
    expect(sessionStorage.getItem(replaySlot)).toBeNull();
    expect(helper.readDirectCheckoutRestrictions(scope)).toEqual(heldScope);
    expect(helper.readDirectCheckoutRestrictions(scope, a)).toEqual({ ...heldScope, replayBlock: 'operator-hold' });
    expect(helper.readDirectCheckoutRestrictions(scope, b)).toEqual({ ...heldScope, replayBlock: 'retired' });
  });

  it.each(['hold first', 'retirement first'])('keeps a scope hold after a same-request sibling retires (%s)', async order => {
    const helper = await loadFreshModule();
    if (order === 'hold first') helper.holdDirectCheckoutRequest(scope, a);
    helper.retireDirectCheckoutRequest(scope, a);
    if (order === 'retirement first') helper.holdDirectCheckoutRequest(scope, a);

    const fresh = await loadFreshModule();
    expect(fresh.readDirectCheckoutRestrictions(scope, a)).toEqual({ ...heldScope, replayBlock: 'retired' });
    expect(fresh.readDirectCheckoutRestrictions(scope, b)).toEqual(heldScope);
  });

  it('keeps a refused replay retired across document return when removal throws', async () => {
    const helper = await loadFreshModule();
    sessionStorage.setItem(replaySlot, a);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(storageFailure);
    helper.retireDirectCheckoutRequest(scope, a);
    expect(() => sessionStorage.removeItem(replaySlot)).toThrow('Storage unavailable');

    const fresh = await loadFreshModule();
    expect(sessionStorage.getItem(replaySlot)).toBe(a);
    expect(fresh.readDirectCheckoutRestrictions(scope, a)).toEqual({ ...unrestricted, replayBlock: 'retired' });
  });

  it('retires A without touching the newer B in the replay slot', async () => {
    const helper = await loadFreshModule();
    sessionStorage.setItem(replaySlot, b);
    helper.retireDirectCheckoutRequest(scope, a);

    const fresh = await loadFreshModule();
    expect(sessionStorage.getItem(replaySlot)).toBe(b);
    expect(fresh.readDirectCheckoutRestrictions(scope, a).replayBlock).toBe('retired');
    expect(fresh.readDirectCheckoutRestrictions(scope, b)).toEqual(unrestricted);
  });

  it('isolates restrictions by buyer, listing and version', async () => {
    const helper = await loadFreshModule();
    helper.retireDirectCheckoutRequest(scope, a);
    helper.holdDirectCheckoutRequest(scope, b);

    const fresh = await loadFreshModule();
    for (const otherScope of [
      { ...scope, buyerId: 'different-buyer' },
      { ...scope, listingId: 'different-listing' },
      { ...scope, versionId: 'different-version' },
      { ...scope, versionId: undefined },
    ]) {
      expect(fresh.readDirectCheckoutRestrictions(otherScope, a)).toEqual(unrestricted);
      expect(fresh.readDirectCheckoutRestrictions(otherScope, b)).toEqual(unrestricted);
    }
  });

  it('persists only fingerprints and fixed markers', async () => {
    const helper = await loadFreshModule();
    const input = {
      ...scope,
      acceptance: { typed_name: 'private-signer', signer_title: 'private-title' },
      checkout_url: 'https://example.test/private-payment',
      token: 'private-token',
    };
    helper.retireDirectCheckoutRequest(input, a);
    helper.holdDirectCheckoutRequest(input, b);

    expect(sessionStorage.length).toBe(2);
    const keys = [sessionStorage.key(0)!, sessionStorage.key(1)!];
    for (const key of keys) {
      expect(key).toMatch(/^direct-checkout-restrictions:v1:[0-9a-f]{64}:(retired|operator-hold):[0-9a-f]{64}$/);
      expect(sessionStorage.getItem(key)).toBe('1');
      for (const raw of [scope.buyerId, scope.listingId, scope.versionId, a, b]) expect(key).not.toContain(raw);
    }
  });

  it.each(['key', 'getItem'] as const)('fails closed on a %s read error and can still write markers', async method => {
    const helper = await loadFreshModule();
    helper.retireDirectCheckoutRequest(scope, a);
    const read = vi.spyOn(Storage.prototype, method).mockImplementation(storageFailure);
    helper.holdDirectCheckoutRequest(scope, b);

    const fresh = await loadFreshModule();
    expect(fresh.readDirectCheckoutRestrictions(scope, a)).toEqual({
      replayBlock: 'storage-uncertain', replacementBlock: 'storage-uncertain',
    });
    expect(helper.readDirectCheckoutRestrictions(scope, a)).toEqual({ ...heldScope, replayBlock: 'retired' });

    read.mockRestore();
    expect(fresh.readDirectCheckoutRestrictions(scope, a)).toEqual({ ...heldScope, replayBlock: 'retired' });
    expect(fresh.readDirectCheckoutRestrictions(scope, b)).toEqual({ ...heldScope, replayBlock: 'operator-hold' });
  });

  it('keeps failed writes in memory without blocking an independent replay when reads work', async () => {
    const helper = await loadFreshModule();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(storageFailure);
    helper.retireDirectCheckoutRequest(scope, a);
    helper.holdDirectCheckoutRequest(scope, a);

    expect(helper.readDirectCheckoutRestrictions(scope, a)).toEqual({ ...heldScope, replayBlock: 'retired' });
    expect(helper.readDirectCheckoutRestrictions(scope, b)).toEqual(heldScope);
    expect(sessionStorage.length).toBe(0);
    const fresh = await loadFreshModule();
    expect(fresh.readDirectCheckoutRestrictions(scope, a)).toEqual(unrestricted);
  });

  it('keeps known restrictions when reads, writes and removals all fail', async () => {
    const helper = await loadFreshModule();
    sessionStorage.setItem(replaySlot, a);
    const read = vi.spyOn(Storage.prototype, 'length', 'get').mockImplementation(storageFailure);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(storageFailure);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(storageFailure);
    helper.retireDirectCheckoutRequest(scope, a);
    helper.holdDirectCheckoutRequest(scope, b);

    expect(helper.readDirectCheckoutRestrictions(scope, a)).toEqual({ ...heldScope, replayBlock: 'retired' });
    expect(helper.readDirectCheckoutRestrictions(scope, b)).toEqual({ ...heldScope, replayBlock: 'operator-hold' });
    expect(helper.readDirectCheckoutRestrictions(scope, 'unknown-request')).toEqual({ ...heldScope, replayBlock: 'storage-uncertain' });

    const fresh = await loadFreshModule();
    expect(fresh.readDirectCheckoutRestrictions(scope)).toEqual({ ...unrestricted, replacementBlock: 'storage-uncertain' });
    read.mockRestore();
    expect(sessionStorage.getItem(replaySlot)).toBe(a);
    expect(fresh.readDirectCheckoutRestrictions(scope, a)).toEqual(unrestricted);
  });

  it.each(['key', 'value'])('fails closed for a malformed scoped marker %s', async corrupt => {
    const helper = await loadFreshModule();
    helper.retireDirectCheckoutRequest(scope, a);
    const key = sessionStorage.key(0)!;
    sessionStorage.removeItem(key);
    sessionStorage.setItem(corrupt === 'key' ? `${key}\n` : key, corrupt === 'value' ? 'unknown' : '1');

    const fresh = await loadFreshModule();
    expect(fresh.readDirectCheckoutRestrictions(scope, a)).toEqual({
      replayBlock: 'storage-uncertain', replacementBlock: 'storage-uncertain',
    });
    expect(fresh.readDirectCheckoutRestrictions({ ...scope, versionId: 'other' }, a)).toEqual(unrestricted);
  });

  it('keeps observed restrictions in this document after storage loss', async () => {
    const writer = await loadFreshModule();
    expect(writer.readDirectCheckoutRestrictions(scope, a)).toEqual(unrestricted);
    writer.retireDirectCheckoutRequest(scope, a);
    writer.holdDirectCheckoutRequest(scope, b);

    const reader = await loadFreshModule();
    expect(reader.readDirectCheckoutRestrictions(scope, a)).toEqual({ ...heldScope, replayBlock: 'retired' });
    sessionStorage.clear();
    expect(reader.readDirectCheckoutRestrictions(scope, a)).toEqual({ ...heldScope, replayBlock: 'retired' });
    expect((await loadFreshModule()).readDirectCheckoutRestrictions(scope, a)).toEqual(unrestricted);
  });
});
