// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AxiosError } from 'axios';
import { useEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/Toast';
import { useAuthStore } from '@/store/auth';
import type { ListingLicenseDetails, ListingVersion, User } from '@/types';
import ListingDetailPage from './page';

const ports = vi.hoisted(() => ({
  checkout: vi.fn(), orders: vi.fn(), listing: vi.fn(), versions: vi.fn(), refresh: vi.fn(), terms: vi.fn(),
}));
const router = { refresh: ports.refresh };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('./listingRequest', () => ({ forwardedListing: () => undefined, fetchListingForRequest: ports.listing }));
vi.mock('@/lib/api', () => ({
  fetchListingVersions: ports.versions,
  fetchListingAccessWindowDays: async () => 10,
  fetchPublicListingDocuments: async () => [],
}));
vi.mock('@/api/checkout', () => ({ createCheckout: ports.checkout }));
vi.mock('@/api/orders', () => ({ getMyOrders: ports.orders }));
vi.mock('@/api/listings', () => ({ getListingOwnership: async () => false }));
vi.mock('@/api/legal', () => ({ getTermsAcceptanceStatus: ports.terms }));
vi.mock('@/components/InquiryWidget', () => ({ default: () => null }));
vi.mock('@/components/UsdcLargePurchaseRequest', () => ({ default: () => null }));
vi.mock('@/components/legal/VersionedTermsCopy', () => ({ useServedTermsVersion: () => null }));
vi.mock('@/components/ListingLicenseDisclosure', () => ({
  default: function VerifiedLicence({ onVerificationChange }: { onVerificationChange?: (verified: boolean) => void }) {
    useEffect(() => onVerificationChange?.(true), [onVerificationChange]);
    return null;
  },
}));

const listingId = 'synthetic-listing';
const slug = 'synthetic-dataset';
const oldRequest = '00000000-0000-4000-8000-000000000001';
const newRequest = '00000000-0000-4000-8000-000000000002';
const licence: ListingLicenseDetails = {
  code: 'standard', version: '1', params: { ai_training: true }, summary: [],
  full_text_url: '/synthetic', download_url: '/synthetic', sha256: 'a'.repeat(64),
  covenant_sha256: 'b'.repeat(64), rider_sha256: null,
};
const currentLicence = { ...licence, sha256: 'c'.repeat(64) };
let clockStart = Date.UTC(2026, 11, 14);
const listing = {
  id: listingId, slug, title: 'Synthetic dataset', description: 'Synthetic description', purchasable: true,
  pricing: { price: 20, pricing_type: 'one_time' }, publisher: { display_name: 'Synthetic publisher' },
  license: licence, category: 'Business', tags: [], data_format: 'csv', fulfillment_type: 'download',
};

function version(version_id: string, status: ListingVersion['status']): ListingVersion {
  return { version_id, version_label: version_id, status, published_at: '2026-06-02', object_count: 1, total_size_bytes: 10 };
}

async function page(rows: ListingVersion[] | null, { current = false, route = slug } = {}) {
  ports.versions.mockResolvedValueOnce(rows);
  ports.listing.mockResolvedValueOnce(current ? { ...listing, license: currentLicence, pricing: { ...listing.pricing, price: 25 } } : listing);
  const content = await ListingDetailPage({ params: Promise.resolve({ slug: route }), searchParams: Promise.resolve({}) });
  return <ToastProvider>{content}</ToastProvider>;
}

function buyer(id: string): User {
  return { id, email: `${id}@example.invalid`, role: 'buyer', status: 'active', first_name: null, last_name: null,
    company_name: null, created_at: '2026-06-01', email_verified_at: null, totp_enabled: false, auth_methods: [], primary_auth: 'synthetic' };
}

async function switchBuyer(id: string) {
  await act(async () => useAuthStore.setState({ user: buyer(id), token: `synthetic-${id}`, hydrated: true, isAuthenticated: true, isLoading: false }));
}

const buy = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and continue to payment' });
const confirm = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and check checkout' });
const returnLink = () => screen.getByRole<HTMLAnchorElement>('link', { name: 'Review the current listing' });

function refusal(code: string) {
  const refusal = new AxiosError('Synthetic refusal');
  refusal.response = { status: 409, data: { detail: { code, web_path: '/dashboard/orders/unverified' } } } as never;
  return refusal;
}

function fillConsent(name: string) {
  for (const [label, value] of [['Typed full name', name], ['Signer title', 'Director'], ['Business legal name', 'Synthetic Ltd'], ['Country', 'GB']]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByLabelText('Confirm licence authority'));
}

function requireReturn() {
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(returnLink().getAttribute('href')).toBe(`/listings/${slug}`);
  expect(screen.queryByLabelText('Typed full name')).toBeNull();
  expect(screen.queryByRole('button', { name: /Accept and|Buy Now|Retry checkout|Check checkout|Check purchases again|Dismiss notification/ })).toBeNull();
  expect(ports.checkout).toHaveBeenCalledOnce();
}

beforeEach(() => {
  sessionStorage.clear();
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance', 'Date'] });
  clockStart += 24 * 60 * 60_000;
  vi.setSystemTime(clockStart);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected transport'); }));
  vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(oldRequest).mockReturnValueOnce(newRequest);
  vi.stubEnv('NEXT_PUBLIC_TERMS_GATE_ENFORCE', 'true');
  ports.terms.mockResolvedValue({ accepted: true });
  ports.orders.mockResolvedValue([]);
  ports.checkout.mockRejectedValue(refusal('CHECKOUT_REVIEW_REQUIRED'));
});

afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState());
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const cases = [false, true].flatMap(domain => [false, true].flatMap(versioned => ['absent', 'created'].map(result => ({ domain, versioned, result }))));

