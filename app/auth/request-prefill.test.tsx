// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { api } from '@/api/client';
import { useAuthStore } from '@/store/auth';
import { prepareRequestIntent } from '@/lib/request-auth-return';
import { connectorRequestPath, initiateConnectorContinuation, saveConnectorContinuation, setConnectorStatus } from '@/lib/aim-data-continuation';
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
const secondText = 'Different query & ANOTHER-PREFILL-MARKER';
const registeredAccount = { id: '50aacef5-a9ea-4fd8-86c1-019d71751a80', email: 'new@example.test' };
const otherAccount = { id: 'another-buyer', email: 'other@example.test' };
const tokenResponse = { access_token: crypto.randomUUID(), token_type: 'bearer' };
const originalAdapter = api.defaults.adapter;
const requests: InternalAxiosRequestConfig[] = [];
let account = registeredAccount;
let challenge = false;
let magicRequestFails = false;
let magicResponse: Promise<void> | undefined;
let rejectedPasswordEmail = '';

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

async function startFromSearch(query = text) {
  mount(requestPrefillHref(query), <NewDataRequestPage />);
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledOnce());
  const login = latestDestination();
  expect(new URL(login, location.origin).searchParams.get('redirect')).toBe(form);
  expect(login).not.toContain(encodeURIComponent(query));
  expect(window.location.hash).toBe('');
  return login;
}

function credentials(email: string, password = 'password123') {
  fireEvent.change(screen.getByLabelText('Email', { exact: true }), { target: { value: email } });
  if (screen.queryByLabelText('Password', { exact: true })) {
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: password } });
  }
}

async function sendMagicLink(email: string) {
  submitMagicLink(email);
  await screen.findByText(/Email link requested for/);
}

function submitMagicLink(email: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Use an email link' }));
  credentials(email);
  fireEvent.click(screen.getByRole('button', { name: 'Send email link' }));
}

function resetAuth() {
  useAuthStore.setState({ user: null, token: null, isAuthenticated: false, hydrated: true, isLoading: false, pendingTwoFactor: null });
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
  magicRequestFails = false;
  magicResponse = undefined;
  rejectedPasswordEmail = '';
  resetAuth();
  vi.stubGlobal('navigator', Object.create(navigator, {
    locks: { value: { request: async (_name: string, callback: () => unknown) => callback() } },
  }));
  api.defaults.adapter = async (config) => {
    requests.push(config);
    if (config.url === '/auth/login' && JSON.parse(config.data).email === rejectedPasswordEmail) {
      throw new AxiosError('Invalid credentials', undefined, config, undefined, {
        data: null, status: 401, statusText: 'Unauthorized', headers: {}, config,
      });
    }
    let data: unknown;
    switch (config.url?.split('?')[0]) {
      case '/auth/register': data = registeredAccount; break;
      case '/auth/verify-email': data = { message: 'Email verified successfully' }; break;
      case '/auth/magic-link/request':
        await magicResponse;
        if (magicRequestFails) throw new AxiosError('Rate limited', undefined, config, undefined, {
          data: null, status: 429, statusText: 'Too Many Requests', headers: {}, config,
        });
        data = { message: 'If an account exists, a magic link has been sent' };
        break;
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
  vi.unstubAllGlobals();
  api.defaults.adapter = originalAdapter;
  for (const { url, headers, data, params } of requests) {
    expect(url).not.toMatch(/\/requests(?:$|\/)/);
    const request = JSON.stringify({ url, headers, data, params });
    expect(request).not.toContain(marker);
    expect(request).not.toContain('ANOTHER-PREFILL-MARKER');
  }
});

it('restores a matching password login only after authentication succeeds', async () => {
  mount(await startFromSearch(), <LoginForm />);
  credentials(account.email);
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await expectFormDescription(text);
  expect(requests.find(({ url }) => url === '/auth/login')?.data).toBe(JSON.stringify({ email: account.email, password: 'password123' }));
});

it('restores once after a failed password login with a mistyped email', async () => {
  mount(await startFromSearch(), <LoginForm />);
  rejectedPasswordEmail = 'typo@example.test';
  credentials(rejectedPasswordEmail);
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await screen.findByText('Login failed. Please check your credentials.');
  expect(navigation.replace).not.toHaveBeenCalled();

  credentials(registeredAccount.email);
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await expectFormDescription(text);
});

it.each(['google', 'github'] as const)('uses the existing %s nonce and leaves provider state and requests free of the intent', async (provider) => {
  const login = await startFromSearch();
  navigation.provider = provider;
  const ref = new URL(login, location.origin).searchParams.get('request_intent')!;
  sessionStorage.setItem('oauth_nonce', 'browser-nonce');
  await prepareRequestIntent(ref, 'oauth', { email: account.email, nonce: 'browser-nonce' });
  challenge = provider === 'github';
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

it('keeps the magic-link prefill bound while the request is pending and a duplicated tab signs in with OAuth', async () => {
  const response = new AbortController();
  magicResponse = new Promise(resolve => response.signal.addEventListener('abort', () => resolve(), { once: true }));
  const login = await startFromSearch();
  mount(login, <LoginForm />);
  submitMagicLink(registeredAccount.email);
  await waitFor(() => expect(requests.some(({ url }) => url === '/auth/magic-link/request')).toBe(true));

  try {
    // Remount the login document with the sessionStorage copied by tab duplication.
    mount(login, <LoginForm />);
    expect(screen.getByLabelText('Email', { exact: true })).toHaveProperty('value', '');
    fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));
    await waitFor(() => expect(sessionStorage.getItem('oauth_nonce')).toBe('browser-nonce'));
    account = otherAccount;
    navigation.provider = 'google';
    mount('/auth/oauth/google/callback?code=provider-code&state=provider-state', <OAuthCallbackPage />);
    await expectFormDescription('');
  } finally {
    await act(async () => response.abort());
  }

  cleanup();
  resetAuth();
  account = registeredAccount;
  newTab('/auth/verify?token=link-a&purpose=login', <VerifyMagicLinkPage />);
  await expectFormDescription(text);
});

it.each(['A then B', 'B then A'])('keeps prefill and ordinary email continuations separate in callback order %s', async (order) => {
  const ordinary = '/requests/ordinary';
  mount('/login?redirect=' + encodeURIComponent(ordinary), <LoginForm />);
  await sendMagicLink(otherAccount.email);
  mount(await startFromSearch(), <LoginForm />);
  await sendMagicLink(registeredAccount.email);

  const attempts = [
    { user: registeredAccount, token: 'prefill-link', destination: form },
    { user: otherAccount, token: 'ordinary-link', destination: ordinary },
  ];
  if (order === 'B then A') attempts.reverse();
  for (const { user, token, destination } of attempts) {
    cleanup();
    resetAuth();
    account = user;
    newTab(`/auth/verify?token=${token}&purpose=login`, <VerifyMagicLinkPage />);
    if (destination === form) await expectFormDescription(text);
    else await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(ordinary));
  }
});

