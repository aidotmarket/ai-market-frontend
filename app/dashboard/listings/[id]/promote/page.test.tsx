// @vitest-environment jsdom
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { getListingOwnership, getSellerListing } from '@/api/listings';
import type { Quote } from '@/lib/sponsoredSlots';
import PromotePage from './page';

const auth = { user: { id: 'seller' }, hydrated: true, isAuthenticated: true };
const push = vi.fn();
const assign = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/store/auth', () => ({ useAuthStore: () => auth }));
vi.mock('@/api/listings', () => ({ getSellerListing: vi.fn(), getListingOwnership: vi.fn() }));
vi.mock('@/api/client', () => ({ api: { post: vi.fn() } }));

const request = { listing_id: 'listing', scope_key: 'all', slot_position: 1, duration_days: 7 } as const;
const quote: Quote = {
  ...request, seller_id: 'seller', token: 'first', scope_type: 'global',
  quoted_start: '2030-01-01T10:00:00Z', expires_at: '2030-01-01T00:00:00Z',
  rate_card_version: '1A', terms_version: 'terms-v2', disclosure_version: 'disclosure-v3',
  net_cents: 24900, tax_cents: 1234, gross_cents: 26134, currency: 'USD',
  receipt: 'AIM_WY_LLC', refund_terms: 'Refund terms from the quote',
};
const url = 'https://checkout.stripe.com/c/pay/session';
const booking = { booking_id: '7c1c23d9-d126-4a43-aef2-e4b7f582ee73', state: 'checkout', url };
const post = vi.mocked(api.post);
const checkout = 'Continue to Stripe Checkout';
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const click = (name: string) => fireEvent.click(button(name));
const failure = (status: number, detail: unknown) => ({ response: { status, data: { detail } } });

async function page() {
  const params = Promise.resolve({ id: 'listing' });
  await act(async () => {
    render(<Suspense><PromotePage params={params} /></Suspense>);
    await params;
  });
}

