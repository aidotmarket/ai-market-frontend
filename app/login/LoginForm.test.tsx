// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://market.example.test/"}
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
let LoginForm: typeof import('./LoginForm').default;
let OAuthButtons: typeof import('@/components/OAuthButtons').default;
let AuthorizationPage: typeof import('@/app/oauth/authorize/page').default;
import { oauthAuthorize, requestMagicLink } from '@/api/auth';
import { getAuthorization } from '@/api/aim-data-oauth';
let useAuthStore: typeof import('@/store/auth').useAuthStore;
import { CONTINUATION_KEY, requestPath, saveContinuation } from '@/lib/aim-data-continuation';
import { consumeRequestAuthReturn } from '@/lib/request-auth-return';

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), query: new URLSearchParams() }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation, useSearchParams: () => navigation.query }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/api/auth', () => ({ oauthAuthorize: vi.fn(), requestMagicLink: vi.fn() }));

vi.mock('@/api/aim-data-oauth', () => ({ getAuthorization: vi.fn() }));
vi.mock('@/api/connector-oauth', async original => ({
  ...await original<typeof import('@/api/connector-oauth')>(),
  getConnectorStatus: async () => false,
}));

beforeEach(async () => {
  vi.resetModules();
  ({ default: LoginForm } = await import('./LoginForm'));
  ({ default: OAuthButtons } = await import('@/components/OAuthButtons'));
  ({ default: AuthorizationPage } = await import('@/app/oauth/authorize/page'));
  ({ useAuthStore } = await import('@/store/auth'));
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_AIM_DATA_OAUTH_ENABLED', 'true');
  sessionStorage.clear();
  localStorage.clear();
  navigation.query = new URLSearchParams();
  useAuthStore.setState({ hydrated: true, isLoading: false, isAuthenticated: false, user: null, pendingTwoFactor: null });
  vi.stubGlobal('window', { document, location: { href: '' } });
  vi.mocked(oauthAuthorize).mockResolvedValue({ nonce: 'test-nonce', authorization_url: 'https://provider.example/authorize' });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const dashboardPrompt = 'Please sign in to continue to your dashboard.';

it.each(['/dashboard', '/dashboard?tab=overview', '/dashboard/orders?status=open'])(
  'explains why sign-in is needed for %s',
  async (redirect) => {
    navigation.query = new URLSearchParams({ redirect });
    await act(async () => { render(<LoginForm />); });

    expect(screen.getByText(dashboardPrompt)).toBeTruthy();
    expect(screen.queryByText(/go straight back to the page you were on/i)).toBeNull();
  },
);

it.each(['/listings?next=/dashboard', '/dashboard-help', null])(
  'omits the dashboard prompt for return path %s',
  async (redirect) => {
    if (redirect !== null) navigation.query = new URLSearchParams({ redirect });
    await act(async () => { render(<LoginForm />); });

    expect(screen.queryByText(dashboardPrompt)).toBeNull();
  },
);

it.each([
  ['redirect=/requests/new', 'Sign in or create an account to continue to your data request.'],
  ['error=oauth_failed', 'OAuth sign-in failed. Please try again or use email and password.'],
  ['error=two_factor_expired', 'Your two-factor session expired. Please sign in again.'],
])('shows the relevant explanation for %s', async (query, message) => {
  navigation.query = new URLSearchParams(query);
  await act(async () => { render(<LoginForm />); });

  expect(screen.getByText(message)).toBeTruthy();
  expect(screen.queryByText(dashboardPrompt)).toBeNull();
});

it('offers email sign-in/sign-up without promising delivery on a generic 200', async () => {
  const request = '/requests/i-need-an-entirely-synthetic-retail-sales-dataset-to-test-a-sales-292929f3?source=retail%20sales';
  navigation.query = new URLSearchParams({ redirect: request });
  vi.mocked(requestMagicLink).mockResolvedValue({ message: 'If an account exists, a magic link has been sent' });
  render(<LoginForm />);
  // The existing password path remains available by default.
  expect(screen.getByLabelText('Password')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Sign up' }).getAttribute('href')).toBe(
    `/register?redirect=${encodeURIComponent(request)}`
  );
  fireEvent.click(screen.getByRole('button', { name: 'Use an email link' }));
  expect(screen.queryByLabelText('Password')).toBeNull();
  expect(screen.getByText(/New accounts are created only after you verify the link/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new-customer@example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send email link' }));
  await waitFor(() => expect(requestMagicLink).toHaveBeenCalledExactlyOnceWith('new-customer@example.test', 'register'));
  expect(await screen.findByText(/Email link requested for new-customer@example.test/)).toBeTruthy();
  expect(screen.getByText('Email link requested for new-customer@example.test. Check your inbox and spam folder. If it does not arrive, try again or sign in with your password. If your account has no password yet, use “Forgot your password?” to set one. New to ai.market? Sign up with a password instead.')).toBeTruthy();
  expect(screen.queryByText(/we sent/i)).toBeNull();
  expect(consumeRequestAuthReturn('email', '/listings')).toBe(request);
  fireEvent.click(screen.getByRole('button', { name: 'Use password instead' }));
  expect(screen.getByLabelText('Password')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Forgot your password?' }).getAttribute('href')).toBe('/forgot-password');
});

it('saves the customer request alongside the origin-local Google nonce', async () => {
  const request = '/requests/i-need-an-entirely-synthetic-retail-sales-dataset-to-test-a-sales-292929f3?source=a%26b';
  navigation.query = new URLSearchParams({ redirect: request });
  render(<LoginForm />);
  fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));
  await waitFor(() => expect(window.location.href).toBe('https://provider.example/authorize'));
  expect(sessionStorage.getItem('oauth_nonce')).toBe('test-nonce');
  expect(consumeRequestAuthReturn('oauth', '/listings')).toBe(request);
});

it('shows an email request failure without a delivery confirmation', async () => {
  vi.mocked(requestMagicLink).mockRejectedValue(new Error('network'));
  render(<LoginForm />);
  fireEvent.click(screen.getByRole('button', { name: 'Use an email link' }));
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new-customer@example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send email link' }));
  expect(await screen.findByText('Could not request an email link. Please try again.')).toBeTruthy();
  expect(screen.queryByText(/Email link requested for/)).toBeNull();
});

it.each(['google', 'github'])('auto-starts %s once under StrictMode and across rerenders', async (provider) => {
  saveContinuation(requestPath('a'.repeat(43)));
  navigation.query = new URLSearchParams({ reauth: 'aim-data', provider });
  useAuthStore.setState({ hydrated: false });
  const { rerender } = render(<StrictMode><LoginForm /></StrictMode>);
  expect(oauthAuthorize).not.toHaveBeenCalled();
  act(() => useAuthStore.setState({ hydrated: true }));
  expect((screen.getByRole('button', { name: `Continue with ${provider === 'google' ? 'Google' : 'GitHub'}` }) as HTMLButtonElement).disabled).toBe(true);
  expect(document.querySelector('.animate-spin')).toBeTruthy();
  await waitFor(() => expect(window.location.href).toBe('https://provider.example/authorize'));
  expect(sessionStorage.getItem('oauth_nonce')).toBe('test-nonce');
  navigation.query = new URLSearchParams({ reauth: 'aim-data', provider });
  rerender(<StrictMode><LoginForm /></StrictMode>);
  expect(oauthAuthorize).toHaveBeenCalledExactlyOnceWith(provider);
});

it.each(['google', 'github'])('auto-starts %s from a saved continuation without reauth', async (provider) => {
  saveContinuation(requestPath('a'.repeat(43)));
  navigation.query = new URLSearchParams({ provider });
  render(<StrictMode><LoginForm /></StrictMode>);
  await waitFor(() => expect(oauthAuthorize).toHaveBeenCalledExactlyOnceWith(provider));
});

it.each(['invalid', 'Google', '', 'https://provider.example'])('ignores invalid provider %s', (provider) => {
  navigation.query = new URLSearchParams({ reauth: 'aim-data', provider });
  render(<LoginForm />);
  expect(oauthAuthorize).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Email')).toBeTruthy();
});

it.each(['google', 'github'])('does not auto-start %s for an authenticated user', (provider) => {
  saveContinuation(requestPath('a'.repeat(43)));
  navigation.query = new URLSearchParams({ reauth: 'aim-data', provider });
  useAuthStore.setState({ isAuthenticated: true });
  render(<LoginForm />);
  expect(oauthAuthorize).not.toHaveBeenCalled();
});

it('does not auto-start outside AIM Data', () => {
  navigation.query = new URLSearchParams({ provider: 'google' });
  render(<LoginForm />);
  expect(oauthAuthorize).not.toHaveBeenCalled();
});

it.each(['google', 'github'])('shows the normal form and existing error after %s fails without retrying', async (provider) => {
  navigation.query = new URLSearchParams({ reauth: 'aim-data', provider });
  saveContinuation(requestPath('a'.repeat(43)));
  vi.mocked(oauthAuthorize).mockRejectedValueOnce(new Error('unavailable'));
  const { rerender } = render(<StrictMode><LoginForm /></StrictMode>);
  expect(await screen.findByText(`Failed to connect to ${provider === 'google' ? 'Google' : 'GitHub'}. Please try again.`)).toBeTruthy();
  expect(screen.getByLabelText('Email')).toBeTruthy();
  expect(screen.queryByRole('status')).toBeNull();
  navigation.query = new URLSearchParams({ reauth: 'aim-data', provider });
  rerender(<StrictMode><LoginForm /></StrictMode>);
  expect(oauthAuthorize).toHaveBeenCalledExactlyOnceWith(provider);
  fireEvent.click(screen.getByRole('button', { name: `Continue with ${provider === 'google' ? 'Google' : 'GitHub'}` }));
  await waitFor(() => expect(window.location.href).toBe('https://provider.example/authorize'));
  expect(oauthAuthorize).toHaveBeenCalledTimes(2);
});

it.each(['google', 'github'])('still starts %s from its button with the nonce and authorization URL', async (provider) => {
  render(<OAuthButtons mode="login" />);
  fireEvent.click(screen.getByRole('button', { name: `Continue with ${provider === 'google' ? 'Google' : 'GitHub'}` }));
  await waitFor(() => expect(window.location.href).toBe('https://provider.example/authorize'));
  expect(oauthAuthorize).toHaveBeenCalledExactlyOnceWith(provider);
  expect(sessionStorage.getItem('oauth_nonce')).toBe('test-nonce');
});


it.each(['google', 'github'])('does not auto-start %s from bare reauth or with the kill switch off', (provider) => {
  navigation.query = new URLSearchParams({ reauth: 'aim-data', provider });
  const { rerender } = render(<LoginForm />);
  expect(oauthAuthorize).not.toHaveBeenCalled();
  saveContinuation(requestPath('a'.repeat(43)));
  vi.stubEnv('NEXT_PUBLIC_AIM_DATA_OAUTH_ENABLED', 'false');
  navigation.query = new URLSearchParams({ reauth: 'aim-data', provider });
  rerender(<LoginForm />);
  expect(oauthAuthorize).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Email')).toBeTruthy();
});

it('hides provider buttons until hinted login hydration resolves', () => {
  navigation.query = new URLSearchParams({ provider: 'google' });
  useAuthStore.setState({ hydrated: false });
  render(<LoginForm />);
  expect(screen.queryByRole('button', { name: 'Continue with Google' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Continue with GitHub' })).toBeNull();
});

it('shares one flight between a manual click and subsequent hinted hydration', async () => {
  let resolve!: (data: { nonce: string; authorization_url: string }) => void;
  vi.mocked(oauthAuthorize).mockReturnValue(new Promise((done) => { resolve = done; }));
  const assign = vi.fn();
  Object.defineProperty(window.location, 'href', { set: assign, configurable: true });
  saveContinuation(requestPath('a'.repeat(43)));
  useAuthStore.setState({ hydrated: false });
  // A manual control already mounted before the hinted login hydrates.
  const manual = render(<OAuthButtons mode="login" />);
  fireEvent.click(screen.getByRole('button', { name: 'Continue with GitHub' }));
  expect(document.querySelector('.animate-spin')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Continue with Google' }) as HTMLButtonElement).disabled).toBe(true);
  manual.unmount();
  navigation.query = new URLSearchParams({ provider: 'google' });
  render(<StrictMode><LoginForm /></StrictMode>);
  act(() => useAuthStore.setState({ hydrated: true }));
  await waitFor(() => expect(oauthAuthorize).toHaveBeenCalledExactlyOnceWith('github'));
  expect(screen.getByRole('button', { name: 'Continue with GitHub' }).querySelector('.animate-spin')).toBeTruthy();
  await act(async () => resolve({ nonce: 'only-nonce', authorization_url: 'https://provider.example/one' }));
  expect(assign).toHaveBeenCalledExactlyOnceWith('https://provider.example/one');
  expect(sessionStorage.getItem('oauth_nonce')).toBe('only-nonce');
  expect(oauthAuthorize).toHaveBeenCalledTimes(1);
});

it.each([404, 403, 400, 'network'])('rejects unverified provider hints when metadata fails with %s', async (status) => {
  const id = 'x'.repeat(43);
  vi.stubGlobal('window', { document, location: { pathname: '/oauth/authorize', search: `?request=${id}&provider=google`, hash: '', href: '', assign: vi.fn() } });
  vi.mocked(getAuthorization).mockRejectedValue(status === 'network' ? new Error('network') : { response: { status } });
  const page = render(<AuthorizationPage />);
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(`/login?redirect=${encodeURIComponent(requestPath(id))}`));
  expect(getAuthorization).toHaveBeenCalledExactlyOnceWith(id);
  expect(sessionStorage.getItem(CONTINUATION_KEY)).toBeNull();
  page.unmount();
  navigation.query = new URL(navigation.replace.mock.calls[0][0], 'https://ai.market').searchParams;
  render(<LoginForm />);
  expect(oauthAuthorize).not.toHaveBeenCalled();
  expect(window.location.href).toBe('');
  expect(window.location.assign).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(CONTINUATION_KEY)).toBeNull();
});

it('auto-starts GitHub exactly once after server verification and continuation save', async () => {
  const id = 'a'.repeat(43);
  vi.stubGlobal('window', { document, location: { pathname: '/oauth/authorize', search: `?request=${id}&provider=github`, hash: '', href: '' } });
  let resolve!: (data: Awaited<ReturnType<typeof getAuthorization>>) => void;
  vi.mocked(getAuthorization).mockReturnValue(new Promise((done) => { resolve = done; }));
  const page = render(<AuthorizationPage />);
  expect(sessionStorage.getItem(CONTINUATION_KEY)).toBeNull();
  expect(navigation.replace).not.toHaveBeenCalled();
  await act(async () => resolve({ request: id, client_name: 'AIM Data', scope: 'aim_data.session', csrf_nonce: 'b'.repeat(43), expires_at: new Date(Date.now() + 600000).toISOString() }));
  expect(sessionStorage.getItem(CONTINUATION_KEY)).not.toBeNull();
  page.unmount();
  navigation.query = new URL(navigation.replace.mock.calls[0][0], 'https://ai.market').searchParams;
  render(<StrictMode><LoginForm /></StrictMode>);
  await waitFor(() => expect(window.location.href).toBe('https://provider.example/authorize'));
  expect(oauthAuthorize).toHaveBeenCalledExactlyOnceWith('github');
});

it('explains an empty Log in submit in the page instead of doing nothing', async () => {
  render(<LoginForm />);
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Enter your email address.');
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'buyer@example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Enter your password.');
  fireEvent.click(screen.getByRole('button', { name: 'Use an email link' }));
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: '   ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send email link' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Enter your email address.');
  expect(requestMagicLink).not.toHaveBeenCalled();
});

it('returns a selected listing question from the normal password form as a draft', async () => {
  const { stageListingSellerDraft, takeListingSellerDraft } = await import('@/lib/continuity/listing-seller-draft');
  const scope = { listingId: 'listing-a', destination: '/listings/alpha' };
  const exact = '  How do I get a full data set 🧪\n  ';
  navigation.query = new URLSearchParams({ redirect: scope.destination });
  // This suite replaces the window facade for providers, so restore the EventTarget for this test.
  vi.unstubAllGlobals();
  stageListingSellerDraft(scope, exact, 'login');
  const login = vi.fn(async () => {
    useAuthStore.setState({
      isAuthenticated: true, token: 'synthetic', user: { id: 'buyer-a' } as import('@/types').User,
    });
    return { requiresTwoFactor: false };
  });
  useAuthStore.setState({ login });
  render(<LoginForm />);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'buyer@example.test' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'synthetic-password' } });
  fireEvent.submit(screen.getByLabelText('Password').closest('form')!);
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(scope.destination));
  expect(takeListingSellerDraft(scope)?.question).toBe(exact);
  expect(takeListingSellerDraft(scope)).toBeUndefined();
});

