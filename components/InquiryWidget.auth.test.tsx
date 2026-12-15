// @vitest-environment jsdom

import { createContext, useContext, type AnchorHTMLAttributes } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import VerifyEmailPage from '@/app/auth/verify-email/page';
import LoginForm from '@/app/login/LoginForm';
import RegisterForm from '@/app/register/RegisterForm';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import InquiryWidget from './InquiryWidget';

const navigation = vi.hoisted(() => ({ replace: vi.fn(), link: vi.fn(), query: new URLSearchParams() }));
const otherTabQuery = createContext<URLSearchParams | null>(null);

vi.mock('next/navigation', () => ({
  useRouter: () => navigation,
  useSearchParams: () => useContext(otherTabQuery) ?? navigation.query,
}));

vi.mock('next/link', () => ({
  default: ({ onNavigate, prefetch: _prefetch, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    onNavigate?: (event: { preventDefault: () => void }) => void;
    prefetch?: boolean;
  }) => <a {...props} onClick={event => {
    event.preventDefault();
    if (props.target === '_blank') return;
    let allowed = true;
    onNavigate?.({ preventDefault: () => { allowed = false; } });
    if (allowed) navigation.link(props.href);
  }} />,
}));

vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/legal/VersionedTermsCopy', () => ({ default: () => null }));
vi.mock('@/hooks/useConversationPoll', () => ({ useConversationPoll: () => ({ updateSince: vi.fn() }) }));

const destination = '/listings/alpha';
const listingId = '239b1261-6ba3-4f15-a36d-06c9846bce25';
const buyerId = '6709eab7-df21-497c-959d-0ee7dca74fe7';
const otherBuyerId = '57abe5ad-f3bc-494a-990e-d3c33a77cd52';
const email = 'buyer@example.test';
const verifiedAt = '2026-12-15T08:30:24.184227Z';
const exact = '  Can I request other data sets? 🧪\n  ';
const registrationProfile = {
  id: buyerId, email, first_name: null, last_name: null, company_name: null,
  role: 'buyer', status: 'active', created_at: '2026-12-15T08:25:00Z',
  email_verified_at: null, totp_enabled: false, auth_methods: ['password'], primary_auth: 'password',
  sso_enforced: false, two_factor_setup_eligible: true, two_factor_setup_reason: null, two_factor_provider: null,
  seller_two_factor_satisfied: false, seller_binding_factor_readiness: null, reauth_method: 'password', is_test: false,
};
const passwordTokens = { access_token: 'synthetic-access-token', token_type: 'bearer' };
const reply = (config: InternalAxiosRequestConfig, data: unknown, status = 200) =>
  ({ config, data, status, statusText: '', headers: {} });

const transport = vi.fn<(config: InternalAxiosRequestConfig) => Promise<ReturnType<typeof reply>>>();
const inquiries = () => transport.mock.calls.map(([config]) => config).filter(config => config.url === '/conversations/');
const originalAdapter = api.defaults.adapter;

const listing = () => <InquiryWidget listingId={listingId} listingSlug="alpha" listingTitle="Synthetic listing" />;
const registerHref = `/register?redirect=${encodeURIComponent(destination)}`;
const loginHref = `/login?redirect=${encodeURIComponent(destination)}`;

function routeTo(href: string) {
  window.history.replaceState(null, '', href);
  navigation.query = new URLSearchParams(window.location.search);
}

function submitPasswordForm(registration = false) {
  fireEvent.change(screen.getByLabelText('Email', { exact: true }), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'synthetic-password' } });
  if (registration) {
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'synthetic-password' } });
  }
  fireEvent.submit(screen.getByLabelText('Password', { exact: true }).closest('form')!);
}

