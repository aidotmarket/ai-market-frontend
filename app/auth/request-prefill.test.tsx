// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InternalAxiosRequestConfig } from 'axios';
import { api } from '@/api/client';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import { requestPrefillHref } from '@/lib/request-prefill';
import { saveRequestAuthReturn } from '@/lib/request-auth-return';
import NewDataRequestPage from '@/app/requests/new/page';
import LoginForm from '@/app/login/LoginForm';
import RegisterForm from '@/app/register/RegisterForm';
import OAuthCallbackPage from './oauth/[provider]/callback/page';
import VerifyEmailPage from './verify-email/page';
import VerifyMagicLinkPage from './verify/page';

const navigation = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), params: new URLSearchParams(), provider: 'google' }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => navigation.params,
  useRouter: () => navigation,
  usePathname: () => location.pathname,
  useParams: () => ({ provider: navigation.provider }),
}));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/legal/VersionedTermsCopy', () => ({ default: () => null }));

const form = '/requests/new';
const signIn = '/login?redirect=%2Frequests%2Fnew';
const register = '/register?redirect=%2Frequests%2Fnew';
const text = '<img src=x> PRIVATE-PREFILL-MARKER %2F';
const account: User = {
  id: 'buyer',
  email: 'buyer@example.test',
  first_name: 'Buyer',
  last_name: null,
  company_name: null,
  role: 'buyer',
  status: 'active',
  created_at: '2026-06-17T00:00:00Z',
  email_verified_at: '2026-06-17T00:00:00Z',
  totp_enabled: false,
  auth_methods: ['password'],
  primary_auth: 'password',
};
const originalAdapter = api.defaults.adapter;
const requests: InternalAxiosRequestConfig[] = [];

function mount(path: string, page: React.ReactElement) {
  cleanup();
  window.history.replaceState(null, '', path);
  navigation.params = new URLSearchParams(window.location.search);
  navigation.replace.mockClear();
  return render(page);
}

function resetAuth() {
  useAuthStore.setState({
    user: null, token: null, isAuthenticated: false, hydrated: true, isLoading: false, pendingTwoFactor: null,
  });
}

function startFromSearch() {
  useAuthStore.setState({ hydrated: false, isLoading: true });
  const view = mount(requestPrefillHref(text), <NewDataRequestPage />);
  expect(window.location.pathname + window.location.hash).toBe(form);
  act(() => useAuthStore.setState({ hydrated: true, isLoading: false }));

  expect(screen.getByText('After signing in, you can paste or retype what you were looking for.')).toBeTruthy();
  expect(screen.getByText(text)).toBeTruthy();
  expect(view.container.querySelector('img')).toBeNull();
  expect(navigation.replace).not.toHaveBeenCalled();
  expect(sessionStorage.length).toBe(0);
  expect(localStorage.length).toBe(0);
  expect(document.cookie).toBe('');

  return {
    loginHref: screen.getByRole('link', { name: 'Sign in to post your request' }).getAttribute('href')!,
    registerHref: screen.getByRole('link', { name: 'Create a free account' }).getAttribute('href')!,
  };
}

function credentials() {
  fireEvent.change(screen.getByLabelText('Email', { exact: true }), { target: { value: account.email } });
  fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'password123' } });
}

function submitPassword() {
  credentials();
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
}

async function expectBlankRequest() {
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(form));
  mount(navigation.replace.mock.lastCall![0], <NewDataRequestPage />);
  expect(await screen.findByLabelText('Description')).toHaveProperty('value', '');
  expect(sessionStorage.getItem('request_prefill')).toBeNull();
  expect(Object.values(sessionStorage).join('')).not.toContain('PRIVATE-PREFILL-MARKER');
  expect(Object.values(localStorage).join('')).not.toContain('PRIVATE-PREFILL-MARKER');
  expect(document.cookie).not.toContain('PRIVATE-PREFILL-MARKER');
}