async function quoted() {
  post.mockResolvedValueOnce({ data: quote });
  await page();
  click('Get quote');
  await screen.findByRole('button', { name: checkout });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', 'true');
  vi.stubGlobal('window', Object.create(window, { location: { value: { assign } } }));
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2029-12-31T23:59:58Z'));
  auth.hydrated = auth.isAuthenticated = true;
  vi.mocked(getListingOwnership).mockResolvedValue(true);
  vi.mocked(getSellerListing).mockResolvedValue({ id: 'listing', title: 'Market data', status: 'published', category: '  Real Estate  ' });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([undefined, 'false', 'TRUE'])('blocks promotion for flag %s', async flag => {
  vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', flag);
  await page();
  expect(screen.getByText('Sponsored listings are unavailable.')).toBeTruthy();
  expect(getListingOwnership).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it.each(['hydrated', 'isAuthenticated'] as const)('waits for %s before reading the listing', async key => {
  auth[key] = false;
  await page();
  expect(getListingOwnership).not.toHaveBeenCalled();
  if (key === 'isAuthenticated') expect(screen.getByRole('link', { name: 'Sign in' })).toBeTruthy();
});

it('stops at the ownership check for another seller', async () => {
  vi.mocked(getListingOwnership).mockResolvedValue(false);
  await page();
  expect(getSellerListing).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toBeTruthy();
});

it('checks the earliest UTC window and resets it on selection changes', async () => {
  post.mockResolvedValueOnce({ data: { start: quote.quoted_start } }).mockResolvedValueOnce({ data: { start: null } });
  await page();
  click('Check availability');
  expect(post).toHaveBeenCalledWith('/sponsored-slots/availability', request);
  expect(await screen.findByText(/2030-01-01 10:00:00 UTC – 2030-01-08 10:00:00 UTC/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Scope'), { target: { value: 'category' } });
  expect(screen.queryByText(/Earliest window/)).toBeNull();
  expect((screen.getByLabelText('Category key') as HTMLInputElement).value).toBe('real-estate');
  fireEvent.change(screen.getByLabelText('Category key'), { target: { value: 'Housing' } });
  fireEvent.change(screen.getByLabelText('Slot'), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText('Duration'), { target: { value: '30' } });
  click('Check availability');
  expect(post).toHaveBeenLastCalledWith('/sponsored-slots/availability', {
    listing_id: 'listing', scope_key: 'housing', slot_position: 2, duration_days: 30,
  });
  expect(await screen.findByText(/next 90 days/)).toBeTruthy();
});

it('shows the full quote and sends the seller to Stripe', async () => {
  await quoted();
  expect(post).toHaveBeenCalledWith('/sponsored-slots/quote', request);
  for (const value of ['Global (all)', 'Slot #1', '7 days', '$249.00', '$12.34', '$261.34', 'AIM_WY_LLC',
    '1A', 'terms-v2', 'disclosure-v3', quote.refund_terms]) {
    expect(screen.getByText(value, { selector: 'dd' })).toBeTruthy();
  }
  expect(screen.getByRole('timer').textContent).toBe('2 seconds left.');
  post.mockResolvedValueOnce({ data: booking });
  click(checkout);
  await waitFor(() => expect(assign).toHaveBeenCalledWith(url));
  expect(post).toHaveBeenLastCalledWith('/sponsored-slots/checkout', {
    token: 'first', request_key: expect.stringMatching(/^[0-9a-f-]{36}$/),
  }, { skipAuthReplay: true, refreshAuthWithoutReplay: true });
});

it('blocks checkout on expiry and lets the seller refresh', async () => {
  await quoted();
  await act(async () => { vi.setSystemTime(new Date(quote.expires_at)); click(checkout); });
  expect(post).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('alert').textContent).toMatch(/expired/);
  post.mockResolvedValueOnce({ data: { ...quote, expires_at: '2030-02-01T00:00:00Z' } });
  click('Get quote');
  expect((await screen.findByRole('button', { name: checkout }) as HTMLButtonElement).disabled).toBe(false);
});

it('disables checkout as the live timer runs out', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2029-12-31T23:59:58Z'));
  post.mockResolvedValueOnce({ data: quote });
  await page();
  await act(async () => { click('Get quote'); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.getByRole('timer').textContent).toBe('1 second left.');
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(button(checkout).disabled).toBe(true);
  click(checkout);
  expect(post).toHaveBeenCalledTimes(1);
});

it('reuses the request key only on a user retry and opens the booking for a null URL', async () => {
  await quoted();
  post.mockRejectedValueOnce(failure(503, 'Checkout unavailable')).mockResolvedValueOnce({ data: { ...booking, url: null } });
  click(checkout);
  await screen.findByText('Checkout unavailable');
  expect(post).toHaveBeenCalledTimes(2);
  click(checkout);
  await waitFor(() => expect(push).toHaveBeenCalledWith(`/promote/${booking.booking_id}`));
  expect(post.mock.calls[2]).toEqual(post.mock.calls[1]);
  expect(assign).not.toHaveBeenCalled();
});

it('requires explicit acceptance of a replacement quote and uses a fresh key', async () => {
  await quoted();
  const suggestion = { ...quote, token: 'second', quoted_start: '2030-01-08T10:00:00Z', gross_cents: 27000 };
  post.mockRejectedValueOnce(failure(409, { suggestion })).mockResolvedValueOnce({ data: booking });
  click(checkout);
  await screen.findByText('Suggested fresh quote');
  expect(screen.getByText('$270.00')).toBeTruthy();
  expect(screen.getByText(/2030-01-08 10:00:00 UTC – 2030-01-15/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: checkout })).toBeNull();
  click('Accept suggested quote');
  expect(post).toHaveBeenCalledTimes(2);
  click(checkout);
  await waitFor(() => expect(assign).toHaveBeenCalledWith(url));
  expect(post.mock.calls[2][1]).toMatchObject({ token: 'second' });
  expect(post.mock.calls[2][1]).not.toMatchObject({ request_key: (post.mock.calls[1][1] as { request_key: string }).request_key });
});

it.each([
  [409, 'Listing ineligible', /Listing ineligible/],
  [409, 'Quote expired', /fresh quote/],
  [409, 'Checkout already open', /Checkout already open/],
  [409, 'Request key already used', /Request key already used/],
  [409, 'Merchant unavailable', /Merchant unavailable/],
  [409, 'Listing unavailable', /Listing unavailable/],
  [409, { suggestion: null }, /window was taken/],
  [429, 'Checkout limit reached', /3 checkouts per hour/],
  [404, 'Not found', /Promotion unavailable/],
] as const)('handles checkout %i %s without redirecting', async (status, detail, expected) => {
  await quoted();
  post.mockRejectedValueOnce(failure(status, detail));
  click(checkout);
  expect((await screen.findByRole('alert')).textContent).toMatch(expected);
  expect(assign).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
});

it('refuses a deceptive Stripe host', async () => {
  await quoted();
  post.mockResolvedValueOnce({ data: { ...booking, url: 'https://checkout.stripe.com.example.org/' } });
  click(checkout);
  await screen.findByText(/Invalid Stripe Checkout URL/);
  expect(assign).not.toHaveBeenCalled();
});

it('ignores a checkout response after leaving the listing', async () => {
  await quoted();
  post.mockResolvedValueOnce({ data: booking });
  click(checkout);
  expect(button(checkout).disabled).toBe(true);
  await act(async () => { cleanup(); });
  expect(assign).not.toHaveBeenCalled();
});

it.each([
  [409, 'Listing ineligible', 'Listing ineligible'],
  [404, 'Not found', 'Promotion unavailable.'],
] as const)('shows availability failure %i', async (status, detail, expected) => {
  post.mockRejectedValueOnce(failure(status, detail));
  await page();
  click('Check availability');
  expect((await screen.findByRole('alert')).textContent).toBe(expected);
});

it('handles a null quote and clears a previous quote on selection changes', async () => {
  await quoted();
  fireEvent.change(screen.getByLabelText('Slot'), { target: { value: '2' } });
  expect(screen.queryByRole('button', { name: checkout })).toBeNull();
  post.mockResolvedValueOnce({ data: null });
  click('Get quote');
  await screen.findByText(/next 90 days/);
});
