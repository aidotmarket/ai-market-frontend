// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { AxiosError } from 'axios';
import type { CheckoutHandoff } from '@/api/checkout';
import type { ListingDetail } from '@/types';
import { checkoutReplayKey, saveCheckoutReplay } from '@/lib/checkout-replay';

const mocks = vi.hoisted(() => ({ get: vi.fn(), create: vi.fn(), listing: vi.fn(), orders: vi.fn(), terms: vi.fn(), buy: vi.fn(), realBuy: false, notFound: vi.fn(),
  token: ('a'.repeat(42) + 'A'), auth: { user: { id: 'owner' } as { id: string } | null, token: 'session' as string | null, hydrated: true, isLoading: false } }));
vi.mock('next/navigation', () => ({ useParams: () => ({ token: mocks.token }), notFound: () => { mocks.notFound(); throw new Error('NOT_FOUND'); } }));
vi.mock('@/store/auth', () => {
  const getState = () => ({ ...mocks.auth, isAuthenticated: !!mocks.auth.token });
  return { useAuthStore: Object.assign(getState, { getState }) };
});
vi.mock('@/api/checkout', () => ({ getCheckoutHandoff: mocks.get, createCheckout: mocks.create }));
vi.mock('@/hooks/useListingOwnership', () => ({ useListingOwnership: () => ({ isOwner: false, checkingOwnership: false }) }));
vi.mock('@/api/client', () => ({ api: { get: mocks.orders } }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/legal/TermsGate', () => ({ useTermsGate: () => ({ ensureTermsAccepted: mocks.terms, TermsGatePrompt: () => null, checkingTerms: false }) }));
vi.mock('@/components/legal/VersionedTermsCopy', () => ({ useServedTermsVersion: () => '1.2' }));
vi.mock('@/components/ListingLicenseDisclosure', () => ({ default: ({ onVerificationChange }: { onVerificationChange: (verified: boolean) => void }) => <button onClick={() => onVerificationChange(true)}>Verify licence</button> }));
vi.mock('@/api/listings', () => ({ getListing: mocks.listing }));
vi.mock('next/link', () => import('@/tests/listingLinkPrefetchMock'));
vi.mock('@/components/BuyButton', async importOriginal => {
  const original = await importOriginal<typeof import('@/components/BuyButton')>();
  return { ...original, default: (props: React.ComponentProps<typeof original.default>) => {
    mocks.buy(props); return mocks.realBuy ? <original.default {...props} /> : <div>Human licence and authority form</div>;
  } };
});
let CheckoutHandoffReview: typeof import('./CheckoutHandoffReview').default;
import Page from './page';

const listingId = '1287b395-f508-49b5-917d-461427bdc0ff';
const versionId = '8b24227e-7ccf-454f-9220-cb42c0341221';
const ids = { order_id: 'a4270196-be29-42e5-ac71-c616de9b2cb1', transaction_id: '3eb6aefb-a978-4d02-90df-35f4fcece6b6' };
const orderPath = `/dashboard/orders/${ids.order_id}`;
const license = { code: 'standard' as const, version: '1.0', params: { ai_training: false }, summary: [], full_text_url: '/licenses/standard/1.0',
  download_url: '/licenses/standard/1.0?download=1', sha256: 'b'.repeat(64), covenant_sha256: 'c'.repeat(64), rider_sha256: null };
const handoff: CheckoutHandoff = { handoff_id: 'b1943431-8276-4f69-be09-844992d67130', listing_id: listingId, version_id: versionId, status: 'open',
  expires_at: '2099-01-01T00:00:00Z', price_cents: 1200, currency: 'USD', license_sha256: license.sha256,
  covenant_sha256: license.covenant_sha256, rider_sha256: null };
const listing = { id: listingId, slug: 'listing-slug', title: 'Example data', purchasable: true, purchase_hold_reason: null,
  pricing: { price: 12, pricing_type: 'one_time' }, license } as unknown as ListingDetail;
const reserved = { ...handoff, ...ids, status: 'consumed', checkout_status: 'reserved', checkout_url: null, held_agreement: null } as const;
const payable = { ...reserved, checkout_status: 'finalised', checkout_url: 'https://pay.ai.market/c/pay/test' } satisfies CheckoutHandoff;
const free = { ...payable, checkout_url: null };
const acceptance = { accept_license_sha256: license.sha256, accept_covenant_sha256: license.covenant_sha256,
  accept_rider_sha256: null, authority_confirmed: true as const, typed_name: 'Ada Buyer', signer_title: 'Director',
  business_legal_name: 'Buyer Ltd', jurisdiction: 'GB' };
const replayKey = () => checkoutReplayKey('owner', listingId, versionId, mocks.token);
const sellerSetupDetail = 'Seller is completing setup; this listing is not available for purchase yet.';
const sellerUnavailable = 'This listing is temporarily unavailable because the seller is not ready to accept purchases. Check again later.';
const heldRefusal = {
  code: 'HELD_SELLER_SETUP_REQUIRED', purchasable: false, payout_method: 'held',
  allowed_payment_rails: ['card'], held_agreement_required: true, reasons: ['HELD_SELLER_SETUP_REQUIRED'],
};
const receivableRefusal = {
  code: 'seller_receivable_open', purchasable: false, payout_method: 'connect',
  allowed_payment_rails: ['card', 'wallet', 'escrow', 'x402', 'aim'], held_agreement_required: false, reasons: ['seller_receivable_open'],
};

async function resetModules() {
  vi.resetModules();
  ({ default: CheckoutHandoffReview } = await import('./CheckoutHandoffReview'));
}

beforeEach(async () => {
  await resetModules();
  vi.resetAllMocks(); vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', 'true');
  sessionStorage.clear(); mocks.realBuy = false; mocks.create.mockReset();
  mocks.token = ('a'.repeat(42) + 'A'); mocks.auth = { user: { id: 'owner' }, token: 'session', hydrated: true, isLoading: false };
  mocks.get.mockResolvedValue(handoff); mocks.listing.mockResolvedValue(listing);
  mocks.orders.mockResolvedValue({ data: [] });
  mocks.terms.mockImplementation(async (start: () => Promise<void>) => start());
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.useRealTimers(); });
it('only inspects on load and delegates fresh human acceptance with the pinned version to BuyButton', async () => {
  render(<CheckoutHandoffReview />);
  await screen.findByText('Human licence and authority form');
  expect(screen.getByText('USD 12.00')).toBeTruthy();
  expect(mocks.get).toHaveBeenCalledExactlyOnceWith(mocks.token);
  expect(mocks.buy.mock.lastCall?.[0]).toMatchObject({ listingId, versionId, licenseDetails: license,
    checkoutContext: { handoffToken: mocks.token } });
  expect(mocks.buy.mock.lastCall?.[0]).not.toHaveProperty('authorityConfirmed');
});
it.each(['expired', 'superseded'] as const)('blocks %s without loading a listing or purchase form', async status => {
  mocks.get.mockResolvedValue({ ...handoff, status }); render(<CheckoutHandoffReview />);
  await screen.findByText('Checkout link expired or replaced');
  expect(mocks.listing).not.toHaveBeenCalled(); expect(mocks.buy).not.toHaveBeenCalled();
});
it('blocks an expired open link', async () => {
  mocks.get.mockResolvedValue({ ...handoff, expires_at: '2000-01-01T00:00:00Z' }); render(<CheckoutHandoffReview />);
  await screen.findByText('Checkout link expired or replaced'); expect(mocks.buy).not.toHaveBeenCalled();
});
it('removes the purchase form when the displayed handoff expires', async () => {
  vi.useFakeTimers(); mocks.get.mockResolvedValue({ ...handoff, expires_at: new Date(Date.now() + 1000).toISOString() });
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(screen.getByText('Human licence and authority form')).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(1001); });
  expect(screen.queryByText('Human licence and authority form')).toBeNull();
  expect(screen.getByText('Checkout link expired or replaced')).toBeTruthy();
  expect(mocks.get).toHaveBeenCalledTimes(2);
});
it.each([{ license: { ...license, sha256: 'd'.repeat(64) } }, { license: { ...license, covenant_sha256: 'd'.repeat(64) } },
  { license: { ...license, rider_sha256: 'd'.repeat(64) } }, { pricing: { price: 15, pricing_type: 'one_time' } }, { license: null }])('blocks changed snapshots %j', async fields => {
  mocks.listing.mockResolvedValue({ ...listing, ...fields }); render(<CheckoutHandoffReview />);
  await screen.findByText('The terms changed');
  const listingLink = screen.getByRole('link', { name: 'Review the current listing' });
  expect(listingLink.getAttribute('href')).toBe('/listings/listing-slug');
  expect(listingLink.getAttribute('data-prefetch')).toBe('false');
  expect(mocks.buy).not.toHaveBeenCalled();
});
it.each(['reserved', 'provider_unknown', 'failed', 'payment_conflict', 'refunded'] as const)('renders consumed %s without a fresh purchase or provider continuation', async checkout_status => {
  mocks.get.mockResolvedValue({ ...handoff, status: 'consumed', checkout_status, ...ids, checkout_url: null });
  render(<CheckoutHandoffReview />); await screen.findByRole('link', { name: 'View order' });
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(mocks.listing).not.toHaveBeenCalled(); expect(mocks.buy).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
});
it('checks consumed processing status with another GET only', async () => {
  mocks.get.mockResolvedValue({ ...handoff, status: 'consumed', checkout_status: 'provider_unknown', ...ids, checkout_url: null }); render(<CheckoutHandoffReview />);
  await screen.findByRole('button', { name: 'Check checkout status' });
  await act(async () => check());
  expect(mocks.get).toHaveBeenCalledTimes(2); expect(mocks.buy).not.toHaveBeenCalled();
});
it.each(['reserved', 'provider_unknown'] as const)('requires explicit bound GET before retrying %s after reload', async checkout_status => {
  const view = await openHumanReview();
  mocks.create.mockRejectedValue(new AxiosError('lost', 'ERR_NETWORK'));
  await act(async () => accept());
  const first = mocks.create.mock.calls[0];
  expect(first).toEqual([listingId, versionId, acceptance, { handoffToken: mocks.token }]);
  expectNoActions();
  const frozen = sessionStorage.getItem(replayKey());
  expect(JSON.parse(frozen!)).toEqual({ acceptance });
  view.unmount();
  await resetModules();
  mocks.get.mockResolvedValue({ ...reserved, checkout_status });
  render(<CheckoutHandoffReview />);
  await screen.findByRole('button', { name: 'Check checkout status' });
  expect(mocks.get).toHaveBeenCalledTimes(1);
  expectNoActions();
  await act(async () => check());
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText('Typed full name')).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' })));
  expect(mocks.create.mock.calls).toEqual([first, first]);
  expect(sessionStorage.getItem(replayKey())).toBe(frozen);
});

