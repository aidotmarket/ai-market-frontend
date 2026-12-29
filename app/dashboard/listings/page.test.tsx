// @vitest-environment jsdom

import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ListingsPage from './page';
import { ACTION_AUTH_REFRESH } from '@/lib/action-auth-error';
import { LISTING_ACTION_FALLBACK, LISTING_ACTION_WORKSPACE } from '@/lib/listing-action-error';

const auth = vi.hoisted(() => ({ user: { id: 'seller-a' }, hydrated: true, isAuthenticated: true, isLoading: false }));
vi.mock('@/store/auth', () => ({ useAuthStore: Object.assign(() => auth, { getState: () => auth }) }));
const navigation = vi.hoisted(() => ({ push: vi.fn(), toast: vi.fn() }));
const api = vi.hoisted(() => ({
  getMyListings: vi.fn(),
  getPendingSellerTermsListings: vi.fn(),
  getConnectStatus: vi.fn(),
  unpublishListing: vi.fn(),
  publishListing: vi.fn(),
  deleteListing: vi.fn(),
}));
const legal = vi.hoisted(() => ({ getCurrentTerms: vi.fn(), getTermsAcceptanceStatus: vi.fn() }));
vi.mock('@/api/legal', () => legal);
vi.mock('@/api/listings', () => api);
vi.mock('@/api/connect', () => api);
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: navigation.push }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: navigation.toast }) }));
vi.mock('@/components/listings/SellerShareControls', () => ({ default: ({ listingId }: { listingId: string }) => <button data-testid={`share-${listingId}`}>Share</button> }));

beforeEach(() => {
  Object.assign(auth, { user: { id: 'seller-a' }, hydrated: true, isAuthenticated: true, isLoading: false });
  // Not accepted: Edit must still open the editor, since opening it binds nothing.
  legal.getTermsAcceptanceStatus.mockResolvedValue({ accepted: false });
  legal.getCurrentTerms.mockResolvedValue({ terms_version: '1.1' });
  api.getMyListings.mockResolvedValue({ data: [{
    id: 'listing-1', title: 'Seller dataset', status: 'published',
    category: 'Research', price: 100, created_at: '2026-09-01T12:00:00Z',
  }] });
  api.getConnectStatus.mockResolvedValue({ data: { payouts_enabled: true } });
  api.getPendingSellerTermsListings.mockResolvedValue({ data: { count: 0, listings: [] } });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.unstubAllEnvs(); });

