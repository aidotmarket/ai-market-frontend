// @vitest-environment jsdom
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import SettingsPage from './page';
import SellerPublicName from './SellerPublicName';
import { AuthorityScreen } from './SellerAuthority';
import { PendingProfileChanges } from '@/components/PendingProfileChanges';
import { api, refreshAccessToken } from '@/api/client';
import { nativeClient } from '@/api/connector-seller-settings';
import { useAuthStore } from '@/store/auth';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { sessionCsrf } from '@/lib/session-csrf';
import { authority, id } from '@/tests/fixtures/seller-authority';
import type { User } from '@/types';
import { COMPANY_NAME_TOGGLE_LABEL } from '@/components/listings/publisherStrings';

// Only unrelated UI dependencies are replaced. All section reads, controllers,
// auth store, coordinator, interceptors, and API error mapping are real.
vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/dashboard/settings', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('./ConnectedApps', () => ({ default: () => null }));
vi.mock('@/hooks/useSellerSwitches', () => ({ useSellerSwitches: () => null }));

const user = { id: id(99), role: 'buyer', email: 'fixture@example.test', created_at: '2026-01-01T00:00:00Z' } as User;
const tokenExpiry = Math.floor(Date.now() / 1000) + 3600;
const token = (generation: number) => `e30.${btoa(JSON.stringify({ exp: tokenExpiry, generation }))}.sig`;
const ownOperation = () => () => true;
const row = { id: id(1), revision: 1, created_at: '2026-01-01T00:00:00Z', state: 'pending', ready_to_reconfirm: true, intent: { kind: 'profile_email', email: 'pending@example.test' } };
const carePath = '/notifications/preferences/care';
const care = { onboarding_activation: false, ongoing_digests: true, transactional_enabled: true };
const capabilities = { seller: { effective_status: 'not_requested' } };
const cases = [
  { name: 'public name', path: '/profiles/seller/me', view: () => <SellerPublicName ownOperation={ownOperation} />, data: { public_display_name: 'Recovered name', show_public_display_name: true }, success: () => expect((screen.getByLabelText('Public business name') as HTMLInputElement).value).toBe('Recovered name') },
  { name: 'capabilities', path: '/auth/capabilities', view: () => <SettingsPage />, data: capabilities, success: () => expect(screen.getByText('Buyer')).toBeTruthy() },
  { name: 'care preferences', path: carePath, view: () => <SettingsPage />, data: care, success: () => expect((screen.getByRole('switch', { name: 'Ongoing digest emails' }) as HTMLInputElement).checked).toBe(true) },
  { name: 'authority', path: '/connector-seller-settings', view: () => <AuthorityScreen switches={null} />, data: authority, success: () => expect(screen.getByText(/Authority version 4/)).toBeTruthy() },
  { name: 'pending changes', path: '/support/pending-profile-changes', view: () => <PendingProfileChanges />, data: [row], success: () => expect(screen.getByText('pending@example.test')).toBeTruthy() },
];
const original = [api.defaults.adapter, nativeClient.defaults.adapter];
beforeEach(() => {
  advanceAuthSessionOwner();
  useAuthStore.setState({ user, token: token(0), hydrated: true, isLoading: false, isAuthenticated: true });
});
afterEach(() => {
  cleanup();
  [api.defaults.adapter, nativeClient.defaults.adapter] = original;
  vi.restoreAllMocks();
});
function transport(path: string, data: unknown, status: (read: number) => number) {
  let reads = 0, generation = 0;
  const refresh = vi.spyOn(axios, 'post').mockImplementation(async url => {
    expect(String(url)).toMatch(/\/auth\/refresh$/);
    return { data: { access_token: token(++generation) } };
  });
  const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
    const response = { config, data, status: 200, statusText: 'OK', headers: {} };
    // Settings mounts sibling sections, which return healthy fixture data.
    if (config.url !== path) return { ...response, data: config.url === carePath ? care
      : config.url === '/auth/capabilities' ? capabilities : authority };
    const code = status(++reads);
    if (code !== 200) throw new AxiosError('Section refusal', 'ERR_BAD_RESPONSE', config, undefined, { ...response, status: code });
    return response;
  });
  api.defaults.adapter = adapter; nativeClient.defaults.adapter = adapter;
  return { refresh, reads: () => reads };
}
async function retryButton() {
  const button = await screen.findByRole('button', { name: /Try again/ });
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  return button;
}
async function settle() {
  // Give token subscriptions, trailing focus reads (250 ms), and React effects
  // time to dispatch any forbidden follow-up requests.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
}

