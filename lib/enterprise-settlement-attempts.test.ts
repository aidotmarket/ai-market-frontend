// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnterpriseSettlementAttempt } from './enterprise-settlement-api';
import {
  ENTERPRISE_STORAGE_PREFIX, armEnterpriseRetry, clearEnterpriseAttemptsOnLogout, disarmEnterpriseRetry,
  readEnterpriseAttempt, retireEnterpriseAttemptsForAccount, settleEnterpriseAttempt, writeNewEnterpriseAttempt,
} from './enterprise-settlement-attempts';

const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const OTHER_ACCOUNT = '33333333-3333-4333-8333-333333333333';
const LISTING = '11111111-1111-4111-8111-111111111111';
const OTHER_LISTING = '44444444-4444-4444-8444-444444444444';
const REVISION = `v1.${'b'.repeat(64)}`;
const KEY = '55555555-5555-4555-8555-555555555555';
const OTHER_KEY = '77777777-7777-4777-a777-777777777777';

const attempt: EnterpriseSettlementAttempt = {
  listing_id: LISTING, idempotency_key: KEY, rail: 'corporate_wire', review_revision: REVISION, currency: 'USD', price_cents: 2_500_000,
};
const recordKey = (listing = LISTING, account = ACCOUNT) => `${ENTERPRISE_STORAGE_PREFIX}${listing}:${account}`;
const permissionKey = (listing = LISTING, account = ACCOUNT) => `${ENTERPRISE_STORAGE_PREFIX}retry:${listing}:${account}`;

type Method = 'getItem' | 'setItem' | 'removeItem' | 'key';
function refuse(method: Method, when: (key: string) => boolean = () => true) {
  const original = Storage.prototype[method] as unknown as (...args: unknown[]) => unknown;
  return vi.spyOn(Storage.prototype, method).mockImplementation(function (this: Storage, ...args: unknown[]) {
    if (when(String(args[0]))) throw new DOMException('denied', 'SecurityError');
    return original.apply(this, args);
  } as never);
}
const refuseEverything = () => (['getItem', 'setItem', 'removeItem', 'key'] as Method[]).forEach(method => refuse(method));

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED', 'true');
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  sessionStorage.clear();
});

describe('enterprise attempt storage with the switch off', () => {
  it('never reads or writes storage, even when called', () => {
    vi.stubEnv('NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED', 'false');
    sessionStorage.setItem(recordKey(), 'kept');
    const get = vi.spyOn(Storage.prototype, 'getItem');
    const set = vi.spyOn(Storage.prototype, 'setItem');
    const remove = vi.spyOn(Storage.prototype, 'removeItem');
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'unavailable' });
    expect(writeNewEnterpriseAttempt(ACCOUNT, attempt).ok).toBe(false);
    expect(disarmEnterpriseRetry(ACCOUNT, attempt)).toBe(false);
    expect(armEnterpriseRetry(ACCOUNT, attempt)).toBe(false);
    expect(settleEnterpriseAttempt(ACCOUNT, attempt)).toBe(false);
    clearEnterpriseAttemptsOnLogout();
    retireEnterpriseAttemptsForAccount(ACCOUNT);
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
});

describe('enterprise attempt two-entry lifecycle', () => {
  it('writes the exact non-contact record without a live permission, in session storage only', () => {
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'none' });
    expect(writeNewEnterpriseAttempt(ACCOUNT, attempt)).toEqual({ ok: true });
    expect(JSON.parse(sessionStorage.getItem(recordKey())!)).toEqual({ v: 1, ...attempt });
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
    expect(localStorage.length).toBe(0);
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'held', attempt });
    expect(readEnterpriseAttempt(LISTING, OTHER_ACCOUNT)).toEqual({ kind: 'none' });
  });

  it('arms only after ambiguity, disarms before a send, and settles exactly', () => {
    writeNewEnterpriseAttempt(ACCOUNT, attempt);
    expect(disarmEnterpriseRetry(ACCOUNT, attempt)).toBe(true);
    expect(armEnterpriseRetry(ACCOUNT, attempt)).toBe(true);
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'pending', attempt });
    expect(disarmEnterpriseRetry(ACCOUNT, attempt)).toBe(true);
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'held', attempt });
    expect(settleEnterpriseAttempt(ACCOUNT, attempt)).toBe(true);
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'none' });
  });

  it('never overwrites a stored, malformed or orphaned attempt and never yields a new key', () => {
    writeNewEnterpriseAttempt(ACCOUNT, attempt);
    expect(writeNewEnterpriseAttempt(ACCOUNT, { ...attempt, idempotency_key: OTHER_KEY }))
      .toEqual({ ok: false, stored: { kind: 'held', attempt } });

    sessionStorage.clear();
    sessionStorage.setItem(recordKey(), JSON.stringify({ v: 1, ...attempt, email: 'x@example.com' }));
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'unknown' });
    sessionStorage.setItem(recordKey(), JSON.stringify({ v: 1, ...attempt, listing_id: OTHER_LISTING }));
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'unknown' });
    sessionStorage.setItem(recordKey(), '{');
    expect(writeNewEnterpriseAttempt(ACCOUNT, attempt)).toEqual({ ok: false, stored: { kind: 'unknown' } });

    sessionStorage.clear();
    sessionStorage.setItem(permissionKey(), KEY);
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'unknown' });
    expect(writeNewEnterpriseAttempt(ACCOUNT, attempt).ok).toBe(false);
    expect(sessionStorage.getItem(permissionKey())).toBe(KEY);

    sessionStorage.setItem(permissionKey(), 'withdrawn');
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'none' });
  });

  it('a changed record is never armed, disarmed for send or removed', () => {
    writeNewEnterpriseAttempt(ACCOUNT, attempt);
    const replaced = { ...attempt, idempotency_key: OTHER_KEY };
    sessionStorage.setItem(recordKey(), JSON.stringify({ v: 1, ...replaced }));
    expect(armEnterpriseRetry(ACCOUNT, attempt)).toBe(false);
    expect(disarmEnterpriseRetry(ACCOUNT, attempt)).toBe(false);
    expect(settleEnterpriseAttempt(ACCOUNT, attempt)).toBe(true);
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'held', attempt: replaced });
  });

  it('never arms over another attempt’s permission', () => {
    writeNewEnterpriseAttempt(ACCOUNT, attempt);
    sessionStorage.setItem(permissionKey(), OTHER_KEY);
    expect(armEnterpriseRetry(ACCOUNT, attempt)).toBe(false);
    expect(sessionStorage.getItem(permissionKey())).toBe(OTHER_KEY);
  });
});

