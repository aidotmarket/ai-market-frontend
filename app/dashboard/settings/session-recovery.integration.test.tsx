// @vitest-environment jsdom
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import SettingsPage from './page';
import SellerPublicName from './SellerPublicName';
import { AuthorityScreen } from './SellerAuthority';
import { PendingProfileChanges } from '@/components/PendingProfileChanges';
import { api, refreshAccessToken } from '@/api/client';
import { nativeClient } from '@/api/connector-seller-settings';
import { useAuthStore } from '@/store/auth';
import { advanceAuthSessionOwner, authSessionOwner } from '@/lib/auth-session-owner';
import { sessionCsrf } from '@/lib/session-csrf';
import { authority, id } from '@/tests/fixtures/seller-authority';
import type { User } from '@/types';
import { COMPANY_NAME_TOGGLE_LABEL } from '@/components/listings/publisherStrings';

// Only unrelated UI dependencies are replaced. All section reads, controllers,
// auth store, coordinator, interceptors, and API error mapping are real.
vi.hoisted(() => vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://settings-fixture.invalid'));
vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/dashboard/settings', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('./ConnectedApps', () => ({ default: () => null }));
vi.mock('@/hooks/useSellerSwitches', () => ({ useSellerSwitches: () => null }));

const user = { id: id(99), role: 'buyer', email: 'fixture@example.test', created_at: '2026-01-01T00:00:00Z' } as User;
const otherAccount = id(100);
const tokenExpiry = Math.floor(Date.now() / 1000) + 3600;
const token = (generation: number, sub: unknown = user.id) => `e30.${btoa(JSON.stringify({ exp: tokenExpiry, generation, sub }))}.sig`;
const ownOperation = () => () => true;
const row = { id: id(1), revision: 1, created_at: '2026-01-01T00:00:00Z', state: 'pending', ready_to_reconfirm: true, intent: { kind: 'profile_email', email: 'pending@example.test' } };
const carePath = '/notifications/preferences/care';
const authorityPath = '/connector-seller-settings';
const care = { onboarding_activation: false, ongoing_digests: true, transactional_enabled: true };
const bothOff = { ...care, ongoing_digests: false };
const capabilities = { seller: { effective_status: 'not_requested' } };
const careSection = () => within(screen.getByRole('region', { name: 'Email preferences' }));
const digestLabel = 'Ongoing digest emails';
const digestSwitch = () => careSection().getByRole<HTMLInputElement>('switch', { name: digestLabel });
const cases = [
  { name: 'public name', path: '/profiles/seller/me', view: () => <SellerPublicName ownOperation={ownOperation} />, data: { public_display_name: 'Recovered name', show_public_display_name: true }, success: () => expect((screen.getByLabelText('Public business name') as HTMLInputElement).value).toBe('Recovered name') },
  { name: 'capabilities', path: '/auth/capabilities', view: () => <SettingsPage />, data: capabilities, success: () => expect(screen.getByText('Buyer')).toBeTruthy() },
  { name: 'care preferences', path: carePath, view: () => <SettingsPage />, data: care, success: () => expect((screen.getByRole('switch', { name: 'Ongoing digest emails' }) as HTMLInputElement).checked).toBe(true) },
  { name: 'authority', path: authorityPath, view: () => <AuthorityScreen switches={null} />, data: authority, success: () => expect(screen.getByText(/Authority version 4/)).toBeTruthy() },
  { name: 'pending changes', path: '/support/pending-profile-changes', view: () => <PendingProfileChanges />, data: [row], success: () => expect(screen.getByText('pending@example.test')).toBeTruthy() },
];
const original = [api.defaults.adapter, nativeClient.defaults.adapter, axios.defaults.adapter];
const unexpected: string[] = [];
function refuse(description: string): never {
  unexpected.push(description);
  throw new Error(description);
}
beforeEach(() => {
  unexpected.length = 0;
  axios.defaults.adapter = api.defaults.adapter = nativeClient.defaults.adapter =
    async config => refuse(`Unexpected request: ${config.method} ${config.url}`);
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => refuse('Unexpected fetch'));
  vi.spyOn(XMLHttpRequest.prototype, 'open').mockImplementation(() => refuse('Unexpected XHR'));
  advanceAuthSessionOwner();
  useAuthStore.setState({ user, token: token(0), hydrated: true, isLoading: false, isAuthenticated: true });
});
afterEach(() => {
  cleanup();
  [api.defaults.adapter, nativeClient.defaults.adapter, axios.defaults.adapter] = original;
  vi.restoreAllMocks();
  expect(unexpected).toEqual([]);
});
function installTransport(handle: (config: InternalAxiosRequestConfig) => unknown | Promise<unknown>) {
  const adapter = async (config: InternalAxiosRequestConfig) => response(config, await handle(config));
  const getAdapter = axios.getAdapter;
  vi.spyOn(axios, 'getAdapter').mockImplementation(selected => selected === 'fetch' ? adapter : getAdapter(selected));
  const native = vi.fn(async (config: InternalAxiosRequestConfig) => {
    if (config.method !== 'get' || config.url !== authorityPath) return refuse(`Unexpected native request: ${config.method} ${config.url}`);
    return response(config, await handle(config));
  });
  api.defaults.adapter = adapter;
  nativeClient.defaults.adapter = native;
  return native;
}
function response(config: InternalAxiosRequestConfig, data: unknown, status = 200) {
  return { config, data, status, statusText: status === 200 ? 'OK' : 'Fixture refusal', headers: {} };
}
function siblingData(config: InternalAxiosRequestConfig) {
  if (config.method === 'get') {
    if (config.url === carePath) return care;
    if (config.url === '/auth/capabilities') return capabilities;
    if (config.url === authorityPath) return authority;
  }
  return refuse(`Unexpected request: ${config.method} ${config.url}`);
}
function fixtureRefresh(refresh: () => string | Promise<string>) {
  return vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
    if (url !== 'https://settings-fixture.invalid/api/v1/auth/refresh') return refuse('Unexpected refresh transport');
    expect(body).toEqual({});
    expect(config?.withCredentials).toBe(true);
    return { data: { access_token: await refresh() } };
  });
}
function careTransport(handle: (config: InternalAxiosRequestConfig) => unknown | Promise<unknown>) {
  const careRequest = vi.fn(handle);
  const native = installTransport(config => config.url === carePath ? careRequest(config) : siblingData(config));
  return { careRequest, native };
}
function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function transport(path: string, data: unknown, status: (read: number) => number) {
  let reads = 0, generation = 0;
  const refresh = fixtureRefresh(() => token(++generation));
  installTransport(config => {
    if (config.url !== path || config.method !== 'get') return siblingData(config);
    const code = status(++reads);
    if (code !== 200) throw new AxiosError('Section refusal', 'ERR_BAD_RESPONSE', config, undefined, response(config, data, code));
    return data;
  });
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


it('refreshes a refused care write without replay and uses the refreshed session for an explicit opt-out retry', async () => {
  const refresh = fixtureRefresh(() => token(1));
  const calls: string[] = [];
  const { native } = careTransport(config => {
    expect(config.baseURL).toMatch(/\/api\/v1$/);
    const retried = calls.includes('put');
    calls.push(config.method!);
    const bearer = token(retried ? 1 : 0);
    expect(config.headers.get('Authorization')).toBe(`Bearer ${bearer}`);
    if (config.method === 'get') return care;
    expect(config.method).toBe('put');
    expect(config.headers.get('X-CSRF-Token')).toBe(sessionCsrf(bearer));
    expect(JSON.parse(config.data)).toEqual({ ongoing_digests: false });
    if (!retried) throw new AxiosError('Refused', 'ERR_BAD_REQUEST', config, undefined, response(config, null, 401));
    return bothOff;
  });

  render(<SettingsPage />);
  fireEvent.click(await careSection().findByRole('switch', { name: digestLabel }));
  const retry = await screen.findByRole('button', { name: 'Retry save' });
  expect(native).toHaveBeenCalledWith(expect.objectContaining({ method: 'get', url: authorityPath }));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(calls).toEqual(['get', 'put']);
  fireEvent.click(retry);
  await screen.findByText('Email preference confirmed.');
  expect(calls).toEqual(['get', 'put', 'get', 'put']);
  expect(digestSwitch().checked).toBe(false);
});

it('refuses hydration replay when refresh changes the bearer subject without changing the displayed account', async () => {
  const owner = authSessionOwner();
  const refresh = fixtureRefresh(() => token(1, otherAccount));
  const { careRequest } = careTransport(config => {
    if (config.headers.get('Authorization') === `Bearer ${token(0)}`) {
      throw new AxiosError('Expired', 'ERR_BAD_REQUEST', config, undefined, response(config, null, 401));
    }
    return { ...care, onboarding_activation: true };
  });
  render(<SettingsPage />);
  expect((await careSection().findByRole('alert')).textContent).toMatch(/couldn’t confirm your account/);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(careRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: 'get' }));
  expect(careSection().queryAllByRole('switch')).toHaveLength(0);
  expect(authSessionOwner()).toBe(owner);
  expect(useAuthStore.getState()).toMatchObject({ user, token: token(1, otherAccount) });

  refresh.mockResolvedValueOnce({ data: { access_token: token(2) } });
  await act(async () => { await refreshAccessToken(); });
  fireEvent.click(await retryButton());
  await careSection().findByRole('switch', { name: digestLabel });
  expect(careRequest).toHaveBeenCalledTimes(2);
  expect(careRequest.mock.calls[1][0].headers.get('Authorization')).toBe(`Bearer ${token(2)}`);
});

