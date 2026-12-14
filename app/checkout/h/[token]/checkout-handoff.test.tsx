// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';
import type { CheckoutHandoff } from '@/api/checkout';
import type { ListingDetail } from '@/types';
import { checkoutReplayKey, saveCheckoutReplay } from '@/lib/checkout-replay';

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
let handoffNumber = 0;
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', 'true');
  sessionStorage.clear(); mocks.realBuy = false; mocks.create.mockReset();
  mocks.token = (++handoffNumber).toString(36).padStart(42, 'a') + 'A'; mocks.auth = { user: { id: 'owner' }, token: 'session', hydrated: true, isLoading: false };
  mocks.get.mockReset().mockResolvedValue(handoff); mocks.listing.mockResolvedValue(listing);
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
it.each(['reserved', 'provider_unknown'] as const)('recovers consumed %s after a full route reload with the original handoff acceptance', async checkout_status => {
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
  mocks.get.mockResolvedValue({ ...handoff, status: 'consumed', checkout_status, order_id: 'order', transaction_id: 'transaction' });
  mocks.listing.mockClear();
  render(<CheckoutHandoffReview />);
  expect(mocks.get).toHaveBeenCalledOnce();
  fireEvent.click(await screen.findByRole('button', { name: 'Check checkout status' }));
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
  mocks.get.mockResolvedValue({ ...handoff, status: 'consumed', checkout_status, order_id: 'order' });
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
  mocks.get.mockResolvedValue({ ...handoff, status: 'consumed', checkout_status: 'finalised', checkout_url, order_id: 'order' });
  render(<CheckoutHandoffReview />); await screen.findByRole('link', { name: 'View order' });
  const payment = screen.queryByRole('link', { name: 'Continue to payment' });
  expect(!!payment).toBe(allowed);
  if (payment) expect(payment.getAttribute('referrerpolicy')).toBe('no-referrer');
});
const processingReceipt = { ...handoff, status: 'consumed', checkout_status: 'provider_unknown' } satisfies CheckoutHandoff;
const payableReceipt = { ...handoff, status: 'consumed', checkout_status: 'finalised',
  checkout_url: 'https://checkout.stripe.com/c/pay/test' } satisfies CheckoutHandoff;
const terminalRefusalCodes = ['CHECKOUT_TERMINAL', 'CHECKOUT_REVIEW_REQUIRED', 'CHECKOUT_FAILED',
  'CHECKOUT_PAYMENT_CONFLICT', 'CHECKOUT_REFUNDED', 'CHECKOUT_REQUEST_CHANGED', 'HANDOFF_UNAVAILABLE',
  'HANDOFF_TERMS_CHANGED', 'CHECKOUT_FACTS_CHANGED'];
const replay = { acceptance: { accept_license_sha256: license.sha256, accept_covenant_sha256: license.covenant_sha256,
  accept_rider_sha256: null, authority_confirmed: true as const, typed_name: 'Ada Buyer', signer_title: 'Director',
  business_legal_name: 'Buyer Ltd', jurisdiction: 'GB' } };
const handoffReplayKey = (buyer = 'owner', token = mocks.token) => checkoutReplayKey(buyer, 'listing', 'version', token);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function checkoutConflict(code: string, detail: unknown = { code }) {
  const error = new AxiosError('checkout conflict');
  error.response = { status: 409, data: { detail }, statusText: 'Conflict', headers: {}, config: {} as never };
  return error;
}

function expectCheckoutUnavailable() {
  expect(screen.getByRole('heading', { name: 'Checkout link unavailable' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Check checkout status' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
}

function acceptHandoff() {
  fireEvent.click(screen.getByRole('button', { name: 'Verify licence' }));
  for (const [label, value] of [['Typed full name', 'Test Signer'], ['Signer title', 'Director'], ['Business legal name', 'Example Ltd'], ['Country', 'GB']]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByRole('checkbox', { name: 'Confirm licence authority' }));
  fireEvent.click(screen.getByRole('button', { name: 'Accept and continue to payment' }));
  expect(mocks.create).toHaveBeenCalledOnce();
}

it('recovers an inspection-only network failure with an explicit open check', async () => {
  mocks.get.mockRejectedValueOnce(new AxiosError('inspection lost', 'ERR_NETWORK'));
  render(<CheckoutHandoffReview />);
  const check = await screen.findByRole('button', { name: 'Check checkout status' });
  await act(async () => fireEvent.click(check));
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.listing).toHaveBeenCalledExactlyOnceWith('listing');
  expect(screen.getByText('Human licence and authority form')).toBeTruthy();
});

it.each(['same review', 'remount'])('allows a single identical manual replay after a lost response with storage unavailable on %s', async mode => {
  const write = vi.spyOn(Object.getPrototypeOf(sessionStorage), 'setItem').mockImplementation(() => { throw new Error('Storage unavailable'); });
  try {
    mocks.realBuy = true;
    mocks.create.mockRejectedValueOnce(new AxiosError('purchase response lost', 'ERR_NETWORK'))
      .mockRejectedValueOnce(new AxiosError('retry response lost', 'ERR_NETWORK'));
    const view = await act(async () => render(<CheckoutHandoffReview />));
    await act(async () => acceptHandoff());
    expect(write).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(handoffReplayKey())).toBeNull();

    const check = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
    await act(async () => check());
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
    expect(screen.queryByLabelText('Typed full name')).toBeNull();

    if (mode === 'remount') {
      view.unmount();
      await act(async () => { render(<CheckoutHandoffReview />); });
      expect(mocks.get).toHaveBeenCalledTimes(2);
    }
    for (const change of [{ transaction_id: undefined }, ...Object.values(mismatchedPurchaseFacts).filter(change =>
      !('order_id' in change) && !('transaction_id' in change))]) {
      mocks.get.mockResolvedValueOnce({ ...boundProcessingReceipt, ...change });
      await act(async () => check());
      expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
      expect(mocks.create).toHaveBeenCalledOnce();
    }

    mocks.get.mockResolvedValueOnce(boundProcessingReceipt)
      .mockResolvedValueOnce({ ...boundProcessingReceipt, order_id: 'changed-order' })
      .mockResolvedValueOnce({ ...boundProcessingReceipt, transaction_id: 'changed-transaction' })
      .mockResolvedValue(boundProcessingReceipt);
    await act(async () => check());
    expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
    for (let count = 0; count < 2; count++) {
      await act(async () => check());
      expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
    }
    await act(async () => check());
    expect(mocks.create).toHaveBeenCalledOnce();
    const retry = screen.getByRole('button', { name: 'Retry checkout' });
    await act(async () => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });
    expect(mocks.create.mock.calls).toEqual([mocks.create.mock.calls[0], mocks.create.mock.calls[0]]);
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  } finally {
    write.mockRestore();
  }
});

it.each(['buyer', 'token'])('isolates an in-memory acceptance when the %s changes', async dimension => {
  const write = vi.spyOn(Object.getPrototypeOf(sessionStorage), 'setItem').mockImplementation(() => { throw new Error('Storage unavailable'); });
  try {
    mocks.realBuy = true;
    mocks.create.mockRejectedValueOnce(new AxiosError('purchase response lost', 'ERR_NETWORK'));
    const view = await act(async () => render(<CheckoutHandoffReview />));
    await act(async () => acceptHandoff());
    expect(write).toHaveBeenCalledOnce();

    if (dimension === 'buyer') mocks.auth.user = { id: 'other' };
    else mocks.token = 'b' + mocks.token.slice(1);
    mocks.get.mockResolvedValue(boundProcessingReceipt);
    await act(async () => view.rerender(<CheckoutHandoffReview />));
    expect(screen.getByRole('link', { name: 'View order' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
    expect(mocks.create).toHaveBeenCalledOnce();
  } finally {
    write.mockRestore();
  }
});

it.each([
  ['BUYER_LEGAL_IDENTITY_REQUIRED', 'A verified business legal name and jurisdiction are required before purchase.'],
  ['LICENSE_ACCEPTANCE_STALE', 'The licence or covenant changed. Review the current documents and accept again.'],
  ['HELD_AGREEMENT_STALE', 'The buyer agreement changed. Review the current listing before continuing.'],
  ['BUYER_APPROVAL_REQUIRED', 'The seller must approve your access before you can purchase.'],
])('keeps guidance and retires a %s acceptance only after a fresh open check', async (code, message) => {
  mocks.realBuy = true;
  mocks.create.mockRejectedValueOnce(checkoutConflict(code));
  await act(async () => { render(<CheckoutHandoffReview />); });
  await act(async () => acceptHandoff());
  expect(screen.getByRole('alert').textContent).toContain(message);
  expect(screen.queryByLabelText('Typed full name')).toBeNull();
  expect(sessionStorage.getItem(handoffReplayKey())).toBeTruthy();
  expect(mocks.get).toHaveBeenCalledOnce();

  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })));
  expect(screen.getByLabelText('Typed full name')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Accept and continue to payment' })).toBeTruthy();
  expect(sessionStorage.getItem(handoffReplayKey())).toBeNull();
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expect(mocks.create).toHaveBeenCalledOnce();
});

