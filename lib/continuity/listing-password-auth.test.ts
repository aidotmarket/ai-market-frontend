// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://market.example.test/"}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openCheckpoint } from './checkpoint';
import { encodeListingDiscovery, LISTING_TAB_FENCE } from './listing-admission-discovery';
import {
  clearListingPasswordSignupTransition,
  clearListingPasswordTwoFactorReturn,
  exactListingAuthRedirect,
  isListingContinuityEnabled,
  isListingFlowRevoked,
  isListingPasswordReturnEnabled,
  LISTING_FLOW_GRANT_HEADER,
  LISTING_PASSWORD_SIGNUP_TRANSITION,
  LISTING_RETURN_ATTEMPT_HEADER,
  LISTING_RETURN_DESTINATION_HEADER,
  LISTING_RETURN_FLOW_HEADER,
  LISTING_RETURN_LISTING_HEADER,
  LISTING_REVOKED_FLOWS,
  LISTING_WRITER_JOURNAL,
  readListingContinuityDeployment,
  resolveListingPasswordAuthHeaders,
  revokeListingTabContinuity,
  stageListingPasswordSignupTransition,
  stageListingPasswordTwoFactorReturn,
  syncListingPasswordSignupTransition,
} from './listing-password-auth';
import { LISTING_RETURN_JOURNAL, saveListingReturnJournal } from './listing-return-journal';

const marketOrigin = 'https://market.example.test';
const apiOrigin = 'https://api.example.test';
const listingId = '00000000-0000-4000-8000-000000000022';
const flowId = '00000000-0000-4000-8000-000000000011';
const visitId = 'c3'.repeat(32);
const credential = 'a1'.repeat(32);
const attemptId = 'b2'.repeat(32);
const destination = '/listings/alpha';
const startedAt = 1_000_000;
const expiresAt = 1_060_000;

function isolateContinuityEnv() {
  vi.unstubAllEnvs();
  vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', undefined);
  vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', undefined);
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', undefined);
  vi.stubEnv('NEXT_PUBLIC_API_URL', undefined);
}

function enablePasswordReturnEnv() {
  vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
  vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
  vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);
}

function seedPreparedReturn(entry: 'login' | 'register' = 'login', phase: 'pending' | 'prepared' | 'canceled' = 'prepared') {
  const scope = {
    kind: 'listing' as const,
    visitId,
    generation: '1',
    flowId,
    resourceId: listingId,
    destination,
  };
  const grant = {
    status: 'active' as const,
    scope,
    credential,
    accountId: null,
    sessionGeneration: '1',
    startedAt,
    expiresAt,
    minimumRevision: 0,
  };
  const key = new Uint8Array(32).fill(9);
  const opened = openCheckpoint({
    scope,
    storage: sessionStorage,
    now: () => startedAt + 100,
    authorization: () => grant,
  }, 'start', credential, key);
  if (opened.status !== 'ready') throw new Error('Failed to open fixture checkpoint');
  opened.checkpoint.accept({ type: 'edit-question', question: 'What is the schema coverage?' });
  opened.checkpoint.release();

  const discovery = {
    admission: {
      admissionId: '00000000-0000-4000-8000-000000000055',
      listingId,
      destination,
    },
    scope,
    startedAt,
    expiresAt,
  };
  sessionStorage.setItem(LISTING_TAB_FENCE, encodeListingDiscovery(discovery));

  const operation = {
    flowId,
    listingId,
    destination,
    requestId: '00000000-0000-4000-8000-000000000066',
    previousAttemptId: null,
    entry,
    revision: 1,
    selection: { kind: 'draft' as const, draftRevision: 1 },
  };
  const pendingRaw = saveListingReturnJournal(sessionStorage, discovery, null, {
    version: 1,
    scope,
    startedAt,
    expiresAt,
    operation,
    phase: 'pending',
  });
  if (!pendingRaw) throw new Error('Failed to save pending journal');
  if (phase === 'pending') {
    return { scope, discovery };
  }
  const preparedRecord = {
    version: 1 as const,
    scope,
    startedAt,
    expiresAt,
    operation,
    phase: 'prepared' as const,
    receipt: { attemptId, expiresAt: expiresAt - 5_000 },
  };
  const preparedRaw = saveListingReturnJournal(sessionStorage, discovery, pendingRaw, preparedRecord);
  if (!preparedRaw) throw new Error('Failed to save prepared journal');
  if (phase === 'canceled') {
    const canceledRaw = saveListingReturnJournal(sessionStorage, discovery, preparedRaw, {
      version: 1,
      scope,
      startedAt,
      expiresAt,
      operation,
      phase: 'canceled',
      receipt: preparedRecord.receipt,
      prepared: true,
    });
    if (!canceledRaw) throw new Error('Failed to save canceled journal');
  }
  return { scope, discovery, preparedRecord };
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  clearListingPasswordTwoFactorReturn();
  clearListingPasswordSignupTransition();
  history.replaceState(null, '', '/');
  isolateContinuityEnv();
});