it('renders listings with enabled payouts on the happy path', async () => {
  render(<ListingsPage />);
  expect(await screen.findByText('Seller dataset')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Seller dataset' }).getAttribute('href')).toBe('/dashboard/listings/listing-1');
  expect(screen.queryByText(/Payout setup is incomplete/)).toBeNull();
});

it('shows the payout setup warning when Connect confirms disabled payouts', async () => {
  api.getConnectStatus.mockResolvedValue({ data: { payouts_enabled: false } });
  render(<ListingsPage />);
  expect(await screen.findByText('Seller dataset')).toBeTruthy();
  expect(screen.getByText(/Payout setup is incomplete/)).toBeTruthy();
});

const readinessCases = (['enabled', 'disabled', 'unknown'] as const).flatMap(payouts =>
  (['pending', 'clear', 'unknown'] as const).map(terms => ({ payouts, terms })),
);

it.each(readinessCases)('shows one status and the applicable fix with $payouts payouts and $terms Terms', async ({ payouts, terms }) => {
  const title = `Synthetic dataset ${'longUnbrokenTitle'.repeat(20)}`;
  api.getMyListings.mockResolvedValue({ data: [{ ...rows(1, 1)[0], title }, ...rows(2, 1)] });
  if (payouts === 'unknown') api.getConnectStatus.mockRejectedValue(new Error('Connect unavailable'));
  else api.getConnectStatus.mockResolvedValue({ data: { payouts_enabled: payouts === 'enabled' } });
  if (terms === 'unknown') api.getPendingSellerTermsListings.mockRejectedValue(new Error('Terms unavailable'));
  if (terms === 'pending') api.getPendingSellerTermsListings.mockResolvedValue({ data: { count: 1, listings: [
    { id: 'id-1', status: 'published', license_status: 'pending_seller_terms' },
  ] } });

  render(<ListingsPage />);
  const row = within((await screen.findByRole('link', { name: title })).closest('li')!);
  const held = terms === 'pending' || payouts === 'disabled';
  expect(row.getAllByText(/^Live(?: — not buyable yet)?$/)).toHaveLength(1);
  expect(row.getByText(held ? 'Live — not buyable yet' : 'Live')).toBeTruthy();
  const fixes = row.queryAllByRole('link', { name: /^Fix / });
  expect(fixes).toHaveLength(held ? 1 : 0);
  if (terms === 'pending') {
    expect(row.getByText('Seller Terms need to be accepted.')).toBeTruthy();
    expect(fixes[0].getAttribute('href')).toBe('/legal/terms/accept?context=seller&redirect=%2Fdashboard%2Flistings');
  } else if (payouts === 'disabled') {
    expect(row.getByText('Payout setup is incomplete.')).toBeTruthy();
    expect(fixes[0].getAttribute('href')).toBe('/dashboard');
  }
  const other = within(screen.getByRole('link', { name: 'Owner row 2' }).closest('li')!);
  expect(other.queryByRole('link', { name: 'Fix seller Terms' })).toBeNull();
  for (const action of ['Share', 'Edit', 'Unlist', 'Delete']) expect(row.getByRole('button', { name: action })).toBeTruthy();
});

const publicReference = {
  url: 'https://example.org/emissions', label: 'Emissions and allowances',
  publisher: 'Public data agency', license_url: 'https://example.org/license',
  metadata_url: 'https://example.org/metadata',
};

it.each([
  ['disabled', publicReference],
  ['enabled', publicReference],
  ['unknown', publicReference],
  ['disabled', null],
  ['disabled', false],
  ['disabled', 'malformed'],
] as const)('describes an opted-in public reference with %s payouts and marker %j', async (payouts, marker) => {
  api.getMyListings.mockResolvedValue({ data: [{
    id: 'source-reference', title: 'Emissions and allowances', status: 'published',
    category: 'Science', price: 0, fulfillment_type: 'reference',
    source_delivery: { kind: 'public_url', url: 'https://example.org/emissions' },
    structured_metadata: { public_reference: marker }, created_at: '2026-09-01T12:00:00Z',
  }] });
  if (payouts === 'unknown') api.getConnectStatus.mockRejectedValue(new Error('Connect unavailable'));
  else api.getConnectStatus.mockResolvedValue({ data: { payouts_enabled: payouts === 'enabled' } });
  render(<ListingsPage />);
  const row = (await screen.findByRole('link', { name: 'Emissions and allowances' })).closest('li')!;
  expect(within(row).getByText('Public source reference — no checkout.')).toBeTruthy();
  expect(within(row).queryByText(/Payout setup is incomplete/)).toBeNull();
  expect(within(row).getByText('Live')).toBeTruthy();
  expect(within(row).getByRole('link').getAttribute('href')).toBe('/dashboard/listings/source-reference');
  for (const name of ['Edit', 'Unlist', 'Delete']) expect(within(row).getByRole('button', { name })).toBeTruthy();
  expect(api.getMyListings).toHaveBeenCalledTimes(1);
  expect(api.getConnectStatus).toHaveBeenCalledTimes(1);
  expect(api.getPendingSellerTermsListings).toHaveBeenCalledTimes(1);
  expect(api.unpublishListing).not.toHaveBeenCalled();
  expect(api.deleteListing).not.toHaveBeenCalled();
});

it.each([
  undefined, null, {}, [], Object.assign([], { public_reference: null }),
  Object.create({ public_reference: {} }),
])('preserves payout warnings for legacy free references without an own metadata marker: %j', async (metadata) => {
  api.getMyListings.mockResolvedValue({ data: [{
    id: 'legacy-reference', title: 'Legacy reference', status: 'published',
    category: 'Research', price: 0, fulfillment_type: 'reference',
    structured_metadata: metadata, created_at: '2026-09-01T12:00:00Z',
  }] });
  api.getConnectStatus.mockResolvedValue({ data: { payouts_enabled: false } });
  render(<ListingsPage />);
  const row = (await screen.findByRole('link', { name: 'Legacy reference' })).closest('li')!;
  expect(within(row).getByText(/Payout setup is incomplete/)).toBeTruthy();
  expect(within(row).queryByText('Public source reference — no checkout.')).toBeNull();
});

it.each([403, 500])('renders listings with unknown payouts after Connect returns %s', async (status) => {
  api.getConnectStatus.mockRejectedValue({ response: { status } });
  render(<ListingsPage />);
  expect(await screen.findByText('Seller dataset')).toBeTruthy();
  expect(screen.queryByText("We couldn't load your listings just now. Try again, or contact support if it keeps happening.")).toBeNull();
  expect(screen.queryByText(/Payout setup is incomplete/)).toBeNull();
});

it('shows the listings error when listings fail', async () => {
  api.getMyListings.mockRejectedValue(new Error('Listings unavailable'));
  render(<ListingsPage />);
  expect(await screen.findByText("We couldn't load your listings just now. Try again, or contact support if it keeps happening.")).toBeTruthy();
  expect(screen.queryByText('Seller dataset')).toBeNull();
});

it('prompts sellers with inherited listings to accept Terms 1.1', async () => {
  api.getPendingSellerTermsListings.mockResolvedValue({ data: { count: 1, listings: [{ id: 'listing-1', slug: 'seller-dataset', title: 'Seller dataset', status: 'published', license_status: 'pending_seller_terms' }] } });
  render(<ListingsPage />);
  const link = await screen.findByRole('link', { name: 'Fix seller Terms' });
  expect(link.getAttribute('href')).toBe('/legal/terms/accept?context=seller&redirect=%2Fdashboard%2Flistings');
  expect(screen.getByText('Live — not buyable yet')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Review and accept Terms 1.1' })).toBeNull();
});

it.each(['1.2', '1.3'])('prompts inherited sellers with the backend-served %s version', async (version) => {
  legal.getCurrentTerms.mockResolvedValue({ terms_version: version });
  api.getPendingSellerTermsListings.mockResolvedValue({ data: { count: 1, listings: [] } });
  render(<ListingsPage />);
  const link = await screen.findByRole('link', { name: `Review and accept Terms ${version}` });
  expect(link.getAttribute('href')).toBe('/legal/terms/accept?context=seller&redirect=%2Fdashboard%2Flistings');
  expect(screen.queryByText(/Terms 1.1/)).toBeNull();
});

it.each(['loading', 'failure'])('prompts for the current Terms during metadata %s', async (state) => {
  if (state === 'loading') legal.getCurrentTerms.mockReturnValue(new Promise(() => {}));
  else legal.getCurrentTerms.mockRejectedValue(new Error('Metadata unavailable'));
  api.getPendingSellerTermsListings.mockResolvedValue({ data: { count: 1, listings: [] } });
  render(<ListingsPage />);
  expect(await screen.findByRole('link', { name: 'Review and accept the current Terms' })).toBeTruthy();
  expect(screen.getByText('Review and accept the current Terms to make eligible listings available for purchase.')).toBeTruthy();
});

// Equal timestamps deliberately retain the stable backend-provided ID order.
// These component mocks do not prove database ordering or old-server compatibility.
function rows(start: number, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `id-${start + i}`, title: `Owner row ${start + i}`, status: 'published',
    category: 'Research', price: 1, created_at: '2026-09-01T12:00:00Z',
  }));
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