it.each(['HELD_AGREEMENT_REQUIRED', 'HELD_AGREEMENT_STALE', 'BUYER_APPROVAL_REQUIRED', 'LICENSE_ACCEPTANCE_STALE'])(
  'keeps the identical acceptance for a bound reservation after a purchase refusal for %s', async code => {
    mocks.realBuy = true;
    mocks.create.mockRejectedValueOnce(checkoutConflict(code))
      .mockRejectedValueOnce(new AxiosError('retry response lost', 'ERR_NETWORK'));
    const view = await act(async () => render(<CheckoutHandoffReview />));
    await act(async () => acceptHandoff());
    const first = mocks.create.mock.calls[0];
    const frozen = sessionStorage.getItem(handoffReplayKey());
    expect(frozen).toBeTruthy();
    view.unmount();
    mocks.get.mockResolvedValueOnce({ ...boundProcessingReceipt, transaction_id: undefined })
      .mockResolvedValueOnce(handoff).mockResolvedValue(boundProcessingReceipt);
    await act(async () => { render(<CheckoutHandoffReview />); });
    const check = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
    expect(mocks.get).toHaveBeenCalledOnce();
    await act(async () => check());
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
    expect(sessionStorage.getItem(handoffReplayKey())).toBe(frozen);
    await act(async () => check());
    expect(screen.queryByLabelText('Typed full name')).toBeNull();
    expect(sessionStorage.getItem(handoffReplayKey())).toBe(frozen);
    await act(async () => check());
    expect(mocks.create).toHaveBeenCalledOnce();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' })));
    expect(mocks.create.mock.calls).toEqual([first, first]);
  },
);

it('shows expiry and orders guidance while preserving an unresolved purchase for reconciliation', async () => {
  mocks.realBuy = true;
  mocks.create.mockRejectedValueOnce(new AxiosError('purchase response lost', 'ERR_NETWORK'));
  const view = await act(async () => render(<CheckoutHandoffReview />));
  await act(async () => acceptHandoff());
  const frozen = sessionStorage.getItem(handoffReplayKey());
  expect(frozen).toBeTruthy();
  mocks.get.mockResolvedValue({ ...handoff, status: 'expired' });
  view.unmount();
  await act(async () => { render(<CheckoutHandoffReview />); });

  for (let count = 0; count < 2; count++) {
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })));
    expect(screen.getByRole('heading', { name: 'Checkout link expired or replaced' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Check your orders' }).getAttribute('href')).toBe('/dashboard/orders');
    expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
    expect(sessionStorage.getItem(handoffReplayKey())).toBe(frozen);
    expect(mocks.create).toHaveBeenCalledOnce();
  }
  mocks.get.mockResolvedValue(paidReceipt);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })));
  expect(screen.getByRole('link', { name: 'View order' })).toBeTruthy();
  expect(sessionStorage.getItem(handoffReplayKey())).toBeNull();
});

it.each(['SELLER_PAYOUT_NOT_READY', 'BUYER_APPROVAL_REQUIRED', 'generated_sample_display_only']
  .flatMap(code => ['remount', 'status check'].map(action => ({ code, action }))))
('rechecks a temporary $code inspection gate on $action', async ({ code, action }) => {
  mocks.get.mockRejectedValueOnce(checkoutConflict(code)).mockResolvedValue(handoff);
  const view = render(<CheckoutHandoffReview />);
  await screen.findByRole('heading', { name: 'Checkout link unavailable' });
  if (action === 'remount') {
    view.unmount();
    render(<CheckoutHandoffReview />);
  } else {
    fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  }
  await screen.findByText('Human licence and authority form');
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each([409, 503])('offers order navigation after a fresh payable receipt following a %s refusal', async status => {
  mocks.realBuy = true;
  const refusal = checkoutConflict(status === 409 ? 'STALE_ORDER_NEEDS_RECONCILIATION' : 'CHECKOUT_OPERATOR_RECONCILIATION_REQUIRED');
  refusal.response!.status = status;
  mocks.create.mockRejectedValueOnce(refusal);
  mocks.get.mockResolvedValueOnce(processingReceipt).mockResolvedValue({ ...payableReceipt, order_id: 'order' });
  saveCheckoutReplay(handoffReplayKey(), replay);
  render(<CheckoutHandoffReview />);
  const retry = await screen.findByRole('button', { name: 'Retry checkout' });
  await act(async () => fireEvent.click(retry));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })));
  expect(screen.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Check checkout status' })).toBeNull();
  expect(mocks.create).toHaveBeenCalledOnce();
});

