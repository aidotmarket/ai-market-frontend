// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://market.example.test/"}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openCheckpoint } from '@/lib/continuity/checkpoint';
import { encodeListingDiscovery, LISTING_TAB_FENCE } from '@/lib/continuity/listing-admission-discovery';
import {
  clearListingPasswordSignupTransition,
  clearListingPasswordTwoFactorReturn,
  LISTING_FLOW_GRANT_HEADER,
  LISTING_PASSWORD_SIGNUP_TRANSITION,
  LISTING_RETURN_ATTEMPT_HEADER,
  LISTING_RETURN_DESTINATION_HEADER,
  LISTING_RETURN_FLOW_HEADER,
  LISTING_RETURN_LISTING_HEADER,
  stageListingPasswordSignupTransition,
  syncListingPasswordSignupTransition,
} from '@/lib/continuity/listing-password-auth';
import { LISTING_RETURN_JOURNAL, saveListingReturnJournal } from '@/lib/continuity/listing-return-journal';
import { useAuthStore } from '@/store/auth';

const apiPost = vi.hoisted(() => vi.fn());

vi.mock('./client', () => ({
  api: { post: apiPost },
}));

const {
  login,
  magicLinkVerify,
  oauthCallback,
  register,
  requestMagicLink,
  verify2FALogin,
  verifyEmail,
  verifyReauthMagicLink,
} = await import('./auth');

const marketOrigin = 'https://market.example.test';
const apiOrigin = 'https://api.example.test';
const listingId = '00000000-0000-4000-8000-000000000022';
const flowId = '00000000-0000-4000-8000-000000000011';
const visitId = 'c3'.repeat(32);
const credential = 'a1'.repeat(32);
const attemptId = 'b2'.repeat(32);
const destination = '/listings/alpha';

function seedPreparedAttempt(entry: 'login' | 'register' = 'login') {
  const scope = {
    kind: 'listing' as const,
    visitId,
    generation: '1',
    flowId,
    resourceId: listingId,
    destination,
  };
  const startedAt = 1_000_000;
  const expiresAt = 1_060_000;
  const opened = openCheckpoint({
    scope,
    storage: sessionStorage,
    now: () => startedAt + 100,
    authorization: () => ({
      status: 'active' as const,
      scope,
      credential,
      accountId: null,
      sessionGeneration: '1',
      startedAt,
      expiresAt,
      minimumRevision: 0,
    }),
  }, 'start', credential, new Uint8Array(32).fill(7));
  if (opened.status !== 'ready') throw new Error('Failed to seed checkpoint');
  opened.checkpoint.accept({ type: 'edit-question', question: 'Test question?' });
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
  const preparedRaw = saveListingReturnJournal(sessionStorage, discovery, pendingRaw, {
    version: 1,
    scope,
    startedAt,
    expiresAt,
    operation,
    phase: 'prepared',
    receipt: { attemptId, expiresAt: expiresAt - 5_000 },
  });
  if (!preparedRaw) throw new Error('Failed to save prepared journal');
}

beforeEach(() => {
  apiPost.mockReset();
  sessionStorage.clear();
  localStorage.clear();
  clearListingPasswordTwoFactorReturn();
  clearListingPasswordSignupTransition();
  history.replaceState(null, '', '/');
  useAuthStore.setState({
    user: null,
    token: null,
    isAuthenticated: false,
    isLoading: false,
    hydrated: true,
    pendingTwoFactor: null,
  });
  vi.unstubAllEnvs();
  vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', undefined);
  vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', undefined);
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', undefined);
  vi.stubEnv('NEXT_PUBLIC_API_URL', undefined);
});

afterEach(() => {
  clearListingPasswordTwoFactorReturn();
  clearListingPasswordSignupTransition();
  vi.unstubAllEnvs();
});

describe('magic link purpose', () => {
  it.each([undefined, 'login', 'register'] as const)('sends the exact purpose for %s', async (purpose) => {
    apiPost.mockResolvedValue({ data: { message: 'Request accepted' } });
    await requestMagicLink('new-customer@example.test', purpose);
    expect(apiPost).toHaveBeenCalledExactlyOnceWith('/auth/magic-link/request', {
      email: 'new-customer@example.test', purpose: purpose ?? 'login',
    });
  });
});