it('waits for the new page before showing a Terms banner based on its rows', async () => {
  const nextPage = deferred<{ data: ReturnType<typeof rows> }>();
  api.getMyListings.mockResolvedValueOnce({ data: rows(1, 21) }).mockReturnValueOnce(nextPage.promise);
  api.getPendingSellerTermsListings.mockResolvedValue({ data: { count: 1, listings: [{ id: 'id-1' }] } });
  render(<ListingsPage />);
  await screen.findByRole('link', { name: 'Fix seller Terms' });
  fireEvent.click(button('Next'));
  expect(screen.getByText('Loading listings...')).toBeTruthy();
  expect(screen.queryByText('1 inherited listing needs seller Terms.')).toBeNull();
  await act(async () => { nextPage.resolve({ data: rows(21, 1) }); });
  expect(screen.getByText('1 inherited listing needs seller Terms.')).toBeTruthy();
});

it('reaches older rows in backend order, hides each sentinel, and returns from the last page', async () => {
  api.getMyListings.mockResolvedValueOnce({ data: rows(1, 21) })
    .mockResolvedValueOnce({ data: rows(21, 21) })
    .mockResolvedValueOnce({ data: rows(41, 3) })
    .mockResolvedValueOnce({ data: rows(21, 21) });
  render(<ListingsPage />);
  await screen.findByText('Owner row 1');
  expect(button('Previous').disabled).toBe(true);
  expect(screen.queryByText('Owner row 21')).toBeNull();
  expect(screen.getByText('Page 1 · Showing 1–20')).toBeTruthy();
  expect(screen.getAllByRole('listitem').map(row => within(row).getByRole('link').textContent))
    .toEqual(rows(1, 20).map(row => row.title));
  fireEvent.click(button('Next'));
  await screen.findByText('Owner row 21');
  expect(screen.queryByText('Owner row 41')).toBeNull();
  fireEvent.click(button('Next'));
  await screen.findByText('Owner row 43');
  expect(screen.getByText('Page 3 · Showing 41–43')).toBeTruthy();
  expect(button('Next').disabled).toBe(true);
  fireEvent.click(button('Previous'));
  await screen.findByText('Owner row 21');
  expect(api.getMyListings.mock.calls).toEqual([
    [{ skip: 0, limit: 21 }], [{ skip: 20, limit: 21 }],
    [{ skip: 40, limit: 21 }], [{ skip: 20, limit: 21 }],
  ]);
});