afterEach(() => {
  clearListingPasswordTwoFactorReturn();
  clearListingPasswordSignupTransition();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('listing-password-auth flags, deployment isolation and revocation', () => {
  it('defaults both flags to OFF and requires exact literal "true"', () => {
    expect(isListingContinuityEnabled()).toBe(false);
    expect(isListingPasswordReturnEnabled()).toBe(false);
    for (const value of ['false', '1', 'TRUE', 'yes', '']) {
      vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', value);
      vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', value);
      expect(isListingContinuityEnabled()).toBe(false);
      expect(isListingPasswordReturnEnabled()).toBe(false);
    }
  });

  it('isolates flag combinations cleanly even when valid HTTPS origins are configured', () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
    vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);

    // OFF / OFF -> dormant
    expect(isListingContinuityEnabled()).toBe(false);
    expect(isListingPasswordReturnEnabled()).toBe(false);
    expect(readListingContinuityDeployment()).toBeUndefined();

    // OFF / ON -> password return stays OFF and deployment stays dormant
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'false');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
    expect(isListingContinuityEnabled()).toBe(false);
    expect(isListingPasswordReturnEnabled()).toBe(false);
    expect(readListingContinuityDeployment()).toBeUndefined();

    // ON / OFF -> continuity deployment active, password return isolated OFF
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'false');
    expect(isListingContinuityEnabled()).toBe(true);
    expect(isListingPasswordReturnEnabled()).toBe(false);
    expect(readListingContinuityDeployment()).toMatchObject({
      marketplaceOrigin: marketOrigin,
      apiOrigin,
    });

    // ON / ON -> both active
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
    expect(isListingContinuityEnabled()).toBe(true);
    expect(isListingPasswordReturnEnabled()).toBe(true);
    expect(readListingContinuityDeployment()).toMatchObject({
      marketplaceOrigin: marketOrigin,
      apiOrigin,
    });
  });

  it.each([
    ['both origins unset', undefined, undefined],
    ['missing marketplace origin', undefined, apiOrigin],
    ['missing API origin', marketOrigin, undefined],
    ['non-HTTPS marketplace origin', 'http://market.example.test', apiOrigin],
    ['non-HTTPS API origin', marketOrigin, 'http://localhost:8000'],
    ['marketplace trailing slash', marketOrigin + '/', apiOrigin],
    ['API trailing slash', marketOrigin, apiOrigin + '/'],
    ['marketplace path suffix', marketOrigin + '/app', apiOrigin],
    ['API path suffix', marketOrigin, apiOrigin + '/api/v1'],
    ['API embedded credentials', marketOrigin, 'https://user:pass@api.example.test'],
  ] as const)('fails closed for invalid deployment origin (%s)', (_label, siteUrl, apiUrl) => {
    isolateContinuityEnv();
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
    if (siteUrl !== undefined) vi.stubEnv('NEXT_PUBLIC_SITE_URL', siteUrl);
    if (apiUrl !== undefined) vi.stubEnv('NEXT_PUBLIC_API_URL', apiUrl);
    expect(readListingContinuityDeployment()).toBeUndefined();
  });

  it('matches only exact hashless listing auth redirects', () => {
    expect(exactListingAuthRedirect({ search: '?redirect=%2Flistings%2Falpha', hash: '' }, destination)).toBe(true);
    expect(exactListingAuthRedirect({ search: '?redirect=%2Flistings%2Fother', hash: '' }, destination)).toBe(false);
    expect(exactListingAuthRedirect({ search: '?redirect=%2Flistings%2Falpha&extra=1', hash: '' }, destination)).toBe(false);
    expect(exactListingAuthRedirect({ search: '?redirect=%2Flistings%2Falpha', hash: '#frag' }, destination)).toBe(false);
  });

  it('resolves exact X-Listing-Return-* headers for login, registration and 2FA and withholds them when inactive or isolated', () => {
    seedPreparedReturn('register');
    enablePasswordReturnEnv();

    const expectedHeaders = {
      [LISTING_FLOW_GRANT_HEADER]: credential,
      [LISTING_RETURN_FLOW_HEADER]: flowId,
      [LISTING_RETURN_LISTING_HEADER]: listingId,
      [LISTING_RETURN_DESTINATION_HEADER]: destination,
      [LISTING_RETURN_ATTEMPT_HEADER]: attemptId,
    };

    // Active registration attempt on /register?redirect=%2Flistings%2Falpha
    history.replaceState(null, '', '/register?redirect=%2Flistings%2Falpha');
    expect(resolveListingPasswordAuthHeaders('register')).toEqual(expectedHeaders);
    expect(resolveListingPasswordAuthHeaders('login')).toBeUndefined();

    // Post-verification fresh sign-in on /login?redirect=%2Flistings%2Falpha within the register attempt
    history.replaceState(null, '', '/login?redirect=%2Flistings%2Falpha');
    expect(resolveListingPasswordAuthHeaders('login')).toEqual(expectedHeaders);

    // 2FA requires exact matching staged password pre_auth_token
    expect(resolveListingPasswordAuthHeaders('2fa/verify', { preAuthToken: 'pre-auth-1' })).toBeUndefined();
    stageListingPasswordTwoFactorReturn('pre-auth-1', expectedHeaders);
    expect(resolveListingPasswordAuthHeaders('2fa/verify', { preAuthToken: 'wrong-pre-auth' })).toBeUndefined();
    expect(resolveListingPasswordAuthHeaders('2fa/verify', { preAuthToken: 'pre-auth-1' })).toEqual(expectedHeaders);

    // Forbidden /auth/* callback & verification routes never emit return headers even with staged 2FA
    for (const forbiddenPath of [
      '/auth/verify?token=t1',
      '/auth/verify-email?token=t1',
      '/auth/oauth/google/callback?code=c&state=s',
      '/login?redirect=%2Flistings%2Fother',
      '/login',
    ]) {
      history.replaceState(null, '', forbiddenPath);
      expect(resolveListingPasswordAuthHeaders('login')).toBeUndefined();
      expect(resolveListingPasswordAuthHeaders('register')).toBeUndefined();
      expect(resolveListingPasswordAuthHeaders('2fa/verify', { preAuthToken: 'pre-auth-1' })).toBeUndefined();
    }

    // Authenticated sessions and password-return flag OFF withhold all return headers
    history.replaceState(null, '', '/login?redirect=%2Flistings%2Falpha');
    expect(resolveListingPasswordAuthHeaders('login', { anonymous: false })).toBeUndefined();
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'false');
    expect(resolveListingPasswordAuthHeaders('login')).toBeUndefined();
    expect(resolveListingPasswordAuthHeaders('2fa/verify', { preAuthToken: 'pre-auth-1' })).toBeUndefined();
  });

  it('withholds X-Listing-Return-* headers when the return journal is pending, canceled, login-only on /register, or revoked', () => {
    enablePasswordReturnEnv();

    // Login-entry attempt must not correlate /register
    seedPreparedReturn('login');
    history.replaceState(null, '', '/register?redirect=%2Flistings%2Falpha');
    expect(resolveListingPasswordAuthHeaders('register')).toBeUndefined();
    history.replaceState(null, '', '/login?redirect=%2Flistings%2Falpha');
    expect(resolveListingPasswordAuthHeaders('login')).toBeDefined();

    // Pending or canceled journals emit zero headers
    sessionStorage.clear();
    seedPreparedReturn('login', 'pending');
    expect(resolveListingPasswordAuthHeaders('login')).toBeUndefined();

    sessionStorage.clear();
    seedPreparedReturn('login', 'canceled');
    expect(resolveListingPasswordAuthHeaders('login')).toBeUndefined();
  });

  it('carries X-Listing-Return-* headers across an authorized login -> signup -> 2FA transition and clears on detour or revocation', () => {
    enablePasswordReturnEnv();
    seedPreparedReturn('login');

    const expectedHeaders = {
      [LISTING_FLOW_GRANT_HEADER]: credential,
      [LISTING_RETURN_FLOW_HEADER]: flowId,
      [LISTING_RETURN_LISTING_HEADER]: listingId,
      [LISTING_RETURN_DESTINATION_HEADER]: destination,
      [LISTING_RETURN_ATTEMPT_HEADER]: attemptId,
    };

    // Start on /login?redirect=%2Flistings%2Falpha and follow the authorized Sign up transition.
    history.replaceState(null, '', '/login?redirect=%2Flistings%2Falpha');
    expect(stageListingPasswordSignupTransition(destination)).toBe(true);
    // Still 'expected' before /register opens -> /register headers not active unless promoted on /register.
    syncListingPasswordSignupTransition({ mode: 'keep-expected' });
    expect(sessionStorage.getItem(LISTING_PASSWORD_SIGNUP_TRANSITION)).toBeTruthy();

    history.replaceState(null, '', '/register?redirect=%2Flistings%2Falpha');
    expect(resolveListingPasswordAuthHeaders('register')).toBeUndefined();
    syncListingPasswordSignupTransition({ mode: 'promote-open' });
    expect(resolveListingPasswordAuthHeaders('register')).toEqual(expectedHeaders);

    // Replacement /register document preserves already-open signup transition on matching redirect.
    syncListingPasswordSignupTransition({ mode: 'keep-open' });
    expect(resolveListingPasswordAuthHeaders('register')).toEqual(expectedHeaders);

    // Returning to /login for post-verification sign-in + 2FA clears /register transition while keeping same attempt on login + 2FA.
    history.replaceState(null, '', '/login?redirect=%2Flistings%2Falpha');
    syncListingPasswordSignupTransition({ mode: 'clear' });
    expect(sessionStorage.getItem(LISTING_PASSWORD_SIGNUP_TRANSITION)).toBeNull();
    expect(resolveListingPasswordAuthHeaders('login')).toEqual(expectedHeaders);
    stageListingPasswordTwoFactorReturn('pre-auth-after-signup', expectedHeaders);
    expect(resolveListingPasswordAuthHeaders('2fa/verify', { preAuthToken: 'pre-auth-after-signup' })).toEqual(expectedHeaders);

    // Changed redirect on /register immediately clears signup transition.
    expect(stageListingPasswordSignupTransition(destination)).toBe(true);
    history.replaceState(null, '', '/register?redirect=%2Flistings%2Fbeta');
    syncListingPasswordSignupTransition({ mode: 'promote-open' });
    expect(sessionStorage.getItem(LISTING_PASSWORD_SIGNUP_TRANSITION)).toBeNull();
    history.replaceState(null, '', '/register?redirect=%2Flistings%2Falpha');
    expect(resolveListingPasswordAuthHeaders('register')).toBeUndefined();
  });

  it('revokes tab continuity by clearing sealed envelope, writer journal and return journal while recording tombstones', () => {
    const { scope } = seedPreparedReturn('register');
    sessionStorage.setItem(LISTING_WRITER_JOURNAL, JSON.stringify({ version: 1, flowId }));
    sessionStorage.setItem(LISTING_PASSWORD_SIGNUP_TRANSITION, JSON.stringify({ version: 1, flowId }));
    expect(sessionStorage.getItem(`ai-market:continuity:${flowId}`)).toBeTruthy();
    expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeTruthy();
    expect(sessionStorage.getItem(LISTING_WRITER_JOURNAL)).toBeTruthy();
    expect(sessionStorage.getItem(LISTING_PASSWORD_SIGNUP_TRANSITION)).toBeTruthy();
    expect(isListingFlowRevoked(sessionStorage, scope)).toBe(false);

    revokeListingTabContinuity(sessionStorage);

    expect(isListingFlowRevoked(sessionStorage, scope)).toBe(true);
    expect(sessionStorage.getItem(`ai-market:continuity:${flowId}`)).toBeNull();
    expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeNull();
    expect(sessionStorage.getItem(LISTING_WRITER_JOURNAL)).toBeNull();
    expect(sessionStorage.getItem(LISTING_PASSWORD_SIGNUP_TRANSITION)).toBeNull();
    const ledger = sessionStorage.getItem(LISTING_REVOKED_FLOWS)!;
    expect(ledger).toBeTruthy();
    expect(ledger).not.toContain(credential);
    expect(localStorage.length).toBe(0);
  });
});
