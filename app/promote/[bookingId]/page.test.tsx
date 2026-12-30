// @vitest-environment jsdom
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { checkoutStorageKey, saveCheckout } from '@/lib/sponsoredCheckoutStorage';
import PromoteReturnPage from './page';

const auth = { user: { id: 'seller' }, hydrated: true, isAuthenticated: true };
vi.mock('@/store/auth', () => ({ useAuthStore: () => auth }));
vi.mock('@/api/client', () => ({ api: { get: vi.fn() } }));

const id = '7c1c23d9-d126-4a43-aef2-e4b7f582ee73';
const get = vi.mocked(api.get);
const pending = { data: { state: 'checkout', message: null } };
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function page(bookingId = id) {
  const params = Promise.resolve({ bookingId });
  await act(async () => {
    render(<Suspense><PromoteReturnPage params={params} /></Suspense>);
    await params;
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', 'true');
  auth.hydrated = auth.isAuthenticated = true;
  get.mockReset().mockResolvedValue(pending);
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it.each([undefined, 'false'])('hides the booking for flag %s', async flag => {
  vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', flag);
  await page();
  expect(screen.getByText('Sponsored listings are unavailable.')).toBeTruthy();
  expect(get).not.toHaveBeenCalled();
});

it.each(['hydrated', 'isAuthenticated'] as const)('requires %s before checking the booking', async key => {
  auth[key] = false;
  await page();
  expect(get).not.toHaveBeenCalled();
  if (key === 'isAuthenticated') {
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(`/login?redirect=%2Fpromote%2F${id}`);
  }
});

it.each(['bad-id', id + '/other', '00000000-0000-0000-0000-00000000000g'])('rejects invalid ID %s locally', async value => {
  await page(value);
  expect(screen.getByRole('alert').textContent).toMatch(/Invalid booking/);
  expect(get).not.toHaveBeenCalled();
});

it('polls every four seconds for twelve attempts and permits manual refresh', async () => {
  await page();
  expect(screen.getByRole('link', { name: 'Your promotions' }).getAttribute('href')).toBe('/dashboard/promotions');
  expect(get).toHaveBeenCalledWith(`/sponsored-slots/checkout/${id}`, {
    adapter: 'fetch', fetchOptions: { cache: 'no-store' }, signal: expect.any(AbortSignal),
  });
  expect(screen.getByRole('status').textContent).toMatch(/Waiting for checkout/);
  await advance(3999);
  expect(get).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(get).toHaveBeenCalledTimes(2);
  await advance(60_000);
  expect(get).toHaveBeenCalledTimes(13);
  expect(screen.getByText(/checks have paused/)).toBeTruthy();
  get.mockResolvedValueOnce({ data: { state: 'active', message: null } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })); });
  expect(get).toHaveBeenCalledTimes(14);
  expect(screen.getByText('Your promotion is booked')).toBeTruthy();
});

it.each([
  ['active', null, /Your promotion is booked/],
  ['closed', null, /booking is closed/],
  ['void', 'Checkout voided', /Checkout voided/],
] as const)('stops polling when the booking becomes %s', async (state, message, label) => {
  const key = checkoutStorageKey('seller', 'listing');
  saveCheckout(key, { token: 'token', request_key: crypto.randomUUID(), booking_id: id,
    expires_at: new Date(Date.now() + 60_000).toISOString() });
  get.mockResolvedValueOnce(pending).mockResolvedValueOnce({ data: { state, message } });
  await page();
  expect(sessionStorage.getItem(key)).toBeTruthy();
  await advance(4000);
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(screen.getByRole('status').textContent).toMatch(label);
  await advance(60_000);
  expect(get).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
});

it.each([[404, /Booking unavailable/], [503, /Could not check/]] as const)('handles %i and allows refresh', async (status, label) => {
  get.mockRejectedValueOnce({ response: { status } });
  await page();
  expect(screen.getByRole('alert').textContent).toMatch(label);
  await advance(8000);
  expect(get).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })); });
  expect(screen.getByRole('status').textContent).toMatch(/Waiting for checkout/);
});

it('cancels the timer and aborts the request on unmount', async () => {
  await page();
  const signal = get.mock.calls[0][1]?.signal;
  cleanup();
  expect(signal?.aborted).toBe(true);
  await advance(8000);
  expect(get).toHaveBeenCalledTimes(1);
});