it.each(cases)('requires a new listing page in domain=$domain versioned=$versioned with an A → B → A $result lookup', async ({ domain, versioned, result }) => {
  vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', String(domain));
  await switchBuyer('buyer-a');
  const v1 = version('v1', 'active');
  const old = version('older', 'superseded');
  const v2 = version('v2', 'active');
  const initialPage = await page(versioned ? [v1, old] : []);
  const view = render(initialPage);
  await act(async () => {});
  expect(!!screen.queryByLabelText('Version')).toBe(versioned);
  fillConsent('Original signer');
  await act(async () => fireEvent.click(buy()));
  requireReturn();

  if (versioned) {
    for (const value of ['older', 'v1']) {
      await act(async () => fireEvent.change(screen.getByLabelText('Version'), { target: { value } }));
      requireReturn();
    }
  }

  await switchBuyer('buyer-b');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>('Typed full name').value).toBe('');
  fillConsent('Independent buyer');
  expect(buy().disabled).toBe(false);

  const orders = result === 'created' ? [{ id: 'unpaid', listing_id: listingId, buyer_id: 'buyer-a', status: 'created' }] : [];
  ports.orders.mockResolvedValue(orders);
  await switchBuyer('buyer-a');
  requireReturn();
  ports.orders.mockClear();
  await act(async () => useAuthStore.setState({ token: 'synthetic-renewal' }));
  expect(ports.orders).toHaveBeenCalledExactlyOnceWith({ limit: 100, offset: 0 });
  requireReturn();

  act(() => vi.advanceTimersByTime(10 * 60_000));
  expect(screen.getByRole('button', { name: 'Refresh current display' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: listing.title })).toBeNull();
  expect(ports.refresh).toHaveBeenCalledTimes(2);
  requireReturn();
  const replacement = await page(versioned ? [v2, old] : [], { current: true });
  await act(async () => view.rerender(replacement));
  expect(screen.queryByRole('button', { name: 'Refresh current display' })).toBeNull();
  expect(screen.getByRole('heading', { name: listing.title })).toBeTruthy();
  requireReturn();

  // Replace the purchase component under the restored display, keeping the page mounted.
  act(() => vi.advanceTimersByTime(1));
  const switched = await page(versioned ? [] : [v2], { current: true });
  await act(async () => view.rerender(switched));
  expect(!!screen.queryByLabelText('Version')).toBe(!versioned);
  requireReturn();

  const route = new URL(returnLink().href).pathname.split('/').at(-1);
  view.unmount();
  act(() => vi.advanceTimersByTime(1));
  const failedVersionLookup = await page(null, { route, current: true });
  const failedView = render(failedVersionLookup);
  await act(async () => {});
  requireReturn();
  expect(screen.getByRole('alert').textContent).toContain('Refresh the listing to check the current version');
  failedView.unmount();

  let finishSecondPage!: (rows: typeof orders) => void;
  ports.orders.mockClear().mockResolvedValueOnce(Array.from({ length: 100 }, (_, i) => ({
    id: `other-${i}`, listing_id: 'other', status: 'completed',
  }))).mockReturnValueOnce(new Promise(resolve => { finishSecondPage = resolve; }));
  act(() => vi.advanceTimersByTime(1));
  render(await page(versioned ? [v2] : [], { route, current: true }));
  await act(async () => {});
  expect(ports.orders.mock.calls).toEqual([[{ limit: 100, offset: 0 }], [{ limit: 100, offset: 100 }]]);
  expect(returnLink()).toBeTruthy();
  expect(screen.queryByLabelText('Typed full name')).toBeNull();
  await act(async () => finishSecondPage(orders));

  expect(screen.getByLabelText<HTMLInputElement>('Typed full name').value).toBe('');
  expect(screen.getByLabelText<HTMLInputElement>('Confirm licence authority').checked).toBe(false);
  expect(confirm().disabled).toBe(true);
  fireEvent.click(confirm());
  expect(ports.checkout).toHaveBeenCalledOnce();
  ports.checkout.mockResolvedValueOnce({ checkout_url: 'invalid' });
  fillConsent('Current signer');
  await act(async () => fireEvent.click(confirm()));
  expect(ports.checkout).toHaveBeenCalledTimes(2);
  expect(ports.checkout.mock.calls[1].slice(0, 3)).toEqual([
    listingId, versioned ? 'v2' : undefined,
    expect.objectContaining({ typed_name: 'Current signer', accept_license_sha256: currentLicence.sha256, authority_confirmed: true }),
  ]);
  expect(ports.checkout.mock.calls[1][3]).toEqual(domain ? { checkoutRequestId: newRequest } : undefined);
});

