// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';
import type { CheckoutHandoff } from '@/api/checkout';
import type { ListingDetail } from '@/types';
import { checkoutReplayKey, saveCheckoutReplay } from '@/lib/checkout-replay';
import { syntheticHeldAgreement } from '@/tests/fixtures/held-checkout-agreement';
import { checkoutTextHash } from '@/lib/checkout-held-agreement';

const mocks = vi.hoisted(() => ({ get: vi.fn(), create: vi.fn(), listing: vi.fn(), buy: vi.fn(), ensureTermsAccepted: vi.fn(), realBuy: false, notFound: vi.fn(),
  token: ('a'.repeat(42) + 'A'), auth: { user: { id: 'owner' } as { id: string } | null, token: 'session' as string | null, hydrated: true, isLoading: false } }));
vi.mock('next/navigation', () => ({ useParams: () => ({ token: mocks.token }), notFound: () => { mocks.notFound(); throw new Error('NOT_FOUND'); } }));
vi.mock('@/store/auth', () => ({ useAuthStore: () => ({ ...mocks.auth, isAuthenticated: !!mocks.auth.token }) }));
vi.mock('@/api/checkout', () => ({ getCheckoutHandoff: mocks.get, createCheckout: mocks.create }));
vi.mock('@/hooks/useListingOwnership', () => ({ useListingOwnership: () => ({ isOwner: false, checkingOwnership: false }) }));
vi.mock('@/api/orders', () => ({ getMyOrders: async () => [] }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/legal/TermsGate', () => ({ useTermsGate: () => ({ ensureTermsAccepted: mocks.ensureTermsAccepted, TermsGatePrompt: () => null, checkingTerms: false }) }));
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
  covenant_sha256: license.covenant_sha256, rider_sha256: null, held_agreement: null };
const expiredOpen = { ...handoff, expires_at: '2000-01-01T00:00:00Z' };
const listing = { id: 'listing', slug: 'listing-slug', title: 'Example data', purchasable: true, purchase_hold_reason: null,
  pricing: { price: 12, pricing_type: 'one_time' }, license } as unknown as ListingDetail;
const held = syntheticHeldAgreement();
const replayKey = () => checkoutReplayKey('owner', 'listing', 'version', mocks.token);
const acceptance = { accept_license_sha256: license.sha256, accept_covenant_sha256: license.covenant_sha256,
  accept_rider_sha256: null, authority_confirmed: true as const, typed_name: 'Ada Buyer', signer_title: 'Director',
  business_legal_name: 'Buyer Ltd', jurisdiction: 'GB' };
const heldAcceptance = (agreement: typeof held) => ({ ...acceptance,
  held_agreement_version: agreement.version, held_agreement_sha256: agreement.sha256, held_agreement_accepted: true as const });
const saveHeldReplay = (blocked = false) => saveCheckoutReplay(replayKey(), { acceptance: heldAcceptance(held),
  heldCheckboxSha256: checkoutTextHash(held.checkbox), ...(blocked ? { heldReviewBlocked: true } : {}) });
const conflict = (code: string) => Object.assign(new AxiosError(code), {
  response: { status: 409, data: { detail: code } },
});

function confirmAuthority() {
  fireEvent.click(screen.getByRole('button', { name: 'Verify licence' }));
  for (const [label, value] of [['Typed full name', 'Ada Buyer'], ['Signer title', 'Director'],
    ['Business legal name', 'Buyer Ltd'], ['Country', 'GB']]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByRole('checkbox', { name: 'Confirm licence authority' }));
}

beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', 'true');
  sessionStorage.clear(); mocks.realBuy = false; mocks.create.mockReset();
  mocks.ensureTermsAccepted.mockReset().mockImplementation(async (start: () => Promise<void>) => start());
  mocks.token = ('a'.repeat(42) + 'A'); mocks.auth = { user: { id: 'owner' }, token: 'session', hydrated: true, isLoading: false };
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
it('clears unsubmitted held consent on reload and keeps licence authority separate', async () => {
  mocks.realBuy = true;
  mocks.get.mockResolvedValue({ ...handoff, held_agreement: held });
  const view = render(<CheckoutHandoffReview />);
  const consent = await screen.findByRole('checkbox', { name: held.checkbox }) as HTMLInputElement;
  expect(consent.checked).toBe(false);
  fireEvent.click(consent);
  expect(consent.checked).toBe(true);
  expect((screen.getByRole('checkbox', { name: 'Confirm licence authority' }) as HTMLInputElement).checked).toBe(false);
  expect((screen.getByRole('button', { name: 'Accept and continue to payment' }) as HTMLButtonElement).disabled).toBe(true);
  view.unmount();
  render(<CheckoutHandoffReview />);
  expect((await screen.findByRole('checkbox', { name: held.checkbox }) as HTMLInputElement).checked).toBe(false);
  expect(mocks.create).not.toHaveBeenCalled();
});
it.each([undefined, { ...held, sha256: '0'.repeat(64) }, { ...held, checkbox: [] }])(
  'blocks missing or malformed open agreement and refreshes by inspection only (%j)', async held_agreement => {
    mocks.realBuy = true;
    mocks.get.mockResolvedValueOnce({ ...handoff, held_agreement }).mockResolvedValue({ ...handoff, held_agreement: held });
    render(<CheckoutHandoffReview />);
    const refresh = await screen.findByRole('button', { name: 'Refresh checkout review' });
    expect(screen.queryByRole('checkbox', { name: held.checkbox })).toBeNull();
    expect((screen.getByRole('button', { name: 'Accept and continue to payment' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(refresh);
    expect((await screen.findByRole('checkbox', { name: held.checkbox }) as HTMLInputElement).checked).toBe(false);
    expect(mocks.get).toHaveBeenCalledTimes(2);
    expect(mocks.create).not.toHaveBeenCalled();
  },
);
it.each(['expired', 'superseded'] as const)('blocks %s without loading a listing or purchase form', async status => {
  mocks.get.mockResolvedValue({ ...handoff, status }); render(<CheckoutHandoffReview />);
  await screen.findByText('Checkout link expired or replaced');
  expect(mocks.listing).not.toHaveBeenCalled(); expect(mocks.buy).not.toHaveBeenCalled();
});
it('blocks an expired open link', async () => {
  vi.useFakeTimers();
  mocks.get.mockResolvedValue(expiredOpen);
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(screen.getByText('Checkout link expired or replaced')).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expect(mocks.listing).not.toHaveBeenCalled();
  expect(mocks.buy).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});
it.each(['provider_unknown', 'finalised'] as const)('rechecks an initially expired open handoff and shows consumed %s', async checkout_status => {
  mocks.realBuy = true;
  saveHeldReplay();
  const saved = sessionStorage.getItem(replayKey());
  const checkout_url = 'https://checkout.stripe.com/c/pay/synthetic';
  mocks.get.mockResolvedValueOnce(expiredOpen).mockResolvedValueOnce({ ...expiredOpen, status: 'consumed',
    checkout_status, held_agreement: held, checkout_url, order_id: 'order' });
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(screen.getByRole('link', { name: 'View order' })).toBeTruthy();
  if (checkout_status === 'provider_unknown') {
    expect(screen.getByRole('button', { name: 'Check checkout status' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
    expect(sessionStorage.getItem(replayKey())).toBe(saved);
  } else {
    expect(screen.getByRole('link', { name: 'Continue to payment' }).getAttribute('href')).toBe(checkout_url);
    expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
    expect(sessionStorage.getItem(replayKey())).toBeNull();
  }
  expect(mocks.get.mock.calls).toEqual([[mocks.token], [mocks.token]]);
  expect(mocks.listing).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Accept and continue to payment' })).toBeNull();
  expect(screen.queryByText('Checkout link expired or replaced')).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});
it.each(['network failure', 'mismatched handoff'] as const)('retains the claim and retries an expired open handoff after %s', async failure => {
  vi.useFakeTimers();
  mocks.realBuy = true;
  saveHeldReplay();
  const saved = sessionStorage.getItem(replayKey());
  const consumed = { ...expiredOpen, status: 'consumed', checkout_status: 'provider_unknown', held_agreement: held };
  mocks.get.mockResolvedValueOnce(expiredOpen);
  if (failure === 'network failure') mocks.get.mockRejectedValueOnce(new AxiosError('temporarily offline', 'ERR_NETWORK'));
  else mocks.get.mockResolvedValueOnce({ ...consumed, handoff_id: 'another-handoff', checkout_status: 'finalised' });
  mocks.get.mockResolvedValueOnce(consumed);
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(screen.getByRole('alert').textContent).toContain('Could not check checkout status');
  expect(screen.queryByText('Checkout link expired or replaced')).toBeNull();
  expect(sessionStorage.getItem(replayKey())).toBe(saved);
  expect(mocks.buy).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(mocks.get).toHaveBeenCalledTimes(2);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check checkout status' })); });
  expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(sessionStorage.getItem(replayKey())).toBe(saved);
  expect(mocks.get).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole('button', { name: 'Accept and continue to payment' })).toBeNull();
  expect(mocks.listing).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});
it('ignores a finalised expiry recheck from a previous session', async () => {
  mocks.realBuy = true;
  saveHeldReplay();
  const saved = sessionStorage.getItem(replayKey());
  let resolveRecheck!: (response: CheckoutHandoff) => void;
  const pending = new Promise<CheckoutHandoff>(resolve => { resolveRecheck = resolve; });
  const consumed = { ...expiredOpen, status: 'consumed', held_agreement: held } as const;
  mocks.get.mockResolvedValueOnce(expiredOpen).mockReturnValueOnce(pending)
    .mockResolvedValueOnce({ ...consumed, checkout_status: 'provider_unknown' });
  const view = await act(async () => render(<CheckoutHandoffReview />));
  expect(screen.getByText('Checking checkout status…')).toBeTruthy();
  expect(mocks.buy).not.toHaveBeenCalled();
  mocks.auth.token = 'new-session';
  await act(async () => { view.rerender(<CheckoutHandoffReview />); });
  await act(async () => { resolveRecheck({ ...consumed, checkout_status: 'finalised', checkout_url: 'https://checkout.stripe.com/c/pay/synthetic' }); });
  expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Continue to payment' })).toBeNull();
  expect(sessionStorage.getItem(replayKey())).toBe(saved);
  expect(mocks.get).toHaveBeenCalledTimes(3);
  expect(mocks.create).not.toHaveBeenCalled();
});
it('rechecks when the handoff expires before the timer can be installed', async () => {
  vi.useFakeTimers();
  const deadline = Date.now() + 1000;
  const expiring = { ...handoff, expires_at: new Date(deadline).toISOString() };
  mocks.get.mockResolvedValueOnce(expiring)
    .mockResolvedValueOnce({ ...expiring, status: 'consumed', checkout_status: 'provider_unknown' });
  mocks.buy.mockImplementationOnce(() => { vi.setSystemTime(deadline); });
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(screen.getByRole('button', { name: 'Check checkout status' })).toBeTruthy();
  expect(screen.queryByText('Checkout link expired or replaced')).toBeNull();
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expect(mocks.create).not.toHaveBeenCalled();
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
it('keeps processing recovery and the status check after a failed refresh, then shows the finalised receipt', async () => {
  mocks.realBuy = true;
  saveHeldReplay();
  const saved = sessionStorage.getItem(replayKey());
  const consumed = { ...handoff, status: 'consumed', checkout_status: 'provider_unknown', held_agreement: held };
  mocks.get.mockResolvedValueOnce(consumed).mockRejectedValueOnce(new AxiosError('temporarily offline', 'ERR_NETWORK'))
    .mockResolvedValueOnce({ ...consumed, checkout_status: 'finalised', checkout_url: 'https://checkout.stripe.com/c/pay/synthetic' });
  await act(async () => { render(<CheckoutHandoffReview />); });
  const statusCheck = screen.getByRole<HTMLButtonElement>('button', { name: 'Check checkout status' });
  fireEvent.click(statusCheck);
  await screen.findByText('Could not refresh checkout status. Retry the status check.');
  expect(screen.getByRole('button', { name: 'Check checkout status' })).toBe(statusCheck);
  expect(statusCheck.disabled).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Retry checkout' }).disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Accept and continue to payment' })).toBeNull();
  expect(sessionStorage.getItem(replayKey())).toBe(saved);
  expect(mocks.create).not.toHaveBeenCalled();
  fireEvent.click(statusCheck);
  await screen.findByRole('link', { name: 'Continue to payment' });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(mocks.get).toHaveBeenCalledTimes(3);
  expect(mocks.create).not.toHaveBeenCalled();
});
it.each(['reserved', 'provider_unknown'] as const)('recovers consumed %s after a full route reload with the original handoff acceptance', async checkout_status => {
  mocks.realBuy = true;
  const agreement = checkout_status === 'provider_unknown' ? held : null;
  mocks.get.mockResolvedValue({ ...handoff, held_agreement: agreement });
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
  if (agreement) {
    const separateConsent = screen.getByRole('checkbox', { name: agreement.checkbox }) as HTMLInputElement;
    expect(separateConsent.checked).toBe(false);
    expect((screen.getByRole('button', { name: 'Accept and continue to payment' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(separateConsent);
  }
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
  await screen.findByRole('button', { name: 'Retry checkout' });
  const first = mocks.create.mock.calls[0];
  expect(first).toEqual(['listing', 'version', { accept_license_sha256: license.sha256, accept_covenant_sha256: license.covenant_sha256,
    accept_rider_sha256: null, typed_name: 'Ada Buyer', signer_title: 'Director', business_legal_name: 'Buyer Ltd', jurisdiction: 'GB', authority_confirmed: true,
    ...(agreement ? { held_agreement_version: agreement.version, held_agreement_sha256: agreement.sha256, held_agreement_accepted: true } : {}),
  }, { handoffToken: mocks.token }]);
  const key = checkoutReplayKey('owner', 'listing', 'version', mocks.token);
  const frozen = sessionStorage.getItem(key);
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(JSON.parse(frozen!)).toEqual({ acceptance: first[2], ...(agreement ? { heldCheckboxSha256: expect.stringMatching(/^[a-f0-9]{64}$/) } : {}) });
  if (agreement) expect(frozen).not.toContain(agreement.checkbox);
  view.unmount();
  mocks.get.mockResolvedValue({ ...handoff, status: 'consumed', checkout_status, held_agreement: agreement });
  mocks.listing.mockClear();
  render(<CheckoutHandoffReview />);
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

it.each([
  ['changed checkbox', { ...held, checkbox: 'Changed checkbox wording' }, 'held'],
  ['held to ordinary', null, 'held'],
  ['ordinary to held', held, 'ordinary'],
  ['blocked claim with matching checkbox', held, 'blocked'],
] as const)('opens an unchecked review for %s on a valid open inspection', async (_change, held_agreement, saved) => {
  mocks.realBuy = true;
  if (saved === 'ordinary') saveCheckoutReplay(replayKey(), { acceptance });
  else saveHeldReplay(saved === 'blocked');
  mocks.get.mockResolvedValue({ ...handoff, held_agreement });
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Confirm licence authority' }).checked).toBe(false);
  if (held_agreement) expect(screen.getByRole<HTMLInputElement>('checkbox', { name: held_agreement.checkbox }).checked).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and continue to payment' }).disabled).toBe(true);
  expect(sessionStorage.getItem(replayKey())).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each(['submitted', 'consumed concurrently'])('refreshes a lost held claim and requires fresh consent before the same handoff is %s', async outcome => {
  mocks.realBuy = true;
  const latest = syntheticHeldAgreement('synthetic-2', 'Changed synthetic text\n');
  const open = { ...handoff, held_agreement: latest };
  mocks.get.mockResolvedValueOnce({ ...handoff, held_agreement: held }).mockResolvedValue(open);
  mocks.create.mockRejectedValueOnce(new AxiosError('response lost before reservation', 'ERR_NETWORK'))
    .mockRejectedValueOnce(conflict('HELD_AGREEMENT_STALE'));
  if (outcome === 'submitted') mocks.create.mockResolvedValueOnce({ order_id: 'order', checkout_url: null });
  else mocks.create.mockRejectedValueOnce(conflict('CHECKOUT_REQUEST_CHANGED'));
  const uuid = vi.spyOn(crypto, 'randomUUID');
  await act(async () => { render(<CheckoutHandoffReview />); });
  confirmAuthority();
  fireEvent.click(screen.getByRole('checkbox', { name: held.checkbox }));
  fireEvent.click(screen.getByRole('button', { name: 'Accept and continue to payment' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry checkout' }));
  expect(mocks.create.mock.calls[0]).toEqual(['listing', 'version', heldAcceptance(held), { handoffToken: mocks.token }]);
  expect(mocks.create.mock.calls[1]).toEqual(mocks.create.mock.calls[0]);
  fireEvent.click(await screen.findByRole('button', { name: 'Refresh checkout review' }));
  const consent = await screen.findByRole<HTMLInputElement>('checkbox', { name: latest.checkbox });
  expect(consent.checked).toBe(false);
  expect(sessionStorage.getItem(replayKey())).toBeNull();
  expect(mocks.create).toHaveBeenCalledTimes(2);
  confirmAuthority();
  const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and continue to payment' });
  expect(submit.disabled).toBe(true);
  fireEvent.click(consent);
  await act(async () => { fireEvent.click(submit); });
  expect(mocks.create.mock.calls[2]).toEqual(['listing', 'version', heldAcceptance(latest), { handoffToken: mocks.token }]);
  expect(uuid).not.toHaveBeenCalled();
  uuid.mockRestore();
  if (outcome === 'submitted') {
    expect(sessionStorage.getItem(replayKey())).toBeNull();
  } else {
    const saved = sessionStorage.getItem(replayKey());
    expect(saved).toContain('handoffClaimChanged');
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh checkout review' }));
    await screen.findByRole('button', { name: 'Refresh checkout review' });
    expect(sessionStorage.getItem(replayKey())).toBe(saved);
    mocks.get.mockResolvedValue({ ...handoff, status: 'consumed', checkout_status: 'provider_unknown', held_agreement: held });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh checkout review' }));
    await screen.findByRole('button', { name: 'Check checkout status' });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Retry checkout' }).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Accept and continue to payment' })).toBeNull();
    expect(sessionStorage.getItem(replayKey())).toBe(saved);
    expect(mocks.create).toHaveBeenCalledTimes(3);
  }
});

it('retains a blocked claim after failed, incomplete, malformed and stale open inspections', async () => {
  mocks.realBuy = true;
  saveHeldReplay(true);
  const saved = sessionStorage.getItem(replayKey());
  mocks.get.mockResolvedValueOnce({ ...handoff, held_agreement: undefined })
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({ ...handoff, held_agreement: { ...held, text: 'Corrupt synthetic text' } })
    .mockResolvedValueOnce({ ...handoff, handoff_id: 'another-handoff' })
    .mockResolvedValueOnce({ ...handoff, expires_at: '2000-01-01T00:00:00Z' });
  await act(async () => { render(<CheckoutHandoffReview />); });
  expect(sessionStorage.getItem(replayKey())).toBe(saved);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh checkout review' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Check checkout status' }));
  expect(sessionStorage.getItem(replayKey())).toBe(saved);
  fireEvent.click(await screen.findByRole('button', { name: 'Refresh checkout review' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Check checkout status' }));
  expect(sessionStorage.getItem(replayKey())).toBe(saved);
  await screen.findByText('Checkout link expired or replaced');
  expect(sessionStorage.getItem(replayKey())).toBe(saved);
  expect(mocks.create).not.toHaveBeenCalled();
});

it('ignores a late open inspection from the previous session', async () => {
  mocks.realBuy = true;
  saveHeldReplay(true);
  const saved = sessionStorage.getItem(replayKey());
  let resolveInspection!: (response: CheckoutHandoff) => void;
  const pending = new Promise<CheckoutHandoff>(resolve => { resolveInspection = resolve; });
  mocks.get.mockResolvedValueOnce({ ...handoff, held_agreement: undefined }).mockReturnValueOnce(pending)
    .mockResolvedValueOnce({ ...handoff, status: 'consumed', checkout_status: 'provider_unknown', held_agreement: held });
  const view = await act(async () => render(<CheckoutHandoffReview />));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh checkout review' }));
  mocks.auth.token = 'new-session';
  view.rerender(<CheckoutHandoffReview />);
  await screen.findByRole('button', { name: 'Check checkout status' });
  await act(async () => { resolveInspection(handoff); });
  expect(screen.queryByRole('button', { name: 'Accept and continue to payment' })).toBeNull();
  expect(sessionStorage.getItem(replayKey())).toBe(saved);
  expect(mocks.create).not.toHaveBeenCalled();
});

it('blocks a queued ordinary purchase while the handoff status is uncertain', async () => {
  vi.useFakeTimers();
  mocks.realBuy = true;
  mocks.ensureTermsAccepted.mockResolvedValue(undefined);
  mocks.get.mockResolvedValueOnce({ ...handoff, expires_at: new Date(Date.now() + 1000).toISOString() })
    .mockRejectedValueOnce(new Error('network'));
  await act(async () => { render(<CheckoutHandoffReview />); });
  confirmAuthority();
  fireEvent.click(screen.getByRole('button', { name: 'Accept and continue to payment' }));
  expect(mocks.ensureTermsAccepted).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(1001); });
  expect(screen.getByText('Could not check checkout status. Retry the status check.')).toBeTruthy();
  await act(async () => { await mocks.ensureTermsAccepted.mock.calls[0][0](); });
  expect(mocks.create).not.toHaveBeenCalled();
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
  mocks.get.mockResolvedValueOnce({ ...handoff, expires_at: new Date(Date.now() + 1000).toISOString() })
    .mockResolvedValue({ ...handoff, status: 'consumed', checkout_status: 'provider_unknown', expires_at: new Date(Date.now() + 1000).toISOString() });
  await act(async () => { render(<CheckoutHandoffReview />); });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(999);
    (mocks.buy.mock.lastCall?.[0] as { onCheckoutStarted: () => void }).onCheckoutStarted();
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(2); });
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button', { name: 'Check checkout status' })).toBeTruthy();
  expect(screen.queryByText('Checkout link expired or replaced')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(screen.getByRole('button', { name: 'Check checkout status' })).toBeTruthy();
});
it('keeps recovery mounted if authoritative expiry inspection fails', async () => {
  vi.useFakeTimers();
  mocks.get.mockResolvedValueOnce({ ...handoff, expires_at: new Date(Date.now() + 1000).toISOString() }).mockRejectedValue(new Error('network'));
  await act(async () => { render(<CheckoutHandoffReview />); });
  await act(async () => { (mocks.buy.mock.lastCall?.[0] as { onCheckoutStarted: () => void }).onCheckoutStarted(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1001); });
  expect(screen.getByText('Human licence and authority form')).toBeTruthy();
  expect(screen.getByText('Your purchase may have started. Keep checking the same checkout.')).toBeTruthy();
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
