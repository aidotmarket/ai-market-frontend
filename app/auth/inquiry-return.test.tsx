// @vitest-environment jsdom
// A signed-out person opens the link in a message email and must reach the same thread after any sign-in method.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InternalAxiosRequestConfig } from 'axios';
import type { User } from '@/types';

const navigation = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), params: new URLSearchParams(), provider: 'google' }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => navigation.params,
  useRouter: () => navigation,
  usePathname: () => location.pathname,
  useParams: () => ({ provider: navigation.provider }),
}));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

const KEY = 'request_auth_return';
const uuid = '3f2c8a51-9b7e-4d10-a6c2-5e8f0b1d7a94';
const thread = `/dashboard/inquiries/${uuid}`;
// The dashboard layout builds this with encodeURIComponent(pathname + search); the email link has no query.
const threadLogin = `/login?redirect=${encodeURIComponent(thread)}`;
const account: User = {
  id: 'buyer', email: 'buyer@example.test', first_name: 'Buyer', last_name: null, company_name: null,
  role: 'buyer', status: 'active', created_at: '2026-06-17T00:00:00Z', email_verified_at: '2026-06-17T00:00:00Z',
  totp_enabled: false, auth_methods: ['password'], primary_auth: 'password',
};
const requests: InternalAxiosRequestConfig[] = [];
let challengeLogin = false;

const fixtureAdapter = async (config: InternalAxiosRequestConfig) => {
  requests.push(config);
  let data: unknown;
  switch (config.url?.split('?')[0]) {
    case '/auth/magic-link/request': data = { message: 'Magic link requested' }; break;
    case '/auth/oauth/google/authorize':
    case '/auth/oauth/github/authorize':
      data = { nonce: 'browser-nonce', authorization_url: '#provider-redirect' }; break;
    case '/auth/login':
    case '/auth/magic-link/verify':
    case '/auth/oauth/google/callback':
    case '/auth/oauth/github/callback':
      data = challengeLogin ? { requires_2fa: true, pre_auth_token: 'fixture-pre-auth', expires_in: 300 }
        : { access_token: 'fixture-token', token_type: 'bearer' }; break;
    case '/auth/2fa/verify': data = { access_token: 'fixture-token', token_type: 'bearer' }; break;
    case '/auth/me': data = account; break;
    case '/connector-oauth/status': data = { enabled: false }; break;
    default: throw new Error('Unexpected request ' + config.url);
  }
  return { data, status: 200, statusText: 'OK', headers: {}, config };
};

let pages: {
  LoginForm: typeof import('@/app/login/LoginForm').default;
  OAuthCallbackPage: typeof import('./oauth/[provider]/callback/page').default;
  VerifyMagicLinkPage: typeof import('./verify/page').default;
};

function mount(path: string, page: React.ReactElement) {
  cleanup();
  window.history.replaceState(null, '', path);
  navigation.params = new URLSearchParams(window.location.search);
  navigation.replace.mockClear();
  return render(page);
}

// A successful provider start locks its module until the document unloads, so load fresh modules per case.
beforeEach(async () => {
  vi.resetModules();
  sessionStorage.clear();
  localStorage.clear();
  requests.length = 0;
  challengeLogin = false;
  navigation.provider = 'google';
  (await import('@/api/client')).api.defaults.adapter = fixtureAdapter;
  (await import('@/store/auth')).useAuthStore.setState({
    user: null, token: null, isAuthenticated: false, hydrated: true, isLoading: false, pendingTwoFactor: null,
  });
  pages = {
    LoginForm: (await import('@/app/login/LoginForm')).default,
    OAuthCallbackPage: (await import('./oauth/[provider]/callback/page')).default,
    VerifyMagicLinkPage: (await import('./verify/page')).default,
  };
});

afterEach(() => { cleanup(); });