it.each([0, 20, 21])('uses only a real sentinel for the %s-row first-page boundary', async count => {
  api.getMyListings.mockResolvedValue({ data: rows(1, count) });
  render(<ListingsPage />);
  await waitFor(() => expect(screen.queryByText('Loading listings...')).toBeNull());
  expect(screen.queryAllByRole('listitem')).toHaveLength(Math.min(count, 20));
  expect(button('Next').disabled).toBe(count !== 21);
  expect(button('Previous').disabled).toBe(true);
  if (count === 0) expect(screen.getByText('No listings yet')).toBeTruthy();
});

it('keeps Previous reachable on an empty later page without automatically reading again', async () => {
  api.getMyListings.mockResolvedValueOnce({ data: rows(1, 21) }).mockResolvedValueOnce({ data: [] })
    .mockResolvedValueOnce({ data: rows(1, 20) });
  render(<ListingsPage />); await screen.findByText('Owner row 1');
  fireEvent.click(button('Next')); await screen.findByText('No listings on this page');
  expect(screen.queryByText('No listings yet')).toBeNull();
  expect(button('Previous').disabled).toBe(false);
  expect(button('Next').disabled).toBe(true);
  expect(api.getMyListings).toHaveBeenCalledTimes(2);
  fireEvent.click(button('Previous')); await screen.findByText('Owner row 1');
});

it('blocks duplicate Next and makes a failed page explicit with manual retry', async () => {
  const pending = deferred<{ data: ReturnType<typeof rows> }>();
  api.getMyListings.mockResolvedValueOnce({ data: rows(1, 21) }).mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ data: rows(21, 1) });
  render(<ListingsPage />); await screen.findByText('Owner row 1');
  const next = button('Next');
  fireEvent.click(next); fireEvent.click(next);
  expect(api.getMyListings).toHaveBeenCalledTimes(2);
  expect(button('Next').disabled).toBe(true);
  expect(button('Previous').disabled).toBe(true);
  await act(async () => pending.reject(new Error('offline')));
  await screen.findByRole('alert');
  expect(screen.getByText('Page 2 could not be loaded. Retry or return to the previous page.')).toBeTruthy();
  expect(screen.queryByText('Owner row 1')).toBeNull();
  expect(screen.queryByText('No listings yet')).toBeNull();
  fireEvent.click(button('Retry')); await screen.findByText('Owner row 21');
  expect(api.getMyListings).toHaveBeenLastCalledWith({ skip: 20, limit: 21 });
});

