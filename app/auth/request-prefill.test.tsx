// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  requests.length = 0;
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
