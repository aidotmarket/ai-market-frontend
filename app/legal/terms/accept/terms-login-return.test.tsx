// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://market.example.test/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { oauthAuthorize, requestMagicLink } from '@/api/auth';
import type { User } from '@/types';

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), query: new URLSearchParams() }));
const capabilities = vi.hoisted(() => ({ getCapabilities: vi.fn() }));
const legal = vi.hoisted(() => ({ getCurrentTerms: vi.fn(), acceptTerms: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation, useSearchParams: () => navigation.query }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/api/auth', () => ({ oauthAuthorize: vi.fn(), requestMagicLink: vi.fn() }));
vi.mock('@/api/capabilities', () => capabilities);
vi.mock('@/api/legal', () => legal);
vi.mock('@/api/connector-oauth', async (original) => ({
  ...await original<typeof import('@/api/connector-oauth')>(),
  getConnectorStatus: async () => false,
}));
// Stand-in for the code entry: the real challenge calls onVerified after the code is accepted.
vi.mock('@/components/TwoFactorChallenge', () => ({
  default: ({ onVerified }: { onVerified?: () => void }) => <button type="button" onClick={onVerified}>Verify code</button>,
}));

let LoginForm: typeof import('@/app/login/LoginForm').default;
let RegisterForm: typeof import('@/app/register/RegisterForm').default;
let TermsAcceptClient: typeof import('./TermsAcceptClient').default;
let useAuthStore: typeof import('@/store/auth').useAuthStore;
let consumeRequestAuthReturn: typeof import('@/lib/request-auth-return').consumeRequestAuthReturn;

const TERMS_QUERY = 'context=seller&redirect=%2Fdashboard%2Flistings';
const seller = { id: 'seller-1', first_name: 'Ada', last_name: 'Seller', company_name: null } as unknown as User;

beforeEach(async () => {
  vi.resetModules();
  ({ default: LoginForm } = await import('@/app/login/LoginForm'));
  ({ default: RegisterForm } = await import('@/app/register/RegisterForm'));
  ({ default: TermsAcceptClient } = await import('./TermsAcceptClient'));
  ({ useAuthStore } = await import('@/store/auth'));
  ({ consumeRequestAuthReturn } = await import('@/lib/request-auth-return'));
  vi.resetAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  useAuthStore.setState({ hydrated: true, isLoading: false, isAuthenticated: false, user: null, pendingTwoFactor: null });
  capabilities.getCapabilities.mockResolvedValue({ seller: { effective_status: 'active' } });
  legal.getCurrentTerms.mockResolvedValue({ terms_version: '1.1', terms_hash_sha256: 'hash-1.1' });
  legal.acceptTerms.mockResolvedValue({ terms_version: '1.1' });
  vi.mocked(oauthAuthorize).mockResolvedValue({ nonce: 'n', authorization_url: 'https://provider.example/authorize' });
  vi.mocked(requestMagicLink).mockResolvedValue(undefined as never);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** Open the Terms page signed out and follow its "Log in" link to /login. */
function openLoginFromSignedOutTerms(): URL {
  navigation.query = new URLSearchParams(TERMS_QUERY);
  render(<TermsAcceptClient />);
  const login = new URL(screen.getByRole('link', { name: 'Log in' }).getAttribute('href')!, 'https://market.example.test');
  cleanup();
  expect(login.pathname).toBe('/login');
  navigation.query = login.searchParams;
  return login;
}

/** Land on the post-sign-in destination signed in, accept, and check context and the inner redirect. */
async function expectTermsPageWorks(destination: string) {
  const url = new URL(destination, 'https://market.example.test');
  expect(url.origin).toBe('https://market.example.test');
  expect(url.pathname).toBe('/legal/terms/accept');
  expect(url.searchParams.get('context')).toBe('seller');
  expect(url.searchParams.get('redirect')).toBe('/dashboard/listings');

  cleanup();
  navigation.query = url.searchParams;
  useAuthStore.setState({ isAuthenticated: true, user: seller, token: 'synthetic' });
  render(<TermsAcceptClient />);
  await screen.findByLabelText(/Country/);
  for (const id of ['ack-box-1', 'ack-box-2', 'ack-box-3']) fireEvent.click(document.getElementById(id)!);
  fireEvent.change(screen.getByLabelText(/Title/), { target: { value: 'Director' } });
  fireEvent.change(screen.getByLabelText(/Business legal name/), { target: { value: 'Seller Ltd' } });
  fireEvent.change(screen.getByLabelText(/Country/), { target: { value: 'US' } });
  fireEvent.click(screen.getByLabelText('I am authorized to bind this business'));
  fireEvent.click(screen.getByRole('button', { name: 'Accept and sign' }));
  await waitFor(() => expect(legal.acceptTerms).toHaveBeenCalledWith(expect.objectContaining({ context: 'seller' })));
  await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/dashboard/listings'));
}

function signInWithPassword(requiresTwoFactor: boolean) {
  const login = vi.fn(async () => {
    if (requiresTwoFactor) {
      useAuthStore.setState({ pendingTwoFactor: { challengeToken: 'c', expiresAt: Date.now() + 60_000 } as never });
      return { requiresTwoFactor: true };
    }
    useAuthStore.setState({ isAuthenticated: true, token: 'synthetic', user: seller });
    return { requiresTwoFactor: false };
  });
  useAuthStore.setState({ login });
  render(<LoginForm />);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'seller@example.test' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'synthetic-password' } });
  fireEvent.submit(screen.getByLabelText('Password').closest('form')!);
}

it('returns to the Terms page after email and password sign-in', async () => {
  openLoginFromSignedOutTerms();
  signInWithPassword(false);
  await waitFor(() => expect(navigation.replace).toHaveBeenCalled());
  await expectTermsPageWorks(navigation.replace.mock.calls.at(-1)![0]);
});

it('returns to the Terms page after the two-step code', async () => {
  openLoginFromSignedOutTerms();
  signInWithPassword(true);
  const verify = await screen.findByRole('button', { name: 'Verify code' });
  expect(navigation.replace).not.toHaveBeenCalled();
  useAuthStore.setState({ isAuthenticated: true, token: 'synthetic', user: seller, pendingTwoFactor: null });
  fireEvent.click(verify);
  await waitFor(() => expect(navigation.replace).toHaveBeenCalled());
  await expectTermsPageWorks(navigation.replace.mock.calls.at(-1)![0]);
});

it.each(['Continue with Google', 'Continue with GitHub'])('returns to the Terms page after %s', async (name) => {
  vi.stubGlobal('window', Object.assign(Object.create(window), { location: { href: '' } }));
  openLoginFromSignedOutTerms();
  await act(async () => { render(<LoginForm />); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  await waitFor(() => expect(sessionStorage.getItem('oauth_nonce')).toBe('n'));
  vi.unstubAllGlobals();
  // The provider callback page resumes with the saved address.
  await expectTermsPageWorks(consumeRequestAuthReturn('oauth', '/listings'));
});

it('returns to the Terms page after an email sign-in link', async () => {
  openLoginFromSignedOutTerms();
  await act(async () => { render(<LoginForm />); });
  fireEvent.click(screen.getByRole('button', { name: /email.*link/i }));
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'seller@example.test' } });
  await act(async () => { fireEvent.submit(screen.getByLabelText('Email').closest('form')!); });
  await waitFor(() => expect(requestMagicLink).toHaveBeenCalled());
  // The verify page resumes with the saved address.
  await expectTermsPageWorks(consumeRequestAuthReturn('email', '/listings'));
});

it('keeps the Terms address from registration through to the sign-in link', async () => {
  const login = openLoginFromSignedOutTerms();
  await act(async () => { render(<LoginForm />); });
  const registerHref = new URL(screen.getByRole('link', { name: /sign up|create/i }).getAttribute('href')!, login);
  cleanup();
  navigation.query = registerHref.searchParams;
  await act(async () => { render(<RegisterForm />); });
  const signIn = new URL(screen.getByRole('link', { name: /log in|sign in/i }).getAttribute('href')!, login);
  expect(signIn.pathname).toBe('/login');
  await expectTermsPageWorks(signIn.searchParams.get('redirect')!);
});