it.each(['success', 'failure'])('ignores an old principal page %s, including its loading completion', async outcome => {
  const old = deferred<{ data: ReturnType<typeof rows> }>();
  const current = deferred<{ data: ReturnType<typeof rows> }>();
  api.getMyListings.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  const view = render(<ListingsPage />);
  auth.user = { id: 'seller-b' }; view.rerender(<ListingsPage />);
  await act(async () => {
    if (outcome === 'success') old.resolve({ data: rows(1, 21) });
    else old.reject(new Error('stale error'));
  });
  expect(screen.getByText('Loading listings...')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  await act(async () => current.resolve({ data: rows(101, 1) }));
  expect(await screen.findByText('Owner row 101')).toBeTruthy();
  expect(screen.queryByText('Owner row 1')).toBeNull();
});

it.each(['unmount', 'signed out', 'admission loading'])('retires outstanding page work on %s', async transition => {
  const old = deferred<{ data: ReturnType<typeof rows> }>();
  api.getMyListings.mockReturnValueOnce(old.promise).mockResolvedValue({ data: rows(101, 1) });
  const view = render(<ListingsPage />);
  if (transition === 'unmount') view.unmount();
  else {
    if (transition === 'signed out') auth.isAuthenticated = false;
    else auth.isLoading = true;
    view.rerender(<ListingsPage />);
  }
  await act(async () => old.resolve({ data: rows(1, 21) }));
  expect(screen.queryByText('Owner row 1')).toBeNull();
  if (transition === 'unmount') render(<ListingsPage />);
  else {
    auth.isAuthenticated = true; auth.isLoading = false; view.rerender(<ListingsPage />);
  }
  await screen.findByText('Owner row 101');
  expect(api.getMyListings).toHaveBeenLastCalledWith({ skip: 0, limit: 21 });
});

it('clears confirmation on page change', async () => {
  api.getMyListings.mockResolvedValueOnce({ data: rows(1, 21) }).mockResolvedValueOnce({ data: rows(21, 1) });
  render(<ListingsPage />); await screen.findByText('Owner row 1');
  const first = screen.getByText('Owner row 1').closest('li')!;
  fireEvent.click(within(first).getByRole('button', { name: 'Delete' }));
  expect(button('Delete listing')).toBeTruthy();
  fireEvent.click(button('Next')); await screen.findByText('Owner row 21');
  expect(screen.queryByRole('button', { name: 'Delete listing' })).toBeNull();
  expect(api.deleteListing).not.toHaveBeenCalled();
});

it.each(['published', 'unlisted', 'draft'])('opens the editor of a %s listing at once, with no Terms check or prompt, when Terms are not accepted', async status => {
  vi.stubEnv('NEXT_PUBLIC_TERMS_GATE_ENFORCE', 'true');
  api.getMyListings.mockResolvedValue({ data: [{ ...rows(1, 1)[0], status }] });
  render(<ListingsPage />);
  const row = within((await screen.findByText('Owner row 1')).closest('li')!);
  const edit = row.getByRole('button', { name: 'Edit' }) as HTMLButtonElement;
  expect(edit.disabled).toBe(false);
  fireEvent.click(edit);
  // Synchronous: nothing is awaited between the click and the navigation.
  expect(navigation.push).toHaveBeenCalledExactlyOnceWith('/dashboard/listings/id-1/edit');
  await act(async () => {});
  expect(legal.getTermsAcceptanceStatus).not.toHaveBeenCalled();
  expect(screen.queryByText('Accept Terms and Conditions')).toBeNull();
  expect(screen.queryByText(/Please review and accept the ai.market Terms/)).toBeNull();
  expect(navigation.toast).not.toHaveBeenCalled();
});

it('keeps Edit away from the editor while a row action is running', async () => {
  const mutation = deferred<unknown>(); api.unpublishListing.mockReturnValue(mutation.promise);
  render(<ListingsPage />); await screen.findByText('Seller dataset');
  fireEvent.click(button('Unlist'));
  expect(button('Edit').disabled).toBe(true);
  fireEvent.click(button('Edit'));
  expect(navigation.push).not.toHaveBeenCalled();
  await act(async () => mutation.resolve({}));
});

it.each(['delete', 'unpublish'])('holds paging through %s acknowledgement and refreshes the current offset', async kind => {
  const mutation = deferred<unknown>();
  const refresh = deferred<{ data: ReturnType<typeof rows> }>();
  api.getMyListings.mockResolvedValueOnce({ data: rows(1, 21) })
    .mockResolvedValueOnce({ data: rows(21, 21) }).mockReturnValueOnce(refresh.promise);
  api.deleteListing.mockReturnValue(mutation.promise); api.unpublishListing.mockReturnValue(mutation.promise);
  render(<ListingsPage />); await screen.findByText('Owner row 1');
  fireEvent.click(button('Next')); await screen.findByText('Owner row 21');
  const row = screen.getByText('Owner row 21').closest('li')!;
  if (kind === 'delete') {
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    fireEvent.click(button('Delete listing')); fireEvent.click(button('Delete listing'));
  } else fireEvent.click(within(row).getByRole('button', { name: 'Unlist' }));
  expect(button('Next').disabled).toBe(true); expect(button('Previous').disabled).toBe(true);
  expect(kind === 'delete' ? api.deleteListing : api.unpublishListing).toHaveBeenCalledExactlyOnceWith('id-21');
  await act(async () => mutation.resolve({}));
  expect(api.getMyListings).toHaveBeenLastCalledWith({ skip: 20, limit: 21 });
  expect(button('Previous').disabled).toBe(true);
  await act(async () => refresh.resolve({ data: rows(22, 20) }));
  await screen.findByText('Owner row 22'); expect(button('Previous').disabled).toBe(false);
  expect(screen.queryByText('Owner row 21')).toBeNull();
});

it('ignores an old mutation acknowledgement after a principal switch', async () => {
  const mutation = deferred<unknown>(); api.deleteListing.mockReturnValue(mutation.promise);
  api.getMyListings.mockResolvedValueOnce({ data: rows(1, 1) }).mockResolvedValueOnce({ data: rows(101, 1) });
  const view = render(<ListingsPage />); await screen.findByText('Owner row 1');
  fireEvent.click(button('Delete')); fireEvent.click(button('Delete listing'));
  auth.user = { id: 'seller-b' }; view.rerender(<ListingsPage />); await screen.findByText('Owner row 101');
  await act(async () => mutation.resolve({}));
  expect(api.getMyListings).toHaveBeenCalledTimes(2);
  expect(navigation.toast).not.toHaveBeenCalled();
  expect(screen.getByText('Owner row 101')).toBeTruthy();
});


it.each(['success', 'failure'])('ignores an older same-query %s after effect replay resolves the newer request', async outcome => {
  const old = deferred<{ data: ReturnType<typeof rows> }>();
  const latest = deferred<{ data: ReturnType<typeof rows> }>();
  api.getMyListings.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
  render(<StrictMode><ListingsPage /></StrictMode>);
  await waitFor(() => expect(api.getMyListings).toHaveBeenCalledTimes(2));
  await act(async () => latest.resolve({ data: rows(21, 21) }));
  await screen.findByText('Owner row 21');
  await act(async () => {
    if (outcome === 'success') old.resolve({ data: rows(1, 1) });
    else old.reject(new Error('retired request'));
  });
  expect(screen.getByText('Owner row 21')).toBeTruthy();
  expect(screen.queryByText('Owner row 1')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button('Next').disabled).toBe(false);
});

it('keeps a failed mutation refresh truthful and manually retryable without restoring deleted rows', async () => {
  api.deleteListing.mockResolvedValue({});
  api.getMyListings.mockResolvedValueOnce({ data: rows(1, 21) })
    .mockRejectedValueOnce(new Error('refresh offline')).mockResolvedValueOnce({ data: rows(2, 20) });
  render(<ListingsPage />); await screen.findByText('Owner row 1');
  const row = screen.getByText('Owner row 1').closest('li')!;
  fireEvent.click(within(row).getByRole('button', { name: 'Delete' })); fireEvent.click(button('Delete listing'));
  await screen.findByRole('alert');
  expect(screen.queryByText('Owner row 1')).toBeNull();
  expect(screen.queryByText('No listings yet')).toBeNull();
  fireEvent.click(button('Retry')); await screen.findByText('Owner row 2');
  expect(screen.queryByRole('button', { name: 'Delete listing' })).toBeNull();
});

it('preserves all owner statuses, sharing eligibility, direct editing and delete cancellation', async () => {
  const statuses = [
    ['draft', 'Draft'], ['enhanced', 'Enhanced'], ['published', 'Live'], ['unlisted', 'Not public'],
    ['pending_review', 'Pending review'], ['suspended', 'Suspended'], ['archived', 'Archived'],
    ['hidden', 'Not public'], ['withdrawn', 'Withdrawn'], ['held', 'Held'], ['future_state', 'future_state'],
  ];
  api.getMyListings.mockResolvedValue({ data: rows(1, statuses.length).map((row, i) => ({ ...row, status: statuses[i][0] })) });
  render(<ListingsPage />); await screen.findByText('Owner row 1');
  expect(api.getMyListings).toHaveBeenCalledExactlyOnceWith({ skip: 0, limit: 21 });
  statuses.forEach(([status, label], i) => {
    const row = screen.getByText(`Owner row ${i + 1}`).closest('li')!;
    expect(within(row).getAllByText(label, { exact: true })).toHaveLength(1);
    expect(within(row).queryByRole('button', { name: 'Unlist' }) !== null)
      .toBe(status === 'published');
    expect(within(row).queryByRole('link', { name: 'Publish' }) !== null).toBe(status === 'unlisted');
    expect(within(row).queryByTestId(`share-id-${i + 1}`) !== null).toBe(status === 'published');
    expect(within(row).getByRole('button', { name: 'Edit' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Delete' })).toBeTruthy();
  });
  const draft = screen.getByText('Owner row 1').closest('li')!;
  fireEvent.click(within(draft).getByRole('button', { name: 'Edit' }));
  expect(navigation.push).toHaveBeenCalledExactlyOnceWith('/dashboard/listings/id-1/edit');
  fireEvent.click(within(draft).getByRole('button', { name: 'Delete' })); fireEvent.click(button('Cancel'));
  expect(api.deleteListing).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Delete listing' })).toBeNull();
});

const HELD_REASON = 'ai.market has put this listing on hold. New buyers can’t find, open or buy it while it’s on hold, and editing it won’t lift the hold. The hold doesn’t change access for people who already bought it.';
const HELD_FIX = 'Contact support to find out why and what to do next';

it('explains a held listing on its row and leaves every other status without the hold note', async () => {
  const statuses = ['draft', 'enhanced', 'published', 'unlisted', 'pending_review', 'suspended', 'archived',
    'hidden', 'withdrawn', 'held', 'future_state'];
  api.getMyListings.mockResolvedValue({ data: rows(1, statuses.length).map((row, i) => ({ ...row, status: statuses[i] })) });
  render(<ListingsPage />); await screen.findByText('Owner row 1');
  statuses.forEach((status, i) => {
    const row = within(screen.getByText(`Owner row ${i + 1}`).closest('li')!);
    const support = row.queryByRole('link', { name: HELD_FIX });
    if (status === 'held') {
      expect(row.getByText('Held', { exact: true })).toBeTruthy();
      expect(row.getByText(HELD_REASON, { exact: false })).toBeTruthy();
      expect(support?.getAttribute('href')).toBe('/support#email-support');
      expect(row.queryByRole('link', { name: /^Fix / })).toBeNull();
    } else {
      expect(row.queryByText(/on hold/)).toBeNull();
      expect(support).toBeNull();
    }
    expect(row.getByRole('button', { name: 'Edit' })).toBeTruthy();
    expect(row.getByRole('button', { name: 'Delete' })).toBeTruthy();
  });
});

it('keeps the held note when Terms and payouts would otherwise make a live listing not buyable', async () => {
  api.getMyListings.mockResolvedValue({ data: [
    { ...rows(1, 1)[0], status: 'held' }, { ...rows(2, 1)[0], status: 'published' },
  ] });
  api.getConnectStatus.mockResolvedValue({ data: { payouts_enabled: false } });
  api.getPendingSellerTermsListings.mockResolvedValue({ data: { count: 2, listings: [{ id: 'id-1' }, { id: 'id-2' }] } });
  render(<ListingsPage />);
  const held = within((await screen.findByText('Owner row 1')).closest('li')!);
  const live = within(screen.getByText('Owner row 2').closest('li')!);
  await waitFor(() => expect(live.getByText('Live — not buyable yet')).toBeTruthy());
  expect(held.getByText('Held', { exact: true })).toBeTruthy();
  expect(held.getByRole('link', { name: HELD_FIX })).toBeTruthy();
  expect(held.queryByRole('link', { name: /^Fix / })).toBeNull();
  expect(live.getByRole('link', { name: 'Fix seller Terms' })).toBeTruthy();
  expect(live.queryByRole('link', { name: HELD_FIX })).toBeNull();
});

it.each(['success', 'failure'])('retires an outstanding older page %s after a new principal has already loaded', async outcome => {
  const oldPage = deferred<{ data: ReturnType<typeof rows> }>();
  api.getMyListings.mockResolvedValueOnce({ data: rows(1, 21) })
    .mockReturnValueOnce(oldPage.promise).mockResolvedValueOnce({ data: rows(101, 21) });
  const view = render(<ListingsPage />); await screen.findByText('Owner row 1');
  fireEvent.click(button('Next'));
  auth.user = { id: 'seller-b' }; view.rerender(<ListingsPage />);
  await screen.findByText('Owner row 101');
  await act(async () => {
    if (outcome === 'success') oldPage.resolve({ data: rows(21, 20) });
    else oldPage.reject(new Error('retired page failure'));
  });
  expect(screen.getByText('Page 1 · Showing 1–20')).toBeTruthy();
  expect(screen.getByText('Owner row 101')).toBeTruthy();
  expect(screen.queryByText('Owner row 21')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button('Next').disabled).toBe(false);
});

it('preserves the current page when auth replaces the same principal object', async () => {
  api.getMyListings.mockResolvedValueOnce({ data: rows(1, 21) }).mockResolvedValueOnce({ data: rows(21, 1) });
  const view = render(<ListingsPage />); await screen.findByText('Owner row 1');
  fireEvent.click(button('Next')); await screen.findByText('Owner row 21');
  auth.user = { id: 'seller-a' }; view.rerender(<ListingsPage />);
  expect(screen.getByText('Page 2 · Showing 21–21')).toBeTruthy();
  expect(api.getMyListings).toHaveBeenCalledTimes(2);
});

it.each(['delete', 'unpublish'])('keeps rows and releases controls after a rejected %s without a false refresh', async kind => {
  api.deleteListing.mockRejectedValue(new Error('offline')); api.unpublishListing.mockRejectedValue(new Error('offline'));
  api.getMyListings.mockResolvedValue({ data: rows(1, 21) });
  render(<ListingsPage />); await screen.findByText('Owner row 1');
  const row = screen.getByText('Owner row 1').closest('li')!;
  if (kind === 'delete') {
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' })); fireEvent.click(button('Delete listing'));
  } else fireEvent.click(within(row).getByRole('button', { name: 'Unlist' }));
  await waitFor(() => expect(navigation.toast).toHaveBeenCalledWith(kind === 'delete' ? "We couldn't delete your listing just now. Try again, or contact support if it keeps happening." : LISTING_ACTION_FALLBACK, 'error'));
  expect(screen.getByText('Owner row 1')).toBeTruthy();
  expect(button('Next').disabled).toBe(false);
  expect(api.getMyListings).toHaveBeenCalledTimes(1);
});

async function rejectListingAction(data: unknown, kind: 'unpublish' | 'delete' = 'unpublish') {
  const action = kind === 'delete' ? api.deleteListing : api.unpublishListing;
  action.mockRejectedValue({ response: { status: 409, data } });
  render(<ListingsPage />);
  await screen.findByText('Seller dataset');
  if (kind === 'delete') {
    fireEvent.click(button('Delete'));
    fireEvent.click(button('Delete listing'));
  } else fireEvent.click(button('Unlist'));
  await waitFor(() => expect(navigation.toast).toHaveBeenCalledTimes(1));
  // A refusal must retain the listing without a success toast or refresh.
  expect(screen.getByText('Seller dataset')).toBeTruthy();
  expect(api.getMyListings).toHaveBeenCalledTimes(1);
  expect(navigation.toast.mock.calls[0][1]).toBe('error');
  const message = navigation.toast.mock.calls[0][0];
  expect(typeof message).toBe('string');
  expect(message).not.toMatch(/[{}<>]|\[object Object\]|capability_required/);
  return message;
}

it.each(['unpublish', 'delete'] as const)('dashboard_unpublish_capability_object_is_sentence (%s)', async kind => {
  const message = await rejectListingAction({ detail: { code: 'capability_required', message: '<b>unsafe</b>' } }, kind);
  expect(message).toBe(LISTING_ACTION_WORKSPACE);
  expect(screen.getByRole('link', { name: LISTING_ACTION_WORKSPACE }).getAttribute('href'))
    .toBe('/dashboard/seller-workspace');
  expect(screen.queryByText(/Hide|Withdraw/)).toBeNull();
});

it('dashboard_unpublish_top_level_capability_is_sentence', async () => {
  expect(await rejectListingAction({ code: 'capability_required' })).toBe(LISTING_ACTION_WORKSPACE);
  expect(screen.getByRole('link', { name: LISTING_ACTION_WORKSPACE }).getAttribute('href'))
    .toBe('/dashboard/seller-workspace');
});

it('shows readable unpublish readiness guidance with a seller setup link', async () => {
  expect(await rejectListingAction({ detail: {
    error: 'capability_required', capability: 'seller', persisted_status: 'active',
    missing_steps: ['stripe_payouts_live'], reason: 'readiness_gap',
  } })).toBe('Finish seller setup first: Stripe payouts, then try again.');
  expect(screen.getByRole('link', { name: 'Finish seller setup' }).getAttribute('href')).toBe('/dashboard');
});

it('tells the seller to wait until active orders are resolved before changing the listing', async () => {
  expect(await rejectListingAction({ detail: 'This listing has active orders.' }))
    .toBe('This listing has active orders. Wait until those orders are resolved before changing the listing.');
  expect(screen.queryByRole('link', { name: LISTING_ACTION_WORKSPACE })).toBeNull();
});

it.each([{}, [], null, '', '  ', 42, '<img src=x onerror=alert(1)>', '{"code":"unknown"}', '[object Object]'])
('uses fixed refusal copy for unpublish conflicts with malformed detail: %j', async detail => {
  expect(await rejectListingAction({ detail })).toBe("This listing can't be updated. Contact support if you need help.");
  expect(screen.queryByRole('link', { name: LISTING_ACTION_WORKSPACE })).toBeNull();
});

it('dashboard_unpublish_auth_refresh', async () => {
  expect(await rejectListingAction({ detail: { code: 'RECENT_LOGIN_REQUIRED' } })).toBe(ACTION_AUTH_REFRESH);
});

it.each(['unpublish', 'delete'] as const)('dashboard_unpublish_account_switch_discards_toast (%s)', async kind => {
  const mutation = deferred<unknown>();
  (kind === 'delete' ? api.deleteListing : api.unpublishListing).mockReturnValue(mutation.promise);
  api.getMyListings.mockResolvedValueOnce({ data: rows(1, 1) }).mockResolvedValueOnce({ data: rows(101, 1) });
  const view = render(<ListingsPage />);
  await screen.findByText('Owner row 1');
  if (kind === 'delete') {
    fireEvent.click(button('Delete')); fireEvent.click(button('Delete listing'));
  } else fireEvent.click(button('Unlist'));
  auth.user = { id: 'seller-b' }; view.rerender(<ListingsPage />);
  await screen.findByText('Owner row 101');
  await act(async () => mutation.reject({ response: { status: 409, data: { detail: { code: 'capability_required' } } } }));
  expect(navigation.toast).not.toHaveBeenCalled();
  expect(screen.queryByRole('link', { name: LISTING_ACTION_WORKSPACE })).toBeNull();
  expect(api.getMyListings).toHaveBeenCalledTimes(2);
});

it('links Publish to the edit flow where licence selection is handled', async () => {
  api.getMyListings.mockResolvedValue({ data: [{
    ...rows(1, 1)[0], status: 'unlisted', category: 'ai-machine-learning',
  }] });
  render(<ListingsPage />);
  await screen.findByText('AI & machine learning');
  expect(screen.getByRole('link', { name: 'Publish' }).getAttribute('href')).toBe('/dashboard/listings/id-1/edit');
  expect(api.publishListing).not.toHaveBeenCalled();
  expect(api.unpublishListing).not.toHaveBeenCalled();
});
