import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '@/types';
import { saveConnectorContinuation, setConnectorStatus } from '@/lib/aim-data-continuation';
import { checkoutStorageKey, saveCheckout } from '@/lib/sponsoredCheckoutStorage';

const authApi = vi.hoisted(() => ({
  login: vi.fn(),
  magicLinkVerify: vi.fn(),
  oauthCallback: vi.fn(),
  verify2FALogin: vi.fn(),
  getMe: vi.fn(),
  register: vi.fn(),
  logout: vi.fn(),
  isTwoFactorChallenge: vi.fn((res: { requires_2fa?: boolean }) => res.requires_2fa === true),
}));

const clientApi = vi.hoisted(() => ({
  refreshAccessToken: vi.fn(),
}));

vi.mock('@/api/auth', () => authApi);
vi.mock('@/api/client', () => clientApi);

const { useAuthStore } = await import('./auth');

const user: User = {
  id: 'user-1',
  email: 'buyer@example.com',
  first_name: 'Buyer',
  last_name: null,
  company_name: null,
  role: 'buyer',
  status: 'active',
  created_at: '2026-06-17T00:00:00Z',
  email_verified_at: '2026-06-17T00:00:00Z',
  totp_enabled: true,
  auth_methods: ['password'],
  primary_auth: 'password',
};