describe('enterprise attempt storage refusal', () => {
  it('total refusal admits nothing and permits no send', () => {
    refuseEverything();
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'unavailable' });
    expect(writeNewEnterpriseAttempt(ACCOUNT, attempt)).toEqual({ ok: false, stored: { kind: 'unavailable' } });
    expect(disarmEnterpriseRetry(ACCOUNT, attempt)).toBe(false);
    expect(armEnterpriseRetry(ACCOUNT, attempt)).toBe(false);
    expect(settleEnterpriseAttempt(ACCOUNT, attempt)).toBe(false);
    expect(() => clearEnterpriseAttemptsOnLogout()).not.toThrow();
  });

  it('refused record write is reported and nothing is stored', () => {
    refuse('setItem');
    expect(writeNewEnterpriseAttempt(ACCOUNT, attempt)).toEqual({ ok: false, stored: { kind: 'none' } });
    expect(sessionStorage.length).toBe(0);
  });

  it('an unreadable permission is never treated as absent or as a retry', () => {
    writeNewEnterpriseAttempt(ACCOUNT, attempt);
    armEnterpriseRetry(ACCOUNT, attempt);
    refuse('getItem', key => key === permissionKey());
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'held', attempt });
    expect(disarmEnterpriseRetry(ACCOUNT, attempt)).toBe(false);
    sessionStorage.removeItem(recordKey());
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'unavailable' });
  });

  it('a refused restore leaves the attempt support only', () => {
    writeNewEnterpriseAttempt(ACCOUNT, attempt);
    refuse('setItem');
    expect(armEnterpriseRetry(ACCOUNT, attempt)).toBe(false);
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'held', attempt });
  });

  it('disarm falls back to withdrawal by overwrite, and refuses the send when both fail', () => {
    writeNewEnterpriseAttempt(ACCOUNT, attempt);
    armEnterpriseRetry(ACCOUNT, attempt);
    const remove = refuse('removeItem');
    expect(disarmEnterpriseRetry(ACCOUNT, attempt)).toBe(true);
    expect(sessionStorage.getItem(permissionKey())).toBe('withdrawn');
    remove.mockRestore();

    armEnterpriseRetry(ACCOUNT, attempt);
    refuse('removeItem');
    refuse('setItem');
    expect(disarmEnterpriseRetry(ACCOUNT, attempt)).toBe(false);
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'pending', attempt });
  });

  it('a refused settle keeps the exact record, withdrawn, for support', () => {
    writeNewEnterpriseAttempt(ACCOUNT, attempt);
    armEnterpriseRetry(ACCOUNT, attempt);
    refuse('removeItem', key => key === recordKey());
    expect(settleEnterpriseAttempt(ACCOUNT, attempt)).toBe(false);
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'held', attempt });
  });
});

describe('enterprise attempt lifecycle cleanup helpers', () => {
  function seed() {
    for (const account of [ACCOUNT, OTHER_ACCOUNT]) {
      writeNewEnterpriseAttempt(account, attempt);
      armEnterpriseRetry(account, attempt);
    }
    sessionStorage.setItem('unrelated', 'kept');
  }

  it('logout clears every attempt in this tab and nothing else', () => {
    seed();
    clearEnterpriseAttemptsOnLogout();
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'none' });
    expect(readEnterpriseAttempt(LISTING, OTHER_ACCOUNT)).toEqual({ kind: 'none' });
    expect(sessionStorage.getItem('unrelated')).toBe('kept');
  });

  it('logout withdraws a permission it cannot remove and continues past refused keys', () => {
    seed();
    refuse('removeItem', key => key === permissionKey(LISTING, ACCOUNT) || key === recordKey(LISTING, ACCOUNT));
    clearEnterpriseAttemptsOnLogout();
    expect(sessionStorage.getItem(permissionKey(LISTING, ACCOUNT))).toBe('withdrawn');
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'held', attempt });
    expect(readEnterpriseAttempt(LISTING, OTHER_ACCOUNT)).toEqual({ kind: 'none' });
  });

  it('an account switch retires other accounts and keeps the current account’s exact key across expiry', () => {
    seed();
    retireEnterpriseAttemptsForAccount(ACCOUNT);
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'pending', attempt });
    expect(readEnterpriseAttempt(LISTING, OTHER_ACCOUNT)).toEqual({ kind: 'none' });
    // Same-account re-authentication after expiry changes nothing.
    retireEnterpriseAttemptsForAccount(ACCOUNT);
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'pending', attempt });
  });

  it('a missing or invalid account clears everything', () => {
    seed();
    retireEnterpriseAttemptsForAccount(null);
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'none' });
    seed();
    retireEnterpriseAttemptsForAccount('not-an-account');
    expect(readEnterpriseAttempt(LISTING, OTHER_ACCOUNT)).toEqual({ kind: 'none' });
  });
});
