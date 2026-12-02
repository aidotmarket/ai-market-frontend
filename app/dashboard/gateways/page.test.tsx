// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/store/auth';
import GatewaysPage from './page';
import { gateway } from './fixtures';
import type { User } from '@/types';
import type { GatewayRelease, PairingAttempt } from '@/types/sellerGateway';
import { withPairingReceipt } from '@/lib/gateway-access';

const mocks = vi.hoisted(() => ({
  capabilities: vi.fn(), list: vi.fn(), pair: vi.fn(), pairingCapabilities: vi.fn(),
  release: vi.fn(), createAttempt: vi.fn(), byRequest: vi.fn(), readAttempt: vi.fn(), cancelAttempt: vi.fn(),
}));
vi.mock('@/api/capabilities', () => ({ getCapabilities: mocks.capabilities }));
vi.mock('@/api/sellerGateways', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/sellerGateways')>(),
  listSellerGateways: mocks.list, createPairingCode: mocks.pair, getPairingCapabilities: mocks.pairingCapabilities,
  getGatewayRelease: mocks.release, createPairingAttempt: mocks.createAttempt, getPairingAttemptByRequest: mocks.byRequest,
  getPairingAttempt: mocks.readAttempt, cancelPairingAttempt: mocks.cancelAttempt,
}));
vi.mock('@/components/seller-workspace/VectoraizImport', () => ({ default: () => null }));
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

beforeEach(() => {
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (name: string, options: LockOptions | (() => unknown), operation?: (lock: { name: string }) => unknown) =>
        Promise.resolve().then(() => typeof options === 'function' ? options() : operation?.({ name })),
    },
  });
  vi.clearAllMocks();
  mocks.capabilities.mockResolvedValue({ seller: { effective_status: 'active' } });
  mocks.list.mockResolvedValue([gateway]);
  mocks.pairingCapabilities.mockResolvedValue({ schema_version: 1, pairing_mode: 'legacy', onboarding_enabled: false });
  mocks.release.mockResolvedValue({ install_guide_url: 'https://example.test/install' });
  useAuthStore.setState({
    hydrated: true, isAuthenticated: true, isLoading: false, token: 'fixture', user: { id: 'seller' } as User,
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'locks');
  localStorage.clear();
  sessionStorage.clear();
});

const waitingAttempt: PairingAttempt = {
  attempt_id: '647e1fc6-0926-4bdf-b564-b8b5a7b3b706',
  request_id: '916794c2-f4b4-4bd0-94c9-e6b84dea1ded',
  state: 'waiting',
  created_at: '2026-03-19T13:00:00Z',
  server_time: '2026-03-19T13:00:00Z',
  expires_at: '2026-03-19T13:15:00Z',
  paired_at: null, gateway_id: null, remaining_creations: 4, creation_reset_at: null, retry_after_seconds: 2,
};
const paused = 'New gateway connections are paused. Try again later.';
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

const release = {
  schema_version: 1, kit_version: '1.2.3', gateway_version: '1.2.3', minimum_version: '1.0.0',
  image: `ghcr.io/aidotmarket/aim-gateway@sha256:${'a'.repeat(64)}`,
  manifest_url: 'https://example.test/manifest.json', signature_url: 'https://example.test/manifest.sig',
  install_guide_url: 'https://example.test/install', onboarding_enabled: false, synthetic_protocol: 1,
} satisfies GatewayRelease;

it.each(['manifest_url', 'signature_url', 'install_guide_url'] as const)('holds Create until retry corrects %s', async field => {
  mocks.pairingCapabilities.mockResolvedValue({ schema_version: 1, pairing_mode: 'new', onboarding_enabled: false });
  const { getGatewayRelease } = await vi.importActual<typeof import('@/api/sellerGateways')>('@/api/sellerGateways');
  mocks.release.mockImplementation(getGatewayRelease);
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ ...release, [field]: 'https://user:dummy@example.invalid/i' }))
    .mockResolvedValueOnce(Response.json({ ...release, [field]: 'https://example.invalid/i?token=sample' }))
    .mockResolvedValueOnce(Response.json(release)));
  render(<GatewaysPage />);
  await screen.findByRole('alert');
  expect(button('Create pairing code').disabled).toBe(true);
  fireEvent.click(button('Retry'));
  await screen.findByRole('alert');
  expect(button('Create pairing code').disabled).toBe(true);
  expect(mocks.createAttempt).not.toHaveBeenCalled();
  fireEvent.click(button('Retry'));
  await waitFor(() => expect(button('Create pairing code').disabled).toBe(false));
  expect(mocks.release).toHaveBeenCalledTimes(3);
});

