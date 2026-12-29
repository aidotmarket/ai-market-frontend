// @vitest-environment jsdom
// S2212: the order page "Report a problem" draft leaves tab storage on an
// explicit sign-out, and stays through a lapsed session so it can be sent
// after signing in again.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { problemDraftKey } from '@/lib/order-problem-draft';

const authApi = vi.hoisted(() => ({
  login: vi.fn(), magicLinkVerify: vi.fn(), oauthCallback: vi.fn(), verify2FALogin: vi.fn(), getMe: vi.fn(),
  register: vi.fn(), logout: vi.fn(), isTwoFactorChallenge: vi.fn(() => false),
}));
const clientApi = vi.hoisted(() => ({ refreshAccessToken: vi.fn() }));
vi.mock('@/api/auth', () => authApi);
vi.mock('@/api/client', () => clientApi);

const { useAuthStore } = await import('./auth');

const drafts = {
  [problemDraftKey('user-1', 'order-1')]: '{"category":"other","description":"one","pending":null}',
  [problemDraftKey('user-2', 'order-2')]: '{"category":"other","description":"two","pending":null}',
};
const snapshot = () => Object.fromEntries(Array.from({ length: sessionStorage.length }, (_, index) => {
  const key = sessionStorage.key(index)!;
  return [key, sessionStorage.getItem(key)];
}));

beforeEach(() => {
  sessionStorage.clear();
  Object.entries(drafts).forEach(([key, value]) => sessionStorage.setItem(key, value));
  sessionStorage.setItem('unrelated', 'kept');
  authApi.logout.mockReset().mockResolvedValue(undefined);
  clientApi.refreshAccessToken.mockReset();
  useAuthStore.setState({ user: { id: 'user-1' } as never, token: 'access-token', isAuthenticated: true, isLoading: false, hydrated: true, pendingTwoFactor: null });
});

describe('order problem report drafts in the auth store', () => {
  it('removes every report draft in this tab on explicit sign-out and nothing else', async () => {
    await useAuthStore.getState().logout();
    expect(snapshot()).toEqual({ unrelated: 'kept' });
  });

  it('removes them even when the server sign-out request fails', async () => {
    authApi.logout.mockRejectedValue(new Error('offline'));
    await expect(useAuthStore.getState().logout()).rejects.toThrow('offline');
    expect(snapshot()).toEqual({ unrelated: 'kept' });
  });

  it('keeps them through a lapsed session or a failed restoration', async () => {
    clientApi.refreshAccessToken.mockRejectedValue({ response: { status: 401 } });
    await useAuthStore.getState().hydrate();
    await expect(useAuthStore.getState().refreshAuth()).rejects.toEqual({ response: { status: 401 } });
    // Terminal clearing by the shared client is not an explicit sign-out.
    useAuthStore.setState({ user: null, token: null, isAuthenticated: false });
    expect(snapshot()).toEqual({ ...drafts, unrelated: 'kept' });
  });
});