it.each([
  { subject: user.id, accepted: true },
  { subject: otherAccount, accepted: false },
  { subject: null, accepted: false },
])('checks the final bearer and CSRF on a PUT queued behind refresh (subject $subject)', async ({ subject, accepted }) => {
  const rotation = pending<string>();
  const refresh = fixtureRefresh(() => rotation.promise);
  const { careRequest } = careTransport(config => config.method === 'get' ? care : bothOff);
  render(<SettingsPage />);
  await careSection().findByRole('switch', { name: digestLabel });
  const flight = refreshAccessToken();
  fireEvent.click(digestSwitch());
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(careRequest.mock.calls.map(([config]) => config.method)).toEqual(['get']);

  const replacement = token(1, subject);
  await act(async () => { rotation.resolve(replacement); await flight; });
  if (accepted) {
    expect(await careSection().findByText('Email preference confirmed.')).toBeTruthy();
    expect(careRequest.mock.calls.map(([config]) => config.method)).toEqual(['get', 'put']);
    const config = careRequest.mock.calls[1][0];
    expect(config.headers.get('Authorization')).toBe(`Bearer ${replacement}`);
    expect(config.headers.get('X-CSRF-Token')).toBe(sessionCsrf(replacement));
    expect(JSON.parse(config.data)).toEqual({ ongoing_digests: false });
    expect(digestSwitch().checked).toBe(false);
  } else {
    expect((await careSection().findByRole('alert')).textContent).toMatch(/couldn’t confirm your account/);
    expect(careRequest.mock.calls.map(([config]) => config.method)).toEqual(['get']);
    expect(digestSwitch().checked).toBe(true);
  }
});