it.each(cases)('$name stops persistent 401s after one refresh/replay, retains an error and permits manual retry', async section => {
  const network = transport(section.path, section.data, () => 401);
  render(section.view());
  await retryButton();
  await settle();
  expect(network.reads()).toBe(2);
  expect(network.refresh).toHaveBeenCalledTimes(1);
  // Even a successful sibling refresh and window focus must not restart a
  // section whose request already received 401 after replay.
  await act(async () => { await refreshAccessToken(); window.dispatchEvent(new Event('focus')); });
  await settle();
  expect(network.reads()).toBe(2);
  expect(network.refresh).toHaveBeenCalledTimes(2);
  fireEvent.click(await retryButton());
  await waitFor(() => expect(network.reads()).toBe(4));
  await retryButton(); await settle();
  expect(network.reads()).toBe(4);
  expect(network.refresh).toHaveBeenCalledTimes(3);
});

it.each(cases)('$name allows one session recovery re-read and then stops', async section => {
  const network = transport(section.path, section.data, read => read === 1 ? 503 : 401);
  render(section.view()); await retryButton();
  await act(async () => { await refreshAccessToken(); });
  await waitFor(() => expect(network.reads()).toBe(3));
  await retryButton(); await settle();
  expect(network.reads()).toBe(3);
  expect(network.refresh).toHaveBeenCalledTimes(2);
});

it.each(cases)('$name spends at most one automatic re-read across repeated external rotations', async section => {
  const network = transport(section.path, section.data, () => 503);
  render(section.view()); await retryButton();
  await act(async () => { await refreshAccessToken(); });
  await waitFor(() => expect(network.reads()).toBe(2));
  await retryButton();
  await act(async () => { await refreshAccessToken(); await refreshAccessToken(); });
  await settle();
  expect(network.reads()).toBe(2);
  expect(network.refresh).toHaveBeenCalledTimes(3);
});

it.each(cases)('$name does not re-read because its own refresh preceded a replayed 503', async section => {
  const network = transport(section.path, section.data, read => read === 1 ? 401 : 503);
  render(section.view()); await retryButton(); await settle();
  expect(network.reads()).toBe(2);
  expect(network.refresh).toHaveBeenCalledTimes(1);
});

it.each(cases)('$name recovers its first 401 through the real refresh/replay without manual retry', async section => {
  const network = transport(section.path, section.data, read => read === 1 ? 401 : 200);
  render(section.view());
  await waitFor(section.success);
  await settle();
  expect(network.reads()).toBe(2);
  expect(network.refresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull();
});

it('reveals company consent from the same recovered profile read', async () => {
  const network = transport('/profiles/seller/me', {
    public_display_name: 'Recovered name', show_public_display_name: true, show_company_name: false,
  }, read => read === 1 ? 503 : 200);
  render(<SellerPublicName ownOperation={ownOperation} />);
  await retryButton();
  expect(screen.queryByRole('switch', { name: COMPANY_NAME_TOGGLE_LABEL })).toBeNull();
  await act(async () => { await refreshAccessToken(); });
  await screen.findByRole('switch', { name: COMPANY_NAME_TOGGLE_LABEL });
  await settle();
  expect(network.reads()).toBe(2);
  expect(network.refresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull();
});


it('refreshes a refused care write without replay and uses the refreshed session for an explicit retry', async () => {
  const refresh = vi.spyOn(axios, 'post').mockResolvedValue({ data: { access_token: token(1) } });
  const calls: string[] = [];
  api.defaults.adapter = async config => {
    const response = { config, status: 200, statusText: 'OK', headers: {}, data: capabilities };
    if (config.url !== carePath) return response;
    expect(config.baseURL).toMatch(/\/api\/v1$/);
    const retried = calls.includes('put');
    calls.push(config.method!);
    const bearer = token(retried ? 1 : 0);
    expect(config.headers.get('Authorization')).toBe(`Bearer ${bearer}`);
    if (config.method === 'get') return { ...response, data: care };
    expect(config.method).toBe('put');
    expect(config.headers.get('X-CSRF-Token')).toBe(sessionCsrf(bearer));
    expect(JSON.parse(config.data)).toEqual({ onboarding_activation: true });
    if (!retried) throw new AxiosError('Refused', 'ERR_BAD_REQUEST', config, undefined, { ...response, status: 401 });
    return { ...response, data: { ...care, onboarding_activation: true, ongoing_digests: false } };
  };

  render(<SettingsPage />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Onboarding and activation emails' }));
  const retry = await screen.findByRole('button', { name: 'Retry save' });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(calls).toEqual(['get', 'put']);
  fireEvent.click(retry);
  await screen.findByText('Email preference confirmed.');
  expect(calls).toEqual(['get', 'put', 'get', 'put']);
  expect((screen.getByRole('switch', { name: 'Ongoing digest emails' }) as HTMLInputElement).checked).toBe(false);
});
