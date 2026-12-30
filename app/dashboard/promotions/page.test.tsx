// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import axios from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SponsoredBooking } from '@/lib/sponsoredSlots';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import PromotionsPage from './page';

const send = vi.fn<(request: Request) => Promise<Response>>();
const defaultAdapter = axios.defaults.adapter;
const token = (sub: string, version: number) => `e30.${btoa(JSON.stringify({ sub, version }))}.fixture`;
const booking: SponsoredBooking = {
  booking_id: 'a/b', seller_id: 'seller', listing_id: 'listing-1',
  scope_type: 'category', scope_key: 'financial-data', slot_position: 2, duration_days: 7,
  paid_seconds: 604800, created_at: '2030-01-01T00:00:00Z', quoted_start: '2030-01-02T00:00:00Z',
  net_cents: 8900, tax_cents: 100, gross_cents: 9000, currency: 'USD',
  rate_card_version: '1', terms_version: '2', disclosure_version: '3',
  withdrawn_at: null, closed_at: null, override_at: null, state: 'active',
  range_seconds: { booked: 90061, hold: 0 }, captured_cents: 9000, refunded_cents: 250, disputed_cents: 750,
  metrics: { impressions: 120, clicks: 6, inquiries: 2 },
};

function page(client = new QueryClient()) {
  return render(<QueryClientProvider client={client}><PromotionsPage /></QueryClientProvider>);
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', 'true');
  useAuthStore.setState({
    user: { id: 'seller' } as User, token: token('seller', 1), hydrated: true, isAuthenticated: true,
  });
  send.mockReset();
  vi.stubGlobal('fetch', send);
  axios.defaults.adapter = 'fetch';
});
afterEach(() => {
  cleanup();
  axios.defaults.adapter = defaultAdapter;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([undefined, 'false', 'TRUE'])('returns not found without reads with flag %s', flag => {
  vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', flag);
  expect(() => page()).toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
  expect(send).not.toHaveBeenCalled();
});

it('waits for sign-in before fetching bookings', () => {
  useAuthStore.setState({ user: null, isAuthenticated: false });
  page();
  expect(screen.getByRole('link', { name: 'Sign in' })).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
});

it('reads private booking details on selection and displays current payments, time and metrics', async () => {
  send.mockResolvedValueOnce(Response.json([booking]))
    .mockResolvedValueOnce(Response.json({ ...booking, metrics: { ...booking.metrics, clicks: 9 } }));
  page();
  const row = await screen.findByRole('button', { name: /Financial data · Slot 2 · active.*listing-1/ });
  expect(send).toHaveBeenCalledTimes(1);
  expect(new URL(send.mock.calls[0][0].url).search).toBe('?limit=20&offset=0');
  fireEvent.click(row);
  const heading = await screen.findByRole('heading', { name: /Financial data/ });
  const detail = within(heading.closest('section')!);
  expect(new URL(send.mock.calls[1][0].url).pathname).toBe('/api/v1/sponsored-slots/bookings/a%2Fb');
  for (const [request] of send.mock.calls) {
    expect(request.cache).toBe('no-store');
    expect(request.headers.get('Cache-Control')).toBe('no-store');
    expect(request.headers.get('Authorization')).toBe(`Bearer ${token('seller', 1)}`);
  }
  for (const [label, value] of [
    ['booked', '1d 1h 1m 1s'], ['hold', '0s'], ['Captured', '$90.00'], ['Refunded', '$2.50'],
    ['Disputed', '$7.50'], ['impressions', '120'], ['clicks', '9'], ['inquiries', '2'],
  ]) {
    expect(detail.getByText(label).nextElementSibling?.textContent).toBe(value);
  }
  fireEvent.click(row);
  expect(screen.queryByText('Performance')).toBeNull();
});

it('paginates without keeping the previous booking open', async () => {
  send.mockResolvedValueOnce(Response.json(Array.from({ length: 20 }, (_, i) => ({ ...booking, booking_id: String(i) }))))
    .mockResolvedValueOnce(Response.json(booking)).mockResolvedValueOnce(Response.json([]));
  page();
  fireEvent.click((await screen.findAllByRole('button', { name: /Slot 2/ }))[0]);
  await screen.findByText('Performance');
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  await screen.findByText('No more bookings.');
  expect(new URL(send.mock.calls[2][0].url).search).toBe('?limit=20&offset=20');
  expect(screen.queryByText('Performance')).toBeNull();
});

it.each(['list', 'detail'])('blocks a cross-account refresh during the booking %s before replay', async read => {
  const client = new QueryClient();
  const other = { ...booking, seller_id: 'other', listing_id: 'other-listing' };
  if (read === 'detail') send.mockResolvedValueOnce(Response.json([booking]));
  send.mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ access_token: token('other', 2) }))
    .mockResolvedValue(Response.json(read === 'detail' ? other : [other]));
  page(client);
  if (read === 'detail') fireEvent.click(await screen.findByRole('button', { name: /Slot 2/ }));

  await screen.findByText('Could not verify your seller session.');
  expect(useAuthStore.getState().token).toBe(token('other', 2));
  expect(new URL(send.mock.lastCall![0].url).pathname).toBe('/api/v1/auth/refresh');
  expect(send).toHaveBeenCalledTimes(read === 'detail' ? 3 : 2);
  expect(screen.queryByText(/other-listing|listing-1/)).toBeNull();
  expect(client.getQueryData(read === 'detail'
    ? ['sponsored-booking', 'seller', booking.booking_id]
    : ['sponsored-bookings', 'seller', 0])).toBeUndefined();
});

it.each(['list', 'detail'])('replays the booking %s after a same-seller refresh', async read => {
  if (read === 'detail') send.mockResolvedValueOnce(Response.json([booking]));
  send.mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ access_token: token('seller', 2) }))
    .mockResolvedValueOnce(Response.json(read === 'detail' ? booking : [booking]));
  page();
  const row = await screen.findByRole('button', { name: /Slot 2/ });
  if (read === 'detail') {
    fireEvent.click(row);
    await screen.findByText('Performance');
  }
  expect(send.mock.lastCall![0].headers.get('Authorization')).toBe(`Bearer ${token('seller', 2)}`);
});