it('clears connector continuation and status on logout while preserving AIM Data state', async () => {
  const local = new Map<string, string>();
  const session = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => local.set(key, value),
    removeItem: (key: string) => local.delete(key),
  });
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => session.get(key) ?? null,
    setItem: (key: string, value: string) => session.set(key, value),
    removeItem: (key: string) => session.delete(key),
  });
  try {
    setConnectorStatus(true);
    expect(saveConnectorContinuation(`/oauth/connect?request=${'a'.repeat(43)}`)).toBe(true);
    sessionStorage.setItem('aim_data_authorization_request', 'saved-aim-data');
    authApi.logout.mockResolvedValue(undefined);

    await useAuthStore.getState().logout();

    expect(localStorage.getItem('connector_authorization_request')).toBeNull();
    expect(localStorage.getItem('connector_oauth_enabled')).toBeNull();
    expect(sessionStorage.getItem('aim_data_authorization_request')).toBe('saved-aim-data');
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('auth store login-time 2FA', () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.values(authApi).forEach((mock: ReturnType<typeof vi.fn>) => mock.mockClear());
    Object.values(clientApi).forEach((mock: ReturnType<typeof vi.fn>) => mock.mockClear());
    useAuthStore.setState({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoading: false,
      hydrated: false,
      pendingTwoFactor: null,
    });
    authApi.getMe.mockResolvedValue(user);
    clientApi.refreshAccessToken.mockResolvedValue('access-token');
  });

  it('keeps only the confirmed seller’s checkout and clears it on logout', async () => {
    const session = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      get length() { return session.size; },
      key: (index: number) => Array.from(session.keys())[index],
      getItem: (key: string) => session.get(key) ?? null,
      setItem: (key: string, value: string) => session.set(key, value),
      removeItem: (key: string) => session.delete(key),
    });
    try {
      const current = checkoutStorageKey(user.id, 'listing');
      const other = checkoutStorageKey('other', 'listing');
      const attempt = { token: 'token', request_key: crypto.randomUUID(), booking_id: crypto.randomUUID(),
        expires_at: new Date(Date.now() + 60_000).toISOString() };
      saveCheckout(current, attempt);
      saveCheckout(other, attempt);
      await useAuthStore.getState().completeSession({ access_token: 'access-token', token_type: 'bearer' });
      expect(session.has(current)).toBe(true);
      expect(session.has(other)).toBe(false);
      await useAuthStore.getState().logout();
      expect(session.has(current)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('detects a challenge, stores only pending 2FA state, and withholds auth', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-17T12:00:00Z'));
    authApi.login.mockResolvedValue({
      pre_auth_token: 'pre-auth-secret',
      requires_2fa: true,
      expires_in: 300,
    });

    const result = await useAuthStore.getState().login('buyer@example.com', 'password');

    expect(result).toEqual({ requiresTwoFactor: true });
    expect(useAuthStore.getState().pendingTwoFactor).toEqual({
      preAuthToken: 'pre-auth-secret',
      expiresAt: Date.parse('2026-06-17T12:05:00Z'),
    });
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().token).toBeNull();
    expect(authApi.getMe).not.toHaveBeenCalled();
  });

  it('completes the same session path after successful 2FA verification', async () => {
    authApi.verify2FALogin.mockResolvedValue({ access_token: 'access-token', token_type: 'bearer' });
    useAuthStore.setState({
      pendingTwoFactor: { preAuthToken: 'pre-auth-secret', expiresAt: Date.now() + 300_000 },
    });

    const result = await useAuthStore.getState().verifyTwoFactor('123456');

    expect(result).toEqual({ ok: true });
    expect(authApi.verify2FALogin).toHaveBeenCalledWith('pre-auth-secret', '123456');
    expect(useAuthStore.getState().pendingTwoFactor).toBeNull();
    expect(useAuthStore.getState().token).toBe('access-token');
    expect(useAuthStore.getState().user).toEqual(user);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });

  it('keeps the challenge open and returns an inline-error reason on 400', async () => {
    authApi.verify2FALogin.mockRejectedValue({ response: { status: 400 } });
    useAuthStore.setState({
      pendingTwoFactor: { preAuthToken: 'pre-auth-secret', expiresAt: Date.now() + 300_000 },
    });

    const result = await useAuthStore.getState().verifyTwoFactor('bad-code');

    expect(result).toEqual({ ok: false, reason: 'invalid_code' });
    expect(useAuthStore.getState().pendingTwoFactor).toEqual({
      preAuthToken: 'pre-auth-secret',
      expiresAt: expect.any(Number),
    });
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it('clears the challenge and signals return to login on 401', async () => {
    authApi.verify2FALogin.mockRejectedValue({ response: { status: 401 } });
    useAuthStore.setState({
      pendingTwoFactor: { preAuthToken: 'pre-auth-secret', expiresAt: Date.now() + 300_000 },
    });

    const result = await useAuthStore.getState().verifyTwoFactor('123456');

    expect(result).toEqual({ ok: false, reason: 'expired' });
    expect(useAuthStore.getState().pendingTwoFactor).toBeNull();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it('uses completeSession parity for magic link and OAuth token responses', async () => {
    authApi.magicLinkVerify.mockResolvedValue({ access_token: 'magic-token', token_type: 'bearer' });
    authApi.oauthCallback.mockResolvedValue({ access_token: 'oauth-token', token_type: 'bearer' });

    await useAuthStore.getState().magicLinkVerify('magic-link-token');
    expect(useAuthStore.getState().token).toBe('magic-token');
    expect(useAuthStore.getState().isAuthenticated).toBe(true);

    useAuthStore.setState({ user: null, token: null, isAuthenticated: false });
    await useAuthStore.getState().oauthLogin('github', 'code', 'state', 'nonce');
    expect(useAuthStore.getState().token).toBe('oauth-token');
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });

  it('resolves registration after the backend creates the account without auto-login', async () => {
    authApi.register.mockResolvedValue({ ...user, email_verified_at: null });

    await expect(
      useAuthStore.getState().register('new@example.com', 'password123', 'New', 'Buyer')
    ).resolves.toMatchObject({ id: user.id, email_verified_at: null });

    expect(authApi.register).toHaveBeenCalledWith({
      email: 'new@example.com',
      password: 'password123',
      first_name: 'New',
      last_name: 'Buyer',
      role: 'buyer',
      company_name: undefined,
    });
    expect(authApi.login).not.toHaveBeenCalled();
    expect(authApi.getMe).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it('treats email-verification-required from a leftover registration login path as pending verification', async () => {
    authApi.register.mockRejectedValue({
      response: {
        status: 403,
        data: {
          detail: { email_verification_required: true },
        },
      },
    });

    await expect(
      useAuthStore.getState().register('new@example.com', 'password123')
    ).resolves.toBeUndefined();

    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it('marks hydrate complete after successful refresh and user load', async () => {
    await useAuthStore.getState().hydrate();

    expect(clientApi.refreshAccessToken).toHaveBeenCalledOnce();
    expect(authApi.getMe).toHaveBeenCalledOnce();
    expect(useAuthStore.getState().hydrated).toBe(true);
    expect(useAuthStore.getState().isLoading).toBe(false);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().user).toEqual(user);
  });

  it('marks anonymous hydrate complete without throwing after a 401 refresh failure', async () => {
    clientApi.refreshAccessToken.mockRejectedValue({ response: { status: 401 } });

    await expect(useAuthStore.getState().hydrate()).resolves.toBeUndefined();

    expect(clientApi.refreshAccessToken).toHaveBeenCalledOnce();
    expect(authApi.getMe).not.toHaveBeenCalled();
    expect(useAuthStore.getState().hydrated).toBe(true);
    expect(useAuthStore.getState().isLoading).toBe(false);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it.each([
    ['429', { response: { status: 429 } }],
    ['network failure', new Error('offline')],
    ['5xx', { response: { status: 503 } }],
  ])('preserves an authenticated store during transient %s refresh failure', async (_label, error) => {
    clientApi.refreshAccessToken.mockRejectedValue(error);
    useAuthStore.setState({
      user,
      token: 'existing-token',
      isAuthenticated: true,
      hydrated: true,
    });

    await useAuthStore.getState().hydrate();

    expect(useAuthStore.getState()).toMatchObject({
      user,
      token: 'existing-token',
      isAuthenticated: true,
      isLoading: false,
      hydrated: true,
    });

    await expect(useAuthStore.getState().refreshAuth()).rejects.toBe(error);
    expect(useAuthStore.getState()).toMatchObject({
      user,
      token: 'existing-token',
      isAuthenticated: true,
    });
    expect(authApi.getMe).not.toHaveBeenCalled();
  });

  it('does not persist or log the pre-auth token or submitted code', async () => {
    const setItem = vi.fn();
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('localStorage', { setItem });
    vi.stubGlobal('sessionStorage', { setItem });
    authApi.login.mockResolvedValue({
      pre_auth_token: 'pre-auth-secret',
      requires_2fa: true,
      expires_in: 300,
    });
    authApi.verify2FALogin.mockRejectedValue({ response: { status: 400 } });

    await useAuthStore.getState().login('buyer@example.com', 'password');
    await useAuthStore.getState().verifyTwoFactor('secret-code');

    expect(setItem).not.toHaveBeenCalled();
    expect(consoleLog).not.toHaveBeenCalled();
    expect(consoleWarn).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });
});