it('drops a refused PUT from a retired settings visit before it can trigger refresh', async () => {
  const refusal = pending<void>();
  const refresh = fixtureRefresh(() => token(1));
  const { careRequest } = careTransport(async config => {
    if (config.method === 'get') return care;
    await refusal.promise;
    throw new AxiosError('Expired', 'ERR_BAD_REQUEST', config, undefined, response(config, null, 401));
  });
  render(<SettingsPage />);
  fireEvent.click(await careSection().findByRole('switch', { name: digestLabel }));
  await waitFor(() => expect(careRequest).toHaveBeenLastCalledWith(expect.objectContaining({ method: 'put' })));
  act(() => {
    useAuthStore.setState({ user: { ...user, id: otherAccount }, token: token(1, otherAccount) });
    useAuthStore.setState({ user, token: token(0) });
  });
  await careSection().findByRole('switch', { name: digestLabel });
  await act(async () => refusal.resolve());

  expect(careRequest.mock.calls.map(([config]) => config.method)).toEqual(['get', 'put', 'get']);
  expect(refresh).not.toHaveBeenCalled();
  expect(digestSwitch().checked).toBe(true);
  expect(careSection().queryByRole('alert')).toBeNull();
});

it('refuses explicit retry after a refused PUT refreshes to another subject and recovers after same-account sign-in is restored', async () => {
  const refresh = fixtureRefresh(() => token(1, otherAccount));
  let refused = false;
  const { careRequest } = careTransport(config => {
    if (config.method === 'get') return care;
    if (!refused) {
      refused = true;
      throw new AxiosError('Expired', 'ERR_BAD_REQUEST', config, undefined, response(config, null, 401));
    }
    return bothOff;
  });
  render(<SettingsPage />);
  fireEvent.click(await careSection().findByRole('switch', { name: digestLabel }));
  const retry = await careSection().findByRole('button', { name: 'Retry save' });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(careRequest.mock.calls.map(([config]) => config.method)).toEqual(['get', 'put']);
  fireEvent.click(retry);
  await careSection().findByText(/couldn’t confirm your account/);
  expect(careRequest.mock.calls.map(([config]) => config.method)).toEqual(['get', 'put']);
  expect(digestSwitch().checked).toBe(true);

  refresh.mockResolvedValueOnce({ data: { access_token: token(2) } });
  await act(async () => { await refreshAccessToken(); });
  expect(careRequest.mock.calls.map(([config]) => config.method)).toEqual(['get', 'put']);
  fireEvent.click(careSection().getByRole('button', { name: 'Retry save' }));
  await careSection().findByText('Email preference confirmed.');
  expect(careRequest.mock.calls.map(([config]) => config.method)).toEqual(['get', 'put', 'get', 'put']);
  expect(careRequest.mock.calls.slice(2).map(([config]) => config.headers.get('Authorization')))
    .toEqual([`Bearer ${token(2)}`, `Bearer ${token(2)}`]);
});

