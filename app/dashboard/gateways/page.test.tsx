// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/store/auth';
import GatewaysPage from './page';
import { gateway } from './fixtures';
import type { User } from '@/types';

const mocks = vi.hoisted(() => ({ capabilities: vi.fn(), list: vi.fn(), pair: vi.fn(), pairingCapabilities: vi.fn() }));
vi.mock('@/api/capabilities', () => ({ getCapabilities: mocks.capabilities }));
vi.mock('@/api/sellerGateways', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/sellerGateways')>(),
  listSellerGateways: mocks.list, createPairingCode: mocks.pair, getPairingCapabilities: mocks.pairingCapabilities,
}));
vi.mock('@/components/seller-workspace/VectoraizImport', () => ({ default: () => null }));
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.capabilities.mockResolvedValue({ seller: { effective_status: 'active' } });
  mocks.list.mockResolvedValue([gateway]);
  mocks.pairingCapabilities.mockResolvedValue({ schema_version: 1, pairing_mode: 'legacy', onboarding_enabled: false });
  useAuthStore.setState({
    hydrated: true, isAuthenticated: true, isLoading: false, token: 'fixture', user: { id: 'seller' } as User,
  });
});
afterEach(cleanup);

it('lists gateway connection and counts', async () => {
  render(<GatewaysPage />);
  await screen.findByRole('link', { name: 'Test gateway' });
  expect(screen.getByText('Connected')).toBeTruthy();
  expect(screen.getByText('1', { selector: 'dd' })).toBeTruthy();
});

it('keeps the original installation text in a protected disclosure and handles the rate limit', async () => {
  const snippet = 'services:\n  gateway:\n    environment:\n      AIM_PAIRING_CODE: ABCD-EFGH-JKLM';
  mocks.pair.mockResolvedValueOnce({
    code: 'ABCD-EFGH-JKLM', expires_at: new Date(Date.now() + 900_000).toISOString(),
    compose_snippet: snippet, install_guide_url: 'https://example.test/install',
  });
  mocks.pair.mockRejectedValueOnce({ response: { status: 429, data: { error: { code: 'pairing_rate_limited' } } } });
  render(<GatewaysPage />);
  const create = () => screen.getByRole('button', { name: 'Create pairing code' }) as HTMLButtonElement;
  await waitFor(() => expect(create().disabled).toBe(false));
  fireEvent.click(create());
  const reveal = await screen.findByRole('region', { name: 'Pairing code' });
  const details = reveal.querySelector('details');
  expect(details?.open).toBe(false);
  expect(details?.querySelector('pre')?.textContent).toBe(snippet);
  expect(reveal.getAttribute('data-replay-exclude')).toBe('true');
  expect(screen.getByRole('link', { name: 'Read the install guide' }).getAttribute('href')).toBe('https://example.test/install');
  expect(screen.queryByRole('button', { name: /copy/i })).toBeNull();
  fireEvent.click(create());
  expect(await screen.findByText(/there were too many/)).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Pairing code' })).toBeNull();
});

it('keeps creation disabled when capability loading fails until an explicit retry', async () => {
  mocks.pairingCapabilities.mockRejectedValueOnce(new Error('unavailable'));
  render(<GatewaysPage />);
  await screen.findByRole('alert');
  const create = screen.getByRole('button', { name: 'Create pairing code' }) as HTMLButtonElement;
  expect(create.disabled).toBe(true);
  expect(mocks.pair).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(create.isConnected).toBe(false));
  expect((screen.getByRole('button', { name: 'Create pairing code' }) as HTMLButtonElement).disabled).toBe(false);
  expect(mocks.pairingCapabilities).toHaveBeenCalledTimes(2);
});