it.each(['inspection first', 'purchase first', 'mismatched order', 'mismatched transaction'])
('checks the binding after an overlapping purchase and inspection settles %s', async ordering => {
  mocks.realBuy = true;
  const purchase = deferred<{ checkout_url: string; order_id: string; transaction_id: string }>();
  const inspection = deferred<CheckoutHandoff>();
  const key = handoffReplayKey();
  mocks.create.mockReturnValueOnce(purchase.promise);
  mocks.get.mockResolvedValueOnce(handoff).mockReturnValueOnce(inspection.promise);
  const view = await act(async () => render(<CheckoutHandoffReview />));
  acceptHandoff();

  mocks.auth.user = { id: 'owner' };
  await act(async () => view.rerender(<CheckoutHandoffReview />));
  expect(mocks.get).toHaveBeenCalledTimes(2);
  const result = { checkout_url: payableReceipt.checkout_url, order_id: 'order', transaction_id: 'transaction' };
  const refuse = () => inspection.reject(checkoutConflict('HANDOFF_PURCHASE_BINDING_CHANGED'));
  if (ordering === 'purchase first') {
    await act(async () => purchase.resolve(result));
    expect(sessionStorage.getItem(key)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Opening Stripe…' })).toBeTruthy();
  }
  await act(async () => refuse());
  expect(sessionStorage.getItem(key)).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  if (ordering !== 'purchase first') await act(async () => purchase.resolve(result));

  const checkStatus = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  mocks.get.mockResolvedValueOnce(handoff);
  await act(async () => checkStatus());
  expect(screen.queryByLabelText('Typed full name')).toBeNull();
  expect(sessionStorage.getItem(key)).toBeTruthy();

  const receipt = { ...payableReceipt, ...result,
    ...(ordering === 'mismatched order' ? { order_id: 'other-order' } : {}),
    ...(ordering === 'mismatched transaction' ? { transaction_id: 'other-transaction' } : {}) };
  mocks.get.mockResolvedValueOnce(receipt);
  await act(async () => checkStatus());
  if (ordering.startsWith('mismatched')) {
    expectCheckoutUnavailable();
    expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
  } else {
    expect(screen.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
  }
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(mocks.create).toHaveBeenCalledOnce();
});

const transientRefusalCodes = ['STALE_ORDER_NEEDS_RECONCILIATION', 'CHECKOUT_ALREADY_IN_PROGRESS'];
const bindingRefusalCodes = ['HANDOFF_PURCHASE_BINDING_CHANGED', 'CHECKOUT_PURCHASE_BINDING_CHANGED', 'CHECKOUT_PROVIDER_BINDING_CONFLICT'];

it.each(bindingRefusalCodes)('hides a displayed payment link on %s and retires its replay', async code => {
  const receipt = { ...payableReceipt, order_id: 'order', transaction_id: 'transaction' };
  mocks.get.mockResolvedValueOnce(receipt).mockRejectedValueOnce(checkoutConflict(code, code))
    .mockResolvedValueOnce(receipt).mockResolvedValue({ ...receipt, checkout_url: null });
  const view = render(<CheckoutHandoffReview />);
  await screen.findByRole('link', { name: 'Continue to payment' });
  saveCheckoutReplay(handoffReplayKey(), replay);

  mocks.auth.user = { id: 'owner' };
  await act(async () => view.rerender(<CheckoutHandoffReview />));

  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(sessionStorage.getItem(handoffReplayKey())).toBeNull();
  const checkStatus = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  await act(async () => checkStatus());
  expectCheckoutUnavailable();
  expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
  await act(async () => checkStatus());
  expect(screen.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each([
  'ACTIVE_ORDER', 'LISTING_VERSION_UNAVAILABLE', 'LISTING_UNAVAILABLE', 'OWN_LISTING', 'PRICE_INVALID',
  'CURRENCY_UNSUPPORTED', 'SYNTHETIC_PURCHASE_REQUIRES_E2E_GUARD', 'SELLER_TERMS_ACCEPTANCE_PENDING',
  'SELLER_PAYOUT_READINESS_UNKNOWN', 'SELLER_PAYOUT_NOT_READY', 'WORKSPACE_DELIVERY_UNREADY',
  'GATEWAY_DELIVERY_UNREADY', 'REFERENCE_DELIVERY_UNREADY', 'DELIVERY_READINESS_UNKNOWN',
  'LICENSE_ACCEPTANCE_STALE', 'LICENSE_RIDER_ACCEPTANCE_STALE', 'LICENSE_ACCEPTANCE_INVALID',
  'BUYER_LEGAL_IDENTITY_REQUIRED', 'LEGAL_IDENTITY_CONFLICT', 'HELD_AGREEMENT_STALE', 'HELD_AGREEMENT_REQUIRED',
  'CHECKOUT_OPERATOR_RECONCILIATION_REQUIRED', 'CHECKOUT_PROVIDER_BINDING_REQUIRED', 'FREE_CHECKOUT_BINDING_REQUIRED',
  'UNRECOGNIZED_CONFLICT',
])('withholds the payment link after a handoff conflict with %s', async code => {
  mocks.get.mockResolvedValueOnce(payableReceipt).mockRejectedValueOnce(checkoutConflict(code)).mockResolvedValue(payableReceipt);
  const view = render(<CheckoutHandoffReview />);
  await screen.findByRole('link', { name: 'Continue to payment' });

  mocks.auth.user = { id: 'owner' };
  await act(async () => view.rerender(<CheckoutHandoffReview />));
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })); });
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each(transientRefusalCodes.flatMap(code => (['reserved', 'provider_unknown'] as const).map(checkout_status => ({ code, checkout_status }))))
('requires fresh matching $checkout_status status before retrying $code', async ({ code, checkout_status }) => {
  mocks.realBuy = true;
  mocks.get.mockResolvedValue({ ...processingReceipt, checkout_status });
  mocks.create.mockRejectedValueOnce(checkoutConflict(code)).mockReturnValueOnce(new Promise(() => {}));
  const key = handoffReplayKey();
  saveCheckoutReplay(key, replay);
  render(<CheckoutHandoffReview />);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry checkout' }));

  await waitFor(() => expect(screen.queryByRole('button', { name: /Retry checkout|Checking checkout…/ })).toBeNull());
  expect(sessionStorage.getItem(key)).toBe(JSON.stringify(replay));
  expect(mocks.get).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  const retry = await screen.findByRole('button', { name: 'Retry checkout' });
  expect(mocks.create).toHaveBeenCalledTimes(1);
  fireEvent.click(retry);
  expect(mocks.create).toHaveBeenCalledTimes(2);
  expect(mocks.create.mock.calls[1]).toEqual(mocks.create.mock.calls[0]);
});

it.each(transientRefusalCodes.flatMap(code => ['POST', 'GET'].flatMap(source =>
  ['payment first', 'refusal first'].map(order => ({ code, source, order })))))
('keeps recovery for $code from $source with $order without restoring payment', async ({ code, source, order }) => {
  mocks.realBuy = true;
  const refusal = deferred<never>();
  const payment = deferred<CheckoutHandoff>();
  mocks.get.mockResolvedValueOnce(processingReceipt);
  if (source === 'GET') mocks.get.mockReturnValueOnce(refusal.promise);
  else mocks.create.mockReturnValueOnce(refusal.promise);
  mocks.get.mockReturnValueOnce(payment.promise).mockResolvedValue(payableReceipt);
  const key = handoffReplayKey();
  saveCheckoutReplay(key, replay);
  const view = render(<CheckoutHandoffReview />);

  const retry = await screen.findByRole('button', { name: 'Retry checkout' });
  const checkStatus = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  if (source === 'GET') checkStatus();
  else fireEvent.click(retry);
  checkStatus();
  const resolvePayment = () => payment.resolve(payableReceipt);
  const rejectCheckout = () => refusal.reject(checkoutConflict(code));
  if (order === 'payment first') {
    await act(async () => resolvePayment());
    expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
    await act(async () => rejectCheckout());
  } else {
    await act(async () => rejectCheckout());
    expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
    await act(async () => resolvePayment());
  }
  const getCount = mocks.get.mock.calls.length;
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(sessionStorage.getItem(key)).toBe(JSON.stringify(replay));

  view.unmount();
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(mocks.get).toHaveBeenCalledTimes(getCount);
  await act(async () => checkStatus());
  expect(mocks.get).toHaveBeenCalledTimes(getCount + 1);
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(mocks.create).toHaveBeenCalledTimes(source === 'POST' ? 1 : 0);
});

const boundProcessingReceipt = { ...processingReceipt, order_id: 'order', transaction_id: 'transaction' };
const paidReceipt = { ...boundProcessingReceipt, checkout_status: 'finalised', checkout_url: null } satisfies CheckoutHandoff;

it('guards stale order and payment clicks synchronously when another mount starts checking', async () => {
  const pending = deferred<CheckoutHandoff>();
  const payable = { ...paidReceipt, checkout_url: payableReceipt.checkout_url };
  mocks.get.mockResolvedValueOnce(boundProcessingReceipt).mockResolvedValueOnce(payable).mockReturnValueOnce(pending.promise);
  const first = render(<CheckoutHandoffReview />);
  await within(first.container).findByRole('link', { name: 'View order' });
  const second = render(<CheckoutHandoffReview />);
  const payment = await within(second.container).findByRole('link', { name: 'Continue to payment' });
  const order = within(second.container).getByRole('link', { name: 'View order' });
  const check = within(first.container).getByRole('button', { name: 'Check checkout status' });

  act(() => {
    fireEvent.click(check);
    expect(payment.isConnected).toBe(true);
    expect(fireEvent.click(payment)).toBe(false);
    expect(fireEvent.click(order)).toBe(false);
    expect(fireEvent(payment, new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))).toBe(false);
  });
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
  await act(async () => pending.resolve(paidReceipt));
  expect(within(first.container).getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each(transientRefusalCodes.concat('CHECKOUT_PURCHASE_BINDING_CHANGED'))(
  'blocks an existing retry when the consumed inspection starts first and returns %s', async code => {
    mocks.realBuy = true;
    const pending = deferred<CheckoutHandoff>();
    mocks.get.mockResolvedValueOnce(boundProcessingReceipt).mockReturnValueOnce(pending.promise)
      .mockResolvedValue(boundProcessingReceipt);
    saveCheckoutReplay(handoffReplayKey(), replay);
    render(<CheckoutHandoffReview />);
    const retry = await screen.findByRole('button', { name: 'Retry checkout' });
    const check = screen.getByRole('button', { name: 'Check checkout status' });

    act(() => {
      fireEvent.click(check);
      fireEvent.click(retry);
    });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
    await act(async () => pending.reject(checkoutConflict(code)));
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })));
    expect(!!screen.queryByRole('button', { name: 'Retry checkout' })).toBe(transientRefusalCodes.includes(code));
    expect(mocks.create).not.toHaveBeenCalled();
  },
);

it('recovers a lost purchase response after a temporary gate, reconciliation, and expiry', async () => {
  vi.useFakeTimers();
  mocks.realBuy = true;
  const expires_at = new Date(Date.now() + 1000).toISOString();
  mocks.get.mockResolvedValueOnce({ ...handoff, expires_at })
    .mockRejectedValueOnce(checkoutConflict('BUYER_APPROVAL_REQUIRED'))
    .mockRejectedValueOnce(checkoutConflict('STALE_ORDER_NEEDS_RECONCILIATION'))
    .mockResolvedValueOnce({ ...handoff, status: 'expired', expires_at })
    .mockResolvedValue({ ...boundProcessingReceipt, expires_at });
  mocks.create.mockRejectedValueOnce(new AxiosError('lost purchase response', 'ERR_NETWORK'))
    .mockReturnValueOnce(new Promise(() => {}));
  const view = await act(async () => render(<CheckoutHandoffReview />));
  await act(async () => acceptHandoff());
  const key = handoffReplayKey();
  const acceptance = sessionStorage.getItem(key);
  expect(acceptance).toBeTruthy();
  const checkStatus = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));

  await act(async () => checkStatus());
  expect(screen.getByRole('alert').textContent).toContain('The seller must approve');
  await act(async () => checkStatus());
  await act(async () => vi.advanceTimersByTimeAsync(1001));
  expect(mocks.get).toHaveBeenCalledTimes(4);
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(sessionStorage.getItem(key)).toBe(acceptance);

  view.unmount();
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(mocks.get).toHaveBeenCalledTimes(4);
  await act(async () => checkStatus());
  expect(mocks.create).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' }));
  expect(mocks.create.mock.calls).toEqual([mocks.create.mock.calls[0], mocks.create.mock.calls[0]]);
});

it.each(['inspection first', 'purchase first'])('requires a new matching status check after a binding race settles %s', async order => {
  mocks.realBuy = true;
  const purchase = deferred<never>();
  const olderInspection = deferred<CheckoutHandoff>();
  const staleInspection = deferred<CheckoutHandoff>();
  mocks.create.mockReturnValueOnce(purchase.promise).mockReturnValueOnce(new Promise(() => {}));
  mocks.get.mockResolvedValueOnce(handoff).mockReturnValueOnce(olderInspection.promise)
    .mockReturnValueOnce(staleInspection.promise).mockResolvedValue(boundProcessingReceipt);
  const view = await act(async () => render(<CheckoutHandoffReview />));
  const refresh = async () => {
    mocks.auth.user = { id: 'owner' };
    await act(async () => view.rerender(<CheckoutHandoffReview />));
  };
  acceptHandoff();
  await refresh();
  await refresh();
  const losePurchase = () => purchase.reject(new AxiosError('lost purchase response', 'ERR_NETWORK'));
  if (order === 'purchase first') await act(async () => losePurchase());
  await act(async () => olderInspection.reject(checkoutConflict('HANDOFF_PURCHASE_BINDING_CHANGED')));
  await act(async () => staleInspection.resolve(handoff));
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(screen.queryByLabelText('Typed full name')).toBeNull();

  const checkStatus = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  if (order === 'inspection first') {
    await act(async () => checkStatus());
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
    await act(async () => losePurchase());
  }

  expect(sessionStorage.getItem(handoffReplayKey())).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  await act(async () => checkStatus());
  expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
  mocks.get.mockResolvedValueOnce(handoff);
  await act(async () => checkStatus());
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(screen.queryByLabelText('Typed full name')).toBeNull();
  expect(sessionStorage.getItem(handoffReplayKey())).toBeTruthy();

  await act(async () => checkStatus());
  expect(mocks.create).toHaveBeenCalledOnce();
  const retry = screen.getByRole('button', { name: 'Retry checkout' });
  act(() => {
    fireEvent.click(retry);
    fireEvent.click(retry);
  });
  expect(mocks.create).toHaveBeenCalledTimes(2);
  expect(mocks.create.mock.calls[1]).toEqual(mocks.create.mock.calls[0]);
});