it.each([
  ['https://checkout.stripe.com/c/pay/test', true, true],
  ['https://pay.ai.market/c/pay/test', true, true],
  ['https://evil.test/c/pay/test', false, false],
  ['https://pay.ai.market.evil.com/c/pay/test', false, false],
  [null, false, true],
] as const)('requires a valid finalised receipt before enabling actions for %s', async (checkout_url, allowed, orderAllowed) => {
  mocks.get.mockResolvedValue({ ...payable, checkout_url });
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(!!screen.queryByRole('link', { name: 'View order' })).toBe(orderAllowed);
  const payment = screen.queryByRole('link', { name: 'Continue to payment' });
  expect(!!payment).toBe(allowed);
  if (payment) expect(payment.getAttribute('referrerpolicy')).toBe('no-referrer');
});

it('requires sign-in and preserves only the handoff route without automatic purchase', async () => {
  mocks.auth.user = null; mocks.auth.token = null; render(<CheckoutHandoffReview />);
  const login = screen.getByRole('link', { name: 'Sign in to review checkout' });
  expect(login.getAttribute('href')).toBe(`/login?redirect=${encodeURIComponent(`/checkout/h/${mocks.token}`)}`);
  expect(mocks.get).not.toHaveBeenCalled(); expect(mocks.buy).not.toHaveBeenCalled();
});
it('renders wrong-owner 404 without exposing terms', async () => {
  mocks.get.mockRejectedValue({ response: { status: 404 } }); render(<CheckoutHandoffReview />);
  await screen.findByText('Checkout link unavailable'); expect(mocks.buy).not.toHaveBeenCalled();
});
it('hides the old owner review immediately and ignores late replies', async () => {
  const view = render(<CheckoutHandoffReview />); await screen.findByText('Human licence and authority form');
  mocks.get.mockReturnValue(new Promise(() => {})); mocks.auth = { ...mocks.auth, user: { id: 'other' }, token: 'other-session' };
  view.rerender(<CheckoutHandoffReview />); expect(screen.queryByText('Human licence and authority form')).toBeNull();
});
it.each(['SELLER_PAYOUT_READINESS_UNKNOWN', 'SELLER_PAYOUT_NOT_READY', 'REFERENCE_DELIVERY_UNREADY'])('renders %s blocks with web paths without a purchase form', async code => {
  const error = new AxiosError('blocked');
  error.response = { status: 409, data: { detail: { code, web_path: '/listings/listing' } }, statusText: 'Conflict', headers: {}, config: {} as never };
  mocks.get.mockRejectedValue(error); render(<CheckoutHandoffReview />);
  const listingLink = await screen.findByRole('link', { name: 'Review listing' });
  expect(listingLink.getAttribute('data-prefetch')).toBe('false');
  expect(screen.getByRole('alert').textContent).toContain('Checkout is blocked'); expect(mocks.buy).not.toHaveBeenCalled();
});
it('keeps the new route inert when the flag is off', () => {
  vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', 'false');
  expect(() => Page()).toThrow('NOT_FOUND'); expect(mocks.notFound).toHaveBeenCalledOnce();
  render(<CheckoutHandoffReview />); expect(mocks.get).not.toHaveBeenCalled(); expect(mocks.buy).not.toHaveBeenCalled();
});
it('rejects malformed links before loading', () => {
  mocks.token = '../wrong'; render(<CheckoutHandoffReview />); expect(mocks.get).not.toHaveBeenCalled(); expect(mocks.buy).not.toHaveBeenCalled();
});

