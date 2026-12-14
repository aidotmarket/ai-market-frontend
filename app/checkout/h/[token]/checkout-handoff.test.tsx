// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';
import type { CheckoutHandoff } from '@/api/checkout';
import type { ListingDetail } from '@/types';
import { checkoutReplayKey, readCheckoutReplay, saveCheckoutReplay } from '@/lib/checkout-replay';
import { createHandoffOperationTracker } from '@/lib/checkout-handoff-operation-tracker';

const mocks = vi.hoisted(() => ({ get: vi.fn(), create: vi.fn(), listing: vi.fn(), buy: vi.fn(), realBuy: false, notFound: vi.fn(),
  token: ('a'.repeat(42) + 'A'), auth: { user: { id: 'owner' } as { id: string } | null, token: 'session' as string | null, hydrated: true, isLoading: false } }));
vi.mock('next/navigation', () => ({ useParams: () => ({ token: mocks.token }), notFound: () => { mocks.notFound(); throw new Error('NOT_FOUND'); } }));
vi.mock('@/store/auth', () => ({ useAuthStore: () => ({ ...mocks.auth, isAuthenticated: !!mocks.auth.token }) }));
vi.mock('@/api/checkout', () => ({ getCheckoutHandoff: mocks.get, createCheckout: mocks.create }));
vi.mock('@/hooks/useListingOwnership', () => ({ useListingOwnership: () => ({ isOwner: false, checkingOwnership: false }) }));
vi.mock('@/api/orders', () => ({ getMyOrders: async () => [] }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/legal/TermsGate', () => ({ useTermsGate: () => ({ ensureTermsAccepted: async (start: () => Promise<void>) => start(), TermsGatePrompt: () => null, checkingTerms: false }) }));
vi.mock('@/components/legal/VersionedTermsCopy', () => ({ useServedTermsVersion: () => '1.2' }));
vi.mock('@/components/ListingLicenseDisclosure', () => ({ default: ({ onVerificationChange }: { onVerificationChange: (verified: boolean) => void }) => <button onClick={() => onVerificationChange(true)}>Verify licence</button> }));
vi.mock('@/api/listings', () => ({ getListing: mocks.listing }));
vi.mock('@/lib/checkout-handoff-operation-tracker', async importOriginal => {
  const original = await importOriginal<typeof import('@/lib/checkout-handoff-operation-tracker')>();
  return { ...original, handoffOperationTracker: {
    openReview: (...args: Parameters<typeof original.handoffOperationTracker.openReview>) => tracker.openReview(...args),
  } };
});
vi.mock('next/link', () => import('@/tests/listingLinkPrefetchMock'));
vi.mock('@/components/BuyButton', async importOriginal => {
  const original = await importOriginal<typeof import('@/components/BuyButton')>();
  return { ...original, default: (props: React.ComponentProps<typeof original.default>) => {
    mocks.buy(props); return mocks.realBuy ? <original.default {...props} /> : <div>Human licence and authority form</div>;
  } };
});
import CheckoutHandoffReview from './CheckoutHandoffReview';
import Page from './page';

const license = { code: 'standard' as const, version: '1.0', params: { ai_training: false }, summary: [], full_text_url: '/licenses/standard/1.0',
  download_url: '/licenses/standard/1.0?download=1', sha256: 'b'.repeat(64), covenant_sha256: 'c'.repeat(64), rider_sha256: null };
const handoff: CheckoutHandoff = { handoff_id: 'handoff', listing_id: 'listing', version_id: 'version', status: 'open',
  expires_at: '2099-01-01T00:00:00Z', price_cents: 1200, currency: 'USD', license_sha256: license.sha256,
  covenant_sha256: license.covenant_sha256, rider_sha256: null };
const listing = { id: 'listing', slug: 'listing-slug', title: 'Example data', purchasable: true, purchase_hold_reason: null,
  pricing: { price: 12, pricing_type: 'one_time' }, license } as unknown as ListingDetail;
let testClaim = 0;
let tracker: ReturnType<typeof createHandoffOperationTracker>;
beforeEach(() => {
  tracker = createHandoffOperationTracker();
  vi.clearAllMocks(); vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', 'true');
  sessionStorage.clear(); mocks.realBuy = false; mocks.create.mockReset();
  mocks.token = (++testClaim).toString(36).padStart(42, 'a') + 'A'; mocks.auth = { user: { id: 'owner' }, token: 'session', hydrated: true, isLoading: false };
  mocks.get.mockReset().mockResolvedValue(handoff); mocks.listing.mockReset().mockResolvedValue(listing);
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.useRealTimers(); });
it('only inspects on load and delegates fresh human acceptance with the pinned version to BuyButton', async () => {
  render(<CheckoutHandoffReview />);
  await screen.findByText('Human licence and authority form');
  expect(screen.getByText('USD 12.00')).toBeTruthy();
  expect(mocks.get).toHaveBeenCalledExactlyOnceWith(mocks.token);
  expect(mocks.buy.mock.lastCall?.[0]).toMatchObject({ listingId: 'listing', versionId: 'version', licenseDetails: license,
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
  mocks.get.mockResolvedValue({ ...handoff, status: 'consumed', checkout_status, checkout_url: 'https://checkout.stripe.com/pay', order_id: 'order' });
  render(<CheckoutHandoffReview />); await screen.findByRole('link', { name: 'View order' });
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(mocks.listing).not.toHaveBeenCalled(); expect(mocks.buy).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
});
it('checks consumed processing status with another GET only', async () => {
  mocks.get.mockResolvedValue({ ...handoff, status: 'consumed', checkout_status: 'provider_unknown' }); render(<CheckoutHandoffReview />);
  fireEvent.click(await screen.findByRole('button', { name: 'Check checkout status' }));
  await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2)); expect(mocks.buy).not.toHaveBeenCalled();
});
it.each(['reserved', 'provider_unknown'] as const)('recovers consumed %s after remount with the original handoff acceptance', async checkout_status => {
  mocks.realBuy = true;
  mocks.create.mockRejectedValueOnce(new AxiosError('response lost after reservation', 'ERR_NETWORK'))
    .mockRejectedValue(new AxiosError('still processing', 'ERR_NETWORK'));
  const uuid = vi.spyOn(crypto, 'randomUUID');
  // The asynchronously loaded BuyButton must finish its mount effects before
  // the human verification click; finding its DOM alone does not flush them.
  const view = await act(async () => render(<CheckoutHandoffReview />));
  fireEvent.click(await screen.findByRole('button', { name: 'Verify licence' }));
  expect((screen.getByRole('checkbox', { name: 'Confirm licence authority' }) as HTMLInputElement).disabled).toBe(false);
  for (const [label, value] of [['Typed full name', 'Ada Buyer'], ['Signer title', 'Director'], ['Business legal name', 'Buyer Ltd'], ['Country', 'GB']]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByRole('checkbox', { name: 'Confirm licence authority' }));
  await waitFor(() => {
    expect((screen.getByRole('button', { name: 'Accept and continue to payment' }) as HTMLButtonElement).disabled).toBe(false);
    const authority = screen.getByRole('checkbox', { name: 'Confirm licence authority' }) as HTMLInputElement;
    // Keep prerequisite state visible even when the country options truncate the DOM diagnostic.
    expect({
      typedName: (screen.getByLabelText('Typed full name') as HTMLInputElement).value,
      signerTitle: (screen.getByLabelText('Signer title') as HTMLInputElement).value,
      businessLegalName: (screen.getByLabelText('Business legal name') as HTMLInputElement).value,
      country: (screen.getByLabelText('Country') as HTMLSelectElement).value,
      authorityDisabled: authority.disabled,
      authorityChecked: authority.checked,
      acceptDisabled: (screen.getByRole('button', { name: 'Accept and continue to payment' }) as HTMLButtonElement).disabled,
    }).toEqual({
      typedName: 'Ada Buyer', signerTitle: 'Director', businessLegalName: 'Buyer Ltd', country: 'GB',
      authorityDisabled: false, authorityChecked: true, acceptDisabled: false,
    });
  }, {
    // Keep the original readiness assertion and deadline. A visible form alone
    // does not identify which acceptance gate is holding the hosted failure.
    onTimeout: error => {
      let diagnostic = 'diagnostic-unavailable';
      try {
        const authority = screen.queryByRole('checkbox', { name: 'Confirm licence authority' }) as HTMLInputElement | null;
        diagnostic = JSON.stringify({
          typedName: (screen.queryByLabelText('Typed full name') as HTMLInputElement | null)?.value,
          signerTitle: (screen.queryByLabelText('Signer title') as HTMLInputElement | null)?.value,
          businessLegalName: (screen.queryByLabelText('Business legal name') as HTMLInputElement | null)?.value,
          country: (screen.queryByLabelText('Country') as HTMLSelectElement | null)?.value,
          authorityDisabled: authority?.disabled,
          authorityChecked: authority?.checked,
          verificationPending: screen.queryByText('Acceptance unlocks after every displayed licence component is fetched and its bytes match the server hash.') !== null,
          checkoutCalls: mocks.create.mock.calls.length,
        });
      } catch { /* Diagnostic queries must not replace the readiness error. */ }
      error.message += `\nCheckout acceptance state: ${diagnostic}`;
      return error;
    },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Accept and continue to payment' }));
  await screen.findByRole('button', { name: 'Check checkout status' });
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  const first = mocks.create.mock.calls[0];
  expect(first).toEqual(['listing', 'version', { accept_license_sha256: license.sha256, accept_covenant_sha256: license.covenant_sha256,
    accept_rider_sha256: null, typed_name: 'Ada Buyer', signer_title: 'Director', business_legal_name: 'Buyer Ltd', jurisdiction: 'GB', authority_confirmed: true }, { handoffToken: mocks.token }]);
  const key = checkoutReplayKey('owner', 'listing', 'version', mocks.token);
  const frozen = sessionStorage.getItem(key);
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(JSON.parse(frozen!)).toEqual({ acceptance: first[2] });
  view.unmount();
  mocks.get.mockResolvedValue({ ...boundReceipt, checkout_status });
  mocks.listing.mockClear();
  render(<CheckoutHandoffReview />);
  expect(mocks.get).toHaveBeenCalledOnce();
  await act(async () => checkStatus());
  const retry = await screen.findByRole('button', { name: 'Retry checkout' });
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.listing).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('Typed full name')).toBeNull();
  fireEvent.click(retry);
  await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
  expect(mocks.create.mock.calls[1]).toEqual(first);
  expect(sessionStorage.getItem(key)).toBe(frozen);
  expect(uuid).not.toHaveBeenCalled();
  uuid.mockRestore();
});
it.each(['finalised', 'failed', 'payment_conflict', 'refunded'] as const)('never exposes replay recovery for terminal consumed %s', async checkout_status => {
  mocks.realBuy = true;
  const key = checkoutReplayKey('owner', 'listing', 'version', mocks.token);
  saveCheckoutReplay(key, { acceptance: { accept_license_sha256: license.sha256, accept_covenant_sha256: license.covenant_sha256,
    accept_rider_sha256: null, authority_confirmed: true, typed_name: 'Ada Buyer', signer_title: 'Director', business_legal_name: 'Buyer Ltd', jurisdiction: 'GB' } });
  mocks.get.mockResolvedValue({ ...boundReceipt, checkout_status });
  render(<CheckoutHandoffReview />);
  await screen.findByRole('link', { name: 'View order' });
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.buy).not.toHaveBeenCalled();
  await waitFor(() => expect(sessionStorage.getItem(key)).toBeNull());
});
it.each([
  ['https://checkout.stripe.com/c/pay/test', true],
  ['https://pay.ai.market/c/pay/test', true],
  ['https://evil.test/c/pay/test', false],
  ['https://pay.ai.market.evil.com/c/pay/test', false],
  [null, false],
] as const)('allows only a finalised safe provider URL: %s', async (checkout_url, allowed) => {
  mocks.get.mockResolvedValue({ ...boundReceipt, checkout_status: 'finalised', checkout_url });
  render(<CheckoutHandoffReview />); await screen.findByRole('link', { name: 'View order' });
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
  saveCheckoutReplay(replayKey(), replay);
  const ownerReplayKey = replayKey();
  mocks.auth = { ...mocks.auth, user: { id: 'other' }, token: 'other-session' };
  mocks.get.mockRejectedValue(refusalResponse(404, 'Not Found')); render(<CheckoutHandoffReview />);
  await screen.findByText('Checkout link unavailable'); expect(mocks.buy).not.toHaveBeenCalled();
  expectNoActions();
  expect(readCheckoutReplay(ownerReplayKey, true)).toEqual(replay);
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

it('invalidates a same-user review when the session rotates without using its access token as a key', async () => {
  const view = render(<CheckoutHandoffReview />);
  await screen.findByText('Human licence and authority form');
  mocks.get.mockReturnValue(new Promise(() => {})); mocks.auth.token = 'rotated-private-access-token';
  view.rerender(<CheckoutHandoffReview />);
  expect(screen.queryByText('Human licence and authority form')).toBeNull();
  expect(mocks.get).toHaveBeenCalledTimes(2);
});

const boundReceipt = { ...handoff, status: 'consumed', checkout_status: 'provider_unknown',
  order_id: 'order', transaction_id: 'transaction' } satisfies CheckoutHandoff;
const payable = { ...boundReceipt, checkout_status: 'finalised',
  checkout_url: 'https://checkout.stripe.com/c/pay/test' } satisfies CheckoutHandoff;
const paid = { ...payable, checkout_url: null };
const replay = { acceptance: { accept_license_sha256: license.sha256, accept_covenant_sha256: license.covenant_sha256,
  accept_rider_sha256: null, typed_name: 'Ada Buyer', signer_title: 'Director', business_legal_name: 'Buyer Ltd',
  jurisdiction: 'GB', authority_confirmed: true as const } };
const replayKey = () => checkoutReplayKey('owner', 'listing', 'version', mocks.token);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function refusalResponse(status: number, detail: string | Record<string, unknown>) {
  const error = new AxiosError('checkout conflict');
  error.response = { status, data: { detail }, statusText: 'Checkout refused', headers: {}, config: {} as never };
  return error;
}

function conflict(code: string) {
  return refusalResponse(409, { code });
}

function checkStatus(scope: ReturnType<typeof within> = screen) {
  fireEvent.click(scope.getByRole('button', { name: 'Check checkout status' }));
}

function accept(scope: ReturnType<typeof within> = screen) {
  fireEvent.click(scope.getByRole('button', { name: 'Verify licence' }));
  for (const [label, value] of [['Typed full name', 'Ada Buyer'], ['Signer title', 'Director'], ['Business legal name', 'Buyer Ltd'], ['Country', 'GB']]) {
    fireEvent.change(scope.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(scope.getByRole('checkbox', { name: 'Confirm licence authority' }));
  fireEvent.click(scope.getByRole('button', { name: 'Accept and continue to payment' }));
}

function expectNoActions(scope: ReturnType<typeof within> = screen) {
  expect(scope.queryByRole('link', { name: 'View order' })).toBeNull();
  expect(scope.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(scope.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(scope.queryByRole('button', { name: 'Accept and continue to payment' })).toBeNull();
}

it.each(['active', 'interrupted by a sibling', 'unmounted'])('closes payment after a non-payable POST from an %s review', async mode => {
  mocks.realBuy = true;
  const purchase = deferred<{ order_id: string; transaction_id: string; checkout_url: null }>();
  mocks.create.mockReturnValueOnce(purchase.promise);
  const original = await act(async () => render(<CheckoutHandoffReview />));
  await act(async () => accept());
  expect(readCheckoutReplay(replayKey(), true)).toEqual(replay);
  if (mode === 'unmounted') original.unmount();
  const sibling = mode === 'interrupted by a sibling'
    ? await act(async () => render(<CheckoutHandoffReview />)) : undefined;

  // Keep the accepted navigation in jsdom on the same URL.
  const originalPath = window.location.pathname;
  window.history.replaceState(null, '', '/dashboard/orders/order');
  try {
    await act(async () => purchase.resolve({ order_id: 'order', transaction_id: 'transaction', checkout_url: null }));
  } finally {
    window.history.replaceState(null, '', originalPath);
  }
  expect(sessionStorage.getItem(replayKey())).toBeNull();
  if (mode !== 'unmounted') original.unmount();

  mocks.get.mockResolvedValueOnce({ ...boundReceipt, checkout_status: 'reserved' });
  const next = sibling ?? await act(async () => render(<CheckoutHandoffReview />));
  const scope = within(next.container);
  if (mocks.get.mock.calls.length === 1) await act(async () => checkStatus(scope));
  expect(scope.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
  expect(scope.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  next.unmount();

  for (const receipt of [payable, paid]) {
    mocks.get.mockResolvedValueOnce(receipt);
    const remount = await act(async () => render(<CheckoutHandoffReview />));
    expect(screen.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
    expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
    remount.unmount();
  }
  expect(mocks.create).toHaveBeenCalledOnce();
});

it.each(['lost POST', 'transient GET'].flatMap(source => [true, false].map(payableResult => ({ source, payableResult }))))(
  'reconciles $source with fresh bound evidence (payable: $payableResult)', async ({ source, payableResult }) => {
    mocks.realBuy = true;
    if (source === 'lost POST') mocks.create.mockRejectedValueOnce(new AxiosError('lost', 'ERR_NETWORK'));
    else mocks.get.mockRejectedValueOnce(conflict('CHECKOUT_ALREADY_IN_PROGRESS'));
    const old = await act(async () => render(<CheckoutHandoffReview />));
    if (source === 'lost POST') await act(async () => accept());
    expectNoActions();

    const receipt = payableResult ? payable : paid;
    mocks.get.mockResolvedValueOnce({ ...receipt, transaction_id: undefined });
    await act(async () => checkStatus());
    expectNoActions();
    mocks.get.mockResolvedValueOnce(receipt);
    await act(async () => checkStatus());
    expect(screen.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
    expect(screen.queryByRole('link', { name: 'Continue to payment' })?.getAttribute('href'))
      .toBe(payableResult ? payable.checkout_url : undefined);

    mocks.get.mockResolvedValueOnce(payable);
    const sibling = await act(async () => render(<CheckoutHandoffReview />));
    expect(within(sibling.container).queryByRole('link', { name: 'Continue to payment' })?.getAttribute('href'))
      .toBe(payableResult ? payable.checkout_url : undefined);
    expectNoActions(within(old.container));
    expect(mocks.create).toHaveBeenCalledTimes(source === 'lost POST' ? 1 : 0);
    expect(sessionStorage.getItem(replayKey())).toBeNull();
  },
);

it.each([false, true])('preserves same-claim retry through 404 UNAVAILABLE (reload: %s)', async reload => {
  mocks.realBuy = true;
  mocks.create.mockRejectedValueOnce(new AxiosError('lost', 'ERR_NETWORK'))
    .mockRejectedValueOnce(refusalResponse(404, 'UNAVAILABLE'));
  const old = await act(async () => render(<CheckoutHandoffReview />));
  await act(async () => accept());
  mocks.get.mockRejectedValueOnce(refusalResponse(404, 'UNAVAILABLE'));
  await act(async () => checkStatus());
  expect(screen.getByRole('heading', { name: 'Checkout link unavailable' })).toBeTruthy();
  expectNoActions();
  expect(readCheckoutReplay(replayKey(), true)).toEqual(replay);
  old.unmount();
  if (reload) tracker = createHandoffOperationTracker();

  mocks.get.mockResolvedValue({ ...boundReceipt, checkout_status: 'reserved', checkout_url: null });
  await act(async () => { render(<CheckoutHandoffReview />); });
  if (!reload) await act(async () => checkStatus());
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' })));
  expect(mocks.create.mock.calls).toEqual([mocks.create.mock.calls[0], mocks.create.mock.calls[0]]);
  expect(readCheckoutReplay(replayKey(), true)).toEqual(replay);
  expectNoActions();
});

it.each([
  { status: 'open', code: 'CHECKOUT_ALREADY_IN_PROGRESS' },
  { status: 'consumed', code: 'CHECKOUT_ALREADY_IN_PROGRESS' },
  { status: 'consumed', code: 'HANDOFF_PURCHASE_BINDING_CHANGED' },
])('inspection first blocks purchase from a sibling $status view through $code', async ({ status, code }) => {
  mocks.realBuy = true;
  const inspection = deferred<CheckoutHandoff>();
  const first = status === 'open' ? handoff : boundReceipt;
  if (status === 'consumed') saveCheckoutReplay(replayKey(), replay);
  mocks.get.mockResolvedValueOnce(first).mockReturnValueOnce(inspection.promise);
  const old = await act(async () => render(<CheckoutHandoffReview />));
  const oldScope = within(old.container);
  const buy = oldScope.getByRole('button', { name: status === 'open' ? 'Accept and continue to payment' : 'Retry checkout' });
  const next = await act(async () => render(<CheckoutHandoffReview />));
  const nextScope = within(next.container);
  fireEvent.click(buy);
  expectNoActions(oldScope);
  expectNoActions(nextScope);
  expect(mocks.create).not.toHaveBeenCalled();
  await act(async () => inspection.reject(conflict(code)));
  expectNoActions(oldScope);
  expectNoActions(nextScope);
  mocks.get.mockResolvedValueOnce(status === 'open' ? handoff : { ...boundReceipt, order_id: 'different-order' });
  await act(async () => checkStatus(nextScope));
  if (status === 'consumed') {
    expectNoActions(nextScope);
    mocks.get.mockResolvedValueOnce(boundReceipt);
    await act(async () => checkStatus(nextScope));
    if (code === 'HANDOFF_PURCHASE_BINDING_CHANGED') {
      expectNoActions(nextScope);
      mocks.get.mockResolvedValueOnce(paid);
      await act(async () => checkStatus(nextScope));
      expect(nextScope.getByRole('link', { name: 'View order' })).toBeTruthy();
      expect(nextScope.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
    } else {
      expect(nextScope.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
    }
  } else {
    expect(nextScope.getByLabelText('Typed full name')).toBeTruthy();
  }
  expectNoActions(oldScope);
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each(['open', 'consumed'].flatMap(status =>
  ['success', 'lost', 'terminal'].map(outcome => ({ status, outcome }))))(
  'purchase first blocks sibling inspection from $status until $outcome has settled',
  async ({ status, outcome }) => {
    mocks.realBuy = true;
    const purchase = deferred<typeof payable>();
    mocks.create.mockReturnValueOnce(purchase.promise);
    mocks.get.mockResolvedValueOnce(status === 'open' ? handoff : boundReceipt);
    if (status === 'consumed') saveCheckoutReplay(replayKey(), replay);
    const old = await act(async () => render(<CheckoutHandoffReview />));
    const oldScope = within(old.container);
    if (status === 'open') await act(async () => accept(oldScope));
    else fireEvent.click(oldScope.getByRole('button', { name: 'Retry checkout' }));
    expect(mocks.create).toHaveBeenCalledOnce();
    const next = await act(async () => render(<CheckoutHandoffReview />));
    const nextScope = within(next.container);
    expect(mocks.get).toHaveBeenCalledOnce();
    expectNoActions(oldScope);
    expectNoActions(nextScope);
    expect(nextScope.queryByRole('button', { name: 'Check checkout status' })).toBeNull();

    await act(async () => {
      if (outcome === 'success') purchase.resolve(payable);
      else purchase.reject(outcome === 'lost' ? new AxiosError('lost purchase response', 'ERR_NETWORK')
        : conflict('CHECKOUT_PROVIDER_BINDING_CONFLICT'));
    });
    expect(mocks.get).toHaveBeenCalledOnce();
    expectNoActions(oldScope);
    expectNoActions(nextScope);
    const conflictReceipt = status === 'open' ? { ...payable, listing_id: 'other-listing' } : { ...payable, transaction_id: 'other-tx' };
    mocks.get.mockResolvedValueOnce(conflictReceipt);
    await act(async () => checkStatus(nextScope));
    expectNoActions(nextScope);
    mocks.get.mockResolvedValueOnce(outcome === 'lost' ? boundReceipt : outcome === 'success' ? payable : paid);
    await act(async () => checkStatus(nextScope));
    expect(nextScope.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
    expect(nextScope.queryByRole('link', { name: 'Continue to payment' })?.getAttribute('href'))
      .toBe(outcome === 'success' ? payable.checkout_url : undefined);
    expect(!!nextScope.queryByRole('button', { name: 'Retry checkout' })).toBe(outcome === 'lost');
    expectNoActions(oldScope);
    expect(mocks.create).toHaveBeenCalledOnce();
  },
);

it('replaces a stale consumed payment link with order-only navigation after a terminal binding refusal', async () => {
  const pending = deferred<CheckoutHandoff>();
  mocks.get.mockResolvedValueOnce(payable);
  const old = await act(async () => render(<CheckoutHandoffReview />));
  const oldScope = within(old.container);
  const links = oldScope.getAllByRole('link');
  const prevented: boolean[] = [];
  mocks.get.mockImplementationOnce(() => {
    // beginInspection has acquired the claim, but React has not committed the sibling update.
    for (const link of links) {
      expect(link.isConnected).toBe(true);
      for (const [type, button] of [['click', 0], ['auxclick', 1]] as const) {
        const event = new MouseEvent(type, { button, bubbles: true, cancelable: true });
        link.dispatchEvent(event);
        prevented.push(event.defaultPrevented);
      }
    }
    return pending.promise;
  });
  const next = await act(async () => render(<CheckoutHandoffReview />));
  const nextScope = within(next.container);
  expect(prevented).toEqual([true, true, true, true]);
  for (const link of links) expect(link.isConnected).toBe(false);
  expectNoActions(oldScope);
  expectNoActions(nextScope);
  await act(async () => pending.reject(conflict('HANDOFF_PURCHASE_BINDING_CHANGED')));
  for (const receipt of [{ ...paid, order_id: 'other-order' }, payable, boundReceipt]) {
    mocks.get.mockResolvedValueOnce(receipt);
    await act(async () => checkStatus(nextScope));
    expectNoActions(oldScope);
    expectNoActions(nextScope);
  }
  mocks.get.mockResolvedValueOnce(paid);
  await act(async () => checkStatus(nextScope));
  expect(nextScope.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
  expect(nextScope.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expectNoActions(oldScope);
});

it('keeps the saved binding after the first inspection refuses a reloaded purchase', async () => {
  saveCheckoutReplay(replayKey(), replay);
  mocks.get.mockRejectedValueOnce(refusalResponse(409, 'CHECKOUT_TERMINAL'));
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(sessionStorage.getItem(replayKey())).toBeNull();
  for (const receipt of [
    { ...paid, listing_id: 'other-listing' },
    { ...paid, version_id: 'other-version' },
    { ...paid, license_sha256: 'd'.repeat(64) },
    { ...paid, covenant_sha256: 'd'.repeat(64) },
    { ...paid, rider_sha256: 'd'.repeat(64) },
  ]) {
    mocks.get.mockResolvedValueOnce(receipt);
    await act(async () => checkStatus());
    expectNoActions();
  }
  mocks.get.mockResolvedValueOnce(paid);
  await act(async () => checkStatus());
  expect(screen.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(mocks.buy).not.toHaveBeenCalled();
});

it.each([false, true])('keeps final non-payment across sibling views and remounts (refusal: %s)', async refusal => {
  saveCheckoutReplay(replayKey(), replay);
  mocks.get.mockResolvedValueOnce(paid);
  const original = await act(async () => render(<CheckoutHandoffReview />));
  expect(within(original.container).getByRole('link', { name: 'View order' })).toBeTruthy();

  if (refusal) mocks.get.mockRejectedValueOnce(refusalResponse(409, 'CHECKOUT_TERMINAL'));
  mocks.get.mockResolvedValue(payable);
  const sibling = await act(async () => render(<CheckoutHandoffReview />));
  const siblingScope = within(sibling.container);
  if (refusal) await act(async () => checkStatus(siblingScope));
  expect(siblingScope.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
  expect(siblingScope.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expectNoActions(within(original.container));
  original.unmount();
  sibling.unmount();

  await act(async () => { render(<CheckoutHandoffReview />); });
  if (refusal) await act(async () => checkStatus());
  expect(screen.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(mocks.buy).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(replayKey())).toBeNull();
});

it.each(['ordinary remount', 'unmount before purchase settles'])('preserves consumed facts through %s', async mode => {
  mocks.realBuy = true;
  mocks.get.mockResolvedValueOnce(boundReceipt);
  const lost = deferred<never>();
  mocks.create.mockReturnValueOnce(lost.promise);
  saveCheckoutReplay(replayKey(), replay);
  const old = await act(async () => render(<CheckoutHandoffReview />));
  if (mode === 'unmount before purchase settles') fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' }));
  old.unmount();

  const wrong = { ...payable, transaction_id: 'other-tx' };
  mocks.get.mockResolvedValueOnce(wrong);
  await act(async () => { render(<CheckoutHandoffReview />); });
  expectNoActions();
  if (mode === 'unmount before purchase settles') {
    expect(mocks.get).toHaveBeenCalledOnce();
    await act(async () => lost.reject(new AxiosError('lost', 'ERR_NETWORK')));
    await act(async () => checkStatus());
    expectNoActions();
  }
  mocks.get.mockResolvedValueOnce(boundReceipt);
  await act(async () => checkStatus());
  expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
  expect(mocks.create).toHaveBeenCalledTimes(mode === 'ordinary remount' ? 0 : 1);
});

it.each(['BUYER_LEGAL_IDENTITY_REQUIRED', 'LEGAL_IDENTITY_CONFLICT'])(
  'keeps %s guidance when fresh open status allows correction', async code => {
    mocks.realBuy = true;
    mocks.create.mockRejectedValueOnce(conflict(code));
    await act(async () => { render(<CheckoutHandoffReview />); });
    await act(async () => accept());
    const guidance = screen.getByRole('alert').textContent;
    expect(guidance).toMatch(/legal name|legal identity/i);
    expectNoActions();
    expect(sessionStorage.getItem(replayKey())).toBeNull();
    await act(async () => checkStatus());
    expect(screen.getByLabelText('Typed full name')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(guidance);
    expect(sessionStorage.getItem(replayKey())).toBeNull();
    expect(mocks.create).toHaveBeenCalledOnce();
  },
);

it.each([
  { outcome: 'pre-reservation identity refusal', error: conflict('BUYER_LEGAL_IDENTITY_REQUIRED'), reopens: true },
  { outcome: 'platform terms', error: refusalResponse(403, {
    code: 'TERMS_ACCEPTANCE_REQUIRED', acceptance_url: '/api/v1/legal/terms/accept',
  }), reopens: true },
  { outcome: 'licence refusal with current hashes', error: refusalResponse(409, {
    code: 'LICENSE_ACCEPTANCE_STALE', license_sha256: license.sha256,
    covenant_sha256: license.covenant_sha256, rider_sha256: license.rider_sha256,
  }), reopens: true },
  { outcome: 'held agreement refusal with instrument', error: refusalResponse(422, {
    code: 'HELD_AGREEMENT_REQUIRED', agreement: { version: '1.0', sha256: 'e'.repeat(64), text: 'Agreement', checkbox: 'Accept' },
  }), reopens: true },
  { outcome: 'identity code with unexpected status', error: refusalResponse(503, {
    code: 'BUYER_LEGAL_IDENTITY_REQUIRED',
  }), reopens: false },
  { outcome: 'lost response', error: new AxiosError('lost', 'ERR_NETWORK'), reopens: false },
  { outcome: 'ambiguous binding', error: refusalResponse(409, 'HANDOFF_PURCHASE_BINDING_CHANGED'), reopens: false },
  ...['LICENSE_ACCEPTANCE_STALE', 'HELD_AGREEMENT_STALE', 'HELD_AGREEMENT_REQUIRED', 'BUYER_APPROVAL_REQUIRED']
    .map(code => ({ outcome: code, error: conflict(code), reopens: false })),
])('checks saved replay in a fresh tracker after $outcome', async ({ error, reopens }) => {
  mocks.realBuy = true;
  mocks.create.mockRejectedValueOnce(error);
  const original = await act(async () => render(<CheckoutHandoffReview />));
  await act(async () => accept());
  expectNoActions();
  if (reopens) expect(sessionStorage.getItem(replayKey())).toBeNull();
  else expect(readCheckoutReplay(replayKey(), true)).toEqual(replay);
  original.unmount();
  tracker = createHandoffOperationTracker();

  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(mocks.get).toHaveBeenCalledTimes(2);
  if (reopens) {
    expect(screen.getByLabelText('Typed full name')).toHaveProperty('value', '');
    expect(screen.getByRole('button', { name: 'Accept and continue to payment' })).toHaveProperty('disabled', true);
  } else {
    expectNoActions();
    await act(async () => checkStatus());
    expectNoActions();
    expect(screen.getByText('Checkout status needs checking')).toBeTruthy();
  }
  expect(mocks.create).toHaveBeenCalledOnce();
});

it('holds saved acceptance on open status after reload and requires matching status after binding ambiguity', async () => {
  mocks.realBuy = true;
  saveCheckoutReplay(replayKey(), replay);
  mocks.get.mockRejectedValueOnce(conflict('HANDOFF_PURCHASE_BINDING_CHANGED'));
  const old = await act(async () => render(<CheckoutHandoffReview />));
  old.unmount();
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(mocks.get).toHaveBeenCalledOnce();
  for (const receipt of [handoff, { ...boundReceipt, transaction_id: undefined },
    { ...boundReceipt, order_id: 'different-order' }, { ...paid, license_sha256: 'd'.repeat(64) }]) {
    mocks.get.mockResolvedValueOnce(receipt);
    await act(async () => checkStatus());
    expectNoActions();
    expect(sessionStorage.getItem(replayKey())).toBe(JSON.stringify(replay));
  }
  mocks.get.mockResolvedValueOnce(boundReceipt);
  await act(async () => checkStatus());
  expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each([false, true])('reconciles an open purchase lost before temporary gates and expiry (storage unavailable: %s)', async storageFails => {
  vi.useFakeTimers();
  mocks.realBuy = true;
  const write = storageFails
    ? vi.spyOn(Object.getPrototypeOf(sessionStorage), 'setItem').mockImplementation(() => { throw new Error('Storage unavailable'); })
    : undefined;
  try {
    const expires_at = new Date(Date.now() + 1000).toISOString();
    mocks.get.mockResolvedValueOnce({ ...handoff, expires_at })
      .mockRejectedValueOnce(conflict('BUYER_APPROVAL_REQUIRED'))
      .mockRejectedValueOnce(conflict('STALE_ORDER_NEEDS_RECONCILIATION'))
      .mockResolvedValueOnce({ ...handoff, status: 'expired', expires_at })
      .mockResolvedValueOnce(handoff)
      .mockResolvedValueOnce(boundReceipt);
    mocks.create.mockRejectedValue(new AxiosError('lost purchase response', 'ERR_NETWORK'));
    const old = await act(async () => render(<CheckoutHandoffReview />));
    await act(async () => accept());
    const frozen = sessionStorage.getItem(replayKey());
    expect(!!frozen).toBe(!storageFails);
    await act(async () => checkStatus());
    expect(screen.getByRole('alert').textContent).toContain('The seller must approve');
    expectNoActions();
    await act(async () => checkStatus());
    expectNoActions();
    await act(async () => vi.advanceTimersByTimeAsync(1001));
    expect(screen.getByRole('heading', { name: 'Checkout link expired or replaced' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Check your orders' })).toBeTruthy();
    expectNoActions();
    old.unmount();
    await act(async () => { render(<CheckoutHandoffReview />); });
    expect(mocks.get).toHaveBeenCalledTimes(4);
    await act(async () => checkStatus());
    expectNoActions();
    await act(async () => checkStatus());
    expect(mocks.create).toHaveBeenCalledOnce();
    const retry = screen.getByRole('button', { name: 'Retry checkout' });
    await act(async () => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });
    expect(mocks.create.mock.calls).toEqual([mocks.create.mock.calls[0], mocks.create.mock.calls[0]]);
    expect(sessionStorage.getItem(replayKey())).toBe(frozen);
  } finally {
    write?.mockRestore();
  }
});

it('does not reopen saved acceptance when an inspection gate clears to open status after reload', async () => {
  mocks.realBuy = true;
  saveCheckoutReplay(replayKey(), replay);
  mocks.get.mockRejectedValueOnce(conflict('BUYER_APPROVAL_REQUIRED'));
  const original = await act(async () => render(<CheckoutHandoffReview />));
  expect(screen.getByRole('alert').textContent).toContain('The seller must approve');
  original.unmount();
  tracker = createHandoffOperationTracker();
  await act(async () => { render(<CheckoutHandoffReview />); });
  await act(async () => checkStatus());
  expectNoActions();
  expect(screen.queryByLabelText('Typed full name')).toBeNull();
  expect(sessionStorage.getItem(replayKey())).toBe(JSON.stringify(replay));
  expect(mocks.create).not.toHaveBeenCalled();
});