const inspectionOrders = [
  ['receipt', 'receipt'], ['receipt', 'refusal'], ['refusal', 'receipt'], ['refusal', 'refusal'],
] as const;

it.each(inspectionOrders.flatMap(([startsFirst, settlesFirst]) => [false, true].map(lost => ({ startsFirst, settlesFirst, lost }))))(
  'rechecks two inspections begun while open when $startsFirst starts first, $settlesFirst settles first, and purchase loss is $lost',
  async ({ startsFirst, settlesFirst, lost }) => {
    mocks.realBuy = true;
    const receipt = deferred<CheckoutHandoff>();
    const refusal = deferred<CheckoutHandoff>();
    const requests = { receipt, refusal };
    mocks.get.mockResolvedValueOnce(handoff).mockReturnValueOnce(requests[startsFirst].promise)
      .mockReturnValueOnce(requests[startsFirst === 'receipt' ? 'refusal' : 'receipt'].promise);
    const key = handoffReplayKey();
    if (lost) mocks.create.mockRejectedValueOnce(new AxiosError('lost purchase response', 'ERR_NETWORK'));
    else saveCheckoutReplay(key, replay);
    const view = await act(async () => render(<CheckoutHandoffReview />));
    if (lost) await act(async () => acceptHandoff());
    const priorCalls = lost ? 1 : 0;
    const saved = sessionStorage.getItem(key);
    expect(saved).toBeTruthy();

    const check = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
    for (let count = 0; count < 2; count++) {
      if (lost) await act(async () => check());
      else {
        mocks.auth.user = { id: 'owner' };
        await act(async () => view.rerender(<CheckoutHandoffReview />));
      }
    }
    expect(mocks.get).toHaveBeenCalledTimes(3);

    const withheld = () => {
      const retry = screen.queryByRole<HTMLButtonElement>('button', { name: 'Retry checkout' });
      if (retry) {
        expect(retry.disabled).toBe(true);
        fireEvent.click(retry);
      }
      expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
      expect(sessionStorage.getItem(key)).toBe(saved);
      expect(mocks.create).toHaveBeenCalledTimes(priorCalls);
    };
    const settle = {
      receipt: () => receipt.resolve(boundProcessingReceipt),
      refusal: () => refusal.reject(checkoutConflict('HANDOFF_PURCHASE_BINDING_CHANGED')),
    };
    await act(async () => settle[settlesFirst]());
    withheld();
    await act(async () => settle[settlesFirst === 'receipt' ? 'refusal' : 'receipt']());
    withheld();
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
    for (const receipt of [
      handoff,
      { ...boundProcessingReceipt, price_cents: 1300 },
      { ...boundProcessingReceipt, order_id: undefined },
      { ...boundProcessingReceipt, transaction_id: undefined },
    ]) {
      mocks.get.mockResolvedValueOnce(receipt);
      await act(async () => check());
      withheld();
      expect(screen.queryByLabelText('Typed full name')).toBeNull();
    }

    mocks.get.mockResolvedValueOnce(boundProcessingReceipt);
    await act(async () => check());
    const retry = screen.getByRole('button', { name: 'Retry checkout' });
    expect(mocks.create).toHaveBeenCalledTimes(priorCalls);
    mocks.create.mockRejectedValueOnce(new AxiosError('retry canceled', 'ERR_CANCELED'));
    await act(async () => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });
    expect(mocks.create).toHaveBeenCalledTimes(priorCalls + 1);
    const acceptance = lost ? mocks.create.mock.calls[0][2] : replay.acceptance;
    expect(mocks.create).toHaveBeenLastCalledWith('listing', 'version', acceptance, { handoffToken: mocks.token });
    expect(sessionStorage.getItem(key)).toBe(saved);
  },
);

it.each(['receipt first', 'purchase first'].flatMap(order => [false, true].map(mismatch => ({ order, mismatch }))))(
  'withholds premature recovery when $order and the fresh receipt conflicts: $mismatch', async ({ order, mismatch }) => {
    mocks.realBuy = true;
    const purchase = deferred<{ checkout_url: string; order_id: string; transaction_id: string }>();
    const conflict = deferred<CheckoutHandoff>();
    const premature = deferred<CheckoutHandoff>();
    const key = handoffReplayKey();
    mocks.create.mockReturnValueOnce(purchase.promise);
    mocks.get.mockResolvedValueOnce(handoff).mockReturnValueOnce(conflict.promise).mockReturnValueOnce(premature.promise);
    const view = await act(async () => render(<CheckoutHandoffReview />));
    acceptHandoff();
    mocks.auth.user = { id: 'owner' };
    await act(async () => view.rerender(<CheckoutHandoffReview />));
    await act(async () => conflict.reject(checkoutConflict('HANDOFF_PURCHASE_BINDING_CHANGED')));

    const check = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
    const settlePurchase = () => purchase.resolve({ checkout_url: payableReceipt.checkout_url, order_id: 'order', transaction_id: 'transaction' });
    const settleReceipt = () => premature.resolve({ ...boundProcessingReceipt, order_id: 'stale-order' });
    await act(async () => check());
    await act(async () => { if (order === 'receipt first') settleReceipt(); else settlePurchase(); });
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
    await act(async () => { if (order === 'receipt first') settlePurchase(); else settleReceipt(); });
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
    expect(sessionStorage.getItem(key)).toBeTruthy();

    mocks.get.mockResolvedValueOnce(mismatch
      ? { ...boundProcessingReceipt, order_id: 'other-order', transaction_id: undefined }
      : boundProcessingReceipt);
    await act(async () => check());
    if (mismatch) {
      expectCheckoutUnavailable();
      expect(sessionStorage.getItem(key)).toBeNull();
      view.unmount();
      await act(async () => { render(<CheckoutHandoffReview />); });
      mocks.get.mockResolvedValueOnce(boundProcessingReceipt);
      await act(async () => check());
      expectCheckoutUnavailable();
      expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
    } else {
      expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
    }
    expect(mocks.create).toHaveBeenCalledOnce();
  },
);

it('keeps a binding conflict begun after consumption terminal through an older inspection and remount', async () => {
  const older = deferred<CheckoutHandoff>();
  const conflict = deferred<CheckoutHandoff>();
  const payable = { ...boundProcessingReceipt, ...payableReceipt, order_id: 'order', transaction_id: 'transaction' };
  mocks.get.mockResolvedValueOnce(handoff).mockReturnValueOnce(older.promise)
    .mockResolvedValueOnce(boundProcessingReceipt).mockReturnValueOnce(conflict.promise)
    .mockResolvedValue(payable);
  const view = render(<CheckoutHandoffReview />);
  await screen.findByText('Human licence and authority form');
  for (let count = 0; count < 2; count++) {
    mocks.auth.user = { id: 'owner' };
    await act(async () => view.rerender(<CheckoutHandoffReview />));
  }
  const check = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  await act(async () => check());
  await act(async () => conflict.reject(checkoutConflict('HANDOFF_PURCHASE_BINDING_CHANGED')));
  await act(async () => older.reject(checkoutConflict('HANDOFF_PURCHASE_BINDING_CHANGED')));
  expectCheckoutUnavailable();
  view.unmount();
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(mocks.get).toHaveBeenCalledTimes(4);
  await act(async () => check());
  expectCheckoutUnavailable();
  expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});

it('preserves a sibling claim when an unmounted open purchase is rejected', async () => {
  mocks.realBuy = true;
  const purchase = deferred<never>();
  mocks.create.mockReturnValueOnce(purchase.promise);
  const older = await act(async () => render(<CheckoutHandoffReview />));
  acceptHandoff();
  const sibling = await act(async () => render(<CheckoutHandoffReview />));
  const key = handoffReplayKey();
  const acceptance = sessionStorage.getItem(key);
  expect(acceptance).toBeTruthy();
  older.unmount();
  await act(async () => purchase.reject(checkoutConflict('BUYER_APPROVAL_REQUIRED')));
  expect(sessionStorage.getItem(key)).toBe(acceptance);
  sibling.unmount();

  mocks.get.mockResolvedValueOnce({ ...boundProcessingReceipt, price_cents: 1300 }).mockResolvedValue(boundProcessingReceipt);
  render(<CheckoutHandoffReview />);
  await screen.findByRole('heading', { name: 'Checkout link unavailable' });
  const check = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  await act(async () => check());
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  await act(async () => check());
  expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
  expect(mocks.create).toHaveBeenCalledOnce();
});

it.each(['after loss', 'after remount', 'after cross-tab consumption'])(
  'requires both IDs on a fresh matching receipt for binding changes %s', async scenario => {
    mocks.realBuy = true;
    const key = handoffReplayKey();
    if (scenario === 'after cross-tab consumption') saveCheckoutReplay(key, replay);
    mocks.get.mockResolvedValueOnce(handoff)
      .mockRejectedValueOnce(checkoutConflict('HANDOFF_PURCHASE_BINDING_CHANGED'))
      .mockResolvedValueOnce(handoff)
      .mockResolvedValueOnce({ ...boundProcessingReceipt, order_id: undefined })
      .mockResolvedValueOnce({ ...paidReceipt, transaction_id: undefined })
      .mockResolvedValueOnce({ ...boundProcessingReceipt, price_cents: 1300 })
      .mockResolvedValue(boundProcessingReceipt);
    mocks.create.mockRejectedValueOnce(new AxiosError('purchase canceled', 'ERR_CANCELED'));
    const view = await act(async () => render(<CheckoutHandoffReview />));
    if (scenario !== 'after cross-tab consumption') await act(async () => acceptHandoff());
    const acceptance = sessionStorage.getItem(key);
    expect(acceptance).toBeTruthy();

    if (scenario === 'after loss') {
      fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
    } else {
      view.unmount();
      await act(async () => { render(<CheckoutHandoffReview />); });
      if (scenario === 'after remount') fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
    }
    await screen.findByRole('heading', { name: 'Checkout status needs checking' });
    expect(mocks.get).toHaveBeenCalledTimes(2);
    for (let count = 0; count < 4; count++) {
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })));
      expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
      expect(screen.queryByLabelText('Typed full name')).toBeNull();
      expect(sessionStorage.getItem(key)).toBe(acceptance);
    }

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })));
    expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
    expect(mocks.create).toHaveBeenCalledTimes(scenario === 'after cross-tab consumption' ? 0 : 1);
    expect(sessionStorage.getItem(key)).toBe(acceptance);
  },
);