it('records a refusal delivered while the expired display has no purchase child', async () => {
  vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', 'true');
  await switchBuyer('buyer-a');
  let rejectCheckout!: (error: Error) => void;
  ports.checkout.mockReturnValueOnce(new Promise((_, reject) => { rejectCheckout = reject; }));
  const view = render(await page([]));
  await act(async () => {});
  fillConsent('Original signer');
  await act(async () => fireEvent.click(buy()));
  act(() => vi.advanceTimersByTime(10 * 60_000));
  expect(screen.queryByRole('alert')).toBeNull();

  await act(async () => rejectCheckout(refusal('CHECKOUT_REVIEW_REQUIRED')));
  requireReturn();
  const replacement = await page([], { current: true });
  await act(async () => view.rerender(replacement));
  requireReturn();
});

it('withholds legacy confirmation after return when the current licence cannot be reviewed', async () => {
  vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', 'false');
  await switchBuyer('buyer-a');
  const view = render(await page([]));
  await act(async () => {});
  fillConsent('Original signer');
  await act(async () => fireEvent.click(buy()));
  requireReturn();
  view.unmount();

  ports.versions.mockResolvedValueOnce([]);
  ports.listing.mockResolvedValueOnce({ ...listing, license: null });
  render(<ToastProvider>{await ListingDetailPage({ params: Promise.resolve({ slug }) })}</ToastProvider>);
  await act(async () => {});
  requireReturn();
  expect(screen.getByRole('alert').textContent).toContain('The current licence is unavailable for review.');
});