it.each(['matching', 'different', 'two-factor'] as const)('resumes a magic link in a new tab for %s sign-in', async (scenario) => {
  mount(await startFromSearch(), <LoginForm />);
  await sendMagicLink(registeredAccount.email);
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
  if (scenario === 'different') {
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith('/listings'));
    mount(form, <NewDataRequestPage />);
    expect(screen.getByLabelText('Description')).toHaveProperty('value', '');
  } else {
    await expectFormDescription(text);
  }
});

it.each(['A then B', 'B then A'])('restores overlapping magic links for two accounts in callback order %s', async (order) => {
  mount(await startFromSearch(), <LoginForm />);
  await sendMagicLink(registeredAccount.email);
  if (order === 'B then A') sessionStorage.clear();
  mount(await startFromSearch(secondText), <LoginForm />);
  await sendMagicLink(otherAccount.email);

  const attempts = [
    { user: registeredAccount, token: 'link-a', query: text },
    { user: otherAccount, token: 'link-b', query: secondText },
  ];
  if (order === 'B then A') attempts.reverse();
  for (const { user, token, query } of attempts) {
    cleanup();
    resetAuth();
    account = user;
    newTab(`/auth/verify?token=${token}&purpose=login`, <VerifyMagicLinkPage />);
    await expectFormDescription(query);
  }
});

it('preserves an initiated connector when an unrelated magic link lands during a pending prefill', async () => {
  mount(await startFromSearch(), <LoginForm />);
  await sendMagicLink(registeredAccount.email);
  const connector = connectorRequestPath('a'.repeat(43));
  setConnectorStatus(true);
  saveConnectorContinuation(connector);
  expect(initiateConnectorContinuation(connector)).toBe(true);
  account = otherAccount;
  newTab('/auth/verify?token=unrelated-link&purpose=login', <VerifyMagicLinkPage />);
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(connector));
});

it('preserves another account’s magic intent when a callback abandons two-factor verification', async () => {
  mount(await startFromSearch(), <LoginForm />);
  await sendMagicLink(registeredAccount.email);
  challenge = true;
  account = otherAccount;
  newTab('/auth/verify?token=unrelated-link&purpose=login', <VerifyMagicLinkPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel sign-in' }));
  expect(navigation.replace).toHaveBeenCalledExactlyOnceWith('/listings');
  challenge = false;
  account = registeredAccount;
  newTab('/auth/verify?token=matching-link&purpose=login', <VerifyMagicLinkPage />);
  await expectFormDescription(text);
});

it('keeps the original prefill when a rate-limited magic-link request is retried', async () => {
  mount(await startFromSearch(), <LoginForm />);
  magicRequestFails = true;
  fireEvent.click(screen.getByRole('button', { name: 'Use an email link' }));
  credentials(account.email);
  fireEvent.click(screen.getByRole('button', { name: 'Send email link' }));
  await screen.findByText('Too many requests. Try again in a minute.');
  magicRequestFails = false;
  fireEvent.click(screen.getByRole('button', { name: 'Send email link' }));
  await screen.findByText(/Email link requested for/);
  newTab('/auth/verify?token=retry-link&purpose=login', <VerifyMagicLinkPage />);
  await expectFormDescription(text);
});

it('allows an authenticated redirect after the password challenge expires', async () => {
  mount(await startFromSearch(), <LoginForm />);
  challenge = true;
  credentials(account.email);
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await screen.findByLabelText('Verification code');
  act(() => {
    const pending = useAuthStore.getState().pendingTwoFactor!;
    useAuthStore.setState({ pendingTwoFactor: { ...pending, expiresAt: 0 } });
  });
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/login?error=two_factor_expired'));
  navigation.replace.mockClear();
  act(() => useAuthStore.setState({ isAuthenticated: true, user: account as ReturnType<typeof useAuthStore.getState>['user'] }));
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(form));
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
