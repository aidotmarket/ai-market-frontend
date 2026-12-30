// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import type { SponsoredBooking } from '@/lib/sponsoredSlots';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import PromotionsPage from './page';

vi.mock('@/api/client', () => ({ api: { get: vi.fn() } }));
const get = vi.mocked(api.get);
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

function page() {
  return render(<QueryClientProvider client={new QueryClient()}><PromotionsPage /></QueryClientProvider>);
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', 'true');
  useAuthStore.setState({ user: { id: 'seller' } as User, hydrated: true, isAuthenticated: true });
  get.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

it.each([undefined, 'false', 'TRUE'])('makes no reads with flag %s', flag => {
  vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', flag);
  expect(page().container.innerHTML).toBe('');
  expect(get).not.toHaveBeenCalled();
});

it('waits for sign-in before fetching bookings', () => {
  useAuthStore.setState({ user: null, isAuthenticated: false });
  page();
  expect(screen.getByRole('link', { name: 'Sign in' })).toBeTruthy();
  expect(get).not.toHaveBeenCalled();
});

it('reads private booking details on selection and displays current payments, time and metrics', async () => {
  get.mockResolvedValueOnce({ data: [booking] })
    .mockResolvedValueOnce({ data: { ...booking, metrics: { ...booking.metrics, clicks: 9 } } });
  page();
  const row = await screen.findByRole('button', { name: /Financial data · Slot 2 · active.*listing-1/ });
  const options = {
    adapter: 'fetch', fetchOptions: { cache: 'no-store' }, headers: { 'Cache-Control': 'no-store' },
    signal: expect.any(AbortSignal),
  };
  expect(get).toHaveBeenCalledExactlyOnceWith('/sponsored-slots/bookings', {
    ...options, params: { limit: 20, offset: 0 },
  });
  fireEvent.click(row);
  const heading = await screen.findByRole('heading', { name: /Financial data/ });
  const detail = within(heading.closest('section')!);
  expect(get).toHaveBeenLastCalledWith('/sponsored-slots/bookings/a%2Fb', options);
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
  get.mockResolvedValueOnce({ data: Array.from({ length: 20 }, (_, i) => ({ ...booking, booking_id: String(i) })) })
    .mockResolvedValueOnce({ data: booking }).mockResolvedValueOnce({ data: [] });
  page();
  fireEvent.click((await screen.findAllByRole('button', { name: /Slot 2/ }))[0]);
  await screen.findByText('Performance');
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  await screen.findByText('No more bookings.');
  expect(get).toHaveBeenLastCalledWith('/sponsored-slots/bookings', expect.objectContaining({
    params: { limit: 20, offset: 20 },
  }));
  expect(screen.queryByText('Performance')).toBeNull();
});
