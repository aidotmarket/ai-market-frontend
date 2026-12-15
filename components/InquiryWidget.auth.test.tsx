// @vitest-environment jsdom

import { createContext, useContext, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const navigation = vi.hoisted(() => ({ replace: vi.fn(), link: vi.fn(), query: new URLSearchParams() }));
const tabRoute = createContext<URL | null>(null);

vi.mock('next/navigation', () => ({
  useRouter: () => navigation,
  useSearchParams: () => useContext(tabRoute)?.searchParams ?? navigation.query,
  usePathname: () => useContext(tabRoute)?.pathname ?? window.location.pathname,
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

vi.mock('@/components/Toast', () => ({
  ToastProvider: ({ children }: { children: ReactNode }) => children,
  useToast: () => ({ toast: vi.fn() }),
}));
vi.mock('@/components/Layout', () => ({ Layout: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/PendingProfileChanges', () => ({ PendingProfileChanges: () => null }));
vi.mock('@/components/allai/AllAIFab', () => ({ default: () => null }));
vi.mock('@/components/allai/AllAIPanel', () => ({ default: () => null }));
vi.mock('@/components/legal/VersionedTermsCopy', () => ({ default: () => null }));
vi.mock('@/hooks/useConversationPoll', () => ({ useConversationPoll: () => ({ updateSince: vi.fn() }) }));

const destination = '/listings/alpha';
const listingId = '239b1261-6ba3-4f15-a36d-06c9846bce25';
const buyerId = '6709eab7-df21-497c-959d-0ee7dca74fe7';
const otherBuyerId = '57abe5ad-f3bc-494a-990e-d3c33a77cd52';
const email = 'buyer@example.test';
const verifiedAt = '2026-12-15T08:30:24.184227Z';
const exact = '  Can I request other data sets? 🧪\n  ';
const fullDataSet = '  How do I get a full data set \n';
const independentEdit = ' An independent edit before auth 🧪 ';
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
class TabChannel {
  static open = new Set<TabChannel>();
  onmessage?: (event: MessageEvent) => void;

  constructor(private name: string) { TabChannel.open.add(this); }

  postMessage(data: unknown) {
    for (const peer of TabChannel.open) {
      if (peer === this || peer.name !== this.name) continue;
      const event = new MessageEvent('message', { data: structuredClone(data) });
      queueMicrotask(() => { if (TabChannel.open.has(peer)) peer.onmessage?.(event); });
    }
  }

  close() { TabChannel.open.delete(this); }
}

async function loadTab() {
  // Each root has its own module state just as two documents have separate JS realms.
  vi.resetModules();
  const { api } = await import('@/api/client');
  api.defaults.adapter = transport;
  return {
    ...(await import('@/store/auth')),
    ...(await import('@/lib/auth-session-owner')),
    ...(await import('@/components/SupportPrivateBoundary')),
    InquiryWidget: (await import('./InquiryWidget')).default,
    RegisterForm: (await import('@/app/register/RegisterForm')).default,
    LoginForm: (await import('@/app/login/LoginForm')).default,
    VerifyEmailPage: (await import('@/app/auth/verify-email/page')).default,
  };
}

let original: Awaited<ReturnType<typeof loadTab>>;

function originalPage(children: ReactNode) {
  return <original.SupportPrivateBoundary>{children}</original.SupportPrivateBoundary>;
}

async function mountOtherTab(href: string) {
  const other = await loadTab();
  expect(other.useAuthStore).not.toBe(original.useAuthStore);
  expect(other.useAuthStore.getState().hydrated).toBe(false);
  const view = render(<tabRoute.Provider value={new URL(href, window.location.origin)}>
    <other.SupportPrivateBoundary>
      {href.startsWith('/auth/verify-email') ? <other.VerifyEmailPage /> : <p>Fees and terms</p>}
    </other.SupportPrivateBoundary>
  </tabRoute.Provider>);
  await waitFor(() => expect(other.useAuthStore.getState()).toMatchObject({ hydrated: true, isAuthenticated: false }));
  expect(TabChannel.open.size).toBe(2);
  return { ...other, view };
}

const listing = (recipient = listingId) => originalPage(
  <original.InquiryWidget listingId={recipient} listingSlug="alpha" listingTitle="Synthetic listing" />,
);
const registerHref = `/register?redirect=${encodeURIComponent(destination)}`;
const loginHref = `/login?redirect=${encodeURIComponent(destination)}`;

function routeTo(href: string) {
  window.history.replaceState(null, '', href);
  navigation.query = new URLSearchParams(window.location.search);
}

function submitPasswordForm(registration = false, password = 'synthetic-password') {
  fireEvent.change(screen.getByLabelText('Email', { exact: true }), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: password } });
  if (registration) {
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'synthetic-password' } });
  }
  fireEvent.submit(screen.getByLabelText('Password', { exact: true }).closest('form')!);
}

async function chooseAuth(entry: 'Create a free account' | 'Sign in', question = exact) {
  const view = render(listing());
  await waitFor(() => expect(original.useAuthStore.getState().hydrated).toBe(true));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: question } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));
  await screen.findByText('Synthetic listing answer');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: independentEdit } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Ask the seller' })[0]);
  const link = within(screen.getByRole('group')).getByRole('link', { name: entry });
  expect(screen.getByRole('group').textContent).toContain(question);
  fireEvent.click(link);
  const href = entry === 'Sign in' ? loginHref : registerHref;
  expect(navigation.link).toHaveBeenLastCalledWith(href);
  routeTo(href);
  view.rerender(originalPage(entry === 'Sign in' ? <original.LoginForm /> : <original.RegisterForm />));
  return view;
}