it('uses the owner for the expiry GET and requires a fresh check when it fails', async () => {
  vi.useFakeTimers();
  mocks.get.mockResolvedValueOnce({ ...handoff, expires_at: new Date(Date.now() + 1000).toISOString() })
    .mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(payable);
  await act(async () => { render(<CheckoutHandoffReview />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1001); });
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expectNoActions();
  await act(async () => check());
  expect(screen.getByRole('link', { name: 'Continue to payment' })).toBeTruthy();
});

it('invalidates a same-user review when the session rotates without using its access token as a key', async () => {
  const view = render(<CheckoutHandoffReview />);
  await screen.findByText('Human licence and authority form');
  mocks.get.mockReturnValue(new Promise(() => {})); mocks.auth.token = 'rotated-private-access-token';
  await act(async () => view.rerender(<CheckoutHandoffReview />));
  expect(screen.queryByText('Human licence and authority form')).toBeNull();
  expect(mocks.get).toHaveBeenCalledTimes(2);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function refusal(status: number, detail: unknown) {
  return new AxiosError('checkout refusal', undefined, undefined, undefined, {
    status, data: { detail }, statusText: '', headers: {}, config: {} as never,
  });
}

async function openHumanReview() {
  mocks.realBuy = true;
  return act(async () => render(<CheckoutHandoffReview />));
}

function fill(scope: Pick<typeof screen, 'getByRole' | 'getByLabelText'> = screen) {
  fireEvent.click(scope.getByRole('button', { name: 'Verify licence' }));
  for (const [label, value] of [['Typed full name', 'Ada Buyer'], ['Signer title', 'Director'], ['Business legal name', 'Buyer Ltd'], ['Country', 'GB']]) {
    fireEvent.change(scope.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(scope.getByRole('checkbox', { name: 'Confirm licence authority' }));
}

function accept(scope: Pick<typeof screen, 'getByRole' | 'getByLabelText'> = screen) {
  fill(scope);
  fireEvent.click(scope.getByRole('button', { name: 'Accept and continue to payment' }));
}

function check(scope: Pick<typeof screen, 'getByRole'> = screen) {
  fireEvent.click(scope.getByRole('button', { name: 'Check checkout status' }));
}

function expectNoActions(scope: Pick<typeof screen, 'queryByRole'> = screen) {
  for (const name of ['Continue to payment', 'View order']) expect(scope.queryByRole('link', { name })).toBeNull();
  for (const name of ['Retry checkout', 'Accept and continue to payment']) expect(scope.queryByRole('button', { name })).toBeNull();
}

function orderRow(status: string, fields: Record<string, unknown> = {}) {
  return {
    id: ids.order_id, order_number: 'ORD-1', listing_id: listingId, listing_title: listing.title,
    listing_slug: listing.slug, amount_cents: 1200, currency: 'USD', status,
    revoked: false, created_at: '2026-01-01T00:00:00Z', access_expired: false, ...fields,
  };
}

it.each([
  ['paid', false, 'View purchase'], ['delivered', false, 'Access Data'], ['delivered', true, 'View purchase'],
  ['disputed', false, 'View purchase'], ['created', false, 'View purchase'], ['payment_failed', false, 'View purchase'],
])('protects an existing %s order (access expired: %s)', async (status, access_expired, label) => {
  mocks.orders.mockResolvedValue({ data: [orderRow(status, { access_expired })] });
  await openHumanReview();
  const submit = screen.queryByRole('button', { name: 'Accept and continue to payment' });
  if (submit) await act(async () => accept());
  expect(mocks.create).not.toHaveBeenCalled();
  expectNoActions();
  expect(screen.getByRole('link', { name: label }).getAttribute('href')).toBe(orderPath);
});

it('rechecks from page zero after terms acceptance and finds a newly placed order on a later page', async () => {
  const firstPage = Array.from({ length: 100 }, (_, index) =>
    orderRow('paid', { id: `other-${index}`, listing_id: 'other-listing' }));
  mocks.orders.mockResolvedValueOnce({ data: [
    orderRow('refunded'), orderRow('cancelled', { id: 'cancelled' }), firstPage[0],
  ] });
  let acceptTerms!: () => Promise<void>;
  mocks.terms.mockImplementationOnce((start: () => Promise<void>) => { acceptTerms = start; });
  await openHumanReview();
  await act(async () => accept());
  expect(mocks.orders).toHaveBeenCalledOnce();
  expect(mocks.create).not.toHaveBeenCalled();

  const laterPage = deferred<{ data: unknown }>();
  mocks.orders.mockResolvedValueOnce({ data: firstPage }).mockReturnValueOnce(laterPage.promise);
  let submitted!: Promise<void>;
  await act(async () => { submitted = acceptTerms(); });
  expect(screen.getByRole('status').textContent).toContain('Checking for an existing purchase');
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.orders.mock.calls).toEqual([0, 0, 100].map(offset => [
    '/orders/mine', { adapter: 'fetch', fetchOptions: { cache: 'no-store' }, params: { limit: 100, offset } },
  ]));
  await act(async () => {
    laterPage.resolve({ data: [orderRow('delivered')] });
    await submitted;
  });
  expect(screen.getByRole('link', { name: 'Access Data' }).getAttribute('href')).toBe(orderPath);
  expectNoActions();
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each(['initial', 'submission'])('keeps a failed %s order lookup distinct from an unresolved purchase', async stage => {
  const pending = deferred<{ data: unknown }>();
  const queue = () => mocks.orders.mockReturnValueOnce(pending.promise);
  if (stage === 'initial') queue();
  await openHumanReview();
  if (stage === 'submission') {
    queue();
    await act(async () => accept());
  } else expectNoActions();
  expect(screen.getByRole('status').textContent).toContain('Checking for an existing purchase');
  await act(async () => pending.reject(new AxiosError('unavailable')));
  expectNoActions();
  expect(screen.getByRole('heading', { name: 'Could not verify existing purchases' })).toBeTruthy();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(replayKey())).toBeNull();
  await act(async () => check());
  expect(screen.getByRole('button', { name: 'Accept and continue to payment' })).toBeTruthy();
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each(['sibling', 'session rotation', 'expiry'])('retires a pending submission lookup on %s', async mode => {
  if (mode === 'expiry') {
    vi.useFakeTimers();
    mocks.get.mockResolvedValueOnce({ ...handoff, expires_at: new Date(Date.now() + 1000).toISOString() })
      .mockResolvedValueOnce({ ...handoff, status: 'superseded' });
  } else mocks.get.mockResolvedValueOnce(handoff).mockResolvedValueOnce(payable);
  const first = await openHumanReview();
  const left = within(first.container);
  const pending = deferred<{ data: unknown }>();
  mocks.orders.mockReturnValueOnce(pending.promise);
  await act(async () => accept(left));
  if (mode === 'sibling') await act(async () => { render(<CheckoutHandoffReview />); });
  if (mode === 'session rotation') {
    mocks.auth.token = 'rotated';
    await act(async () => first.rerender(<CheckoutHandoffReview />));
  }
  if (mode === 'expiry') await act(async () => { await vi.advanceTimersByTimeAsync(1001); });
  await act(async () => pending.resolve({ data: [] }));
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.orders).toHaveBeenCalledTimes(2);
  expect(sessionStorage.getItem(replayKey())).toBeNull();
  if (mode === 'sibling') expectNoActions(left);
  if (mode === 'expiry') {
    expectNoActions();
    expect(screen.getByRole('heading', { name: 'Checkout link expired or replaced' })).toBeTruthy();
    expect(screen.queryByText(/start a new checkout/i)).toBeNull();
  } else expect(screen.getByRole('link', { name: 'Continue to payment' })).toBeTruthy();
});

it.each([
  [{ code: 'ACTIVE_ORDER', web_path: `/listings/${listingId}` }, 'already have an order', 'My Purchases', '/dashboard/orders'],
  ['HANDOFF_UNAVAILABLE', 'no longer available', 'Review listing', '/listings/listing-slug'],
  ['HANDOFF_TERMS_CHANGED', 'checkout terms changed', 'Review listing', '/listings/listing-slug'],
  [{ code: 'LISTING_UNAVAILABLE', web_path: `/listings/${listingId}` }, 'no longer for sale', 'Browse similar data', '/find-data'],
] as const)('clears the claim and preserves definitive refusal %j on an open recheck', async (detail, message, label, href) => {
  await openHumanReview();
  mocks.create.mockRejectedValueOnce(refusal(409, detail));
  await act(async () => accept());
  for (const recheck of [false, true]) {
    if (recheck) await act(async () => check());
    expect(screen.getByRole('alert').textContent).toContain(message);
    expect(screen.getByRole('link', { name: label }).getAttribute('href')).toBe(href);
    expectNoActions();
    expect(sessionStorage.getItem(replayKey())).toBeNull();
  }
  if (typeof detail === 'object' && detail.code === 'ACTIVE_ORDER') {
    mocks.orders.mockResolvedValueOnce({ data: [orderRow('payment_failed')] });
    await act(async () => check());
    expect(screen.getByRole('link', { name: 'View purchase' }).getAttribute('href')).toBe(orderPath);
  }
  expect(mocks.create).toHaveBeenCalledOnce();
});

it('releases the exact fresh seller readiness refusal and requires new consent after eligibility recovers', async () => {
  const view = await openHumanReview();
  mocks.create.mockRejectedValueOnce(refusal(422, sellerSetupDetail));
  await act(async () => accept());
  expect(screen.getByRole('alert').textContent).toBe(sellerUnavailable);
  expect(sessionStorage.getItem(replayKey())).toBeNull();
  expectNoActions();

  const unavailable = { ...listing, purchasable: false, purchase_hold_reason: 'SELLER_PAYOUT_NOT_READY' };
  mocks.listing.mockResolvedValue(unavailable);
  await act(async () => check());
  expect(screen.getByRole('alert').textContent).toBe(sellerUnavailable);
  expectNoActions();

  mocks.listing.mockResolvedValue(listing);
  expect(screen.getByRole('alert').textContent).toBe(sellerUnavailable);
  await act(async () => check());
  expect((screen.getByLabelText('Typed full name') as HTMLInputElement).value).toBe('');
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.get).toHaveBeenCalledTimes(3);

  view.unmount();
  await resetModules();
  await openHumanReview();
  expect((screen.getByLabelText('Typed full name') as HTMLInputElement).value).toBe('');
  expect(sessionStorage.getItem(replayKey())).toBeNull();
  expect(mocks.create).toHaveBeenCalledOnce();
  mocks.create.mockResolvedValueOnce({ ...ids, checkout_url: payable.checkout_url });
  await act(async () => accept());
  expect(mocks.create).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('link', { name: 'Continue to payment' })).toBeTruthy();
});

it.each([
  heldRefusal,
  receivableRefusal,
  { code: 'SELLER_PAYOUT_NOT_READY', web_path: `/listings/${listingId}`,
    message: 'This listing cannot be checked out. Review it on ai.market.' },
])('releases a structured seller eligibility refusal with buyer-safe guidance (%j)', async detail => {
  const view = await openHumanReview();
  mocks.create.mockRejectedValueOnce(refusal(409, detail));
  await act(async () => accept());
  expect(sessionStorage.getItem(replayKey())).toBeNull();
  expect(screen.getByRole('alert').textContent).toBe(sellerUnavailable);
  expectNoActions();

  view.unmount();
  await resetModules();
  mocks.listing.mockResolvedValue({ ...listing, purchasable: false, purchase_hold_reason: detail.code });
  await openHumanReview();
  expect(screen.getByRole('alert').textContent).toBe(sellerUnavailable);
  expectNoActions();
  expect(mocks.create).toHaveBeenCalledOnce();
});

it.each([
  [503, sellerSetupDetail],
  [422, sellerSetupDetail + ' Try again.'],
  [422, { code: sellerSetupDetail }],
  [409, { code: 'seller_receivable_open' }],
  [409, { code: 'HELD_SELLER_SETUP_REQUIRED' }],
  [409, { code: 'SELLER_PAYOUT_NOT_READY' }],
  [409, { ...heldRefusal, reasons: ['UNKNOWN_SELLER_HOLD'] }],
  [409, { ...receivableRefusal, ...ids }],
] as const)('keeps an ambiguous seller response %i %j uncertain on open reinspection after reload', async (status, detail) => {
  const view = await openHumanReview();
  mocks.create.mockRejectedValueOnce(refusal(status, detail));
  await act(async () => accept());
  const claim = sessionStorage.getItem(replayKey());
  expect(claim).toBe(JSON.stringify({ acceptance }));
  view.unmount();
  await resetModules();
  await openHumanReview();
  await act(async () => check());
  expect(screen.getByRole('alert').textContent).toContain('purchase outcome is unresolved');
  expect(sessionStorage.getItem(replayKey())).toBe(claim);
  expect(mocks.create).toHaveBeenCalledOnce();
  expectNoActions();
});

it.each([[422, sellerSetupDetail], [409, heldRefusal]] as const)(
  'keeps a seller response during consumed recovery uncertain (%i)', async (status, detail) => {
    const view = await openHumanReview();
    mocks.create.mockRejectedValueOnce(new AxiosError('lost', 'ERR_NETWORK'));
    await act(async () => accept());
    const claim = sessionStorage.getItem(replayKey());
    mocks.get.mockResolvedValueOnce(reserved);
    await act(async () => check());
    mocks.create.mockRejectedValueOnce(refusal(status, detail));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' })));
    expect(sessionStorage.getItem(replayKey())).toBe(claim);
    view.unmount();
    await resetModules();
    await openHumanReview();
    await act(async () => check());
    expectNoActions();
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(sessionStorage.getItem(replayKey())).toBe(claim);
  },
);

it('keeps an open binding refusal through reloads and recovers only a matching bound consumption', async () => {
  const first = await openHumanReview();
  mocks.get.mockRejectedValueOnce(refusal(409, 'HANDOFF_PURCHASE_BINDING_CHANGED'));
  // A sibling inspection invalidates the first view's form.
  const second = await act(async () => render(<CheckoutHandoffReview />));
  expectNoActions();
  first.unmount();
  second.unmount();
  await resetModules();
  const reloaded = await act(async () => render(<CheckoutHandoffReview />));
  expect(mocks.get).toHaveBeenCalledTimes(2);
  await act(async () => check());
  expectNoActions();
  reloaded.unmount();
  await resetModules();
  mocks.get.mockResolvedValueOnce({ ...payable, version_id: 'changed-version' })
    .mockResolvedValueOnce({ ...reserved, transaction_id: undefined }).mockResolvedValueOnce(payable);
  await act(async () => { render(<CheckoutHandoffReview />); });
  await act(async () => check());
  expectNoActions();
  await act(async () => check());
  expectNoActions();
  await act(async () => check());
  expect(screen.getByRole('link', { name: 'Continue to payment' }).getAttribute('href')).toBe(payable.checkout_url);
  expect(screen.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe(orderPath);
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.orders).toHaveBeenCalledOnce();
});

it('requires reconciliation for a binding refusal after established consumption even on reload', async () => {
  mocks.get.mockResolvedValueOnce(reserved)
    .mockRejectedValueOnce(refusal(409, 'HANDOFF_PURCHASE_BINDING_CHANGED')).mockResolvedValue(payable);
  const first = await act(async () => render(<CheckoutHandoffReview />));
  expect(screen.getByRole('link', { name: 'View order' })).toBeTruthy();
  await act(async () => check());
  expectNoActions();
  first.unmount();
  await resetModules();
  await act(async () => { render(<CheckoutHandoffReview />); });
  const recheck = screen.queryByRole('button', { name: 'Check checkout status' });
  if (recheck) await act(async () => fireEvent.click(recheck));
  expectNoActions();
  expect(screen.getByRole('alert').textContent).toContain('needs reconciliation');
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.orders).not.toHaveBeenCalled();
});

it('keeps a conflicting non-payable receipt blocked through module recreation', async () => {
  mocks.get.mockResolvedValueOnce(reserved)
    .mockResolvedValueOnce({ ...free, order_id: 'different-order' }).mockResolvedValue(payable);
  const first = await act(async () => render(<CheckoutHandoffReview />));
  await act(async () => check());
  expect(screen.getByRole('alert').textContent).toContain('needs reconciliation');
  expectNoActions();
  first.unmount();
  await resetModules();
  await act(async () => { render(<CheckoutHandoffReview />); });
  expectNoActions();
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expect(mocks.orders).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});

it('keeps the authoritative result through StrictMode double effects', async () => {
  await act(async () => { render(<StrictMode><CheckoutHandoffReview /></StrictMode>); });
  expect(screen.getByText('Human licence and authority form')).toBeTruthy();
  expect(mocks.get).toHaveBeenCalledOnce();
});

it('does not render a stale sibling receipt or follow its captured payment link', async () => {
  mocks.get.mockResolvedValueOnce(payable);
  const first = await act(async () => render(<CheckoutHandoffReview />));
  const link = within(first.container).getByRole('link', { name: 'Continue to payment' });
  const result = deferred<CheckoutHandoff>();
  mocks.get.mockReturnValueOnce(result.promise);
  const second = render(<CheckoutHandoffReview />);
  await act(async () => {
    await Promise.resolve();
    // React has not committed the busy-state render yet.
    expect(fireEvent.click(link, { ctrlKey: true })).toBe(false);
  });
  await act(async () => result.resolve(free));
  expectNoActions(within(first.container));
  expect(within(second.container).getByRole('link', { name: 'View order' }).getAttribute('href')).toBe(orderPath);
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
});

it('serializes a sibling inspection before a stale form can POST', async () => {
  const first = await openHumanReview();
  const left = within(first.container);
  fill(left);
  const inspection = deferred<CheckoutHandoff>();
  mocks.get.mockReturnValueOnce(inspection.promise);
  const button = left.getByRole('button', { name: 'Accept and continue to payment' });
  render(<CheckoutHandoffReview />);
  await act(async () => {
    await Promise.resolve();
    fireEvent.click(button);
  });
  expect(mocks.create).not.toHaveBeenCalled();
  await act(async () => inspection.resolve(free));
  expectNoActions(left);
  expect(screen.getByRole('link', { name: 'View order' })).toBeTruthy();
});

it('does not issue the expiry GET or a sibling GET while a POST owns the handoff', async () => {
  vi.useFakeTimers();
  mocks.get.mockResolvedValueOnce({ ...handoff, expires_at: new Date(Date.now() + 1000).toISOString() });
  const post = deferred<typeof ids & { checkout_url: null }>();
  mocks.create.mockReturnValue(post.promise);
  const first = await openHumanReview();
  await act(async () => accept());
  const sibling = await act(async () => render(<CheckoutHandoffReview />));
  await act(async () => { await vi.advanceTimersByTimeAsync(1001); });
  expect(mocks.get).toHaveBeenCalledOnce();
  expect(mocks.create).toHaveBeenCalledOnce();
  await act(async () => post.resolve({ ...ids, checkout_url: null }));
  expect(within(first.container).getByRole('link', { name: 'View order' }).getAttribute('href')).toBe(orderPath);
  expectNoActions(within(sibling.container));
});

it.each(['active', 'departure', 'buyer switch'])('keeps the #483 non-payment POST across real module reload (%s)', async mode => {
  const post = deferred<typeof ids & { checkout_url: null }>();
  mocks.create.mockReturnValue(post.promise);
  const first = await openHumanReview();
  await act(async () => accept());
  if (mode === 'departure') first.unmount();
  if (mode === 'buyer switch') {
    mocks.auth = { ...mocks.auth, user: { id: 'other' }, token: 'other-session' };
    mocks.get.mockRejectedValueOnce(refusal(404, 'Not Found'));
    await act(async () => first.rerender(<CheckoutHandoffReview />));
  }
  // The only non-payable evidence for this buyer is the POST.
  await act(async () => post.resolve({ ...ids, checkout_url: null }));
  if (mode === 'active') expect(screen.getByRole('link', { name: 'View order' })).toBeTruthy();
  else expectNoActions();
  expect(sessionStorage.getItem(replayKey())).toBeNull();
  if (mode !== 'departure') first.unmount();
  await resetModules();
  mocks.auth = { ...mocks.auth, user: { id: 'owner' }, token: 'session' };
  mocks.get.mockResolvedValue(payable);
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(screen.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe(orderPath);
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(Object.values(sessionStorage).join(' ')).not.toContain(payable.checkout_url);
  expect(Object.keys(sessionStorage).join(' ')).not.toContain(mocks.token);
});

it.each(['order_id', 'transaction_id', 'handoff_id', 'license_sha256'] as const)(
  'rejects changed %s after a real module reset and recovers matching payment',
  async field => {
    const first = await openHumanReview();
    mocks.create.mockResolvedValue({ ...ids, checkout_url: payable.checkout_url });
    await act(async () => accept());
    first.unmount();
    await resetModules();
    const wrong = field === 'license_sha256' ? 'd'.repeat(64) : '955965d8-6e16-4296-aeac-fbe173da94c3';
    mocks.get.mockResolvedValueOnce({ ...payable, [field]: wrong }).mockResolvedValueOnce(payable);
    await act(async () => { render(<CheckoutHandoffReview />); });
    expectNoActions();
    await act(async () => check());
    expect(screen.getByRole('link', { name: 'Continue to payment' }).getAttribute('href')).toBe(payable.checkout_url);
  },
);

it('keeps a lost POST blocked on open and recovers matching payable evidence after 404 UNAVAILABLE', async () => {
  const first = await openHumanReview();
  mocks.create.mockRejectedValueOnce(new AxiosError('lost', 'ERR_NETWORK'));
  await act(async () => accept());
  mocks.get.mockRejectedValueOnce(refusal(404, 'UNAVAILABLE')).mockResolvedValueOnce(handoff).mockResolvedValueOnce(payable);
  await act(async () => check());
  expect(screen.getByRole('heading', { name: 'Checkout link unavailable' })).toBeTruthy();
  expectNoActions();
  first.unmount();
  await resetModules();
  sessionStorage.removeItem(replayKey());
  await act(async () => { render(<CheckoutHandoffReview />); });
  await act(async () => check());
  expect(screen.getByRole('alert').textContent).toContain('purchase outcome is unresolved');
  expectNoActions();
  await act(async () => check());
  expect(screen.getByRole('link', { name: 'Continue to payment' })).toBeTruthy();
  expect(mocks.create).toHaveBeenCalledOnce();
});

it('keeps a terminal POST refusal with receipt binding through a later transient GET', async () => {
  const first = await openHumanReview();
  mocks.create.mockRejectedValueOnce(refusal(409, { ...ids, code: 'CHECKOUT_REFUNDED', checkout_status: 'refunded', checkout_url: payable.checkout_url }));
  await act(async () => accept());
  expect(screen.getByRole('alert').textContent).toContain('refunded');
  expect(screen.getByRole('link', { name: 'View order' })).toBeTruthy();
  first.unmount();
  await resetModules();
  mocks.get.mockRejectedValueOnce(refusal(404, 'UNAVAILABLE')).mockResolvedValueOnce(payable);
  await act(async () => { render(<CheckoutHandoffReview />); });
  expectNoActions();
  await act(async () => check());
  expect(screen.getByRole('link', { name: 'View order' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
});

it('retains the open form and specific legal-identity guidance after a correctable refusal', async () => {
  await openHumanReview();
  mocks.create.mockRejectedValueOnce(refusal(409, { code: 'LEGAL_IDENTITY_CONFLICT', reconciliation_url: '/settings/organization/legal-identity' }));
  await act(async () => accept());
  expect(screen.getByRole('alert').textContent).toContain('legal name or country differs');
  expect(screen.getByRole('link', { name: 'Reconcile legal identity' })).toBeTruthy();
  expect((screen.getByLabelText('Typed full name') as HTMLInputElement).value).toBe(acceptance.typed_name);
  expect(sessionStorage.getItem(replayKey())).toBeNull();
});

it.each(['missing receipt with saved acceptance', 'corrupt', 'pending', 'storage failure'])('gives safe guidance for %s', async mode => {
  let restore = () => {};
  if (mode === 'missing receipt with saved acceptance') {
    saveCheckoutReplay(replayKey(), { acceptance });
    mocks.get.mockResolvedValue(reserved);
  } else if (mode === 'storage failure') {
    const failure = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('unavailable'); });
    restore = () => failure.mockRestore();
  } else {
    const { handoffOperationTracker } = await import('@/lib/checkout-handoff-operation-tracker');
    const owner = handoffOperationTracker.openReview('owner', mocks.token);
    owner.beginInspection()!;
    owner.release();
    if (mode === 'corrupt') sessionStorage.setItem(sessionStorage.key(0)!, '{');
    await resetModules();
  }
  try {
    await act(async () => { render(<CheckoutHandoffReview />); });
    expect(screen.getByRole('alert').textContent).toContain('needs reconciliation');
    expectNoActions();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.get).toHaveBeenCalledTimes(mode === 'missing receipt with saved acceptance' ? 1 : 0);
  } finally {
    restore();
  }
});

it('honours terminal GET evidence after departure and a real module reload', async () => {
  const waiting = deferred<CheckoutHandoff>();
  mocks.get.mockReturnValueOnce(waiting.promise);
  const first = await act(async () => render(<CheckoutHandoffReview />));
  first.unmount();
  await act(async () => waiting.resolve({ ...free, checkout_status: 'failed' }));
  await resetModules();
  mocks.get.mockResolvedValueOnce(payable);
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(screen.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe(orderPath);
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});

it('blocks a payment link synchronously when the buyer session changes before React renders', async () => {
  mocks.get.mockResolvedValueOnce(payable);
  await act(async () => { render(<CheckoutHandoffReview />); });
  const link = screen.getByRole('link', { name: 'Continue to payment' });
  mocks.auth = { ...mocks.auth, user: { id: 'other' }, token: 'other-session' };
  expect(fireEvent.click(link, { ctrlKey: true })).toBe(false);
});

it('requires reconciliation for the backend terminal string response without receipt identifiers', async () => {
  const first = await openHumanReview();
  mocks.create.mockRejectedValueOnce(refusal(409, 'CHECKOUT_FAILED'));
  await act(async () => accept());
  expect(screen.getByRole('alert').textContent).toContain('Checkout failed');
  expect(screen.getByText('This checkout needs reconciliation.', { exact: false })).toBeTruthy();
  expectNoActions();
  first.unmount();
  await resetModules();
  mocks.get.mockResolvedValueOnce(payable);
  await act(async () => { render(<CheckoutHandoffReview />); });
  expectNoActions();
  expect(screen.getByRole('alert').textContent).toContain('needs reconciliation');
  expect(mocks.get).toHaveBeenCalledOnce();
});

it('settles an inspection rejected by response validation and requires reconciliation', async () => {
  mocks.get.mockRejectedValueOnce(new Error('INVALID_RESPONSE'));
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(screen.getByRole('alert').textContent).toContain('needs reconciliation');
  expectNoActions();
  expect(screen.queryByRole('button', { name: 'Check checkout status' })).toBeNull();
});