it.each([
  { method: 'get', subject: otherAccount, accepted: false },
  { method: 'put', subject: otherAccount, accepted: false },
  { method: 'get', subject: user.id, accepted: true },
  { method: 'put', subject: user.id, accepted: true },
])('checks account continuity at $method completion (accepted $accepted)', async ({ method, subject, accepted }) => {
  const completion = pending<typeof care>();
  const { careRequest } = careTransport(config => config.method === method ? completion.promise : care);
  render(<SettingsPage />);
  if (method === 'put') fireEvent.click(await careSection().findByRole('switch', { name: digestLabel }));
  await waitFor(() => expect(careRequest).toHaveBeenLastCalledWith(expect.objectContaining({ method })));
  await act(async () => {
    useAuthStore.setState({ token: token(1, subject) });
    completion.resolve(bothOff);
  });

  if (accepted) {
    await careSection().findByText(method === 'get' ? 'Email preferences loaded.' : 'Email preference confirmed.');
    expect(digestSwitch().checked).toBe(false);
  } else {
    expect((await careSection().findByRole('alert')).textContent).toMatch(/couldn’t confirm your account/);
    if (method === 'get') expect(careSection().queryAllByRole('switch')).toHaveLength(0);
    else expect(digestSwitch().checked).toBe(true);
    expect(careSection().queryByText('Email preference confirmed.')).toBeNull();
  }
});