it.each(['receipt first', 'purchase first'])('invalidates an inspection started before a loss when %s settles first', async order => {
  mocks.realBuy = true;
  const purchase = deferred<never>();
  const preLoss = deferred<CheckoutHandoff>();
  mocks.create.mockReturnValueOnce(purchase.promise);
  mocks.get.mockResolvedValueOnce(boundProcessingReceipt).mockReturnValueOnce(preLoss.promise).mockResolvedValue(paidReceipt);
  const key = handoffReplayKey();
  saveCheckoutReplay(key, replay);
  render(<CheckoutHandoffReview />);

  const retry = await screen.findByRole('button', { name: 'Retry checkout' });
  const checkStatus = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  act(() => {
    fireEvent.click(retry);
    fireEvent.click(retry);
    checkStatus();
  });
  expect(mocks.create).toHaveBeenCalledOnce();
  const settleReceipt = () => preLoss.resolve(paidReceipt);
  const losePurchase = () => purchase.reject(new AxiosError('lost purchase response', 'ERR_NETWORK'));
  await act(async () => { if (order === 'receipt first') settleReceipt(); else losePurchase(); });
  expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
  await act(async () => { if (order === 'receipt first') losePurchase(); else settleReceipt(); });
  expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(sessionStorage.getItem(key)).toBe(JSON.stringify(replay));

  await act(async () => checkStatus());
  expect(screen.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(mocks.create).toHaveBeenCalledOnce();
});

it('keeps processing recovery when a pre-loss closed receipt arrives after a fresh check', async () => {
  mocks.realBuy = true;
  const purchase = deferred<never>();
  const preLoss = deferred<CheckoutHandoff>();
  const key = handoffReplayKey();
  saveCheckoutReplay(key, replay);
  mocks.create.mockReturnValueOnce(purchase.promise);
  mocks.get.mockResolvedValueOnce(boundProcessingReceipt).mockReturnValueOnce(preLoss.promise)
    .mockResolvedValueOnce(boundProcessingReceipt);
  render(<CheckoutHandoffReview />);

  const retry = await screen.findByRole('button', { name: 'Retry checkout' });
  const check = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  act(() => {
    fireEvent.click(retry);
    check();
  });
  await act(async () => purchase.reject(new AxiosError('lost purchase response', 'ERR_NETWORK')));
  await act(async () => check());
  expect(mocks.get).toHaveBeenCalledTimes(3);
  await act(async () => preLoss.resolve(paidReceipt));

  expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
  expect(sessionStorage.getItem(key)).toBe(JSON.stringify(replay));
  expect(mocks.create).toHaveBeenCalledOnce();
});

it('allows only the matching order receipt when another tab consumes the open handoff without local acceptance', async () => {
  mocks.get.mockResolvedValueOnce(handoff)
    .mockRejectedValueOnce(checkoutConflict('HANDOFF_PURCHASE_BINDING_CHANGED'))
    .mockResolvedValueOnce({ ...payableReceipt, order_id: 'order' })
    .mockResolvedValueOnce({ ...payableReceipt, order_id: 'order', transaction_id: 'transaction' });
  const view = render(<CheckoutHandoffReview />);
  await screen.findByText('Human licence and authority form');
  mocks.auth.user = { id: 'owner' };
  await act(async () => view.rerender(<CheckoutHandoffReview />));
  view.unmount();
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(mocks.get).toHaveBeenCalledTimes(2);

  const checkStatus = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  await act(async () => checkStatus());
  expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
  await act(async () => checkStatus());
  expect(screen.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(sessionStorage.length).toBe(0);
});

it.each(['abandoned open review', 'closed receipt'])('retires scope facts after a %s', async scope => {
  const closed = scope === 'closed receipt';
  mocks.get.mockResolvedValueOnce(closed ? paidReceipt : handoff)
    .mockResolvedValueOnce({ ...paidReceipt, handoff_id: 'next-handoff', order_id: 'next-order', transaction_id: 'next-transaction' });
  const view = render(<CheckoutHandoffReview />);
  if (closed) await screen.findByRole('link', { name: 'View order' });
  else await screen.findByText('Human licence and authority form');
  view.unmount();

  render(<CheckoutHandoffReview />);
  expect((await screen.findByRole('link', { name: 'View order' })).getAttribute('href')).toBe('/dashboard/orders/next-order');
  expect(mocks.create).not.toHaveBeenCalled();
});

const mismatchedPurchaseFacts = {
  licence: { license_sha256: 'd'.repeat(64) },
  covenant: { covenant_sha256: 'd'.repeat(64) },
  rider: { rider_sha256: 'd'.repeat(64) },
  order: { order_id: 'different-order' },
  transaction: { transaction_id: 'different-transaction' },
  'missing order': { order_id: undefined },
  'missing transaction': { transaction_id: undefined },
  listing: { listing_id: 'different-listing' },
  version: { version_id: 'different-version' },
  handoff: { handoff_id: 'different-handoff' },
  price: { price_cents: 1300 },
  currency: { currency: 'EUR' },
} satisfies Record<string, Partial<CheckoutHandoff>>;

it.each(Object.entries(mismatchedPurchaseFacts))('remembers %s through ordinary unmount without a refusal', async (_, change) => {
  mocks.realBuy = true;
  saveCheckoutReplay(handoffReplayKey(), replay);
  mocks.get.mockResolvedValueOnce(boundProcessingReceipt)
    .mockResolvedValueOnce({ ...paidReceipt, ...change }).mockResolvedValue(boundProcessingReceipt);
  const first = render(<CheckoutHandoffReview />);
  await screen.findByRole('button', { name: 'Retry checkout' });
  first.unmount();
  render(<CheckoutHandoffReview />);
  await screen.findByRole('heading', { name: 'Checkout status needs checking' });
  expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  await screen.findByRole('button', { name: 'Retry checkout' });
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each(['mounted', 'remounted', 'same-buyer view replacement'].flatMap(view =>
  Object.entries(mismatchedPurchaseFacts).map(([field, change]) => ({ view, field, change }))))
('withholds recovery and receipts for changed $field on a $view review', async ({ view, change }) => {
  mocks.realBuy = true;
  mocks.get.mockResolvedValueOnce(boundProcessingReceipt).mockRejectedValueOnce(checkoutConflict('STALE_ORDER_NEEDS_RECONCILIATION'));
  saveCheckoutReplay(handoffReplayKey(), replay);
  const review = render(<CheckoutHandoffReview />);
  await screen.findByRole('button', { name: 'Retry checkout' });
  const checkStatus = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  await act(async () => checkStatus());

  if (view === 'remounted') {
    review.unmount();
    render(<CheckoutHandoffReview />);
  } else if (view === 'same-buyer view replacement') {
    const originalToken = mocks.token;
    mocks.token = 'b'.repeat(42) + 'A';
    mocks.auth.token = 'rotated-session';
    mocks.get.mockResolvedValueOnce({ ...handoff, handoff_id: 'another-handoff' });
    await act(async () => review.rerender(<CheckoutHandoffReview />));
    expect(screen.getByRole('heading', { name: 'Review checkout for Example data' })).toBeTruthy();
    mocks.token = originalToken;
    await act(async () => review.rerender(<CheckoutHandoffReview />));
  }
  expect(screen.getByRole('heading', { name: 'Checkout status needs checking' })).toBeTruthy();

  mocks.get.mockResolvedValueOnce({ ...boundProcessingReceipt, ...change })
    .mockResolvedValueOnce({ ...paidReceipt, ...change }).mockResolvedValue(boundProcessingReceipt);
  await act(async () => checkStatus());
  expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Accept and continue to payment' })).toBeNull();
  await act(async () => checkStatus());
  expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
  await act(async () => checkStatus());
  expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
  expect(mocks.create).not.toHaveBeenCalled();
});

it('withholds recovery when an explicit check returns an open handoff', async () => {
  mocks.realBuy = true;
  mocks.get.mockResolvedValueOnce(processingReceipt).mockRejectedValueOnce(checkoutConflict('STALE_ORDER_NEEDS_RECONCILIATION'))
    .mockResolvedValue(handoff);
  saveCheckoutReplay(handoffReplayKey(), replay);
  render(<CheckoutHandoffReview />);
  await screen.findByRole('button', { name: 'Retry checkout' });
  const checkStatus = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  await act(async () => checkStatus());
  await act(async () => checkStatus());
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Accept and continue to payment' })).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each(['refusal settles first', 'paid receipt settles first', 'explicit status check'])(
  'shows a matching paid receipt after refusal when %s', async source => {
  mocks.realBuy = true;
  const pending = deferred<CheckoutHandoff>();
  const purchase = deferred<never>();
  mocks.get.mockResolvedValueOnce(boundProcessingReceipt);
  if (source !== 'explicit status check') mocks.get.mockReturnValueOnce(pending.promise);
  mocks.get.mockResolvedValue(paidReceipt);
  mocks.create.mockReturnValueOnce(purchase.promise);
  const key = handoffReplayKey();
  saveCheckoutReplay(key, replay);
  const review = render(<CheckoutHandoffReview />);
  const retry = await screen.findByRole('button', { name: 'Retry checkout' });
  const checkStatus = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  fireEvent.click(retry);
  if (source !== 'explicit status check') checkStatus();
  if (source === 'paid receipt settles first') {
    await act(async () => pending.resolve(paidReceipt));
    expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
    expect(sessionStorage.getItem(key)).toBe(JSON.stringify(replay));
  }
  await act(async () => purchase.reject(checkoutConflict('STALE_ORDER_NEEDS_RECONCILIATION')));
  if (source !== 'paid receipt settles first') {
    expect(screen.getByRole('heading', { name: 'Checkout status needs checking' })).toBeTruthy();
  }
  if (source === 'refusal settles first') {
    await act(async () => pending.resolve(paidReceipt));
  } else if (source === 'explicit status check') {
    review.unmount();
    render(<CheckoutHandoffReview />);
    await act(async () => checkStatus());
  }

  expect(screen.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(mocks.create).toHaveBeenCalledTimes(1);
});

it('waits for an explicit status check when a processing inspection arrives after the refusal', async () => {
  mocks.realBuy = true;
  const pending = deferred<CheckoutHandoff>();
  const purchase = deferred<never>();
  mocks.get.mockResolvedValueOnce(processingReceipt).mockReturnValueOnce(pending.promise).mockResolvedValue(processingReceipt);
  mocks.create.mockReturnValueOnce(purchase.promise);
  saveCheckoutReplay(handoffReplayKey(), replay);
  render(<CheckoutHandoffReview />);
  const retry = await screen.findByRole('button', { name: 'Retry checkout' });
  fireEvent.click(retry);
  fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  await act(async () => purchase.reject(checkoutConflict('CHECKOUT_ALREADY_IN_PROGRESS')));
  await act(async () => pending.resolve(processingReceipt));
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  await screen.findByRole('button', { name: 'Retry checkout' });
  expect(mocks.create).toHaveBeenCalledTimes(1);
});

it.each([handoff, processingReceipt])('never retries a saved acceptance for obsolete terms on a $status handoff', async receipt => {
  mocks.realBuy = true;
  mocks.get.mockResolvedValue(receipt);
  saveCheckoutReplay(handoffReplayKey(), { acceptance: { ...replay.acceptance, accept_license_sha256: 'd'.repeat(64) } });
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Accept and continue to payment' })).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});

it('clears replay once overlapping inspections settle on a payable receipt', async () => {
  const older = deferred<CheckoutHandoff>();
  mocks.get.mockResolvedValueOnce(processingReceipt).mockReturnValueOnce(older.promise).mockResolvedValue(payableReceipt);
  const key = handoffReplayKey();
  saveCheckoutReplay(key, replay);
  render(<CheckoutHandoffReview />);
  const status = await screen.findByRole('button', { name: 'Check checkout status' });
  fireEvent.click(status);
  fireEvent.click(status);
  await act(async () => {});
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(sessionStorage.getItem(key)).toBe(JSON.stringify(replay));

  await act(async () => older.resolve(processingReceipt));
  expect(screen.getByRole('link', { name: 'Continue to payment' })).toBeTruthy();
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each([
  ['failed', 'Checkout failed', 'CHECKOUT_FAILED'],
  ['refunded', 'Checkout refunded', 'CHECKOUT_REFUNDED'],
  ['payment_conflict', 'Checkout needs review', 'CHECKOUT_PAYMENT_CONFLICT'],
])('shows an authoritative %s receipt after a terminal refusal, including a late status response', async (checkout_status, heading, code) => {
  mocks.realBuy = true;
  const pending = deferred<CheckoutHandoff>();
  const purchase = deferred<never>();
  mocks.get.mockResolvedValueOnce(processingReceipt).mockReturnValueOnce(pending.promise);
  mocks.create.mockReturnValueOnce(purchase.promise);
  saveCheckoutReplay(handoffReplayKey(), replay);
  render(<CheckoutHandoffReview />);
  const retry = await screen.findByRole('button', { name: 'Retry checkout' });
  fireEvent.click(retry);
  fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  await act(async () => purchase.reject(checkoutConflict(code)));
  expectCheckoutUnavailable();
  await act(async () => pending.resolve({ ...payableReceipt, checkout_status, order_id: 'order' } as CheckoutHandoff));
  expect(screen.getByRole('heading', { name: heading })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'View order' }).getAttribute('href')).toBe('/dashboard/orders/order');
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(sessionStorage.getItem(handoffReplayKey())).toBeNull();
});

it('allows a receipt-only check after a terminal refusal survives a same-buyer session change', async () => {
  mocks.get.mockRejectedValueOnce(checkoutConflict('CHECKOUT_TERMINAL', 'CHECKOUT_TERMINAL'))
    .mockResolvedValueOnce(processingReceipt).mockResolvedValueOnce({ ...payableReceipt, checkout_status: 'refunded', order_id: 'order' });
  saveCheckoutReplay(handoffReplayKey(), replay);
  const view = render(<CheckoutHandoffReview />);
  await screen.findByRole('heading', { name: 'Checkout link unavailable' });
  mocks.auth.token = 'rotated-session';
  await act(async () => view.rerender(<CheckoutHandoffReview />));
  expect(mocks.get).toHaveBeenCalledTimes(1);

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })); });
  expectCheckoutUnavailable();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })); });
  expect(screen.getByRole('heading', { name: 'Checkout refunded' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'View order' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});

it('can show a late final receipt from the inspection started at expiry', async () => {
  vi.useFakeTimers();
  mocks.realBuy = true;
  const inspection = deferred<CheckoutHandoff>();
  const response = deferred<never>();
  mocks.get.mockResolvedValueOnce({ ...handoff, expires_at: new Date(Date.now() + 1000).toISOString() })
    .mockReturnValueOnce(inspection.promise);
  mocks.create.mockReturnValueOnce(response.promise);
  await act(async () => { render(<CheckoutHandoffReview />); });
  await act(async () => acceptHandoff());
  await act(async () => { await vi.advanceTimersByTimeAsync(1001); });
  expect(mocks.get).toHaveBeenCalledTimes(2);
  await act(async () => response.reject(checkoutConflict('CHECKOUT_FAILED', 'CHECKOUT_FAILED')));
  expectCheckoutUnavailable();
  await act(async () => inspection.resolve({ ...payableReceipt, checkout_status: 'failed', order_id: 'order' }));
  expect(screen.getByRole('heading', { name: 'Checkout failed' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'View order' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(mocks.create).toHaveBeenCalledTimes(1);
});

it.each(terminalRefusalCodes)('removes a displayed payment link after inspection refuses with %s', async code => {
  mocks.get.mockResolvedValueOnce(payableReceipt).mockRejectedValue(checkoutConflict(code));
  const view = render(<CheckoutHandoffReview />);
  await screen.findByRole('link', { name: 'Continue to payment' });
  const key = handoffReplayKey();
  // A concurrent retry can leave recovery data after the payable receipt was rendered.
  saveCheckoutReplay(key, replay);
  const otherKey = handoffReplayKey('other');
  saveCheckoutReplay(otherKey, replay);

  mocks.auth.user = { ...mocks.auth.user!, id: 'owner' };
  await act(async () => view.rerender(<CheckoutHandoffReview />));

  expectCheckoutUnavailable();
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(sessionStorage.getItem(otherKey)).not.toBeNull();
});

it('discards the matching acceptance when the first inspection is terminal', async () => {
  const key = handoffReplayKey();
  const otherKey = handoffReplayKey('owner', 'b'.repeat(42) + 'A');
  saveCheckoutReplay(key, replay);
  saveCheckoutReplay(otherKey, replay);
  mocks.get.mockRejectedValue(checkoutConflict('CHECKOUT_TERMINAL'));
  render(<CheckoutHandoffReview />);

  await screen.findByRole('heading', { name: 'Checkout link unavailable' });
  expectCheckoutUnavailable();
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(sessionStorage.getItem(otherKey)).toBe(JSON.stringify(replay));
});

it('retires checkout when the inspection at expiry is terminal', async () => {
  vi.useFakeTimers();
  const key = handoffReplayKey();
  saveCheckoutReplay(key, replay);
  mocks.get.mockResolvedValueOnce({ ...handoff, expires_at: new Date(Date.now() + 1000).toISOString() })
    .mockRejectedValue(checkoutConflict('CHECKOUT_TERMINAL'));
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(screen.getByRole('heading', { name: 'Checkout status needs checking' })).toBeTruthy();
  expect(screen.queryByText('Human licence and authority form')).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();

  await act(async () => { await vi.advanceTimersByTimeAsync(1001); });

  expectCheckoutUnavailable();
  expect(sessionStorage.getItem(key)).toBeNull();
});

it.each(terminalRefusalCodes)('withholds a finalised payment link while a retry is pending and after %s', async code => {
  mocks.realBuy = true;
  mocks.get.mockResolvedValueOnce(processingReceipt).mockResolvedValue(payableReceipt);
  const key = handoffReplayKey();
  saveCheckoutReplay(key, replay);
  const retryResponse = deferred<never>();
  mocks.create.mockReturnValueOnce(retryResponse.promise);
  const view = render(<CheckoutHandoffReview />);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry checkout' }));
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith('listing', 'version', replay.acceptance, { handoffToken: mocks.token });

  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })));
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Checking checkout…' })).toBeNull();
  expect(sessionStorage.getItem(key)).toBe(JSON.stringify(replay));

  const directKey = checkoutReplayKey('owner', 'listing', 'version');
  const direct = { ...replay, checkoutRequestId: '01234567-89ab-4cde-8fab-0123456789ab' };
  saveCheckoutReplay(directKey, direct);
  await act(async () => retryResponse.reject(checkoutConflict(code)));

  expectCheckoutUnavailable();
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(sessionStorage.getItem(directKey)).toBe(JSON.stringify(direct));
  view.unmount();
  mocks.get.mockResolvedValue(processingReceipt);
  await act(async () => { render(<CheckoutHandoffReview />); });
  expectCheckoutUnavailable();
});

