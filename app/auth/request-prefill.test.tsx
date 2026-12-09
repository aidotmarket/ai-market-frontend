// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { InternalAxiosRequestConfig } from 'axios';
import { api } from '@/api/client';
import { useAuthStore } from '@/store/auth';
import { prepareRequestIntent } from '@/lib/request-auth-return';
import { requestPrefillHref } from '@/lib/request-prefill';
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
  useParams: () => ({ provider: navigation.provider }),
}));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/legal/VersionedTermsCopy', () => ({ default: () => null }));

const form = '/requests/new';
const text = 'LiDAR & PRIVATE-PREFILL-MARKER %2F';
const marker = 'PRIVATE-PREFILL-MARKER';
const registeredAccount = { id: '50aacef5-a9ea-4fd8-86c1-019d71751a80', email: 'new@example.test' };
const otherAccount = { id: 'another-buyer', email: 'other@example.test' };
const tokenResponse = { access_token: crypto.randomUUID(), token_type: 'bearer' };
const originalAdapter = api.defaults.adapter;
const requests: InternalAxiosRequestConfig[] = [];
let account = registeredAccount;
let challenge = false;

function navigate(path: string) {
  window.history.replaceState(null, '', path);
  navigation.params = new URLSearchParams(window.location.search);
  navigation.replace.mockClear();
}

function mount(path: string, page: React.ReactElement) {
  cleanup();
  navigate(path);
  return render(page);
}

function newTab(path: string, page: React.ReactElement) {
  // A directly opened email has independent sessionStorage and shared origin localStorage.
  sessionStorage.clear();
  return mount(path, page);
}

function latestDestination(): string {
  return navigation.replace.mock.lastCall?.[0];
}

async function startFromSearch() {
  mount(requestPrefillHref(text), <NewDataRequestPage />);
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledOnce());
  const login = latestDestination();
  expect(new URL(login, location.origin).searchParams.get('redirect')).toBe(form);
  expect(login).not.toContain(marker);
  expect(window.location.hash).toBe('');
  return login;
}

function credentials(email: string, password = 'password123') {
  fireEvent.change(screen.getByLabelText('Email', { exact: true }), { target: { value: email } });
  if (screen.queryByLabelText('Password', { exact: true })) {
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: password } });
  }
}

async function expectFormDescription(expected: string) {
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(form));
  mount(latestDestination(), <NewDataRequestPage />);
  expect(screen.getByLabelText('Description')).toHaveProperty('value', expected);
  mount(form, <NewDataRequestPage />);
  expect(screen.getByLabelText('Description')).toHaveProperty('value', '');
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  requests.length = 0;
  account = registeredAccount;
  challenge = false;
  useAuthStore.setState({ user: null, token: null, isAuthenticated: false, hydrated: true, isLoading: false, pendingTwoFactor: null });
  api.defaults.adapter = async (config) => {
    requests.push(config);
    let data: unknown;
    switch (config.url?.split('?')[0]) {
      case '/auth/register': data = registeredAccount; break;
      case '/auth/verify-email': data = { message: 'Email verified successfully' }; break;
      case '/auth/magic-link/request': data = { message: 'If an account exists, a magic link has been sent' }; break;
      case '/auth/oauth/google/authorize':
      case '/auth/oauth/github/authorize':
        data = { nonce: 'browser-nonce', authorization_url: '#provider-redirect' }; break;
      case '/auth/login':
      case '/auth/magic-link/verify':
      case '/auth/oauth/google/callback':
      case '/auth/oauth/github/callback':
        data = challenge ? { requires_2fa: true, pre_auth_token: 'fixture-challenge', expires_in: 300 } : tokenResponse;
        break;
      case '/auth/2fa/verify': data = tokenResponse; break;
      case '/auth/me': data = account; break;
      case '/connector-oauth/status': data = { enabled: false }; break;
      default: throw new Error('Unexpected request ' + config.url);
    }
    return { data, status: 200, statusText: 'OK', headers: {}, config };
  };
});

afterEach(() => {
  cleanup();
  api.defaults.adapter = originalAdapter;
  for (const { url, headers, data, params } of requests) {
    expect(url).not.toMatch(/\/requests(?:$|\/)/);
    expect(JSON.stringify({ url, headers, data, params })).not.toContain(marker);
  }
});

