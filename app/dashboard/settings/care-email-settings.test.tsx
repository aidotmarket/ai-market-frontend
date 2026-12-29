// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { AxiosError } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getCareEmailPreferences, updateCareEmailPreference } from '@/api/notifications';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import SettingsPage from './page';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/dashboard/settings', useSearchParams: () => new URLSearchParams() }));
vi.mock('./ConnectedApps', () => ({ default: () => null }));
vi.mock('./SellerAuthority', () => ({ default: () => null }));
vi.mock('./SellerOperationContinuation', () => ({ default: () => null }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/api/capabilities', () => ({ getCapabilities: async () => ({ seller: { effective_status: 'not_requested' } }) }));
vi.mock('@/api/notifications', () => ({ getCareEmailPreferences: vi.fn(), updateCareEmailPreference: vi.fn() }));

const get = vi.mocked(getCareEmailPreferences);
const put = vi.mocked(updateCareEmailPreference);
const user = { id: 'alice', role: 'buyer', email: 'alice@example.test', created_at: '2026-01-01T00:00:00Z' } as User;
const secondUser = { ...user, id: 'bob', email: 'bob@example.test' };
const initial = { onboarding_activation: true, ongoing_digests: false, transactional_enabled: true } as const;
const digestOnly = { onboarding_activation: false, ongoing_digests: true, transactional_enabled: true } as const;
const bothOff = { ...initial, onboarding_activation: false };
const section = () => within(screen.getByRole('region', { name: 'Email preferences' }));
const activationSwitch = () => section().getByRole<HTMLInputElement>('switch', { name: 'Onboarding and activation emails' });
const digestSwitch = () => section().getByRole<HTMLInputElement>('switch', { name: 'Ongoing digest emails' });
const ownerScope = (actor = user.id) => expect.objectContaining({ actor, isCurrent: expect.any(Function) });
function deferred() {
  let resolve!: (value: Awaited<ReturnType<typeof getCareEmailPreferences>>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Awaited<ReturnType<typeof getCareEmailPreferences>>>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const unavailable = () => new AxiosError('Backend detail', undefined, undefined, undefined,
  { status: 503 } as NonNullable<AxiosError['response']>);

beforeEach(() => {
  vi.resetAllMocks();
  advanceAuthSessionOwner();
  useAuthStore.setState({ user, token: 'fixture', isAuthenticated: true, isLoading: false, hydrated: true });
  get.mockResolvedValue(initial);
  put.mockResolvedValue(initial);
});
afterEach(cleanup);

it('loads only for an authenticated account and renders the effective switches with essential emails read-only', async () => {
  const pending = deferred();
  get.mockReturnValueOnce(pending.promise);
  useAuthStore.setState({ user: null, token: null, isAuthenticated: false });
  render(<SettingsPage />);
  expect(get).not.toHaveBeenCalled();

  act(() => useAuthStore.setState({ user, token: 'fixture', isAuthenticated: true }));
  expect(section().getByRole('status').textContent).toMatch(/Loading email preferences/);
  expect(section().queryAllByRole('switch')).toHaveLength(0);
  await act(async () => pending.resolve(initial));

  expect(activationSwitch().checked).toBe(true);
  expect(digestSwitch().checked).toBe(false);
  expect(section().getAllByRole('switch')).toHaveLength(2);
  expect(section().getByText(/Essential account emails.*always enabled/)).toBeTruthy();
  expect(activationSwitch().getAttribute('aria-describedby')).toBe('care-email-onboarding_activation-description');
  expect(digestSwitch().getAttribute('aria-describedby')).toBe('care-email-ongoing_digests-description');
  expect(put).not.toHaveBeenCalled();
});

it.each([
  { error: new Error('Backend detail'), copy: /couldn't load your email preferences/i },
  { error: unavailable(), copy: /temporarily unavailable/i },
])('requires a successful read after a load failure ($copy)', async ({ error, copy }) => {
  get.mockRejectedValueOnce(error).mockResolvedValueOnce(digestOnly);
  render(<SettingsPage />);

  expect((await section().findByRole('alert')).textContent).toMatch(copy);
  expect(section().queryAllByRole('switch')).toHaveLength(0);
  expect(section().queryByText(/Backend detail/)).toBeNull();
  expect(put).not.toHaveBeenCalled();

  const status = section().getByRole('status');
  const retry = section().getByRole('button', { name: 'Try again to load email preferences' });
  retry.focus();
  fireEvent.click(retry);
  await section().findByRole('switch', { name: 'Ongoing digest emails' });
  expect(document.activeElement).toBe(status);
  expect(status.textContent).toBe('Email preferences loaded.');
  expect(get).toHaveBeenCalledTimes(2);
  expect(activationSwitch().checked).toBe(false);
  expect(digestSwitch().checked).toBe(true);
});

it('serializes saves and honors an unsubscribe reflected in the effective response', async () => {
  get.mockResolvedValueOnce({ ...initial, ongoing_digests: true });
  const pending = deferred();
  put.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ ...bothOff, ongoing_digests: true });
  render(<SettingsPage />);
  await section().findByRole('switch', { name: 'Onboarding and activation emails' });
  const status = section().getByRole('status');
  const control = activationSwitch();
  control.focus();

  act(() => {
    fireEvent.click(control);
    fireEvent.click(control);
    fireEvent.click(digestSwitch());
  });
  expect(put).toHaveBeenCalledExactlyOnceWith('onboarding_activation', false, ownerScope(), expect.any(AbortSignal));
  expect(control.disabled).toBe(false);
  expect(control.getAttribute('aria-disabled')).toBe('true');
  expect(digestSwitch().getAttribute('aria-disabled')).toBe('true');
  expect(document.activeElement).toBe(control);
  expect(status.textContent).toMatch(/Saving/);

  await act(async () => pending.resolve(bothOff));
  expect(document.activeElement).toBe(control);
  expect(section().getByRole('status')).toBe(status);
  expect(status.textContent).toBe('Email preference confirmed.');
  expect(activationSwitch().checked).toBe(false);
  expect(digestSwitch().checked).toBe(false);
  fireEvent.click(digestSwitch());
  await section().findByText('Email preference confirmed.');
  expect(put).toHaveBeenNthCalledWith(2, 'ongoing_digests', true, ownerScope(), expect.any(AbortSignal));
  expect(activationSwitch().checked).toBe(false);
  expect(digestSwitch().checked).toBe(true);
});

it.each([
  { error: new Error('Network failed'), copy: /couldn't save/i },
  { error: unavailable(), copy: /temporarily unavailable/i },
])('keeps a failed change unsaved and retries only that change ($copy)', async ({ error, copy }) => {
  get.mockResolvedValueOnce({ ...initial, ongoing_digests: true }).mockResolvedValueOnce(initial);
  put.mockRejectedValueOnce(error).mockResolvedValueOnce(bothOff);
  render(<SettingsPage />);
  await section().findByRole('switch', { name: 'Onboarding and activation emails' });

  fireEvent.click(activationSwitch());
  const alert = await section().findByRole('alert');
  expect(alert.textContent).toMatch(/change to turn off onboarding and activation emails is unconfirmed/);
  expect(alert.textContent).toMatch(copy);
  expect(activationSwitch().checked).toBe(true);
  expect(digestSwitch().checked).toBe(true);
  expect(put).toHaveBeenCalledTimes(1);

  const retry = section().getByRole('button', { name: 'Retry save' });
  const status = section().getByRole('status');
  retry.focus();
  act(() => {
    fireEvent.click(retry);
    fireEvent.click(retry);
  });
  await section().findByText('Email preference confirmed.');
  expect(document.activeElement).toBe(status);
  expect(get).toHaveBeenCalledTimes(2);
  expect(put).toHaveBeenCalledTimes(2);
  expect(put).toHaveBeenLastCalledWith('onboarding_activation', false, ownerScope(), expect.any(AbortSignal));
  expect(activationSwitch().checked).toBe(false);
  expect(digestSwitch().checked).toBe(false);
});

it('shows a later opt-out after an ambiguous turn-on and requires a fresh switch action to re-enable', async () => {
  get.mockResolvedValue(bothOff);
  put.mockRejectedValueOnce(new Error('Response lost')).mockResolvedValueOnce(initial);
  render(<SettingsPage />);
  fireEvent.click(await section().findByRole('switch', { name: 'Onboarding and activation emails' }));
  fireEvent.click(await section().findByRole('button', { name: 'Check whether the change was saved' }));
  await section().findByText('Onboarding and activation emails are currently off. Use the switch to turn them on.');

  expect(activationSwitch().checked).toBe(false);
  expect(put).toHaveBeenCalledTimes(1);
  fireEvent.click(activationSwitch());
  await section().findByText('Email preference confirmed.');
  expect(put).toHaveBeenCalledTimes(2);
  expect(put).toHaveBeenLastCalledWith('onboarding_activation', true, ownerScope(), expect.any(AbortSignal));
});

it('reconciles an unconfirmed save that was applied without sending it twice', async () => {
  get.mockResolvedValueOnce(initial).mockResolvedValueOnce(bothOff);
  put.mockRejectedValueOnce(new Error('Response lost'));
  render(<SettingsPage />);
  await section().findByRole('switch', { name: 'Onboarding and activation emails' });
  fireEvent.click(activationSwitch());
  fireEvent.click(await section().findByRole('button', { name: 'Retry save' }));
  await section().findByText('Email preference confirmed.');

  expect(put).toHaveBeenCalledTimes(1);
  expect(activationSwitch().checked).toBe(false);
});

it('can discard an unsaved change and load the current preferences', async () => {
  get.mockResolvedValueOnce(initial).mockResolvedValueOnce(digestOnly);
  put.mockRejectedValueOnce(new Error('Save failed'));
  render(<SettingsPage />);
  await section().findByRole('switch', { name: 'Onboarding and activation emails' });
  fireEvent.click(activationSwitch());
  const reload = await section().findByRole('button', { name: 'Reload email preferences' });
  const status = section().getByRole('status');
  reload.focus();
  fireEvent.click(reload);
  await section().findByRole('switch', { name: 'Ongoing digest emails' });

  expect(document.activeElement).toBe(status);
  expect(put).toHaveBeenCalledTimes(1);
  expect(activationSwitch().checked).toBe(false);
  expect(digestSwitch().checked).toBe(true);
  expect(section().queryByRole('alert')).toBeNull();
});

it('leaves focus with the user when they move away while a reload is pending', async () => {
  const pending = deferred();
  get.mockRejectedValueOnce(unavailable()).mockReturnValueOnce(pending.promise);
  render(<><button>Other settings action</button><SettingsPage /></>);
  const reload = await section().findByRole('button', { name: 'Try again to load email preferences' });
  reload.focus();
  fireEvent.click(reload);
  const other = screen.getByRole('button', { name: 'Other settings action' });
  other.focus();
  await act(async () => pending.resolve(initial));

  expect(document.activeElement).toBe(other);
  expect(section().getByRole('status').textContent).toBe('Email preferences loaded.');
});

it('shows effective values and flags a requested change that the response did not confirm', async () => {
  put.mockResolvedValueOnce({ ...initial, ongoing_digests: true });
  render(<SettingsPage />);
  await section().findByRole('switch', { name: 'Onboarding and activation emails' });
  fireEvent.click(activationSwitch());
  await section().findByText(/Your requested change is unsaved/);
  expect(activationSwitch().checked).toBe(true);
  expect(digestSwitch().checked).toBe(true);
});

it('drops stale hydration across coalesced account changes, even when the same account returns', async () => {
  const stale = deferred();
  const fresh = deferred();
  get.mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise);
  render(<SettingsPage />);

  act(() => {
    useAuthStore.setState({ user: secondUser, token: 'other' });
    useAuthStore.setState({ user, token: 'returning' });
  });
  expect(get).toHaveBeenCalledTimes(2);
  expect(get.mock.calls[0][1].aborted).toBe(true);
  expect(section().queryAllByRole('switch')).toHaveLength(0);
  await act(async () => fresh.resolve(digestOnly));
  await act(async () => stale.resolve(initial));

  expect(activationSwitch().checked).toBe(false);
  expect(digestSwitch().checked).toBe(true);
});

it.each(['fulfilled', 'rejected'])('ignores a retired account’s %s save after the replacement account saves', async outcome => {
  const oldSave = deferred();
  const currentSave = deferred();
  get.mockResolvedValueOnce(initial).mockResolvedValueOnce(digestOnly);
  put.mockReturnValueOnce(oldSave.promise).mockReturnValueOnce(currentSave.promise);
  render(<SettingsPage />);
  await section().findByRole('switch', { name: 'Onboarding and activation emails' });
  fireEvent.click(activationSwitch());

  act(() => {
    advanceAuthSessionOwner();
    useAuthStore.setState({ user: secondUser, token: 'other' });
  });
  expect(put.mock.calls[0][3].aborted).toBe(true);
  await section().findByRole('switch', { name: 'Ongoing digest emails' });
  fireEvent.click(digestSwitch());
  expect(put).toHaveBeenNthCalledWith(2, 'ongoing_digests', false, ownerScope(secondUser.id), expect.any(AbortSignal));
  await act(async () => currentSave.resolve(bothOff));
  await act(async () => {
    if (outcome === 'fulfilled') oldSave.resolve(digestOnly);
    else oldSave.reject(unavailable());
  });

  expect(activationSwitch().checked).toBe(false);
  expect(digestSwitch().checked).toBe(false);
  expect(section().getByRole('status').textContent).toBe('Email preference confirmed.');
  expect(section().queryByRole('alert')).toBeNull();
});