it('hides gateway content on flag and other errors', async () => {
  mocks.list.mockRejectedValue({ response: { data: { error: { code: 'gateway_disabled' } } } });
  const view = render(<GatewaysPage />);
  await screen.findByText(/We could not open gateways for this account/);
  expect((screen.getByRole('button', { name: 'Create pairing code' }) as HTMLButtonElement).disabled).toBe(true);
  view.unmount();
  mocks.list.mockRejectedValue(new Error('network'));
  render(<GatewaysPage />);
  await screen.findByRole('alert');
  expect(screen.queryByText(/We could not open gateways for this account/)).toBeNull();
});

it.each([
  [['totp_enabled', 'stripe_payouts_live']],
  [['stripe_payouts_live']],
  [['future_step']],
])('guides seller setup for %j', async (missing_steps) => {
  mocks.capabilities.mockResolvedValue({ seller: { persisted_status: 'active', effective_status: 'provisioning', missing_steps } });
  mocks.list.mockRejectedValue({ response: { status: 403, data: { detail: {
    error: 'capability_required', capability: 'seller', persisted_status: 'active',
    effective_status: 'provisioning', missing_steps, reason: 'readiness_gap',
  } } } });
  render(<GatewaysPage />);
  await screen.findByText('Finish your seller account setup before connecting a gateway.');
  expect(screen.getAllByRole('listitem')).toHaveLength(missing_steps.length);
  if (missing_steps.includes('totp_enabled')) expect(screen.getByRole('link', { name: 'Turn on two-step sign-in' }).getAttribute('href')).toBe('/dashboard/settings#security');
  if (missing_steps.includes('stripe_payouts_live')) expect(screen.getByRole('link', { name: 'Finish Stripe payouts setup' }).getAttribute('href')).toBe('/dashboard');
  if (missing_steps.includes('future_step')) {
    expect(screen.getByRole('link', { name: 'Review seller setup' }).getAttribute('href')).toBe('/dashboard');
  }
  expect(screen.queryByText(/We could not open gateways for this account/)).toBeNull();
});

it('gives the platform switch precedence over missing seller steps', async () => {
  mocks.capabilities.mockResolvedValue({ seller: { persisted_status: 'provisioning', effective_status: 'provisioning', missing_steps: ['totp_enabled'] } });
  mocks.list.mockRejectedValue({ response: { status: 404, data: { error: { code: 'gateway_disabled' } } } });
  render(<GatewaysPage />);
  await screen.findByText(/We could not open gateways for this account/);
  expect(screen.queryByRole('region', { name: 'Seller setup' })).toBeNull();
});

it.each([
  ['network failure', new Error('network')],
  ['HTTP 500', { response: { status: 500, data: {} } }],
  ['HTTP 500 with capability detail', { response: { status: 500, data: { detail: {
    error: 'capability_required', capability: 'seller', effective_status: 'provisioning', missing_steps: ['totp_enabled'],
  } } } }],
  ['HTTP 403 without capability detail', { response: { status: 403, data: {} } }],
])('shows a load error for a provisioning seller after %s', async (_label, error) => {
  mocks.capabilities.mockResolvedValue({ seller: { effective_status: 'provisioning', missing_steps: ['totp_enabled'] } });
  mocks.list.mockRejectedValue(error);
  render(<GatewaysPage />);
  await screen.findByRole('alert');
  expect(screen.queryByRole('region', { name: 'Seller setup' })).toBeNull();
  expect(screen.queryByText(/We could not open gateways for this account/)).toBeNull();
});

it('uses fresh readiness from a capability-required response', async () => {
  mocks.capabilities.mockResolvedValue({ seller: { persisted_status: 'active', effective_status: 'active', missing_steps: [] } });
  mocks.list.mockRejectedValue({ response: { status: 403, data: { detail: {
    error: 'capability_required', capability: 'seller', persisted_status: 'active',
    effective_status: 'provisioning', missing_steps: ['stripe_payouts_live'], reason: 'readiness_gap',
  } } } });
  render(<GatewaysPage />);
  await screen.findByRole('link', { name: 'Finish Stripe payouts setup' });
  expect(screen.queryByRole('link', { name: 'Turn on two-step sign-in' })).toBeNull();
});