it('restores a matching password login only after authentication succeeds', async () => {
  mount(await startFromSearch(), <LoginForm />);
  credentials(account.email);
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await expectFormDescription(text);
  expect(requests.find(({ url }) => url === '/auth/login')?.data).toBe(JSON.stringify({ email: account.email, password: 'password123' }));
});

it.each(['google', 'github'] as const)('uses the existing %s nonce and leaves provider state and requests free of the intent', async (provider) => {
  const login = await startFromSearch();
  navigation.provider = provider;
  if (provider === 'google') {
    mount(login, <LoginForm />);
    credentials(account.email);
    fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));
    await waitFor(() => expect(sessionStorage.getItem('oauth_nonce')).toBe('browser-nonce'));
  } else {
    // Successful provider starts stay locked until the document unloads.
    const ref = new URL(login, location.origin).searchParams.get('request_intent')!;
    sessionStorage.setItem('oauth_nonce', 'browser-nonce');
    prepareRequestIntent(ref, 'oauth', { email: account.email, nonce: 'browser-nonce' });
    challenge = true;
  }
  mount(`/auth/oauth/${provider}/callback?code=provider-code&state=provider-state`, <OAuthCallbackPage />);
  if (challenge) {
    const code = await screen.findByLabelText('Verification code');
    expect(navigation.replace).not.toHaveBeenCalled();
    fireEvent.change(code, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and continue' }));
  }
  await expectFormDescription(text);
  expect(requests.find(({ url }) => url === `/auth/oauth/${provider}/callback`)?.data).toBe(JSON.stringify({
    code: 'provider-code', state: 'provider-state', nonce: 'browser-nonce',
  }));
});

it.each(['matching', 'different', 'two-factor'] as const)('resumes a magic link in a new tab for %s sign-in', async (scenario) => {
  mount(await startFromSearch(), <LoginForm />);
  fireEvent.click(screen.getByRole('button', { name: 'Use an email link' }));
  credentials(registeredAccount.email);
  fireEvent.click(screen.getByRole('button', { name: 'Send email link' }));
  await screen.findByText(/Email link requested for/);
  expect(requests.find(({ url }) => url === '/auth/magic-link/request')?.data).toBe(JSON.stringify({
    email: registeredAccount.email, purpose: 'register',
  }));
  if (scenario === 'different') account = otherAccount;
  challenge = scenario === 'two-factor';
  newTab('/auth/verify?token=mail-token&purpose=register', <VerifyMagicLinkPage />);
  if (challenge) {
    const code = await screen.findByLabelText('Verification code');
    expect(navigation.replace).not.toHaveBeenCalled();
    fireEvent.change(code, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and continue' }));
  }
  await expectFormDescription(scenario === 'different' ? '' : text);
});

it.each(['matching', 'different', 'abandoned'] as const)('carries a password registration email into %s sign-in', async (scenario) => {
  const login = await startFromSearch();
  mount(login, <LoginForm />);
  const register = screen.getByRole('link', { name: 'Sign up' }).getAttribute('href')!;
  expect(register).not.toContain(marker);
  mount(register, <RegisterForm />);
  credentials(registeredAccount.email);
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'password123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
  await screen.findByText(/Account created. We sent a verification link/);
  const token = registeredAccount.id + ':1700000000:' + 'a'.repeat(64);
  newTab(`/auth/verify-email?token=${encodeURIComponent(token)}`, <VerifyEmailPage />);
  const signIn = (await screen.findByRole('link', { name: 'Sign in' })).getAttribute('href')!;
  expect(signIn).toBe(login);
  expect(useAuthStore.getState().isAuthenticated).toBe(false);
  expect(navigation.replace).not.toHaveBeenCalled();
  expect(requests.some(({ url }) => url === '/auth/login')).toBe(false);

  if (scenario === 'abandoned') {
    const cancel = screen.getByRole('link', { name: 'Cancel data request' });
    cancel.addEventListener('click', event => event.preventDefault(), { once: true });
    await act(async () => fireEvent.click(cancel));
  }
  if (scenario === 'different') account = otherAccount;
  mount(signIn, <LoginForm />);
  credentials(account.email);
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await expectFormDescription(scenario === 'matching' ? text : '');
});