function chooseSignup() {
  const view = render(listing());
  fireEvent.change(screen.getByRole('textbox'), { target: { value: exact } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask the seller' }));
  const signup = within(screen.getByRole('group')).getByRole('link', { name: 'Create a free account' });
  fireEvent.click(signup);
  expect(navigation.link).toHaveBeenLastCalledWith(registerHref);
  routeTo(registerHref);
  view.rerender(<RegisterForm />);
  return view;
}

function openLogin(view: ReturnType<typeof render>) {
  fireEvent.click(screen.getByRole('link', { name: /^sign in$/i }));
  expect(navigation.link).toHaveBeenLastCalledWith(loginHref);
  routeTo(loginHref);
  view.rerender(<LoginForm />);
}

let profile: Record<string, unknown>;
let registration: (config: InternalAxiosRequestConfig) => ReturnType<typeof reply> | Promise<ReturnType<typeof reply>>;
let requireTwoFactor: boolean;
let profileGate: Promise<void> | undefined;

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  navigation.link.mockReset();
  navigation.replace.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  routeTo(destination);
  advanceAuthSessionOwner();
  useAuthStore.setState({ hydrated: true, isAuthenticated: false, token: null, user: null, pendingTwoFactor: null });
  profile = {
    ...registrationProfile, conversation_locale: 'en',
  };
  requireTwoFactor = false;
  profileGate = undefined;
  registration = config => reply(config, registrationProfile, 201);
  vi.spyOn(axios, 'post').mockRejectedValue(new Error('Unexpected refresh transport'));
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected allAI transport'); }));
  transport.mockReset().mockImplementation(async config => {
    switch (config.url) {
      case '/auth/register': return registration(config);
      case '/auth/verify-email?token=synthetic-verification':
        profile.email_verified_at = verifiedAt;
        return reply(config, { message: 'Your email is verified.' });
      case '/auth/login': return reply(config, requireTwoFactor
        ? { requires_2fa: true, pre_auth_token: 'synthetic-2fa-token', expires_in: 300 }
        : passwordTokens);
      case '/auth/2fa/verify': return reply(config, passwordTokens);
      case '/auth/me':
        await profileGate;
        return reply(config, profile);
      case '/auth/logout': return reply(config, null, 204);
      case '/connector-oauth/status': return reply(config, { enabled: false });
      case '/conversations/':
        return reply(config, { id: 'synthetic-inquiry', status: 'awaiting_seller', messages: [] }, 201);
      default: throw new Error('Unexpected API transport');
    }
  });
  api.defaults.adapter = transport;
});

