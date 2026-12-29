// @vitest-environment jsdom
// S2199 I3 AC7: a deliberate listing "Sign in again" reaches the real login form
// even while a hydrated, stale session is still marked signed in. Only the exact
// marker set from listingReauthLoginHref() does this; every other login keeps its
// ordinary authenticated redirect. No network, browser or service is used.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const navigation = vi.hoisted(() => ({ query: new URLSearchParams(), push: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation, useSearchParams: () => navigation.query }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/api/connector-oauth', () => ({ getConnectorStatus: vi.fn().mockResolvedValue(false) }));
vi.mock('@/api/auth', () => ({ oauthAuthorize: vi.fn(), requestMagicLink: vi.fn(), resendVerification: vi.fn() }));
import { useAuthStore } from '@/store/auth';
import LoginForm from './LoginForm';
import { requestMagicLink } from '@/api/auth';
import { getConnectorStatus } from '@/api/connector-oauth';
import {
  consumeRequestAuthReturn, isListingReauthLogin, listingLoginContinuationHref, listingReauthLoginHref,
} from '@/lib/request-auth-return';
import type { User } from '@/types';

const FLAG = 'NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED';
const LISTING = '/listings/test-dataset';
const REAUTH_QUERY = 'redirect=%2Flistings%2Ftest-dataset&continuation=listing&reauth=listing';
const fetchMock = vi.fn();

const stale = () => ({
  hydrated: true, isLoading: false, isAuthenticated: true, token: 'stale-session',
  user: { id: 'buyer-a' } as User, pendingTwoFactor: null,
});

function open(query: string) {
  navigation.query = new URLSearchParams(query);
  render(<LoginForm />);
}

/** Lets the connector status read resolve so the authenticated redirect effect can run. */
async function settled() {
  await waitFor(() => expect(getConnectorStatus).toHaveBeenCalled());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

async function passwordLogin() {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'buyer@example.test' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'synthetic-password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  vi.stubEnv(FLAG, 'true');
  vi.stubGlobal('fetch', fetchMock);
  useAuthStore.setState(stale());
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('listing re-authentication marker', () => {
  it('is built only for one canonical listing path with the flag on', () => {
    expect(listingReauthLoginHref(LISTING)).toBe(`/login?${REAUTH_QUERY}`);
    expect(listingLoginContinuationHref(LISTING)).not.toContain('reauth');
    expect(listingReauthLoginHref('/listings/Test_Dataset')).toBe('');
    expect(listingReauthLoginHref('/listings/test-dataset?x=1')).toBe('');
    expect(listingReauthLoginHref('/dashboard')).toBe('');
    vi.stubEnv(FLAG, 'false');
    expect(listingReauthLoginHref(LISTING)).toBe('');
    expect(isListingReauthLogin(new URLSearchParams(REAUTH_QUERY))).toBe(false);
  });

  it('keeps a hydrated stale account on the real login form for a deliberate sign-in again', async () => {
    open(REAUTH_QUERY);
    await settled();
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Log in' })).toBeTruthy();
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(navigation.push).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns a fresh password login to the exact listing once, with no automatic send', async () => {
    const login = vi.fn(async () => {
      useAuthStore.setState({ isAuthenticated: true, token: 'fresh-session', user: { id: 'buyer-a' } as User });
      return { requiresTwoFactor: false };
    });
    useAuthStore.setState({ login });
    open(REAUTH_QUERY);
    await settled();
    expect(navigation.replace).not.toHaveBeenCalled();
    await passwordLogin();
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(LISTING));
    expect(login).toHaveBeenCalledOnce();
    expect(login.mock.calls[0].slice(0, 2)).toEqual(['buyer@example.test', 'synthetic-password']);
    expect(useAuthStore.getState().token).toBe('fresh-session');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(navigation.replace).toHaveBeenCalledOnce();
    expect(navigation.push).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the listing return through an email-link sign-in from the marked form', async () => {
    vi.mocked(requestMagicLink).mockResolvedValue({ message: 'Sent' });
    open(REAUTH_QUERY);
    await settled();
    fireEvent.click(screen.getByRole('button', { name: 'Use an email link' }));
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'buyer@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send email link' }));
    await waitFor(() => expect(requestMagicLink).toHaveBeenCalledExactlyOnceWith('buyer@example.test', 'register'));
    expect(consumeRequestAuthReturn('email', '/listings')).toBe(LISTING);
    expect(navigation.replace).not.toHaveBeenCalled();
  });
});

describe('ordinary authenticated login handling is unchanged', () => {
  it('redirects an authenticated account from an unmarked listing login as before', async () => {
    open(listingLoginContinuationHref(LISTING).slice('/login?'.length));
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(LISTING));
  });

  it.each<[string, string, string | null]>([
    ['an external redirect', 'redirect=https%3A%2F%2Fevil.test%2Flistings%2Ftest-dataset&continuation=listing&reauth=listing', '/dashboard'],
    ['an unrelated redirect', 'redirect=%2Fdashboard&continuation=listing&reauth=listing', '/dashboard'],
    ['a request redirect', 'redirect=%2Frequests%2Fnew&continuation=listing&reauth=listing', '/requests/new'],
    ['a non-canonical slug', 'redirect=%2Flistings%2FTest_Dataset&continuation=listing&reauth=listing', null],
    ['a listing query', 'redirect=%2Flistings%2Ftest-dataset%3Fx%3D1&continuation=listing&reauth=listing', null],
    ['an extra segment', 'redirect=%2Flistings%2Ftest-dataset%2Fedit&continuation=listing&reauth=listing', null],
    // The marker needs the canonical path verbatim; the ordinary handling still decodes it.
    ['an encoded listing path', 'redirect=%252Flistings%252Ftest-dataset&continuation=listing&reauth=listing', LISTING],
    ['no listing continuation', 'redirect=%2Flistings%2Ftest-dataset&reauth=listing', LISTING],
    ['another reauth value', 'redirect=%2Flistings%2Ftest-dataset&continuation=listing&reauth=listings', LISTING],
    ['no redirect', 'continuation=listing&reauth=listing', '/dashboard'],
  ])('ignores the marker with %s and keeps the ordinary redirect', async (_label, query, expected) => {
    open(query);
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledOnce());
    if (expected !== null) expect(navigation.replace).toHaveBeenCalledWith(expected);
    else expect(navigation.replace.mock.calls[0][0]).not.toBe(LISTING);
  });

  it('ignores the marker with the flag off', async () => {
    vi.stubEnv(FLAG, 'false');
    open(REAUTH_QUERY);
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(LISTING));
  });

  it('returns a signed-out password login from an unmarked listing login as before', async () => {
    useAuthStore.setState({ isAuthenticated: false, token: null, user: null });
    const login = vi.fn(async () => {
      useAuthStore.setState({ isAuthenticated: true, token: 'fresh-session', user: { id: 'buyer-a' } as User });
      return { requiresTwoFactor: false };
    });
    useAuthStore.setState({ login });
    open(listingLoginContinuationHref(LISTING).slice('/login?'.length));
    await settled();
    expect(navigation.replace).not.toHaveBeenCalled();
    await passwordLogin();
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(LISTING));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
