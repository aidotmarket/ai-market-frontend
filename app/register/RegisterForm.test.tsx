// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type React from 'react';
import { renderToString } from 'react-dom/server';
import { readConnectorContinuation, saveConnectorContinuation, setConnectorStatus } from '@/lib/aim-data-continuation';
import RegisterForm from './RegisterForm';

const authStore = vi.hoisted(() => ({
  register: vi.fn(),
}));

const toastApi = vi.hoisted(() => ({
  toast: vi.fn(),
}));

const legal = vi.hoisted(() => ({ getCurrentTerms: vi.fn() }));
vi.mock('@/api/legal', () => legal);

const navigation = vi.hoisted(() => ({
  search: '',
}));

vi.mock('@/store/auth', () => ({
  useAuthStore: <T,>(selector: (state: typeof authStore) => T) => selector(authStore),
}));

vi.mock('@/components/Toast', () => ({
  useToast: () => toastApi,
}));

vi.mock('@/components/OAuthButtons', () => ({
  default: ({ mode, redirect }: { mode: string; redirect?: string | null }) => <div data-testid="oauth-buttons" data-redirect={redirect}>{mode}</div>,
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

vi.mock('next/link', () => ({
  default: ({ children, href, className, prefetch, target, rel }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { prefetch?: boolean }) => (
    <a href={href} className={className} target={target} rel={rel} data-prefetch={prefetch === undefined ? undefined : String(prefetch)}>
      {children}
    </a>
  ),
}));

function submitRegistration(email: string = 'buyer@example.com') {
  fireEvent.change(screen.getByLabelText(/^email$/i), { target: { value: email } });
  fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'password123' } });
  fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'password123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
}