describe('auth register API', () => {
  it('defaults registrations to buyer while preserving the backend payload shape', async () => {
    apiPost.mockResolvedValue({ data: { id: 'user-1' } });

    await register({
      email: 'buyer@example.com',
      password: 'password123',
      first_name: 'Buyer',
      last_name: 'User',
    });

    expect(apiPost).toHaveBeenCalledExactlyOnceWith('/auth/register', {
      email: 'buyer@example.com',
      password: 'password123',
      first_name: 'Buyer',
      last_name: 'User',
      role: 'buyer',
    });
  });
});

it('exchanges a legacy reauthentication magic link', async () => {
  apiPost.mockResolvedValueOnce({ data: { token: 'magic-reauth-token', method: 'magic_link' } });
  await expect(verifyReauthMagicLink('email-token')).resolves.toMatchObject({ token: 'magic-reauth-token' });
  expect(apiPost).toHaveBeenCalledExactlyOnceWith('/auth/magic-link/verify', { token: 'email-token' });
});

describe('listing password return correlation headers in api/auth', () => {
  const expectedHeaders = {
    [LISTING_FLOW_GRANT_HEADER]: credential,
    [LISTING_RETURN_FLOW_HEADER]: flowId,
    [LISTING_RETURN_LISTING_HEADER]: listingId,
    [LISTING_RETURN_DESTINATION_HEADER]: destination,
    [LISTING_RETURN_ATTEMPT_HEADER]: attemptId,
  };

  it('keeps login, register and 2FA byte-for-byte unchanged when no active attempt exists', async () => {
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
    vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);
    history.replaceState(null, '', '/login');

    apiPost.mockResolvedValueOnce({ data: { access_token: 'tok', token_type: 'bearer' } });
    await login({ email: 'buyer@example.com', password: 'secret' });
    expect(apiPost).toHaveBeenNthCalledWith(1, '/auth/login', {
      email: 'buyer@example.com',
      password: 'secret',
    });

    history.replaceState(null, '', '/register');
    apiPost.mockResolvedValueOnce({ data: { id: 'user-1' } });
    await register({ email: 'buyer@example.com', password: 'secret' });
    expect(apiPost).toHaveBeenNthCalledWith(2, '/auth/register', {
      email: 'buyer@example.com',
      password: 'secret',
      role: 'buyer',
    });

    history.replaceState(null, '', '/login');
    apiPost.mockResolvedValueOnce({ data: { access_token: 'tok', token_type: 'bearer' } });
    await verify2FALogin('pre-auth-plain', '123456');
    expect(apiPost).toHaveBeenNthCalledWith(3, '/auth/2fa/verify', {
      pre_auth_token: 'pre-auth-plain',
      code: '123456',
    });
  });

  it('attaches exact X-Listing-Return-* headers across login and 2FA retry, and clears correlation on completion or non-password auth', async () => {
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
    vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);
    seedPreparedAttempt('login');
    history.replaceState(null, '', '/login?redirect=%2Flistings%2Falpha');

    apiPost.mockResolvedValueOnce({
      data: { requires_2fa: true, pre_auth_token: 'pre-auth-corr', expires_in: 300 },
    });
    await login({ email: 'buyer@example.com', password: 'secret' });
    expect(apiPost).toHaveBeenNthCalledWith(
      1,
      '/auth/login',
      { email: 'buyer@example.com', password: 'secret' },
      { headers: expectedHeaders },
    );

    // 400 invalid TOTP code keeps correlation alive for retry under the same pre_auth_token
    apiPost.mockRejectedValueOnce({ response: { status: 400 } });
    await expect(verify2FALogin('pre-auth-corr', '000000')).rejects.toMatchObject({
      response: { status: 400 },
    });
    expect(apiPost).toHaveBeenNthCalledWith(
      2,
      '/auth/2fa/verify',
      { pre_auth_token: 'pre-auth-corr', code: '000000' },
      { headers: expectedHeaders },
    );

    // Valid code sends exact headers and consumes the staged 2FA correlation
    apiPost.mockResolvedValueOnce({ data: { access_token: 'tok', token_type: 'bearer' } });
    await verify2FALogin('pre-auth-corr', '654321');
    expect(apiPost).toHaveBeenNthCalledWith(
      3,
      '/auth/2fa/verify',
      { pre_auth_token: 'pre-auth-corr', code: '654321' },
      { headers: expectedHeaders },
    );

    // Subsequent call without fresh password challenge sends zero extra headers
    apiPost.mockResolvedValueOnce({ data: { access_token: 'tok2', token_type: 'bearer' } });
    await verify2FALogin('pre-auth-corr', '654321');
    expect(apiPost).toHaveBeenNthCalledWith(
      4,
      '/auth/2fa/verify',
      { pre_auth_token: 'pre-auth-corr', code: '654321' },
    );
  });

  it('attaches exact X-Listing-Return-* headers on register and withholds them on verify-email, magic-link and OAuth callbacks', async () => {
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
    vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);
    seedPreparedAttempt('register');
    history.replaceState(null, '', '/register?redirect=%2Flistings%2Falpha');

    apiPost.mockResolvedValueOnce({ data: { id: '00000000-0000-4000-8000-000000000077' } });
    await register({ email: 'new@example.com', password: 'password123' });
    expect(apiPost).toHaveBeenNthCalledWith(
      1,
      '/auth/register',
      { email: 'new@example.com', password: 'password123', role: 'buyer' },
      { headers: expectedHeaders, skipAuthReplay: true },
    );

    // verify-email, magic-link and oauth callbacks remain completely untouched (2 args, zero X-Listing-* headers)
    history.replaceState(null, '', '/auth/verify-email?token=verify-tok');
    apiPost.mockResolvedValueOnce({ data: { message: 'Verified' } });
    await verifyEmail('verify-tok');
    expect(apiPost).toHaveBeenNthCalledWith(2, '/auth/verify-email?token=verify-tok');

    history.replaceState(null, '', '/auth/verify?token=ml-tok');
    apiPost.mockResolvedValueOnce({ data: { requires_2fa: true, pre_auth_token: 'ml-pre-auth', expires_in: 300 } });
    await magicLinkVerify('ml-tok');
    expect(apiPost).toHaveBeenNthCalledWith(3, '/auth/magic-link/verify', { token: 'ml-tok' });

    apiPost.mockResolvedValueOnce({ data: { access_token: 'ml-access', token_type: 'bearer' } });
    await verify2FALogin('ml-pre-auth', '111222');
    expect(apiPost).toHaveBeenNthCalledWith(4, '/auth/2fa/verify', {
      pre_auth_token: 'ml-pre-auth',
      code: '111222',
    });

    history.replaceState(null, '', '/auth/oauth/google/callback?code=c&state=s');
    apiPost.mockResolvedValueOnce({ data: { access_token: 'oauth-access', token_type: 'bearer' } });
    await oauthCallback('google', 'c', 's', 'n');
    expect(apiPost).toHaveBeenNthCalledWith(5, '/auth/oauth/google/callback', {
      code: 'c',
      state: 's',
      nonce: 'n',
    });
  });

  it('carries identical X-Listing-Return-* headers for the same login-entry attempt across login -> registration -> login -> 2FA', async () => {
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
    vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);
    seedPreparedAttempt('login');

    // 1. Visitor lands on /login?redirect=%2Flistings%2Falpha and clicks Sign up to /register?redirect=%2Flistings%2Falpha.
    history.replaceState(null, '', '/login?redirect=%2Flistings%2Falpha');
    expect(stageListingPasswordSignupTransition(destination)).toBe(true);
    history.replaceState(null, '', '/register?redirect=%2Flistings%2Falpha');
    syncListingPasswordSignupTransition({ mode: 'promote-open' });

    apiPost.mockResolvedValueOnce({ data: { id: '00000000-0000-4000-8000-000000000088' } });
    await register({ email: 'switched@example.com', password: 'password123' });
    expect(apiPost).toHaveBeenNthCalledWith(
      1,
      '/auth/register',
      { email: 'switched@example.com', password: 'password123', role: 'buyer' },
      { headers: expectedHeaders, skipAuthReplay: true },
    );

    // 2. After separate verification, visitor follows sign-in back to /login?redirect=%2Flistings%2Falpha and completes password + 2FA.
    history.replaceState(null, '', '/login?redirect=%2Flistings%2Falpha');
    syncListingPasswordSignupTransition({ mode: 'clear' });
    apiPost.mockResolvedValueOnce({
      data: { requires_2fa: true, pre_auth_token: 'pre-auth-login-reg', expires_in: 300 },
    });
    await login({ email: 'switched@example.com', password: 'password123' });
    expect(apiPost).toHaveBeenNthCalledWith(
      2,
      '/auth/login',
      { email: 'switched@example.com', password: 'password123' },
      { headers: expectedHeaders },
    );

    apiPost.mockResolvedValueOnce({ data: { access_token: 'tok-final', token_type: 'bearer' } });
    await verify2FALogin('pre-auth-login-reg', '654321');
    expect(apiPost).toHaveBeenNthCalledWith(
      3,
      '/auth/2fa/verify',
      { pre_auth_token: 'pre-auth-login-reg', code: '654321' },
      { headers: expectedHeaders },
    );
  });

  describe('definite pre-commit continuity refusal on correlated registration', () => {
    const refusal = (status = 403, data: unknown = { error: 'unavailable', code: 'continuity_precommit_refused' }) =>
      Object.assign(new Error(`Request failed with status code ${status}`), {
        isAxiosError: true,
        response: { status, data, statusText: '', headers: {} },
      });
    const payload = { email: 'new@example.com', password: 'password123', role: 'buyer' };
    const slot = `ai-market:continuity:${flowId}`;

    function enable(entry: 'login' | 'register' = 'register') {
      vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
      vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
      vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
      vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);
      seedPreparedAttempt(entry);
      history.replaceState(null, '', '/register?redirect=%2Flistings%2Falpha');
    }

    it('retires the stale attempt after an expired-reservation refusal and makes exactly one fresh uncorrelated registration', async () => {
      enable();
      const snapshotBefore = sessionStorage.getItem(slot);
      expect(snapshotBefore).toBeTruthy();
      apiPost.mockRejectedValueOnce(refusal());
      apiPost.mockResolvedValueOnce({ data: { id: '00000000-0000-4000-8000-000000000077' } });

      await expect(register({ email: 'new@example.com', password: 'password123' }))
        .resolves.toMatchObject({ id: '00000000-0000-4000-8000-000000000077' });

      expect(apiPost).toHaveBeenCalledTimes(2);
      expect(apiPost).toHaveBeenNthCalledWith(1, '/auth/register', payload, { headers: expectedHeaders, skipAuthReplay: true });
      // The fresh request is uncorrelated and, like the correlated one, never replayed by the interceptor.
      expect(apiPost.mock.calls[1]).toEqual(['/auth/register', payload, { skipAuthReplay: true }]);
      // Stale attempt retired tab-locally; the sealed snapshot stays intact.
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeNull();
      expect(sessionStorage.getItem(slot)).toBe(snapshotBefore);

      // Later auth calls from the same tab no longer correlate the retired attempt.
      history.replaceState(null, '', '/login?redirect=%2Flistings%2Falpha');
      apiPost.mockResolvedValueOnce({ data: { access_token: 'tok', token_type: 'bearer' } });
      await login({ email: 'new@example.com', password: 'password123' });
      expect(apiPost.mock.calls[2]).toEqual(['/auth/login', { email: 'new@example.com', password: 'password123' }]);
    });

    it('recovers a stuck-pending attempt after an uncertain send without ever replaying the uncertain request', async () => {
      enable('login');
      history.replaceState(null, '', '/login?redirect=%2Flistings%2Falpha');
      expect(stageListingPasswordSignupTransition(destination)).toBe(true);
      history.replaceState(null, '', '/register?redirect=%2Flistings%2Falpha');
      syncListingPasswordSignupTransition({ mode: 'promote-open' });

      // 1. Uncertain send (timeout, no response): surfaced as-is, never replayed, attempt untouched.
      const journalBefore = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
      const timeout = Object.assign(new Error('timeout of 30000ms exceeded'), { isAxiosError: true, code: 'ECONNABORTED' });
      apiPost.mockRejectedValueOnce(timeout);
      await expect(register({ email: 'new@example.com', password: 'password123' })).rejects.toBe(timeout);
      expect(apiPost).toHaveBeenCalledTimes(1);
      expect(apiPost).toHaveBeenNthCalledWith(1, '/auth/register', payload, { headers: expectedHeaders, skipAuthReplay: true });
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(journalBefore);
      expect(sessionStorage.getItem(LISTING_PASSWORD_SIGNUP_TRANSITION)).not.toBeNull();

      // 2. Network error: also never replayed.
      const network = Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' });
      apiPost.mockRejectedValueOnce(network);
      await expect(register({ email: 'new@example.com', password: 'password123' })).rejects.toBe(network);
      expect(apiPost).toHaveBeenCalledTimes(2);
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(journalBefore);

      // 3. User resubmits; the backend refuses because the earlier reservation is stuck pending.
      apiPost.mockRejectedValueOnce(refusal());
      apiPost.mockResolvedValueOnce({ data: { id: '00000000-0000-4000-8000-000000000078' } });
      await expect(register({ email: 'new@example.com', password: 'password123' }))
        .resolves.toMatchObject({ id: '00000000-0000-4000-8000-000000000078' });
      expect(apiPost).toHaveBeenCalledTimes(4);
      expect(apiPost).toHaveBeenNthCalledWith(3, '/auth/register', payload, { headers: expectedHeaders, skipAuthReplay: true });
      expect(apiPost.mock.calls[3]).toEqual(['/auth/register', payload, { skipAuthReplay: true }]);
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeNull();
      expect(sessionStorage.getItem(LISTING_PASSWORD_SIGNUP_TRANSITION)).toBeNull();
    });

    it.each([
      ['ordinary 403 without a code', 403, { error: 'unavailable' }],
      ['403 with a different code', 403, { error: 'unavailable', code: 'continuity_denied' }],
      ['403 with a different error', 403, { error: 'forbidden', code: 'continuity_precommit_refused' }],
      ['403 refusal body with an extra field', 403, { error: 'unavailable', code: 'continuity_precommit_refused', detail: 'x' }],
      ['403 refusal body with an extra undefined field', 403, { error: 'unavailable', code: 'continuity_precommit_refused', extra: undefined }],
      ['403 array body', 403, ['unavailable', 'continuity_precommit_refused']],
      ['403 detail denial', 403, { detail: 'Registration is disabled' }],
      ['403 non-JSON body', 403, 'continuity_precommit_refused'],
      ['409 conflict', 409, { detail: 'Email already registered' }],
      ['422 validation', 422, { detail: [{ msg: 'invalid' }] }],
      ['500 with the refusal body', 500, { error: 'unavailable', code: 'continuity_precommit_refused' }],
      ['503 unavailable', 503, { error: 'unavailable' }],
    ] as const)('never bypasses continuity on %s', async (_name, status, data) => {
      enable();
      const journalBefore = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
      const failure = refusal(status, data);
      apiPost.mockRejectedValueOnce(failure);
      await expect(register({ email: 'new@example.com', password: 'password123' })).rejects.toBe(failure);
      expect(apiPost).toHaveBeenCalledExactlyOnceWith('/auth/register', payload, { headers: expectedHeaders, skipAuthReplay: true });
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(journalBefore);
    });

    it('surfaces a failed fresh request without a further retry', async () => {
      enable();
      const freshFailure = refusal(500, { detail: 'boom' });
      apiPost.mockRejectedValueOnce(refusal());
      apiPost.mockRejectedValueOnce(freshFailure);
      await expect(register({ email: 'new@example.com', password: 'password123' })).rejects.toBe(freshFailure);
      expect(apiPost).toHaveBeenCalledTimes(2);
      expect(apiPost.mock.calls[1]).toEqual(['/auth/register', payload, { skipAuthReplay: true }]);
    });

    it('never retries an uncorrelated registration, even on the refusal body', async () => {
      vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
      vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
      vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
      vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);
      history.replaceState(null, '', '/register');
      const failure = refusal();
      apiPost.mockRejectedValueOnce(failure);
      await expect(register({ email: 'new@example.com', password: 'password123' })).rejects.toBe(failure);
      expect(apiPost).toHaveBeenCalledExactlyOnceWith('/auth/register', payload);
    });
  });
});