it.each([
  ['retry', 'buyer'], ['retry', 'token'], ['inspection', 'buyer'], ['inspection', 'token'],
])('isolates a late %s refusal after a %s change', async (source, dimension) => {
  mocks.realBuy = true;
  const response = deferred<never>();
  mocks.get.mockResolvedValueOnce(boundProcessingReceipt);
  if (source === 'inspection') mocks.get.mockReturnValueOnce(response.promise);
  else mocks.create.mockReturnValueOnce(response.promise);
  mocks.get.mockResolvedValue({ ...payableReceipt, order_id: 'another-order', transaction_id: 'another-transaction' });
  const oldKey = handoffReplayKey();
  saveCheckoutReplay(oldKey, replay);
  const view = render(<CheckoutHandoffReview />);
  const retry = await screen.findByRole('button', { name: 'Retry checkout' });
  if (source === 'inspection') {
    fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
    expect(mocks.get).toHaveBeenCalledTimes(2);
  } else {
    fireEvent.click(retry);
    expect(mocks.create).toHaveBeenCalledOnce();
  }

  if (dimension === 'buyer') mocks.auth.user = { id: 'other' };
  else mocks.token = 'b' + mocks.token.slice(1);
  view.rerender(<CheckoutHandoffReview />);
  await screen.findByRole('link', { name: 'Continue to payment' });
  const newKey = handoffReplayKey(mocks.auth.user!.id);
  saveCheckoutReplay(newKey, replay);
  await act(async () => response.reject(checkoutConflict('CHECKOUT_TERMINAL')));

  expect(screen.getByRole('link', { name: 'Continue to payment' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(sessionStorage.getItem(newKey)).toBe(JSON.stringify(replay));
  expect(sessionStorage.getItem(oldKey)).toBeNull();
});

it('does not restore a payment link from an inspection still pending at retry refusal', async () => {
  mocks.realBuy = true;
  const inspection = deferred<CheckoutHandoff>();
  const retryResponse = deferred<never>();
  mocks.get.mockResolvedValueOnce(processingReceipt).mockReturnValueOnce(inspection.promise);
  mocks.create.mockReturnValueOnce(retryResponse.promise);
  saveCheckoutReplay(handoffReplayKey(), replay);
  render(<CheckoutHandoffReview />);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry checkout' }));
  fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  expect(mocks.get).toHaveBeenCalledTimes(2);

  await act(async () => retryResponse.reject(checkoutConflict('CHECKOUT_TERMINAL')));
  await act(async () => inspection.resolve(payableReceipt));

  expectCheckoutUnavailable();
  expect(sessionStorage.getItem(handoffReplayKey())).toBeNull();
});

it.each(['payment first', 'refusal first'])('honors a superseded terminal status check with %s', async order => {
  mocks.realBuy = true;
  const older = deferred<CheckoutHandoff>();
  const newer = deferred<CheckoutHandoff>();
  mocks.get.mockResolvedValueOnce(processingReceipt).mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise).mockResolvedValue(payableReceipt);
  const key = handoffReplayKey();
  saveCheckoutReplay(key, replay);
  const view = render(<CheckoutHandoffReview />);
  await screen.findByRole('button', { name: 'Retry checkout' });

  const status = screen.getByRole('button', { name: 'Check checkout status' });
  fireEvent.click(status);
  fireEvent.click(status);
  expect(mocks.get).toHaveBeenCalledTimes(3);

  const refuse = () => older.reject(checkoutConflict('CHECKOUT_TERMINAL'));
  const showPayment = () => newer.resolve(payableReceipt);
  if (order === 'payment first') {
    await act(async () => showPayment());
    expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
    await act(async () => refuse());
  } else {
    await act(async () => refuse());
    expectCheckoutUnavailable();
    await act(async () => showPayment());
  }
  expectCheckoutUnavailable();
  expect(sessionStorage.getItem(key)).toBeNull();

  mocks.auth.user = { id: 'owner' };
  await act(async () => view.rerender(<CheckoutHandoffReview />));
  expectCheckoutUnavailable();
  expect(sessionStorage.getItem(key)).toBeNull();
});

it('honors a retry refusal while the replacement session inspection is pending', async () => {
  mocks.realBuy = true;
  const inspection = deferred<CheckoutHandoff>();
  const retryResponse = deferred<never>();
  mocks.get.mockResolvedValueOnce(processingReceipt).mockReturnValueOnce(inspection.promise)
    .mockResolvedValue(payableReceipt);
  mocks.create.mockReturnValueOnce(retryResponse.promise);
  const key = handoffReplayKey();
  saveCheckoutReplay(key, replay);
  const view = render(<CheckoutHandoffReview />);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry checkout' }));
  expect(mocks.create).toHaveBeenCalledOnce();

  mocks.auth.token = 'rotated-session';
  view.rerender(<CheckoutHandoffReview />);
  expect(screen.getByText('Loading checkout…')).toBeTruthy();
  expect(mocks.get).toHaveBeenCalledTimes(2);

  await act(async () => retryResponse.reject(checkoutConflict('CHECKOUT_TERMINAL')));
  await act(async () => inspection.resolve(payableReceipt));
  expectCheckoutUnavailable();
  expect(sessionStorage.getItem(key)).toBeNull();

  mocks.auth.token = 'refreshed-session';
  await act(async () => view.rerender(<CheckoutHandoffReview />));
  expectCheckoutUnavailable();
  expect(sessionStorage.getItem(key)).toBeNull();
});

it('retains a refusal delivered between review mounts for the same purchase', async () => {
  mocks.realBuy = true;
  const retryResponse = deferred<never>();
  mocks.create.mockReturnValueOnce(retryResponse.promise);
  mocks.get.mockResolvedValueOnce(processingReceipt).mockResolvedValue(payableReceipt);
  const key = handoffReplayKey();
  saveCheckoutReplay(key, replay);
  const view = render(<CheckoutHandoffReview />);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry checkout' }));
  expect(mocks.create).toHaveBeenCalledOnce();
  view.unmount();

  await act(async () => retryResponse.reject(checkoutConflict('CHECKOUT_TERMINAL')));
  await act(async () => { render(<CheckoutHandoffReview />); });
  expectCheckoutUnavailable();
  expect(sessionStorage.getItem(key)).toBeNull();
});

it('retains the saved acceptance and checks status before retry after an ambiguous inspection', async () => {
  mocks.realBuy = true;
  mocks.get.mockResolvedValueOnce(processingReceipt).mockRejectedValueOnce(new AxiosError('response lost', 'ERR_NETWORK'))
    .mockResolvedValue(processingReceipt);
  const key = handoffReplayKey();
  saveCheckoutReplay(key, replay);
  render(<CheckoutHandoffReview />);
  await screen.findByRole('button', { name: 'Retry checkout' });
  fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));

  await screen.findByRole('heading', { name: 'Checkout status needs checking' });
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(sessionStorage.getItem(key)).toBe(JSON.stringify(replay));
  fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
  await screen.findByRole('button', { name: 'Retry checkout' });
  expect(mocks.create).not.toHaveBeenCalled();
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

it('rechecks authoritative status at expiry and keeps a purchase started just before expiry recoverable', async () => {
  vi.useFakeTimers();
  mocks.realBuy = true;
  mocks.create.mockReturnValueOnce(new Promise(() => {}));
  mocks.get.mockResolvedValueOnce({ ...handoff, expires_at: new Date(Date.now() + 1000).toISOString() })
    .mockResolvedValue({ ...handoff, status: 'consumed', checkout_status: 'provider_unknown', expires_at: new Date(Date.now() + 1000).toISOString() });
  await act(async () => { render(<CheckoutHandoffReview />); });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(999);
    acceptHandoff();
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(2); });
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button', { name: 'Check checkout status' })).toBeTruthy();
  expect(screen.queryByText('Checkout link expired or replaced')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(screen.getByRole('button', { name: 'Check checkout status' })).toBeTruthy();
});
it('keeps status recovery available if authoritative expiry inspection fails', async () => {
  vi.useFakeTimers();
  mocks.realBuy = true;
  mocks.create.mockRejectedValueOnce(new AxiosError('purchase response lost', 'ERR_NETWORK'));
  mocks.get.mockResolvedValueOnce({ ...handoff, expires_at: new Date(Date.now() + 1000).toISOString() }).mockRejectedValue(new Error('network'));
  await act(async () => { render(<CheckoutHandoffReview />); });
  await act(async () => acceptHandoff());
  await act(async () => { await vi.advanceTimersByTimeAsync(1001); });
  expect(screen.queryByLabelText('Typed full name')).toBeNull();
  expect(screen.getByRole('button', { name: 'Check checkout status' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Check your orders' })).toBeTruthy();
  expect(screen.queryByText('Checkout link expired or replaced')).toBeNull();
});
it('invalidates a same-user review when the session rotates without using its access token as a key', async () => {
  const view = render(<CheckoutHandoffReview />);
  await screen.findByText('Human licence and authority form');
  mocks.get.mockReturnValue(new Promise(() => {})); mocks.auth.token = 'rotated-private-access-token';
  view.rerender(<CheckoutHandoffReview />);
  expect(screen.queryByText('Human licence and authority form')).toBeNull();
  expect(mocks.get).toHaveBeenCalledTimes(2);
});

it.each(['gate first', 'receipt first'].flatMap(first => [
  { observation: boundProcessingReceipt, binding: 'bound' },
  { observation: { ...boundProcessingReceipt, transaction_id: undefined }, binding: 'partial' },
  { observation: paidReceipt, binding: 'closed' },
].map(receipt => ({ first, ...receipt }))))(
  'preserves $binding sibling consumption evidence with $first settlement', async ({ first, observation }) => {
    mocks.realBuy = true;
    const purchase = deferred<never>();
    const siblingReceipt = deferred<CheckoutHandoff>();
    mocks.create.mockReturnValueOnce(purchase.promise);
    mocks.get.mockResolvedValueOnce(handoff).mockReturnValueOnce(siblingReceipt.promise);
    const view = await act(async () => render(<CheckoutHandoffReview />));
    await act(async () => acceptHandoff());
    const frozen = sessionStorage.getItem(handoffReplayKey());
    expect(frozen).toBeTruthy();
    mocks.auth.user = { id: 'owner' };
    await act(async () => view.rerender(<CheckoutHandoffReview />));
    expect(mocks.get).toHaveBeenCalledTimes(2);
    const gate = () => purchase.reject(checkoutConflict('BUYER_APPROVAL_REQUIRED'));
    const receipt = () => siblingReceipt.resolve(observation);
    await act(async () => (first === 'gate first' ? gate : receipt)());
    await act(async () => (first === 'gate first' ? receipt : gate)());
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
    expect(sessionStorage.getItem(handoffReplayKey())).toBe(frozen);

    view.unmount();
    await act(async () => { render(<CheckoutHandoffReview />); });
    expect(mocks.get).toHaveBeenCalledTimes(2);
    for (const facts of [
      { ...boundProcessingReceipt, order_id: 'other-order', transaction_id: 'other-transaction' },
      handoff,
      { ...boundProcessingReceipt, transaction_id: undefined },
      { ...payableReceipt, order_id: 'other-order', transaction_id: 'other-transaction' },
    ]) {
      mocks.get.mockResolvedValueOnce(facts);
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })));
      expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Accept and continue to payment' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
      expect(sessionStorage.getItem(handoffReplayKey())).toBe(frozen);
      expect(mocks.create).toHaveBeenCalledOnce();
    }

    mocks.get.mockResolvedValueOnce(boundProcessingReceipt);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })));
    expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
    expect(mocks.create).toHaveBeenCalledOnce();
  },
);

