// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { InternalAxiosRequestConfig } from 'axios';
import { api } from '@/api/client';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import { requestPrefillHref } from '@/lib/request-prefill';
import { saveRequestAuthReturn } from '@/lib/request-auth-return';
import RequestPrefillBoundary from '@/components/RequestPrefillBoundary';
import NewDataRequestPage from '@/app/requests/new/page';
import LoginForm from '@/app/login/LoginForm';
import RegisterForm from '@/app/register/RegisterForm';
import OAuthCallbackPage from './oauth/[provider]/callback/page';
import VerifyEmailPage from './verify-email/page';
import VerifyMagicLinkPage from './verify/page';

const navigation = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), params: new URLSearchParams() }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => navigation.params,
  useRouter: () => navigation,
  usePathname: () => location.pathname,
  useParams: () => ({ provider: 'google' }),
}));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/legal/VersionedTermsCopy', () => ({ default: () => null }));

const form = '/requests/new';
const signIn = '/login?redirect=%2Frequests%2Fnew';
const register = '/register?redirect=%2Frequests%2Fnew';
const text = 'LiDAR & PRIVATE-PREFILL-MARKER %2F';
const storageKey = 'request_prefill';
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
const otherAccount: User = { ...account, id: 'other-buyer', email: 'other@example.test' };
const originalAdapter = api.defaults.adapter;
const requests: InternalAxiosRequestConfig[] = [];
let meGate: Promise<void> | undefined;

function mount(path: string, page?: React.ReactElement) {
  cleanup();
  window.history.replaceState(null, '', path);
  navigation.params = new URLSearchParams(window.location.search);
  navigation.replace.mockClear();
  return render(<><RequestPrefillBoundary />{page}</>);
}

function resetAuth() {
  useAuthStore.setState({
    user: null, token: null, isAuthenticated: false, hydrated: true, isLoading: false, pendingTwoFactor: null,
  });
}

async function startFromSearch() {
  mount(requestPrefillHref(text), <NewDataRequestPage />);
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(signIn));
  expect(window.location.hash).toBe('');
  expect(sessionStorage.getItem(storageKey)).toContain(text);
  expect(Object.keys(sessionStorage)).toEqual([storageKey]);
  expect(Object.values(localStorage).join('')).not.toContain('PRIVATE-PREFILL-MARKER');
}

function credentials() {
  fireEvent.change(screen.getByLabelText('Email', { exact: true }), { target: { value: account.email } });
  fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'password123' } });
}

function submitPassword() {
  credentials();
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
}

function expectDescription(expected: string) {
  mount(form, <NewDataRequestPage />);
  expect(screen.getByLabelText('Description')).toHaveProperty('value', expected);
  expect(sessionStorage.getItem(storageKey)).toBeNull();
}

async function expectRestoreOnce() {
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(form));
  expectDescription(text);
  expectDescription('');
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  requests.length = 0;
  meGate = undefined;
  resetAuth();
  api.defaults.adapter = async (config) => {
    requests.push(config);
    let data: unknown;
    switch (config.url?.split('?')[0]) {
      case '/auth/register': data = account; break;
      case '/auth/verify-email': data = { message: 'Your email is verified.' }; break;
      case '/auth/magic-link/request': data = { message: 'Magic link requested' }; break;
      case '/auth/oauth/google/authorize':
        data = { nonce: 'browser-nonce', authorization_url: '#provider-redirect' }; break;
      case '/auth/login':
      case '/auth/magic-link/verify':
      case '/auth/oauth/google/callback':
        data = { access_token: 'fixture-token', token_type: 'bearer' }; break;
      case '/auth/me': await meGate; data = account; break;
      case '/auth/logout': data = {}; break;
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
    expect(JSON.stringify({ url, headers, data, params })).not.toContain('PRIVATE-PREFILL-MARKER');
  }
});

it('restores a guest query once after password login in the request tab', async () => {
  await startFromSearch();
  mount(signIn, <LoginForm />);
  submitPassword();
  await expectRestoreOnce();
});

it('restores after the request page opens while the password account lookup is pending', async () => {
  let finishLookup!: () => void;
  meGate = new Promise((resolve) => { finishLookup = resolve; });
  await startFromSearch();
  mount(signIn, <LoginForm />);
  submitPassword();
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(form));
  mount(form, <NewDataRequestPage />);
  expect(screen.queryByLabelText('Description')).toBeNull();

  await act(async () => finishLookup());
  expect(screen.getByLabelText('Description')).toHaveProperty('value', text);
  expectDescription('');
});