function openLogin(view: ReturnType<typeof render>) {
  fireEvent.click(within(view.container).getByRole('link', { name: /^sign in$/i }));
  expect(navigation.link).toHaveBeenLastCalledWith(loginHref);
  routeTo(loginHref);
  view.rerender(originalPage(<original.LoginForm />));
}

let profile: Record<string, unknown>;
let registration: (config: InternalAxiosRequestConfig) => ReturnType<typeof reply> | Promise<ReturnType<typeof reply>>;
let requireTwoFactor: boolean;
let profileGate: Promise<void> | undefined;

beforeEach(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  navigation.link.mockReset();
  navigation.replace.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  routeTo(destination);
  vi.stubGlobal('BroadcastChannel', TabChannel);
  profile = {
    ...registrationProfile, conversation_locale: 'en',
  };
  requireTwoFactor = false;
  profileGate = undefined;
  registration = config => reply(config, registrationProfile, 201);
  vi.spyOn(axios, 'post').mockImplementation(async (url: string) => {
    expect(url).toMatch(/\/auth\/refresh$/);
    throw new AxiosError('Missing refresh cookie', undefined, undefined, undefined, {
      status: 401, data: { detail: 'Refresh token required' },
      statusText: '', headers: {}, config: {} as InternalAxiosRequestConfig,
    });
  });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/anonymous/status')) {
      return Response.json({ available: false, cache_seconds: 60, supported_locales: [] });
    }
    if (url.endsWith('/anonymous/session')) return Response.json({ session_id: 'synthetic-allai-session' });
    if (url.endsWith('/anonymous/message')) {
      return new Response('data: {"type":"answer","text":"Synthetic listing answer"}\n\nevent: done\ndata: {"outcome":"answer"}\n\n');
    }
    throw new Error('Unexpected allAI transport');
  }));
  transport.mockReset().mockImplementation(async config => {
    switch (config.url) {
      case '/auth/register': return registration(config);
      case '/auth/verify-email?token=synthetic-verification':
        profile.email_verified_at = verifiedAt;
        return reply(config, { message: 'Your email is verified.' });
      case '/auth/login':
        if (JSON.parse(config.data).password !== 'synthetic-password') {
          throw new AxiosError('Wrong password', undefined, config, undefined,
            reply(config, { detail: 'Incorrect email or password' }, 401));
        }
        return reply(config, requireTwoFactor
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
  original = await loadTab();
});

afterEach(() => {
  cleanup();
  window.dispatchEvent(new Event('pagehide'));
  TabChannel.open.clear();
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
  const view = await chooseAuth('Create a free account');
  submitPasswordForm(true);
  await screen.findByText(/open the verification link in another tab/i);
  expect(original.useAuthStore.getState().isAuthenticated).toBe(false);
  expect(inquiries()).toHaveLength(0);

  if (!['null timestamp', 'missing timestamp'].includes(scenario)) {
    const owner = original.authSessionOwner();
    const other = await mountOtherTab('/auth/verify-email?token=synthetic-verification');
    await within(other.view.container).findByText('Your email is verified.');
    expect(original.authSessionOwner()).toBe(owner);
    expect(original.useAuthStore.getState().isAuthenticated).toBe(false);
    expect(inquiries()).toHaveLength(0);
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
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(independentEdit);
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
  const view = await chooseAuth('Create a free account');
  if (duplicate) {
    submitPasswordForm(true);
    await screen.findByText('Email already registered');
  }
  const terms = screen.getByRole('link', { name: 'Fees and terms' });
  expect(terms.getAttribute('target')).toBe('_blank');
  const owner = original.authSessionOwner();
  const other = await mountOtherTab(terms.getAttribute('href')!);
  expect(axios.post).toHaveBeenCalledTimes(2);
  await act(async () => {
    await expect(other.useAuthStore.getState().login(email, 'synthetic-wrong-password'))
      .rejects.toMatchObject({ response: { status: 401 } });
  });
  expect(original.authSessionOwner()).toBe(owner);
  openLogin(view);
  submitPasswordForm();
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(destination));
  routeTo(destination);
  view.rerender(listing());
  expect(screen.getByText('Question for the seller').parentElement?.textContent).toContain(exact);
  expect(inquiries()).toHaveLength(0);
});

it.each([
  'How do I get a full data set', 'Can I request other data sets?', fullDataSet,
])('restores the selected question after a wrong password and an explicit retry (%j)', async question => {
  const view = await chooseAuth('Sign in', question);
  submitPasswordForm(false, 'synthetic-wrong-password');
  await screen.findByText('Incorrect email or password');
  expect(axios.post).toHaveBeenCalledTimes(1); // Initial hydration only.
  expect(navigation.replace).not.toHaveBeenCalled();
  expect(inquiries()).toHaveLength(0);
  submitPasswordForm();
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(destination));
  routeTo(destination);
  view.rerender(listing());
  const restored = screen.getByText('Question for the seller').parentElement!;
  expect(restored.textContent).toContain(question);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(independentEdit);
  expect(inquiries()).toHaveLength(0);
  fireEvent.click(within(restored).getByRole('button', { name: 'Send to seller' }));
  await waitFor(() => expect(inquiries()).toHaveLength(1));
  expect(JSON.parse(inquiries()[0].data)).toEqual({ listing_id: listingId, question, request_seller: true });
});

it.each(['network', 408, 503] as const)('explains why a staged question was cleared after an ambiguous registration failure (%s)', async failure => {
  registration = config => {
    if (failure === 'network') throw new AxiosError('Offline registration failure', undefined, config);
    throw new AxiosError('Ambiguous registration failure', undefined, config, undefined, reply(config, {}, failure));
  };
  const view = await chooseAuth('Create a free account');
  submitPasswordForm(true);
  const notice = await screen.findByText(/We cleared your saved question/);
  registration = config => reply(config, registrationProfile, 201);
  submitPasswordForm(true);
  await screen.findByText(/open the verification link in another tab/i);
  expect(notice.isConnected).toBe(true);
  const other = await mountOtherTab('/auth/verify-email?token=synthetic-verification');
  await within(other.view.container).findByText('Your email is verified.');
  openLogin(view);
  submitPasswordForm();
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(destination));
  routeTo(destination);
  view.rerender(listing());
  expect(screen.queryByText('Question for the seller')).toBeNull();
  expect(inquiries()).toHaveLength(0);
});