let challengeLogin = false;
const fixtureAdapter = async (config: InternalAxiosRequestConfig) => {
  requests.push(config);
  let data: unknown;
  switch (config.url?.split('?')[0]) {
    case '/auth/register': data = account; break;
    case '/auth/verify-email': data = { message: 'Your email is verified.' }; break;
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

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  requests.length = 0;
  challengeLogin = false;
  navigation.provider = 'google';
  resetAuth();
  api.defaults.adapter = fixtureAdapter;
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  api.defaults.adapter = originalAdapter;
  for (const { url, headers, data, params } of requests) {
    expect(JSON.stringify({ url, headers, data, params })).not.toContain('PRIVATE-PREFILL-MARKER');
  }
});

it('shows a guest the search text and returns to a blank request after password sign-in', async () => {
  const { loginHref } = startFromSearch();
  expect(loginHref).toBe(signIn);
  mount(loginHref, <LoginForm />);
  submitPassword();
  await expectBlankRequest();
});

it('returns to a blank request after OAuth sign-in using the existing return slot', async () => {
  const { loginHref } = startFromSearch();
  mount(loginHref, <LoginForm />);
  fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));
  await waitFor(() => expect(window.location.hash).toBe('#provider-redirect'));
  expect(JSON.parse(sessionStorage.getItem('request_auth_return')!).path).toBe(form);
  mount('/auth/oauth/google/callback?code=provider-code&state=provider-state', <OAuthCallbackPage />);
  await expectBlankRequest();
  expect(sessionStorage.getItem('request_auth_return')).toBeNull();
  expect(requests.find(({ url }) => url === '/auth/oauth/google/callback')?.data).toBe(JSON.stringify({
    code: 'provider-code', state: 'provider-state', nonce: 'browser-nonce',
  }));
});

it.each(['registration confirmation', 'email verification'])(
  'returns to a blank request after signing in from the %s page',
  async (source) => {
    const { registerHref } = startFromSearch();
    expect(registerHref).toBe(register);
    mount(registerHref, <RegisterForm />);
    credentials();
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    const confirmation = await screen.findByText(/We sent a verification link/);
    const confirmationHref = confirmation.querySelector('a')?.getAttribute('href');
    expect(confirmationHref).toBe(signIn);

    let loginHref = confirmationHref;
    if (source === 'email verification') {
      sessionStorage.clear();
      localStorage.clear();
      mount('/auth/verify-email?token=verified-token', <VerifyEmailPage />);
      const requestSignIn = await screen.findByRole('link', { name: 'Sign in to post a data request' });
      expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login');
      expect(sessionStorage.length).toBe(0);
      expect(localStorage.length).toBe(0);
      loginHref = requestSignIn.getAttribute('href');
    }
    expect(loginHref).toBe(signIn);
    mount(loginHref!, <LoginForm />);
    submitPassword();
    await expectBlankRequest();
  },
);

it.each([false, true])('returns to a blank request by magic link with prior return slot = %s', async (hasPriorReturn) => {
  const { loginHref } = startFromSearch();
  if (hasPriorReturn) saveRequestAuthReturn('email', '/requests/ordinary');
  mount(loginHref, <LoginForm />);
  fireEvent.click(screen.getByRole('button', { name: 'Use an email link' }));
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: account.email } });
  fireEvent.click(screen.getByRole('button', { name: 'Send email link' }));
  await screen.findByText(/Email link requested for/);
  expect(JSON.parse(localStorage.getItem('request_auth_return')!).path).toBe(form);

  sessionStorage.clear(); // The email link can open in a fresh tab.
  mount('/auth/verify?token=magic-token', <VerifyMagicLinkPage />);
  await expectBlankRequest();
  expect(localStorage.getItem('request_auth_return')).toBeNull();
});

