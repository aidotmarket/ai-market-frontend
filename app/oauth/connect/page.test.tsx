// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ConnectorConsentPage from './page';
import { useAuthStore } from '@/store/auth';
import { decideConnectorRequest, getConnectorRequest, getConnectorStatus } from '@/api/connector-oauth';
import { setConnectorStatus } from '@/lib/aim-data-continuation';

const navigation = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => navigation }));
vi.mock('@/api/connector-oauth', () => ({ getConnectorStatus: vi.fn(), getConnectorRequest: vi.fn(), decideConnectorRequest: vi.fn() }));
const id = 'a'.repeat(43);
const path = `/oauth/connect?request=${id}`;
const metadata = { request: id, client: { client_id: 'client', name: '<b>Claude</b>', host: 'claude.ai', verified: true },
  accounts: [{ organization_id: null, label: 'Personal', kind: 'personal' as const }],
  scopes: [{ scope: 'search', description: '<script>Search the marketplace</script>' }],
  tool_set_scopes: { buyer: [{ scope: 'search', description: '<script>Search the marketplace</script>' }] },
  expires_at: new Date(Date.now() + 600_000).toISOString(), csrf_nonce: 'nonce' };
const assign = vi.fn();

beforeEach(() => {
  vi.resetAllMocks(); sessionStorage.clear();
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
  setConnectorStatus(true);
  vi.stubGlobal('window', { document, sessionStorage: window.sessionStorage, location: {
    pathname: '/oauth/connect', search: `?request=${id}`, hash: '', assign,
    get href() { return 'https://ai.market' + this.pathname + this.search + this.hash; },
  } });
  vi.mocked(getConnectorStatus).mockResolvedValue(true);
  vi.mocked(getConnectorRequest).mockResolvedValue(metadata);
  vi.mocked(decideConnectorRequest).mockResolvedValue(`https://auth.ai.market/oauth/authorize/complete?request=${id}`);
  useAuthStore.setState({ hydrated: true, isLoading: false, isAuthenticated: true, user: { id: 'user', email: 'user@example.com' } as never });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(['', '&provisional_guest=1'])('redirects a signed-out browser to login with the validated path %s', async suffix => {
  window.location.search += suffix;
  useAuthStore.setState({ isAuthenticated: false, user: null });
  render(<ConnectorConsentPage />);
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(`/login?redirect=${encodeURIComponent(path)}`));
  expect(getConnectorRequest).not.toHaveBeenCalled();
});

it.each(['&provisional_guest=0', '&provisional_guest=1&provisional_guest=1', '&other=1', '&provisional_guest=1#x',
  '#', '&provisional_guest=1#'])(
  'refuses a malformed suffix %s before login or metadata', async suffix => {
    const [query, fragment] = suffix.split('#');
    window.location.search += query;
    if (fragment !== undefined) {
      Object.defineProperty(window.location, 'href', { value: 'https://ai.market' + path + suffix });
    }
    useAuthStore.setState({ isAuthenticated: false, user: null });
    render(<ConnectorConsentPage />);
    expect((await screen.findByRole('alert')).textContent).toContain('invalid');
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(getConnectorRequest).not.toHaveBeenCalled();
    expect(localStorage.getItem('connector_authorization_request')).toBeNull();
  },
);

it('renders name, host, verified badge and API scope as text', async () => {
  render(<ConnectorConsentPage />);
  expect(await screen.findByText('claude.ai')).toBeTruthy();
  expect(screen.getByText('Verified')).toBeTruthy();
  expect(screen.getByText('<b>Claude</b>', { exact: false })).toBeTruthy();
  expect(screen.getByText(metadata.scopes[0].description)).toBeTruthy();
  expect(document.querySelector('script, b')).toBeNull();
});

it.each(['approve', 'deny'] as const)('%s sends the nonce and navigates to the guarded URL', async (decision) => {
  window.location.search += '&provisional_guest=1';
  render(<ConnectorConsentPage />);
  fireEvent.click(await screen.findByRole('button', { name: decision === 'approve' ? 'Approve' : 'Deny' }));
  expect(getConnectorRequest).toHaveBeenCalledExactlyOnceWith(id);
  await waitFor(() => expect(decideConnectorRequest).toHaveBeenCalledWith(id, decision, null, 'nonce'));
  expect(assign).toHaveBeenCalledWith(`https://auth.ai.market/oauth/authorize/complete?request=${id}`);
});

it.each(['', 'org-1'])('renders a styled native account dropdown and preserves selection %s', async (value) => {
  vi.mocked(getConnectorRequest).mockResolvedValue({ ...metadata, accounts: [
    { organization_id: 'org-1', label: 'Team account', kind: 'organization' },
    ...metadata.accounts,
  ] });
  render(<ConnectorConsentPage />);
  const select = await screen.findByRole('combobox', { name: 'Connect account' }) as HTMLSelectElement;
  expect(select.classList.contains('border-gray-300')).toBe(true);
  expect(select.classList.contains('pr-10')).toBe(true);
  expect(select.classList.contains('focus:ring-2')).toBe(true);
  const caret = select.parentElement?.querySelector('svg');
  expect(caret?.getAttribute('aria-hidden')).toBe('true');
  expect(caret?.classList.contains('pointer-events-none')).toBe(true);
  expect(Array.from(select.options, (option) => [option.text, option.value])).toEqual([
    ['Personal', ''], ['Team account', 'org-1'],
  ]);
  expect(select.value).toBe('org-1');
  fireEvent.change(select, { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(decideConnectorRequest).toHaveBeenCalledWith(id, 'approve', value || null, 'nonce'));
});

it('rejects an unsafe continue URL', async () => {
  vi.mocked(decideConnectorRequest).mockRejectedValue(new Error('invalid_redirect'));
  render(<ConnectorConsentPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Unable to complete this connection request.');
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(assign).not.toHaveBeenCalled();
});

it('shows the fixed early-access message when the GET request is refused', async () => {
  vi.mocked(getConnectorRequest).mockRejectedValue({ response: { status: 403, data: { code: 'EARLY_ACCESS_ONLY', message: 'Untrusted server message' } } });
  render(<ConnectorConsentPage />);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe('Connector access is limited during early access. See ai.market/docs/claude.');
  expect(screen.getByRole('link', { name: 'ai.market/docs/claude' }).getAttribute('href')).toBe('/docs/claude');
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Sign in to continue' })).toBeNull();
});

it('shows the fixed early-access message when the decision POST is refused', async () => {
  vi.mocked(decideConnectorRequest).mockRejectedValue({ response: { status: 403, data: { code: 'EARLY_ACCESS_ONLY', message: 'Untrusted server message' } } });
  render(<ConnectorConsentPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe('Connector access is limited during early access. See ai.market/docs/claude.');
  expect(screen.getByRole('link', { name: 'ai.market/docs/claude' }).getAttribute('href')).toBe('/docs/claude');
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Sign in to continue' })).toBeNull();
  expect(assign).not.toHaveBeenCalled();
});

it('shows an expired state for 410', async () => {
  vi.mocked(getConnectorRequest).mockRejectedValue({ response: { status: 410, data: { code: 'request_expired' } } });
  render(<ConnectorConsentPage />);
  expect(await screen.findByText('This connection request expired. Go back to the app and connect again.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
});







it('withholds legacy seller offers without permission metadata', async () => {
  vi.mocked(getConnectorRequest).mockResolvedValue({ ...metadata, tool_sets: ['buyer', 'seller'] });
  render(<ConnectorConsentPage />);
  await screen.findByRole('button', { name: 'Approve' });
  expect(screen.queryByRole('radio', { name: 'Seller' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(decideConnectorRequest).toHaveBeenCalledWith(id, 'approve', null, 'nonce'));
});

it.each(['insufficient_assurance', 'recent_login_required', 'SECOND_FACTOR_REQUIRED'])('shows a refresh line for legacy %s', async code => {
  vi.mocked(getConnectorRequest).mockRejectedValue({ response: { status: 403, data: { code } } });
  render(<ConnectorConsentPage />);
  await screen.findByText('Please refresh the page and try again.');
  expect(screen.queryByRole('button', { name: /Sign in/ })).toBeNull();
});