it('allows legacy Create when preparation cannot load a release', async () => {
  mocks.pairingCapabilities.mockResolvedValue({ schema_version: 1, pairing_mode: 'legacy', onboarding_enabled: true });
  mocks.release.mockRejectedValueOnce(new Error('Unsupported gateway release'));
  mocks.pair.mockResolvedValueOnce({ expires_at: new Date(Date.now() + 900_000).toISOString() });
  render(<GatewaysPage />);
  await screen.findByText(/We could not load the current installation guide/);
  expect(button('Create pairing code').disabled).toBe(false);
  fireEvent.click(button('Create pairing code'));
  await screen.findByRole('region', { name: 'Pairing code' });
  expect(mocks.pair).toHaveBeenCalledOnce();
});

it('recovers a saved waiting attempt on first load while creation is closed and can cancel it', async () => {
  mocks.pairingCapabilities.mockResolvedValue({ schema_version: 1, pairing_mode: 'closed', onboarding_enabled: false });
  mocks.byRequest.mockResolvedValue({ data: waitingAttempt, retryAfter: 2 });
  mocks.cancelAttempt.mockResolvedValue({ data: { ...waitingAttempt, state: 'cancelled' }, retryAfter: null });
  await withPairingReceipt('seller', (_, save) => save(waitingAttempt));
  render(<GatewaysPage />);
  await screen.findByText(paused);
  await screen.findByText('A pairing code is still active.');
  expect(button('Create pairing code').disabled).toBe(true);
  expect(mocks.byRequest).toHaveBeenCalledWith(waitingAttempt.request_id, expect.any(AbortSignal));
  fireEvent.click(button('Cancel pairing code'));
  await screen.findByText(/You cancelled this pairing code/);
  expect(screen.queryByText(/Create a new code when your IT team is ready/)).toBeNull();
  expect(mocks.cancelAttempt).toHaveBeenCalledWith(waitingAttempt.attempt_id, expect.any(AbortSignal));
});

it('clears the reveal when replacement closes and keeps the original attempt available to cancel', async () => {
  mocks.pairingCapabilities
    .mockResolvedValueOnce({ schema_version: 1, pairing_mode: 'new', onboarding_enabled: false })
    .mockResolvedValueOnce({ schema_version: 1, pairing_mode: 'closed', onboarding_enabled: false });
  mocks.createAttempt
    .mockImplementationOnce(async input => ({ data: { ...waitingAttempt, request_id: input.request_id }, retryAfter: 2 }))
    .mockRejectedValueOnce({ response: { status: 503, data: { error: { code: 'pairing_creation_closed' } } } });
  mocks.cancelAttempt.mockResolvedValue({ data: { ...waitingAttempt, state: 'cancelled' }, retryAfter: null });
  render(<GatewaysPage />);
  await waitFor(() => expect(button('Create pairing code').disabled).toBe(false));
  fireEvent.click(button('Create pairing code'));
  await screen.findByRole('region', { name: 'Pairing code' });
  fireEvent.click(button('Replace pairing code'));
  await screen.findByText(paused);
  expect(screen.queryByRole('region', { name: 'Pairing code' })).toBeNull();
  expect(button('Create pairing code').disabled).toBe(true);
  fireEvent.click(button('Cancel pairing code'));
  await screen.findByText(/You cancelled this pairing code/);
  expect(mocks.cancelAttempt).toHaveBeenCalledWith(waitingAttempt.attempt_id, expect.any(AbortSignal));
});

it('uses the shared receipt to replace an attempt in a new tab with preparation disabled', async () => {
  mocks.pairingCapabilities.mockResolvedValue({ schema_version: 1, pairing_mode: 'new', onboarding_enabled: false });
  mocks.createAttempt.mockImplementation(async input => ({ data: { ...waitingAttempt, request_id: input.request_id }, retryAfter: 2 }));
  mocks.byRequest.mockImplementation(async requestId => ({ data: { ...waitingAttempt, request_id: requestId }, retryAfter: 2 }));
  const firstTab = render(<GatewaysPage />);
  await waitFor(() => expect(button('Create pairing code').disabled).toBe(false));
  fireEvent.click(button('Create pairing code'));
  await screen.findByRole('region', { name: 'Pairing code' });
  firstTab.unmount();
  sessionStorage.clear();
  render(<GatewaysPage />);
  await waitFor(() => expect(button('Replace pairing code').disabled).toBe(false));
  expect(screen.queryByRole('region', { name: 'Pairing code' })).toBeNull();
  fireEvent.click(button('Replace pairing code'));
  await waitFor(() => expect(mocks.createAttempt).toHaveBeenLastCalledWith(
    expect.objectContaining({ replace_attempt_id: waitingAttempt.attempt_id }), expect.any(AbortSignal),
  ));
  await screen.findByRole('region', { name: 'Pairing code' });
});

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
  expect(details?.querySelector('button')?.textContent).toBe('Copy');
  expect(reveal.getAttribute('data-replay-exclude')).toBe('true');
  expect(screen.getByRole('link', { name: 'Read the install guide' }).getAttribute('href')).toBe('https://example.test/install');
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