it.each([
  'satellite imagery for agriculture',
  '95% confidence interval, 99.5% uptime',
  'similar to https://physionet.org: CSV/Parquet, 2023+ SKU & returns',
  'a=b&c=d #tag @team ?q',
])('returns the #q= request draft intact after real password sign-in: %s (HIGH-492-1)', async (query) => {
  const { requestPrefillHref, readRequestPrefill, readRequestPrefillTarget } = await import('@/lib/request-prefill');
  const target = requestPrefillHref(query);
  // SignInInvitation links to /login?redirect=<encodeURIComponent(target)>;
  // Next's useSearchParams hands LoginForm the once-decoded value.
  const loginHref = `/login?redirect=${encodeURIComponent(target)}`;
  navigation.query = new URL(loginHref, 'https://ai.market').searchParams;
  vi.unstubAllGlobals();
  const login = vi.fn(async () => {
    useAuthStore.setState({
      isAuthenticated: true, token: 'synthetic', user: { id: 'buyer-a' } as import('@/types').User,
    });
    return { requiresTwoFactor: false };
  });
  useAuthStore.setState({ login });
  render(<LoginForm />);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'buyer@example.test' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'synthetic-password' } });
  fireEvent.submit(screen.getByLabelText('Password').closest('form')!);
  await waitFor(() => expect(navigation.replace).toHaveBeenCalled());
  const landed = navigation.replace.mock.calls.at(-1)![0] as string;
  expect(landed).toBe(target);
  expect(readRequestPrefillTarget(landed)).toBe(query);
  const hashAt = landed.indexOf('#');
  expect(readRequestPrefill(landed.slice(0, hashAt), landed.slice(hashAt))).toBe(query);
});