describe('opt-in listing-local login continuation', () => {
  const listing = '/listings/retail-sales';
  const listingLogin = `/login?redirect=${encodeURIComponent(listing)}&continuation=listing`;
  const KEY = 'request_auth_return';
  let fresh: {
    LoginForm: typeof LoginForm; RegisterForm: typeof RegisterForm; OAuthCallbackPage: typeof OAuthCallbackPage;
    VerifyMagicLinkPage: typeof VerifyMagicLinkPage; useAuthStore: typeof useAuthStore;
  };

  // A successful provider start locks its module until the document unloads, so load fresh modules per case.
  beforeEach(async () => {
    vi.resetModules();
    const client = await import('@/api/client');
    client.api.defaults.adapter = fixtureAdapter;
    fresh = {
      LoginForm: (await import('@/app/login/LoginForm')).default,
      RegisterForm: (await import('@/app/register/RegisterForm')).default,
      OAuthCallbackPage: (await import('./oauth/[provider]/callback/page')).default,
      VerifyMagicLinkPage: (await import('./verify/page')).default,
      useAuthStore: (await import('@/store/auth')).useAuthStore,
    };
    fresh.useAuthStore.setState({
      user: null, token: null, isAuthenticated: false, hydrated: true, isLoading: false, pendingTwoFactor: null,
    });
    vi.stubEnv('NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED', 'true');
  });

  async function completeTwoFactor() {
    fireEvent.change(await screen.findByLabelText('Verification code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and continue' }));
  }

  async function startProvider(provider: 'google' | 'github', loginHref = listingLogin) {
    mount(loginHref, <fresh.LoginForm />);
    fireEvent.click(screen.getByRole('button', { name: provider === 'google' ? 'Continue with Google' : 'Continue with GitHub' }));
    await waitFor(() => expect(window.location.hash).toBe('#provider-redirect'));
  }

  async function finishProvider(provider: 'google' | 'github', twoFactor: boolean) {
    challengeLogin = twoFactor;
    navigation.provider = provider;
    mount(`/auth/oauth/${provider}/callback?code=provider-code&state=provider-state`, <fresh.OAuthCallbackPage />);
    if (twoFactor) await completeTwoFactor();
  }

  async function requestEmailLink(loginHref = listingLogin) {
    mount(loginHref, <fresh.LoginForm />);
    fireEvent.click(screen.getByRole('button', { name: 'Use an email link' }));
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: account.email } });
    fireEvent.click(screen.getByRole('button', { name: 'Send email link' }));
    await screen.findByText(/Email link requested for/);
  }

  async function finishEmail(twoFactor: boolean) {
    challengeLogin = twoFactor;
    sessionStorage.clear(); // The email link can open in a fresh tab.
    mount('/auth/verify?token=magic-token', <fresh.VerifyMagicLinkPage />);
    if (twoFactor) await completeTwoFactor();
  }

  function expectOnlyAuthRequests() {
    // No listing, order or settlement request is issued: the continuation only navigates.
    for (const { url } of requests) expect(url).toMatch(/^\/(auth|connector-oauth)\//);
  }

  it.each([['google', false], ['google', true], ['github', false], ['github', true]] as const)(
    'returns to the listing after %s OAuth with callback 2FA = %s, consumed once',
    async (provider, twoFactor) => {
      await startProvider(provider);
      const saved = JSON.parse(sessionStorage.getItem(KEY)!);
      expect(Object.keys(saved).sort()).toEqual(['deadline', 'path', 'scope']);
      expect(saved).toMatchObject({ path: listing, scope: 'listing' });
      expect(localStorage.getItem(KEY)).toBeNull();

      await finishProvider(provider, twoFactor);
      await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(listing));
      expect(navigation.replace).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(KEY)).toBeNull();
      expect(requests.some(({ url }) => url === `/auth/oauth/${provider}/callback`)).toBe(true);
      expect(requests.some(({ url }) => url === '/auth/2fa/verify')).toBe(twoFactor);
      expectOnlyAuthRequests();
    },
  );

  it.each([false, true])('returns to the listing from an email link in a new tab with 2FA = %s', async (twoFactor) => {
    await requestEmailLink();
    const saved = JSON.parse(localStorage.getItem(KEY)!);
    expect(Object.keys(saved).sort()).toEqual(['deadline', 'path', 'scope']);
    expect(saved).toMatchObject({ path: listing, scope: 'listing' });
    expect(JSON.stringify(saved)).not.toContain(account.email);

    await finishEmail(twoFactor);
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(listing));
    expect(navigation.replace).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(KEY)).toBeNull();
    expectOnlyAuthRequests();
  });

  it.each([false, true])('keeps the marker through the sign-up hop for OAuth (2FA = %s) and on the way back to sign-in', async (twoFactor) => {
    mount(listingLogin, <fresh.LoginForm />);
    const signUp = screen.getByRole('link', { name: 'Sign up' }).getAttribute('href')!;
    expect(signUp).toBe(`/register?redirect=${encodeURIComponent(listing)}&continuation=listing`);
    mount(signUp, <fresh.RegisterForm />);
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(listingLogin);
    fireEvent.click(screen.getByRole('button', { name: 'Continue with GitHub' }));
    await waitFor(() => expect(window.location.hash).toBe('#provider-redirect'));
    expect(JSON.parse(sessionStorage.getItem(KEY)!)).toMatchObject({ path: listing, scope: 'listing' });
    await finishProvider('github', twoFactor);
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(listing));
    expect(navigation.replace).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expectOnlyAuthRequests();
  });

  it('keeps the existing sign-up links when the marker is absent or the flag is off', () => {
    mount(`/login?redirect=${encodeURIComponent(listing)}`, <fresh.LoginForm />);
    expect(screen.getByRole('link', { name: 'Sign up' }).getAttribute('href')).toBe(`/register?redirect=${encodeURIComponent(listing)}`);
    mount(`/register?redirect=${encodeURIComponent(listing)}`, <fresh.RegisterForm />);
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(`/login?redirect=${encodeURIComponent(listing)}`);
    vi.stubEnv('NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED', 'false');
    mount(listingLogin, <fresh.LoginForm />);
    expect(screen.getByRole('link', { name: 'Sign up' }).getAttribute('href')).toBe(`/register?redirect=${encodeURIComponent(listing)}`);
  });

  it('keeps the existing password listing return without writing the continuation slot', async () => {
    mount(listingLogin, <fresh.LoginForm />);
    submitPassword();
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(listing));
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it.each(['false', 'TRUE', '1', ''])('uses the existing fallback when the flag is %j', async (flag) => {
    vi.stubEnv('NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED', flag);
    await startProvider('github');
    expect(sessionStorage.getItem(KEY)).toBeNull();
    await finishProvider('github', false);
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/listings'));

    fresh.useAuthStore.setState({ user: null, token: null, isAuthenticated: false, pendingTwoFactor: null });
    await requestEmailLink();
    expect(localStorage.getItem(KEY)).toBeNull();
    await finishEmail(true);
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/listings'));
  });

  it('drops a saved listing continuation if the flag is off when it is consumed', async () => {
    await requestEmailLink();
    vi.stubEnv('NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED', 'false');
    await finishEmail(false);
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/listings'));
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it.each([
    `/login?redirect=${encodeURIComponent(listing)}`,
    `/login?redirect=${encodeURIComponent(listing)}&continuation=Listing`,
    `/login?redirect=${encodeURIComponent(`${listing}?tab=pricing`)}&continuation=listing`,
    `/login?redirect=${encodeURIComponent(`${listing}#buy`)}&continuation=listing`,
    `/login?redirect=${encodeURIComponent('/listings/retail%2Fsales')}&continuation=listing`,
    `/login?redirect=${encodeURIComponent('/listings/retail-sales/files')}&continuation=listing`,
    `/login?redirect=${encodeURIComponent('https://evil.test/listings/retail-sales')}&continuation=listing`,
    `/login?redirect=${encodeURIComponent('/dashboard')}&continuation=listing`,
  ])('does not save a malformed or unmarked listing continuation from %s', async (loginHref) => {
    await requestEmailLink(loginHref);
    expect(localStorage.getItem(KEY)).toBeNull();
    await finishEmail(false);
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/listings'));
  });

  it('keeps an unrelated request return when the listing marker is present', async () => {
    await requestEmailLink(`${signIn}&continuation=listing`);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ path: form, deadline: expect.any(Number) });
    await finishEmail(false);
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(form));
  });
});