it.each([
  { delayedRead: 'handoff', storageFails: false },
  { delayedRead: 'listing', storageFails: false },
  { delayedRead: 'listing', storageFails: true },
])('preserves a gate claim through expiry during the $delayedRead read (storage fails: $storageFails)', async ({ delayedRead, storageFails }) => {
  vi.useFakeTimers();
  const write = storageFails
    ? vi.spyOn(Object.getPrototypeOf(sessionStorage), 'setItem').mockImplementation(() => { throw new Error('Storage unavailable'); })
    : undefined;
  try {
    mocks.realBuy = true;
    const pendingHandoff = deferred<CheckoutHandoff>();
    const pendingListing = deferred<ListingDetail>();
    const nearExpiry = { ...handoff, expires_at: new Date(Date.now() + 1000).toISOString() };
    mocks.create.mockRejectedValueOnce(checkoutConflict('BUYER_APPROVAL_REQUIRED'))
      .mockRejectedValueOnce(new AxiosError('retry response lost', 'ERR_NETWORK'));
    const view = await act(async () => render(<CheckoutHandoffReview />));
    await act(async () => acceptHandoff());
    const frozen = sessionStorage.getItem(handoffReplayKey());
    expect(!!frozen).toBe(!storageFails);
    const check = () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' }));
    if (delayedRead === 'listing') {
      mocks.get.mockResolvedValueOnce(nearExpiry);
      mocks.listing.mockReturnValueOnce(pendingListing.promise);
    } else {
      mocks.get.mockReturnValueOnce(pendingHandoff.promise);
    }
    await act(async () => check());
    expect(mocks.listing).toHaveBeenCalledTimes(delayedRead === 'listing' ? 2 : 1);
    await act(async () => {
      vi.setSystemTime(Date.now() + 1000);
      if (delayedRead === 'listing') pendingListing.resolve(listing);
      else pendingHandoff.resolve(nearExpiry);
    });
    expect(screen.getByRole('heading', { name: 'Checkout link expired or replaced' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Check your orders' })).toBeTruthy();
    expect(sessionStorage.getItem(handoffReplayKey())).toBe(frozen);
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Accept and continue to payment' })).toBeNull();

    view.unmount();
    await act(async () => { render(<CheckoutHandoffReview />); });
    expect(mocks.get).toHaveBeenCalledTimes(2);
    mocks.get.mockResolvedValueOnce(boundProcessingReceipt);
    await act(async () => check());
    expect(mocks.create).toHaveBeenCalledOnce();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' })));
    expect(mocks.create.mock.calls).toEqual([mocks.create.mock.calls[0], mocks.create.mock.calls[0]]);
    expect(sessionStorage.getItem(handoffReplayKey())).toBe(frozen);
  } finally {
    write?.mockRestore();
  }
});

it('recovers the first binding refusal after a full reload with saved acceptance', async () => {
  mocks.realBuy = true;
  const key = handoffReplayKey();
  // This token has never been observed by the tracker. Only session storage survived.
  saveCheckoutReplay(key, replay);
  const frozen = sessionStorage.getItem(key);
  mocks.get.mockRejectedValueOnce(checkoutConflict('HANDOFF_PURCHASE_BINDING_CHANGED'));
  const view = await act(async () => render(<CheckoutHandoffReview />));
  expect(sessionStorage.getItem(key)).toBe(frozen);
  expect(screen.getByRole('link', { name: 'Check your orders' })).toBeTruthy();
  expect(mocks.create).not.toHaveBeenCalled();
  view.unmount();
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(mocks.get).toHaveBeenCalledExactlyOnceWith(mocks.token);

  for (const facts of [
    handoff,
    { ...boundProcessingReceipt, transaction_id: undefined },
    { ...boundProcessingReceipt, order_id: undefined },
    { ...paidReceipt, listing_id: 'changed-listing' },
    { ...boundProcessingReceipt, ...payableReceipt, version_id: 'changed-version' },
    { ...boundProcessingReceipt, license_sha256: 'a'.repeat(64) },
  ]) {
    mocks.get.mockResolvedValueOnce(facts);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })));
    expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Accept and continue to payment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
    expect(sessionStorage.getItem(key)).toBe(frozen);
  }
  mocks.get.mockResolvedValueOnce(boundProcessingReceipt);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })));
  const retry = screen.getByRole('button', { name: 'Retry checkout' });
  expect(mocks.create).not.toHaveBeenCalled();
  mocks.create.mockRejectedValueOnce(new AxiosError('retry response lost', 'ERR_NETWORK'));
  await act(async () => {
    fireEvent.click(retry);
    fireEvent.click(retry);
  });
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith('listing', 'version', replay.acceptance, { handoffToken: mocks.token });
  expect(sessionStorage.getItem(key)).toBe(frozen);
});