describe('RegisterForm', () => {
  beforeEach(() => {
    navigation.search = '';
    legal.getCurrentTerms.mockResolvedValue({ terms_version: '1.1' });
    authStore.register.mockResolvedValue(undefined);
    toastApi.toast.mockClear();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('does not render role selection or company signup fields', () => {
    render(<RegisterForm />);

    expect(screen.queryByText('I want to buy data')).toBeNull();
    expect(screen.queryByText('I want to sell data')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByLabelText(/company name/i)).toBeNull();
    expect(screen.getByTestId('oauth-buttons').textContent).toBe('register');

    expect(screen.getByText('Want to sell data? You can enable selling from your dashboard after you sign up.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'dashboard' })).toBeNull();
  });

  it.each(['a%26b', 'a%23b', 'retail%20sales'])('preserves request query %s in the provider handoff', (value) => {
    const target = `/requests/test?source=${value}&reply=1`;
    navigation.search = new URLSearchParams({ redirect: target }).toString();
    render(<RegisterForm />);
    expect(screen.getByTestId('oauth-buttons').getAttribute('data-redirect')).toBe(target);
  });

  it('submits every registration as a buyer without company name and keeps the verify-email success banner', async () => {
    render(<RegisterForm />);

    fireEvent.change(screen.getByLabelText(/first name/i), { target: { value: 'Ada' } });
    fireEvent.change(screen.getByLabelText(/last name/i), { target: { value: 'Lovelace' } });
    fireEvent.change(screen.getByLabelText(/^email$/i), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'password123' } });
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => {
      expect(authStore.register).toHaveBeenCalledWith(
        'ada@example.com',
        'password123',
        'Ada',
        'Lovelace',
        'buyer',
        undefined
      );
    });

    expect(toastApi.toast).toHaveBeenCalledWith(
      'Account created. Check your email to verify your account.',
      'success'
    );
    expect(
      await screen.findByText(/Account created\. We sent a verification link to ada@example\.com\./i)
    ).not.toBeNull();
    expect(screen.queryByText('Registration failed.')).toBeNull();
    expect(screen.getByRole('link', { name: 'sign in' }).getAttribute('href')).toBe('/login');
  });

  it('reads a same-browser connector continuation after the first render', async () => {
    localStorage.clear();
    const connectorPath = `/oauth/connect?request=${'a'.repeat(43)}`;
    setConnectorStatus(true);
    expect(saveConnectorContinuation(connectorPath)).toBe(true);
    try {
      const serverMarkup = renderToString(<RegisterForm />);
      expect(serverMarkup).toContain('href="/login"');
      expect(serverMarkup).not.toContain(encodeURIComponent(connectorPath));

      render(<RegisterForm />);
      const loginHref = `/login?redirect=${encodeURIComponent(connectorPath)}`;
      await waitFor(() => expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(loginHref));
      expect(readConnectorContinuation()?.initiated).toBe(true);
      submitRegistration();
      expect((await screen.findByRole('link', { name: 'sign in' })).getAttribute('href')).toBe(loginHref);
    } finally {
      setConnectorStatus(false);
      localStorage.clear();
    }
  });

  it('shows listing purchase context and preserves the validated redirect in both login links', async () => {
    const listingRedirect = '/listings/signed-out-dataset?offer=annual';
    navigation.search = new URLSearchParams({ redirect: listingRedirect }).toString();

    render(<RegisterForm />);

    expect(screen.getByText(/account or signing in does not charge you/i)).not.toBeNull();
    expect(screen.getByText(/after you sign in, you will return to this listing/i)).not.toBeNull();
    expect(screen.getByText(/final total, including payment-provider costs and applicable tax/i)).not.toBeNull();
    const listingLink = screen.getByRole('link', { name: 'Back to listing' });
    expect(listingLink.getAttribute('href')).toBe(listingRedirect);
    expect(listingLink.getAttribute('data-prefetch')).toBe('false');
    expect(screen.getByRole('link', { name: 'Pricing' }).getAttribute('href')).toBe('/pricing');
    const terms = screen.getByRole('link', { name: 'Fees and terms' });
    expect(terms.getAttribute('href')).toBe(
      `/legal/terms?redirect=${encodeURIComponent(listingRedirect)}#fees`
    );
    expect(terms.getAttribute('target')).toBe('_blank');
    expect(terms.getAttribute('rel')).toContain('noopener');

    const loginHref = `/login?redirect=${encodeURIComponent(listingRedirect)}`;
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(loginHref);

    submitRegistration();

    expect(await screen.findByRole('link', { name: 'sign in' })).not.toBeNull();
    expect(screen.getByRole('link', { name: 'sign in' }).getAttribute('href')).toBe(loginHref);
  });

  it('renders the approved 1.2 checkout disclosure without buyer provider-cost claims', async () => {
    navigation.search = new URLSearchParams({ redirect: '/listings/dataset' }).toString();
    legal.getCurrentTerms.mockResolvedValue({ terms_version: '1.2' });
    const { container } = render(<RegisterForm />);
    expect(await screen.findByText(/Checkout shows the final total, the listing price plus any applicable tax, before you choose whether to confirm\./)).not.toBeNull();
    expect(container.textContent).not.toMatch(/payment-provider|provider costs|transaction costs/i);
  });

  it.each([
    ['/dashboard?tab=orders'],
    ['/listings'],
  ])('preserves a valid non-detail redirect in both sign-in links for %s', async (redirect) => {
    navigation.search = new URLSearchParams({ redirect }).toString();

    render(<RegisterForm />);

    expect(screen.queryByText(/account or signing in does not charge you/i)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Back to listing' })).toBeNull();
    const loginHref = `/login?redirect=${encodeURIComponent(redirect)}`;
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(loginHref);

    submitRegistration();

    expect(await screen.findByRole('link', { name: 'sign in' })).not.toBeNull();
    expect(screen.getByRole('link', { name: 'sign in' }).getAttribute('href')).toBe(loginHref);
  });

  it.each([
    ['an external redirect', new URLSearchParams({ redirect: 'https://evil.example/listings/stolen' }).toString()],
    ['a malformed encoded redirect', 'redirect=%E0%A4%A'],
  ])('falls back in both sign-in links and hides purchase context for %s', async (_label, search) => {
    navigation.search = search;

    render(<RegisterForm />);

    expect(screen.queryByText(/account or signing in does not charge you/i)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Back to listing' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login');

    submitRegistration();

    expect(await screen.findByRole('link', { name: 'sign in' })).not.toBeNull();
    expect(screen.getByRole('link', { name: 'sign in' }).getAttribute('href')).toBe('/login');
  });
});