it.each([false, true])('cancels pending direct confirmation on failed version lookup in domain=%s', async domain => {
  vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', String(domain));
  await switchBuyer('buyer-a');
  const view = render(await page([]));
  await act(async () => {});
  fillConsent('Original signer');
  let acceptTerms!: (status: { accepted: boolean }) => void;
  ports.terms.mockReturnValueOnce(new Promise(resolve => { acceptTerms = resolve; }));
  await act(async () => fireEvent.click(buy()));
  expect(ports.terms).toHaveBeenCalledOnce();
  expect(ports.checkout).not.toHaveBeenCalled();

  act(() => vi.advanceTimersByTime(1));
  const failedLookup = await page(null);
  await act(async () => view.rerender(failedLookup));
  expect(screen.getByText('Refresh the listing to check the current version before purchasing.')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: /Accept and continue to payment|Checking terms/ }).disabled).toBe(true);
  await act(async () => acceptTerms({ accepted: true }));
  expect(ports.checkout).not.toHaveBeenCalled();

  act(() => vi.advanceTimersByTime(1));
  const successfulLookup = await page([]);
  await act(async () => view.rerender(successfulLookup));
  expect(buy().disabled).toBe(false);
  expect(ports.checkout).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(buy()));
  expect(ports.terms).toHaveBeenCalledTimes(2);
  expect(ports.checkout).toHaveBeenCalledOnce();
});

const retry = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Retry checkout' });
const operatorNotice = 'This purchase requires operator reconciliation. Keep this checkout for recovery.';

const storageMethods = ['getItem', 'setItem', 'removeItem'] as const;
function failStorage(methods: readonly typeof storageMethods[number][]) {
  for (const method of methods) {
    vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error('Storage disabled'); });
  }
}
const storageFailures = Array.from({ length: 8 }, (_, mask) => storageMethods.filter((_, index) => mask & (1 << index)));
const holdCases = [
  ...['freshness', 'operator first', 'terminal first'].flatMap(transition =>
    storageFailures.map(methods => ({ transition, methods }))),
  ...['version', 'buyer', 'late response'].flatMap(transition =>
    [[], storageMethods].map(methods => ({ transition, methods }))),
  { transition: 'renewal after persistence', methods: ['getItem'] as const },
].map(({ transition, methods }, index) => ({ transition, methods, index, storage: methods.join('+') || 'available' }));