it.each(['logout', 'unrelated login', 'known session loss'] as const)('retires the original draft after a second-tab %s', async event => {
  const view = await chooseAuth('Sign in');
  const other = await mountOtherTab('/legal/terms');
  const before = original.authSessionOwner();
  await act(async () => {
    if (event === 'logout') await other.useAuthStore.getState().logout();
    else if (event === 'unrelated login') {
      profile = { ...profile, id: otherBuyerId };
      await other.useAuthStore.getState().login(email, 'synthetic-password');
    } else {
      other.useAuthStore.setState({ token: passwordTokens.access_token, isAuthenticated: true });
      await other.useAuthStore.getState().hydrate();
    }
  });
  expect(original.authSessionOwner()).toBeGreaterThan(before);
  expect(original.useAuthStore.getState().isAuthenticated).toBe(false);
  submitPasswordForm();
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(destination));
  routeTo(destination);
  view.rerender(listing());
  expect(screen.queryByText('Question for the seller')).toBeNull();
  expect(inquiries()).toHaveLength(0);
});

it.each(['expiry', 'different recipient', 'cancellation'] as const)('prevents a send after %s', async event => {
  const view = await chooseAuth('Sign in');
  if (event === 'expiry') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60 * 1000);
  submitPasswordForm();
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(destination));
  routeTo(destination);
  view.rerender(listing(event === 'different recipient' ? 'synthetic-replacement-listing' : listingId));
  if (event === 'cancellation') {
    const restored = screen.getByText('Question for the seller').parentElement!;
    fireEvent.click(within(restored).getByRole('button', { name: 'Cancel' }));
  }
  expect(screen.queryByText('Question for the seller')).toBeNull();
  expect(inquiries()).toHaveLength(0);
});

it.each(['back', 'signout', 'unrelated login'] as const)('retires a pending registration draft on %s', async event => {
  let resolveRegistration!: (response: ReturnType<typeof reply>) => void;
  const pending = new Promise<ReturnType<typeof reply>>(resolve => { resolveRegistration = resolve; });
  registration = () => pending;
  const view = await chooseAuth('Create a free account');
  const staleSwitch = screen.getByRole('link', { name: 'Sign in' });
  submitPasswordForm(true);
  expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
  expect(navigation.link).toHaveBeenCalledTimes(1);
  fireEvent.click(staleSwitch);
  expect(navigation.link).toHaveBeenCalledTimes(1);
  if (event === 'signout') await act(async () => original.useAuthStore.getState().logout());
  if (event === 'unrelated login') await act(async () => original.useAuthStore.getState().login(email, 'synthetic-password'));
  routeTo(destination);
  if (event === 'back') window.dispatchEvent(new PopStateEvent('popstate'));
  view.rerender(listing());
  const config = transport.mock.calls.find(([config]) => config.url === '/auth/register')![0];
  await act(async () => resolveRegistration(reply(config, registrationProfile, 201)));
  expect(screen.queryByText('Question for the seller')).toBeNull();
  expect(inquiries()).toHaveLength(0);
});