it('keeps a saved claim unresolved on open checks after reload without an observed purchase refusal', async () => {
  mocks.realBuy = true;
  saveCheckoutReplay(handoffReplayKey(), replay);
  render(<CheckoutHandoffReview />);
  const check = await screen.findByRole('button', { name: 'Check checkout status' });
  await act(async () => fireEvent.click(check));
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('link', { name: 'Check your orders' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Accept and continue to payment' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(sessionStorage.getItem(handoffReplayKey())).toBe(JSON.stringify(replay));
  expect(mocks.create).not.toHaveBeenCalled();
});

it('retains the recovered acceptance when a superseded check returns a closed receipt', async () => {
  mocks.realBuy = true;
  const older = deferred<CheckoutHandoff>();
  const key = handoffReplayKey();
  saveCheckoutReplay(key, replay);
  mocks.get.mockResolvedValueOnce(boundProcessingReceipt).mockReturnValueOnce(older.promise)
    .mockResolvedValueOnce(boundProcessingReceipt);
  render(<CheckoutHandoffReview />);
  await screen.findByRole('button', { name: 'Retry checkout' });

  const check = screen.getByRole('button', { name: 'Check checkout status' });
  await act(async () => fireEvent.click(check));
  await act(async () => fireEvent.click(check));
  expect(mocks.get).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole('link', { name: 'View order' })).toBeNull();

  await act(async () => older.resolve(paidReceipt));
  expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
  expect(sessionStorage.getItem(key)).toBe(JSON.stringify(replay));
  expect(mocks.create).not.toHaveBeenCalled();
});