it.each(holdCases)(
  'retains the operator hold on the reviewed claim across $transition with storage $storage', async ({ transition, methods, index }) => {
    vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', 'true');
    const buyerId = `hold-buyer-${index}`;
    await switchBuyer(buyerId);
    const rows = [version('v1', 'active'), version('older', 'superseded')];
    const initial = render(await page(rows));
    await act(async () => {});
    fillConsent('Original signer');
    await act(async () => fireEvent.click(buy()));
    requireReturn();

    const route = new URL(returnLink().href).pathname.split('/').at(-1);
    initial.unmount();
    act(() => vi.advanceTimersByTime(1));
    const view = render(await page(rows, { route, current: true }));
    await act(async () => {});
    expect(confirm().disabled).toBe(true);
    fillConsent('Current signer');
    if (transition !== 'renewal after persistence') failStorage(methods);
    let rejectCheckout!: (error: Error) => void;
    ports.checkout.mockReturnValueOnce(new Promise((_, reject) => { rejectCheckout = reject; }));
    await act(async () => fireEvent.click(confirm()));
    expect(ports.checkout).toHaveBeenCalledTimes(2);
    expect(ports.checkout.mock.calls[1][3]).toEqual({ checkoutRequestId: newRequest });

    const reject = () => act(async () => rejectCheckout(refusal('CHECKOUT_OPERATOR_RECONCILIATION_REQUIRED')));
    const requireHold = async (submissions = 2) => {
      await act(async () => fireEvent.click(retry()));
      expect(ports.checkout).toHaveBeenCalledTimes(submissions);
      expect(screen.queryAllByText(operatorNotice)).toHaveLength(1);
      expect(retry().disabled).toBe(true);
      expect(screen.queryByLabelText('Typed full name')).toBeNull();
    };
    const overlapping = transition === 'operator first' || transition === 'terminal first';
    const lateResponse = transition === 'late response' || overlapping;
    if (!lateResponse) {
      await reject();
      await requireHold();
    }

    if (transition === 'version') {
      fireEvent.change(screen.getByLabelText('Version'), { target: { value: 'older' } });
      expect(screen.queryByText(operatorNotice)).toBeNull();
      expect(screen.queryByRole('button', { name: /Accept and|Retry checkout/ })).toBeNull();
      await act(async () => fireEvent.change(screen.getByLabelText('Version'), { target: { value: 'v1' } }));
    } else if (transition === 'buyer') {
      await switchBuyer(`other-${buyerId}`);
      expect(screen.queryByText(operatorNotice)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
      fillConsent('Independent signer');
      expect(buy().disabled).toBe(false);
      await switchBuyer(buyerId);
    } else if (transition === 'renewal after persistence') {
      failStorage(methods);
      await act(async () => useAuthStore.setState({ token: 'synthetic-renewal' }));
    } else {
      const replacePurchase = async () => {
        act(() => vi.advanceTimersByTime(10 * 60_000));
        expect(screen.getByRole('button', { name: 'Refresh current display' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
        const replacement = await page(rows, { current: true });
        await act(async () => view.rerender(replacement));
      };
      await replacePurchase();
      if (overlapping) {
        let rejectRetry!: (error: Error) => void;
        ports.checkout.mockReturnValueOnce(new Promise((_, reject) => { rejectRetry = reject; }));
        await act(async () => fireEvent.click(retry()));
        expect(ports.checkout).toHaveBeenCalledTimes(3);
        expect(ports.checkout.mock.calls[2]).toEqual(ports.checkout.mock.calls[1]);
        const terminal = () => act(async () => rejectRetry(refusal('CHECKOUT_TERMINAL')));
        if (transition === 'terminal first') {
          await terminal();
          expect(screen.queryByText(operatorNotice)).toBeNull();
          await replacePurchase();
          expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
          await reject();
        } else {
          await reject();
          await terminal();
        }
        await requireHold(3);
        await replacePurchase();
        await requireHold(3);
        return;
      }
      if (lateResponse) await reject();
    }
    await requireHold();
  },
);

it.each([false, true])('keeps an unrelated frozen claim retryable after a failed version lookup with storage failure %s', async storageDisabled => {
  vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', 'true');
  const heldBuyer = `held-buyer-${storageDisabled}`;
  const independentBuyer = `independent-buyer-${storageDisabled}`;
  await switchBuyer(heldBuyer);
  const view = render(await page([]));
  await act(async () => {});
  if (storageDisabled) failStorage(storageMethods);
  ports.checkout.mockRejectedValueOnce(refusal('CHECKOUT_OPERATOR_RECONCILIATION_REQUIRED'));
  fillConsent('Held signer');
  await act(async () => fireEvent.click(buy()));
  expect(retry().disabled).toBe(true);

  await switchBuyer(independentBuyer);
  const unknownOutcome = new AxiosError('Synthetic response lost', 'ERR_NETWORK');
  ports.checkout.mockRejectedValue(unknownOutcome);
  fillConsent('Independent signer');
  await act(async () => fireEvent.click(buy()));
  expect(ports.checkout).toHaveBeenCalledTimes(2);
  const frozen = ports.checkout.mock.calls[1];
  expect(frozen[3]).toEqual({ checkoutRequestId: newRequest });

  act(() => vi.advanceTimersByTime(1));
  const failedLookup = await page(null);
  await act(async () => view.rerender(failedLookup));
  await switchBuyer(heldBuyer);
  expect(screen.getAllByText(operatorNotice)).toHaveLength(1);
  expect(retry().disabled).toBe(true);
  await switchBuyer(independentBuyer);
  expect(screen.queryByText(operatorNotice)).toBeNull();
  expect(retry().disabled).toBe(false);
  await act(async () => fireEvent.click(retry()));
  expect(ports.checkout).toHaveBeenCalledTimes(3);
  expect(ports.checkout.mock.calls[2]).toEqual(frozen);
});
