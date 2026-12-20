// @vitest-environment jsdom
// S2199 I3 AC7: the existing auth store lifecycle drives Enterprise Wire /
// Escrow.com attempt cleanup. Explicit logout clears every attempt in this tab;
// a newly confirmed account (any sign-in method, hydration, refresh or rotation)
// retires other accounts' attempts and keeps its own. No listener is added.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TokenResponse } from '@/types';
import { ENTERPRISE_STORAGE_PREFIX } from '@/lib/enterprise-settlement-attempts';

const authApi = vi.hoisted(() => ({
  login: vi.fn(), magicLinkVerify: vi.fn(), oauthCallback: vi.fn(), verify2FALogin: vi.fn(), getMe: vi.fn(),
  register: vi.fn(), logout: vi.fn(),
  isTwoFactorChallenge: vi.fn((res: { requires_2fa?: boolean }) => res.requires_2fa === true),
}));
const clientApi = vi.hoisted(() => ({ refreshAccessToken: vi.fn() }));
vi.mock('@/api/auth', () => authApi);
vi.mock('@/api/client', () => clientApi);

const { useAuthStore } = await import('./auth');

const FLAG = 'NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED';
const A = '22222222-2222-4222-8222-222222222222';
const B = '33333333-3333-4333-8333-333333333333';
const LISTING = '11111111-1111-4111-8111-111111111111';
const OTHER_LISTING = '44444444-4444-4444-8444-444444444444';
const KEY = '55555555-5555-4555-8555-555555555555';
const TOKEN: TokenResponse = { access_token: 'access-token', token_type: 'bearer' };

function attempt(listing: string) {
  return JSON.stringify({
    v: 1, listing_id: listing, idempotency_key: KEY, rail: 'corporate_wire',
    review_revision: `v1.${'c'.repeat(64)}`, currency: 'USD', price_cents: 1_250_000,
  });
}

const entries = {
  [`${ENTERPRISE_STORAGE_PREFIX}${LISTING}:${A}`]: attempt(LISTING),
  [`${ENTERPRISE_STORAGE_PREFIX}retry:${LISTING}:${A}`]: KEY,
  [`${ENTERPRISE_STORAGE_PREFIX}${OTHER_LISTING}:${B}`]: attempt(OTHER_LISTING),
  [`${ENTERPRISE_STORAGE_PREFIX}retry:${OTHER_LISTING}:${B}`]: KEY,
};
const only = (account: string) => Object.fromEntries(Object.entries(entries).filter(([key]) => key.endsWith(`:${account}`)));

function snapshot() {
  return Object.fromEntries(Array.from({ length: sessionStorage.length }, (_, index) => {
    const key = sessionStorage.key(index)!;
    return [key, sessionStorage.getItem(key)];
  }));
}

beforeEach(() => {
  vi.stubEnv(FLAG, 'true');
  sessionStorage.clear();
  localStorage.clear();
  Object.entries(entries).forEach(([key, value]) => sessionStorage.setItem(key, value));
  sessionStorage.setItem('unrelated', 'kept');
  Object.values(authApi).forEach(mock => mock.mockClear());
  authApi.isTwoFactorChallenge.mockImplementation((res: { requires_2fa?: boolean }) => res.requires_2fa === true);
  authApi.logout.mockResolvedValue(undefined);
  clientApi.refreshAccessToken.mockReset().mockResolvedValue('access-token');
  useAuthStore.setState({ user: null, token: null, isAuthenticated: false, isLoading: false, hydrated: false, pendingTwoFactor: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const confirmations: [string, () => Promise<unknown>][] = [
  ['password login', () => { authApi.login.mockResolvedValue(TOKEN); return useAuthStore.getState().login('buyer@example.com', 'password'); }],
  ['OAuth', () => { authApi.oauthCallback.mockResolvedValue(TOKEN); return useAuthStore.getState().oauthLogin('github', 'code', 'state', 'nonce'); }],
  ['email link', () => { authApi.magicLinkVerify.mockResolvedValue(TOKEN); return useAuthStore.getState().magicLinkVerify('link-token'); }],
  ['two-factor verification', () => {
    authApi.verify2FALogin.mockResolvedValue(TOKEN);
    useAuthStore.setState({ pendingTwoFactor: { preAuthToken: 'pre-auth', expiresAt: Date.now() + 300_000 } });
    return useAuthStore.getState().verifyTwoFactor('123456');
  }],
  ['completeSession', () => useAuthStore.getState().completeSession(TOKEN)],
  ['hydration', () => useAuthStore.getState().hydrate()],
  ['refresh', () => useAuthStore.getState().refreshAuth()],
  ['rotation', () => useAuthStore.getState().rotateSession(TOKEN)],
];

describe('enterprise attempt lifecycle in the auth store', () => {
  it.each(confirmations)('%s confirming a different account retires the previous account\'s attempts only', async (_label, run) => {
    authApi.getMe.mockResolvedValue({ id: B });
    await run();
    expect(useAuthStore.getState().user).toEqual({ id: B });
    expect(snapshot()).toEqual({ ...only(B), unrelated: 'kept' });
  });

  it.each(confirmations)('%s confirming the same account keeps its exact attempt and retry permission', async (_label, run) => {
    authApi.getMe.mockResolvedValue({ id: A });
    await run();
    expect(snapshot()).toEqual({ ...only(A), unrelated: 'kept' });
  });

  it('clears every attempt in this tab on explicit logout and nothing else', async () => {
    useAuthStore.setState({ user: { id: A } as never, token: 'access-token', isAuthenticated: true, hydrated: true });
    await useAuthStore.getState().logout();
    expect(snapshot()).toEqual({ unrelated: 'kept' });
  });

  it('keeps attempts through a session expiry or failed restoration without an explicit logout', async () => {
    useAuthStore.setState({ user: { id: A } as never, token: 'access-token', isAuthenticated: true, hydrated: true });
    clientApi.refreshAccessToken.mockRejectedValue({ response: { status: 401 } });
    await useAuthStore.getState().hydrate();
    await expect(useAuthStore.getState().refreshAuth()).rejects.toEqual({ response: { status: 401 } });
    // Terminal clearing (owned by the shared client) is not an explicit logout.
    useAuthStore.setState({ user: null, token: null, isAuthenticated: false });
    expect(snapshot()).toEqual({ ...entries, unrelated: 'kept' });
  });

  it('does not touch storage while the build switch is off', async () => {
    vi.stubEnv(FLAG, 'false');
    authApi.getMe.mockResolvedValue({ id: B });
    await useAuthStore.getState().completeSession(TOKEN);
    await useAuthStore.getState().logout();
    expect(snapshot()).toEqual({ ...entries, unrelated: 'kept' });
  });
});