afterEach(() => {
  cleanup();
  window.dispatchEvent(new Event('pagehide'));
  api.defaults.adapter = originalAdapter;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  'verified', 'verified with two-factor', 'null timestamp', 'missing timestamp', 'malformed timestamp',
  'wrong account', 'missing profile identity', 'missing registration identity',
] as const)('handles the real registration and current-profile wire shapes for %s', async scenario => {
  if (scenario === 'missing registration identity') {
    registration = config => reply(config, { email, role: 'buyer' }, 201);
  }
  const view = chooseSignup();
  submitPasswordForm(true);
  await screen.findByText(/open the verification link in another tab/i);
  expect(useAuthStore.getState().isAuthenticated).toBe(false);
  expect(inquiries()).toHaveLength(0);

  if (!['null timestamp', 'missing timestamp'].includes(scenario)) {
    const newTab = render(<otherTabQuery.Provider value={new URLSearchParams({ token: 'synthetic-verification' })}>
      <VerifyEmailPage />
    </otherTabQuery.Provider>);
    await within(newTab.container).findByText('Your email is verified.');
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    newTab.unmount();
  }
  if (scenario === 'missing timestamp') delete profile.email_verified_at;
  if (scenario === 'malformed timestamp') profile.email_verified_at = '1';
  if (scenario === 'wrong account') profile.id = otherBuyerId;
  if (scenario === 'missing profile identity') delete profile.id;
  requireTwoFactor = scenario === 'verified with two-factor';
  if (requireTwoFactor) {
    profile.totp_enabled = true;
    profile.two_factor_setup_eligible = false;
    profile.two_factor_setup_reason = 'two_factor_already_enabled';
    profile.reauth_method = 'totp';
  }
  let releaseProfile!: () => void;
  profileGate = new Promise<void>(resolve => { releaseProfile = resolve; });

  openLogin(view);
  submitPasswordForm();
  if (requireTwoFactor) {
    const code = await screen.findByLabelText('Verification code');
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(inquiries()).toHaveLength(0);
    fireEvent.change(code, { target: { value: '123456' } });
    fireEvent.submit(code.closest('form')!);
  }
  await waitFor(() => expect(transport.mock.calls.some(([config]) => config.url === '/auth/me')).toBe(true));
  expect(navigation.replace).not.toHaveBeenCalled();
  expect(inquiries()).toHaveLength(0);
  expect(transport.mock.calls.every(([config]) => !config.url?.includes('data sets') && !String(config.data).includes('data sets'))).toBe(true);
  await act(async () => releaseProfile());
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(destination));
  const me = transport.mock.calls.map(([config]) => config).find(config => config.url === '/auth/me');
  expect(me?.headers.Authorization).toBe(`Bearer ${passwordTokens.access_token}`);
  routeTo(destination);
  view.rerender(listing());
  expect(inquiries()).toHaveLength(0);
  const restored = screen.queryByText('Question for the seller');
  if (scenario === 'verified' || requireTwoFactor) {
    expect(restored?.parentElement?.textContent).toContain(exact);
    fireEvent.click(within(restored!.parentElement!).getByRole('button', { name: 'Send to seller' }));
    await waitFor(() => expect(inquiries()).toHaveLength(1));
    expect(JSON.parse(inquiries()[0].data)).toEqual({ listing_id: listingId, question: exact, request_seller: true });
    await screen.findByText('Your Inquiry');
  } else {
    expect(restored).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send to seller' })).toBeNull();
  }
});

it.each([false, true])('supports deliberate existing-account sign-in after choosing signup (duplicate email %s)', async duplicate => {
  profile = { ...profile, id: otherBuyerId, email_verified_at: verifiedAt };
  if (duplicate) registration = config => {
    throw new AxiosError('Duplicate email', undefined, config, undefined, reply(config, { detail: 'Email already registered' }, 400));
  };
  const view = chooseSignup();
  if (duplicate) {
    submitPasswordForm(true);
    await screen.findByText('Email already registered');
  }
  fireEvent.click(screen.getByRole('link', { name: 'Fees and terms' }));
  openLogin(view);
  submitPasswordForm();
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(destination));
  routeTo(destination);
  view.rerender(listing());
  expect(screen.getByText('Question for the seller').parentElement?.textContent).toContain(exact);
  expect(inquiries()).toHaveLength(0);
});

it.each(['back', 'signout', 'unrelated login'] as const)('retires a pending registration draft on %s', async event => {
  let resolveRegistration!: (response: ReturnType<typeof reply>) => void;
  const pending = new Promise<ReturnType<typeof reply>>(resolve => { resolveRegistration = resolve; });
  registration = () => pending;
  const view = chooseSignup();
  const staleSwitch = screen.getByRole('link', { name: 'Sign in' });
  submitPasswordForm(true);
  expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
  expect(navigation.link).toHaveBeenCalledTimes(1);
  fireEvent.click(staleSwitch);
  expect(navigation.link).toHaveBeenCalledTimes(1);
  if (event === 'signout') await act(async () => useAuthStore.getState().logout());
  if (event === 'unrelated login') await act(async () => useAuthStore.getState().login(email, 'synthetic-password'));
  routeTo(destination);
  if (event === 'back') window.dispatchEvent(new PopStateEvent('popstate'));
  view.rerender(listing());
  const config = transport.mock.calls.find(([config]) => config.url === '/auth/register')![0];
  await act(async () => resolveRegistration(reply(config, registrationProfile, 201)));
  expect(screen.queryByText('Question for the seller')).toBeNull();
  expect(inquiries()).toHaveLength(0);
});