async function completeTwoFactor() {
  fireEvent.change(await screen.findByLabelText('Verification code'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify and continue' }));
}

async function passwordSignIn(loginHref: string, twoFactor: boolean) {
  challengeLogin = twoFactor;
  mount(loginHref, <pages.LoginForm />);
  fireEvent.change(screen.getByLabelText('Email', { exact: true }), { target: { value: account.email } });
  fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'password123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  if (twoFactor) await completeTwoFactor();
}

async function providerSignIn(provider: 'google' | 'github', loginHref: string, twoFactor: boolean) {
  mount(loginHref, <pages.LoginForm />);
  fireEvent.click(screen.getByRole('button', { name: provider === 'google' ? 'Continue with Google' : 'Continue with GitHub' }));
  await waitFor(() => expect(window.location.hash).toBe('#provider-redirect'));
  challengeLogin = twoFactor;
  navigation.provider = provider;
  mount(`/auth/oauth/${provider}/callback?code=provider-code&state=provider-state`, <pages.OAuthCallbackPage />);
  if (twoFactor) await completeTwoFactor();
}

async function emailLinkSignIn(loginHref: string, twoFactor: boolean) {
  mount(loginHref, <pages.LoginForm />);
  fireEvent.click(screen.getByRole('button', { name: 'Use an email link' }));
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: account.email } });
  fireEvent.click(screen.getByRole('button', { name: 'Send email link' }));
  await screen.findByText(/Email link requested for/);
  challengeLogin = twoFactor;
  sessionStorage.clear(); // The sign-in link can open in a fresh tab.
  mount('/auth/verify?token=magic-token', <pages.VerifyMagicLinkPage />);
  if (twoFactor) await completeTwoFactor();
}

async function expectFinalRoute(target: string) {
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(target));
  expect(navigation.replace).toHaveBeenCalledTimes(1);
  expect(sessionStorage.getItem(KEY)).toBeNull();
  expect(localStorage.getItem(KEY)).toBeNull();
}

describe.each([false, true])('from /login?redirect=/dashboard/inquiries/<uuid> with a second factor = %s', (twoFactor) => {
  it('password sign-in arrives at the thread', async () => {
    await passwordSignIn(threadLogin, twoFactor);
    await expectFinalRoute(thread);
    expect(requests.some(({ url }) => url === '/auth/2fa/verify')).toBe(twoFactor);
  });

  it.each(['google', 'github'] as const)('%s sign-in arrives at the thread, return used once', async (provider) => {
    await providerSignIn(provider, threadLogin, twoFactor);
    await expectFinalRoute(thread);
    expect(requests.some(({ url }) => url === '/auth/2fa/verify')).toBe(twoFactor);
  });

  it('email sign-in link arrives at the thread, return used once', async () => {
    await emailLinkSignIn(threadLogin, twoFactor);
    await expectFinalRoute(thread);
    expect(requests.some(({ url }) => url === '/auth/2fa/verify')).toBe(twoFactor);
  });
});

describe('refused inquiry return shapes fall back to the usual landing page', () => {
  const refused = [
    `/dashboard/inquiries/${uuid}/reply`, `/dashboard/inquiries/${uuid}?ref=email`, `/dashboard/inquiries/${uuid}#reply`,
    '/dashboard/inquiries/not-a-uuid', `/dashboard/orders/${uuid}`, `/dashboard/inquiries/${uuid}%0A`,
    `/dashboard%2Finquiries%2F${uuid}`, `https://evil.test/dashboard/inquiries/${uuid}`, `//evil.test/dashboard/inquiries/${uuid}`,
  ];

  it.each(refused)('Google sign-in with redirect %j lands on /listings', async (target) => {
    await providerSignIn('google', `/login?redirect=${encodeURIComponent(target)}`, false);
    await expectFinalRoute('/listings');
  });

  it.each(refused)('email link sign-in with redirect %j lands on /listings', async (target) => {
    await emailLinkSignIn(`/login?redirect=${encodeURIComponent(target)}`, false);
    await expectFinalRoute('/listings');
  });

  it('an expired email return (over 30 minutes) lands on /listings', async () => {
    mount(threadLogin, <pages.LoginForm />);
    fireEvent.click(screen.getByRole('button', { name: 'Use an email link' }));
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: account.email } });
    fireEvent.click(screen.getByRole('button', { name: 'Send email link' }));
    await screen.findByText(/Email link requested for/);
    const saved = JSON.parse(localStorage.getItem(KEY)!);
    expect(saved.path).toBe(thread);
    localStorage.setItem(KEY, JSON.stringify({ ...saved, deadline: Date.now() - 1 }));
    mount('/auth/verify?token=magic-token', <pages.VerifyMagicLinkPage />);
    await expectFinalRoute('/listings');
  });

  it('a second OAuth callback does not reuse the thread return', async () => {
    await providerSignIn('google', threadLogin, false);
    await expectFinalRoute(thread);
    sessionStorage.setItem('oauth_nonce', 'browser-nonce');
    mount('/auth/oauth/google/callback?code=provider-code&state=provider-state', <pages.OAuthCallbackPage />);
    await expectFinalRoute('/listings');
  });
});