it('restores once after OAuth returns to the request tab and preserves the ordinary OAuth return slot', async () => {
  await startFromSearch();
  saveRequestAuthReturn('oauth', '/requests/ordinary');
  const ordinary = sessionStorage.getItem('request_auth_return');
  mount(signIn, <LoginForm />);
  fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));
  await waitFor(() => expect(window.location.hash).toBe('#provider-redirect'));
  act(() => window.dispatchEvent(new Event('pagehide')));
  mount('/auth/oauth/google/callback?code=provider-code&state=provider-state', <OAuthCallbackPage />);
  await expectRestoreOnce();

  expect(sessionStorage.getItem('request_auth_return')).toBe(ordinary);
  expect(requests.find(({ url }) => url === '/auth/oauth/google/callback')?.data).toBe(JSON.stringify({
    code: 'provider-code', state: 'provider-state', nonce: 'browser-nonce',
  }));
});

it('restores once after same-tab password registration, verification and login', async () => {
  await startFromSearch();
  mount(register, <RegisterForm />);
  credentials();
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'password123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
  await screen.findByText(/We sent a verification link/);
  act(() => window.dispatchEvent(new Event('pagehide')));
  mount('/auth/verify-email?token=verified-token', <VerifyEmailPage />);
  const link = await screen.findByRole('link', { name: 'Sign in' });
  expect(link.getAttribute('href')).toBe(signIn);
  mount(signIn, <LoginForm />);
  submitPassword();
  await expectRestoreOnce();
});

it.each(['same', 'new'])('keeps the query out of a magic-link callback in the %s tab', async (tab) => {
  await startFromSearch();
  if (tab === 'new') sessionStorage.clear();
  mount('/auth/verify?token=magic-token', <VerifyMagicLinkPage />);
  await waitFor(() => expect(navigation.replace).toHaveBeenCalled());
  expectDescription('');
});

it('clears the query before sending an email sign-in link and leaves shared continuation storage alone', async () => {
  await startFromSearch();
  saveRequestAuthReturn('email', '/requests/ordinary');
  const ordinary = localStorage.getItem('request_auth_return');
  mount(signIn, <LoginForm />);
  fireEvent.click(screen.getByRole('button', { name: 'Use an email link' }));
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: account.email } });
  fireEvent.click(screen.getByRole('button', { name: 'Send email link' }));
  await screen.findByText(/Email link requested for/);
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  expect(localStorage.getItem('request_auth_return')).toBe(ordinary);
});

it('strips a prefill fragment supplied in an inbound auth redirect before passing the destination on', () => {
  const request = '/requests/new?source=search' + requestPrefillHref(text).slice(form.length);
  mount('/login?redirect=' + encodeURIComponent(request), <LoginForm />);
  expect(screen.getByRole('link', { name: /sign up/i }).getAttribute('href')).toBe(register);
});

it('opens an email verification in a fresh tab without the request return', async () => {
  await startFromSearch();
  sessionStorage.clear();
  mount('/auth/verify-email?token=verified-token', <VerifyEmailPage />);
  expect((await screen.findByRole('link', { name: 'Sign in' })).getAttribute('href')).toBe('/login');
  mount('/login', <LoginForm />);
  submitPassword();
  await waitFor(() => expect(useAuthStore.getState().user).toEqual(account));
  expectDescription('');
});

it('leaves a duplicate blank when another tab restored and the duplicate only has the copied record', async () => {
  await startFromSearch();
  const pending = sessionStorage.getItem(storageKey);
  mount(signIn, <LoginForm />);
  submitPassword();
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(form));
  const copy = sessionStorage.getItem(storageKey)!;
  expect(copy).toBe(pending);
  await expectRestoreOnce();

  // A browser duplicate can copy this entry. Another tab's completion
  // is never written to storage, so a hydrated account still gets a blank form.
  sessionStorage.setItem(storageKey, copy);
  expectDescription('');
});

it('clears the pending query when the guest leaves the request flow', async () => {
  await startFromSearch();
  mount('/listings');
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  mount(signIn, <LoginForm />);
  submitPassword();
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(form));
  expectDescription('');
});

it.each(['account switch', 'sign-out'])('drops an unconsumed prefill on %s', async (change) => {
  await startFromSearch();
  mount(signIn, <LoginForm />);
  submitPassword();
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(form));
  expect(sessionStorage.getItem(storageKey)).toContain(text);
  if (change === 'sign-out') {
    await act(() => useAuthStore.getState().logout());
    act(() => useAuthStore.setState({ user: account, token: 'new-token', isAuthenticated: true }));
  } else {
    act(() => useAuthStore.setState({ user: otherAccount }));
  }
  expectDescription('');
});
