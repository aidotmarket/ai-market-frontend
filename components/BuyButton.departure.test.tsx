// @vitest-environment jsdom
// Isolated component tests for hosted CI. No preview fixtures or live transports.
import React, { Profiler, StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';
import BuyButton from './BuyButton';
import { ToastProvider } from './Toast';
import ListingPurchasePanel from './ListingPurchasePanel';
import ListingReturnOwner from './listings/ListingReturnOwner';
import { checkoutReplayKey, readCheckoutReplay, readDirectCheckoutRefusal } from '@/lib/checkout-replay';
import type { ListingLicenseDetails, ListingVersion } from '@/types';

const mocks = vi.hoisted(() => ({
  state: { user: { id: 'buyer-a' } as { id: string; org_id?: string }, isAuthenticated: true, hydrated: true, isLoading: false, token: 'synthetic' as string | null },
  realToast: false,
  terms: vi.fn(), checkout: vi.fn(), toast: vi.fn(), ownership: vi.fn(), orders: vi.fn(),
  forms: [] as { onAccepted: () => Promise<void>; prefill?: unknown; context?: unknown }[],
}));
vi.mock('@/store/auth', () => ({ useAuthStore: (select?: (s: typeof mocks.state) => unknown) => select ? select(mocks.state) : mocks.state }));
vi.mock('@/api/legal', () => ({ getTermsAcceptanceStatus: mocks.terms }));
vi.mock('@/api/checkout', () => ({ createCheckout: mocks.checkout }));
vi.mock('@/api/listings', () => ({ getListingOwnership: mocks.ownership }));
vi.mock('@/api/orders', () => ({ getMyOrders: mocks.orders }));
vi.mock('@/components/Toast', async importOriginal => {
  const actual = await importOriginal<typeof import('./Toast')>();
  return {
    ...actual,
    useToast: () => {
      const toast = actual.useToast();
      return mocks.realToast ? toast : { toast: mocks.toast };
    },
  };
});
vi.mock('@/components/legal/VersionedTermsCopy', () => ({ useServedTermsVersion: () => null }));
vi.mock('@/components/ListingLicenseDisclosure', () => ({ default: function Proof({ onVerificationChange }: { onVerificationChange?: (ok: boolean) => void }) {
  React.useEffect(() => { onVerificationChange?.(true); }, [onVerificationChange]);
  return null;
} }));
vi.mock('@/components/legal/TermsAcceptanceForm', () => ({ default: (props: typeof mocks.forms[number]) => {
  mocks.forms.push(props);
  return <button onClick={props.onAccepted}>Synthetic modal acceptance</button>;
} }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const props = { listingId: 'listing-a', slug: 'listing', price: 20, pricingType: 'one_time' };
const license: ListingLicenseDetails = {
  code: 'standard', version: '1.0', params: { ai_training: true }, summary: [],
  full_text_url: '/synthetic', download_url: '/synthetic', sha256: 'a'.repeat(64), covenant_sha256: 'b'.repeat(64), rider_sha256: null,
};
function refusal(code = 'OWN_LISTING', status = code === 'OWN_LISTING' ? 400 : 409) {
  const error = new AxiosError('synthetic rejection');
  const detail = { code, message: 'raw provider detail', web_path: '/dashboard/orders/unverified-order' };
  error.response = { status, data: { detail } } as never;
  return error;
}
async function mount(domain: boolean, initial: Partial<React.ComponentProps<typeof BuyButton>> = {}, onRender = () => {}) {
  vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', String(domain));
  const ui = (extra = {}) => (
    <StrictMode>
      <ToastProvider>
        <ListingReturnOwner>
        <Profiler id="purchase" onRender={onRender}>
          <BuyButton {...props} licenseDetails={domain ? license : undefined} {...initial} {...extra} />
        </Profiler>
        </ListingReturnOwner>
      </ToastProvider>
    </StrictMode>
  );
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(ui()); });
  return { ...view, change: async (extra = {}) => { await act(async () => view.rerender(ui(extra))); } };
}
function confirmLicence(name: string, form: Pick<typeof screen, 'getByLabelText'> = screen) {
  for (const [label, value] of [['Typed full name', name], ['Signer title', 'Director'], ['Business legal name', 'Synthetic Ltd'], ['Country', 'GB']]) {
    fireEvent.change(form.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(form.getByLabelText('Confirm licence authority'));
}
async function buy(domain: boolean, name = 'Synthetic Buyer') {
  const hasLicence = !!screen.queryByLabelText('Typed full name');
  if (hasLicence) confirmLicence(name);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: hasLicence || domain ? /Accept and (continue|check checkout)/ : /Buy Now/ })));
}
beforeEach(() => {
  sessionStorage.clear();
  mocks.realToast = false;
  mocks.state = { user: { id: 'buyer-a' }, isAuthenticated: true, hydrated: true, isLoading: false, token: 'synthetic' };
  mocks.forms.length = 0;
  mocks.terms.mockResolvedValue({ accepted: true });
  mocks.ownership.mockResolvedValue(false);
  mocks.orders.mockResolvedValue([]);
  vi.stubEnv('NEXT_PUBLIC_TERMS_GATE_ENFORCE', 'true');
  vi.stubGlobal('crypto', { randomUUID: vi.fn(() => '00000000-0000-4000-8000-000000000001') });
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected transport'); }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const version = { versionId: 'v1', licenseDetails: license };
const directKey = checkoutReplayKey('buyer-a', props.listingId, version.versionId);
const freshId = '00000000-0000-4000-8000-000000000002';
const reviewAfterPurchases = async () => {
  await act(async () => fireEvent.click(screen.getByRole('button', { name: /I checked My Purchases/ })));
};
const versions: ListingVersion[] = [
  { version_id: 'v1', version_label: 'v1', published_at: '2026-06-02', object_count: 1, total_size_bytes: 10, status: 'active' },
  { version_id: 'v0', version_label: 'v0', published_at: '2026-06-01', object_count: 1, total_size_bytes: 10, status: 'superseded' },
];
const directRefusals = [
  ['STALE_ORDER_NEEDS_RECONCILIATION', /An earlier order needs to be checked/, 'My Purchases', '/dashboard/orders'],
  ['CHECKOUT_ALREADY_IN_PROGRESS', /A checkout is already in progress/, 'My Purchases', '/dashboard/orders'],
  ['CHECKOUT_REVIEW_REQUIRED', /review the current terms/i, 'Review the current listing', '/listings/listing'],
] as const;

describe.each([false, true])('direct checkout refusals, domain=%s', domain => {
  it.each(directRefusals)('announces %s once immediately and after remount with ToastProvider', async (code, message, label, href) => {
    mocks.realToast = true;
    mocks.checkout.mockRejectedValueOnce(refusal(code));
    const first = await mount(domain, version);
    await buy(domain);
    const assertGuidance = () => {
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(screen.getByRole('alert').textContent).toMatch(message);
      expect(screen.getByRole('link', { name: label }).getAttribute('href')).toBe(href);
      expect(screen.queryByRole('button', { name: 'Dismiss notification' })).toBeNull();
      expect(screen.getByRole('alert').textContent).not.toMatch(/raw provider detail|charged|retry/i);
      expect(screen.queryByRole('link', { name: 'View purchase' })).toBeNull();
      expect(screen.queryByRole('button', { name: /Retry checkout|Accept and continue/ })).toBeNull();
    };
    assertGuidance();
    expect(sessionStorage.getItem(directKey)).toBeNull();
    first.unmount();
    await mount(domain, version);
    assertGuidance();
    expect(mocks.checkout).toHaveBeenCalledOnce();
  });

  describe.each(['BuyButton', 'ListingPurchasePanel'] as const)('%s version selection', entry => {
    it.each(directRefusals)('requires fresh consent after a late %s with unchanged licence hashes', async (code, message, label, href) => {
      const pending = deferred<never>();
      mocks.checkout.mockReturnValueOnce(pending.promise);
      let select: (active: boolean) => Promise<void>;
      if (entry === 'BuyButton') {
        const view = await mount(domain, version);
        select = active => view.change(active ? {} : { versionId: undefined, disabledReason: 'Superseded' });
      } else {
        vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', String(domain));
        await act(async () => {
          render(<StrictMode><ListingReturnOwner><ListingPurchasePanel {...props} versions={versions} accessWindowDays={null} licenseDetails={license} /></ListingReturnOwner></StrictMode>);
        });
        select = async active => {
          await act(async () => fireEvent.change(screen.getByLabelText('Version'), { target: { value: active ? 'v1' : 'v0' } }));
        };
      }

      await buy(domain);
      expect(mocks.checkout).toHaveBeenCalledOnce();
      expect(mocks.checkout.mock.calls[0][1]).toBe('v1');
      await select(false);
      await act(async () => pending.reject(refusal(code)));
      expect(screen.getByRole('alert').textContent).toMatch(message);
      await select(true);

      expect(screen.getByRole('alert').textContent).toMatch(message);
      expect(screen.getByRole('link', { name: label }).getAttribute('href')).toBe(href);
      expect(screen.queryByRole('button', { name: /Retry checkout|Accept and continue/ })).toBeNull();
      expect(sessionStorage.getItem(directKey)).toBeNull();
      expect(mocks.toast).not.toHaveBeenCalled();
      expect(mocks.checkout).toHaveBeenCalledOnce();

      if (code === 'CHECKOUT_REVIEW_REQUIRED') {
        cleanup();
        await mount(domain, version);
      } else {
        await reviewAfterPurchases();
      }
      for (const label of ['Typed full name', 'Signer title', 'Business legal name', 'Country']) {
        expect(screen.getByLabelText<HTMLInputElement>(label).value).toBe('');
      }
      expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Confirm licence authority' }).checked).toBe(false);
      const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and check checkout' });
      expect(submit.disabled).toBe(true);
      fireEvent.click(submit);
      expect(mocks.checkout).toHaveBeenCalledOnce();

      vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
      mocks.checkout.mockResolvedValueOnce({ checkout_url: 'invalid' });
      await buy(domain, 'Synthetic New Signer');
      expect(mocks.checkout).toHaveBeenCalledTimes(2);
      expect(mocks.checkout.mock.calls[1][2]).toMatchObject({
        typed_name: 'Synthetic New Signer', accept_license_sha256: license.sha256,
        accept_covenant_sha256: license.covenant_sha256,
      });
      if (domain) expect(mocks.checkout.mock.calls[1][3]).toEqual({ checkoutRequestId: freshId });
    });
  });

  it('keeps the fresh review and its saved notice when an older version refuses', async () => {
    const old = deferred<never>();
    const newer = deferred<never>();
    mocks.checkout.mockReturnValueOnce(old.promise).mockReturnValueOnce(newer.promise);
    const view = await mount(domain, version);
    await buy(domain);
    await view.change({ versionId: 'v2' });
    vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
    await buy(domain, 'Synthetic New Signer');
    expect(mocks.checkout).toHaveBeenCalledTimes(2);
    await act(async () => newer.reject(refusal('CHECKOUT_ALREADY_IN_PROGRESS')));
    await reviewAfterPurchases();
    fireEvent.change(screen.getByLabelText('Typed full name'), { target: { value: 'Fresh review' } });

    await act(async () => old.reject(refusal('CHECKOUT_REVIEW_REQUIRED')));
    expect(screen.getByRole('alert').textContent).toMatch(/A checkout is already in progress/);
    expect(screen.getByLabelText<HTMLInputElement>('Typed full name').value).toBe('Fresh review');
    expect(readDirectCheckoutRefusal(checkoutReplayKey('buyer-a', props.listingId))).toBe('CHECKOUT_ALREADY_IN_PROGRESS');
    expect(sessionStorage.getItem(directKey)).toBeNull();
    expect(mocks.checkout).toHaveBeenCalledTimes(2);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it.each(['version', 'buyer', 'listing', 'handoff'] as const)('leaves a newer %s submission pending when an older direct request refuses', async scope => {
    const old = deferred<never>();
    const newer = deferred<never>();
    mocks.checkout.mockReturnValueOnce(old.promise).mockReturnValueOnce(newer.promise);
    const view = await mount(domain, version);
    await buy(domain);

    const buyerId = scope === 'buyer' ? 'buyer-b' : 'buyer-a';
    const listingId = scope === 'listing' ? 'listing-b' : props.listingId;
    const versionId = scope === 'version' ? 'v2' : version.versionId;
    const handoffToken = scope === 'handoff' ? 'a'.repeat(43) : undefined;
    mocks.state.user = { id: buyerId };
    await view.change({ listingId, versionId, checkoutContext: handoffToken ? { handoffToken } : undefined });
    vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
    await buy(domain, 'Synthetic New Signer');
    const newerKey = checkoutReplayKey(buyerId, listingId, versionId, handoffToken);
    const saved = sessionStorage.getItem(newerKey);
    if (domain) expect(saved).toContain('Synthetic New Signer');

    await act(async () => old.reject(refusal('CHECKOUT_REVIEW_REQUIRED')));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Opening Stripe|Checking checkout/ }).disabled).toBe(true);
    expect(sessionStorage.getItem(directKey)).toBeNull();
    expect(sessionStorage.getItem(newerKey)).toBe(saved);
    expect(mocks.checkout).toHaveBeenCalledTimes(2);
    expect(mocks.toast).not.toHaveBeenCalled();

    await act(async () => newer.reject(new Error('synthetic unknown outcome')));
    if (domain) {
      mocks.checkout.mockResolvedValueOnce({ checkout_url: 'invalid' });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' })));
      expect(mocks.checkout.mock.calls[2]).toEqual(mocks.checkout.mock.calls[1]);
    } else {
      expect(screen.getByLabelText<HTMLInputElement>('Typed full name').value).toBe('Synthetic New Signer');
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and continue to payment' }).disabled).toBe(false);
    }
  });

  it.each(['v1', 'v2'])('requires fresh confirmation when the current listing selects %s', async versionId => {
    mocks.checkout.mockRejectedValueOnce(refusal('CHECKOUT_REVIEW_REQUIRED'))
      .mockResolvedValueOnce({ checkout_url: 'https://checkout.stripe.com/c/pay/synthetic' });
    const first = await mount(domain, version);
    await buy(domain);
    expect(screen.getByRole('link', { name: 'Review the current listing' }).getAttribute('href')).toBe('/listings/listing');
    first.unmount();
    // The order list can still report a resolved unpaid order as created.
    mocks.orders.mockResolvedValue([{ id: 'old-order', listing_id: props.listingId, status: 'created' }]);
    await mount(domain, { ...version, versionId });
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Confirm licence authority' }).checked).toBe(false);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Accept and check checkout/ }).disabled).toBe(true);
    expect(mocks.checkout).toHaveBeenCalledOnce();
    vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
    await buy(domain, 'Synthetic New Signer');
    expect(mocks.checkout.mock.calls[1].slice(0, 3)).toEqual([
      props.listingId, versionId, { ...mocks.checkout.mock.calls[0][2], typed_name: 'Synthetic New Signer' },
    ]);
    if (domain) expect(mocks.checkout.mock.calls[1][3]).toEqual({ checkoutRequestId: freshId });
  });

  it.each(['absent', 'created'])('requires a listing return after token renewal with a %s purchase result', async result => {
    mocks.realToast = true;
    mocks.checkout.mockRejectedValueOnce(refusal('CHECKOUT_REVIEW_REQUIRED'))
      .mockResolvedValueOnce({ checkout_url: 'https://checkout.stripe.com/c/pay/synthetic' });
    const mounted = await mount(domain, version);
    await buy(domain);

    const assertReturnRequired = () => {
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(screen.getByRole('link', { name: 'Review the current listing' }).getAttribute('href')).toBe('/listings/listing');
      expect(screen.queryByLabelText('Typed full name')).toBeNull();
      expect(screen.queryByRole('checkbox', { name: 'Confirm licence authority' })).toBeNull();
      expect(screen.queryByRole('button', { name: /Accept and|Buy Now|Retry checkout/ })).toBeNull();
      expect(mocks.checkout).toHaveBeenCalledOnce();
    };
    assertReturnRequired();

    const orders = result === 'created' ? [{ id: 'old-order', listing_id: props.listingId, status: 'created' }] : [];
    const replacement = deferred<typeof orders>();
    mocks.orders.mockClear();
    mocks.orders.mockReturnValueOnce(replacement.promise).mockResolvedValue(orders);
    mocks.state.token = 'synthetic-renewal';
    await mounted.change();
    expect(mocks.orders).toHaveBeenCalledExactlyOnceWith({ limit: 100, offset: 0 });
    assertReturnRequired();
    await act(async () => replacement.resolve(orders));
    assertReturnRequired();

    mounted.unmount();
    await mount(domain, { ...version, price: 25 });
    const confirmButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and check checkout' });
    expect(screen.getByLabelText<HTMLInputElement>('Typed full name').value).toBe('');
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Confirm licence authority' }).checked).toBe(false);
    expect(confirmButton.disabled).toBe(true);
    fireEvent.click(confirmButton);
    expect(mocks.checkout).toHaveBeenCalledOnce();

    vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
    await buy(domain, 'Synthetic New Signer');
    expect(mocks.checkout).toHaveBeenCalledTimes(2);
    expect(mocks.checkout.mock.calls[1].slice(0, 3)).toEqual([
      props.listingId, version.versionId, { ...mocks.checkout.mock.calls[0][2], typed_name: 'Synthetic New Signer' },
    ]);
    if (domain) {
      expect(mocks.checkout.mock.calls[1][3]).toEqual({ checkoutRequestId: freshId });
      expect(mocks.checkout.mock.calls[1][3]).not.toEqual(mocks.checkout.mock.calls[0][3]);
    }
  });

  it('discards a pending confirmation if the price changes during fresh review', async () => {
    const terms = deferred<{ accepted: boolean }>();
    mocks.terms.mockResolvedValueOnce({ accepted: true }).mockReturnValueOnce(terms.promise);
    mocks.checkout.mockRejectedValueOnce(refusal('CHECKOUT_REVIEW_REQUIRED'))
      .mockResolvedValueOnce({ checkout_url: 'https://checkout.stripe.com/c/pay/synthetic' });
    const first = await mount(domain, version);
    await buy(domain);
    first.unmount();
    const returned = await mount(domain, version);
    await buy(domain);
    await returned.change({ price: 25 });
    await act(async () => terms.resolve({ accepted: true }));
    expect(mocks.checkout).toHaveBeenCalledOnce();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Confirm licence authority' }).checked).toBe(false);
    vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
    await buy(domain);
    expect(mocks.checkout).toHaveBeenCalledTimes(2);
  });

  it.each(['STALE_ORDER_NEEDS_RECONCILIATION', 'CHECKOUT_ALREADY_IN_PROGRESS'])('can check admission again after %s with fresh consent', async code => {
    mocks.checkout.mockRejectedValueOnce(refusal(code)).mockRejectedValueOnce(refusal(code))
      .mockResolvedValueOnce({ checkout_url: 'https://checkout.stripe.com/c/pay/synthetic' });
    const first = await mount(domain, version);
    await buy(domain);
    first.unmount();
    mocks.orders.mockResolvedValue([{ id: 'old-order', listing_id: props.listingId, status: 'created' }]);
    await mount(domain, version);
    expect(screen.getByRole('link', { name: 'My Purchases' })).toBeTruthy();
    await reviewAfterPurchases();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Confirm licence authority' }).checked).toBe(false);
    expect(mocks.checkout).toHaveBeenCalledOnce();
    vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
    await buy(domain);
    expect(screen.getByRole('link', { name: 'My Purchases' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Retry checkout|Accept and check checkout/ })).toBeNull();
    await reviewAfterPurchases();
    vi.mocked(crypto.randomUUID).mockReturnValueOnce('00000000-0000-4000-8000-000000000003');
    await buy(domain, 'Synthetic New Signer');
    expect(mocks.checkout).toHaveBeenCalledTimes(3);
    expect(mocks.checkout.mock.calls[2][2].typed_name).toBe('Synthetic New Signer');
  });

  it('keeps an existing delivered purchase protected when a created order is also listed', async () => {
    mocks.checkout.mockRejectedValueOnce(refusal('CHECKOUT_ALREADY_IN_PROGRESS'));
    const first = await mount(domain, version);
    await buy(domain);
    first.unmount();
    mocks.orders.mockResolvedValue([
      { id: 'old-order', listing_id: props.listingId, status: 'created' },
      { id: 'delivered-order', listing_id: props.listingId, status: 'delivered' },
    ]);
    await mount(domain, version);
    expect(screen.getByRole('link', { name: 'Access Data' }).getAttribute('href')).toBe('/dashboard/orders/delivered-order');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(readDirectCheckoutRefusal(checkoutReplayKey('buyer-a', props.listingId))).toBeUndefined();
    expect(screen.queryByRole('button', { name: /I checked My Purchases|Retry checkout|Accept and/ })).toBeNull();
    expect(mocks.checkout).toHaveBeenCalledOnce();
  });

  it('preserves the auth refresh message and the usual ACTIVE_ORDER link', async () => {
    mocks.checkout.mockRejectedValueOnce(refusal('RECENT_LOGIN_REQUIRED', 403))
      .mockRejectedValueOnce(refusal('ACTIVE_ORDER'));
    await mount(domain, version);
    await buy(domain);
    expect(screen.getByRole('alert').textContent).toBe('Please refresh the page and try again.');
    if (domain) {
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' })));
    } else {
      await act(async () => fireEvent.click(screen.getByRole('button', { name: /Accept and continue/ })));
    }
    expect(screen.getByRole('alert').textContent).toMatch(/You already have an order/);
    expect(screen.getByRole('link', { name: 'My Purchases' }).getAttribute('href')).toBe('/dashboard/orders');
    expect(screen.queryByRole('button', { name: /I checked My Purchases/ })).toBeNull();
  });
});

it('handles a canonical refusal without licence fields and ignores the earlier visit after departure', async () => {
  const old = deferred<never>();
  const current = deferred<never>();
  mocks.checkout.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  const first = await mount(false);
  await buy(false);
  first.unmount();
  await mount(false);
  await buy(false);
  await act(async () => old.reject(refusal('CHECKOUT_REVIEW_REQUIRED')));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(mocks.toast).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Opening Stripe…' }).disabled).toBe(true);
  await act(async () => current.reject(refusal('CHECKOUT_ALREADY_IN_PROGRESS')));
  expect(screen.getByRole('link', { name: 'My Purchases' }).getAttribute('href')).toBe('/dashboard/orders');
  expect(screen.queryByRole('button', { name: /Buy Now/ })).toBeNull();
  await reviewAfterPurchases();
  expect(mocks.checkout).toHaveBeenCalledTimes(2);
  mocks.checkout.mockRejectedValueOnce(refusal('CHECKOUT_ALREADY_IN_PROGRESS'));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check checkout' })));
  expect(mocks.checkout).toHaveBeenCalledTimes(3);
  expect(screen.getByRole('link', { name: 'My Purchases' })).toBeTruthy();
});

it.each([false, true])('retires refused domain consent after unmount, already returned=%s', async alreadyReturned => {
  const old = deferred<never>();
  mocks.checkout.mockReturnValueOnce(old.promise);
  const first = await mount(true, version);
  await buy(true);
  first.unmount();
  if (alreadyReturned) {
    await mount(true, { ...version, licenseDetails: undefined });
    expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
  }
  await act(async () => old.reject(refusal('STALE_ORDER_NEEDS_RECONCILIATION')));
  if (!alreadyReturned) await mount(true, version);
  expect(screen.getByRole('link', { name: 'My Purchases' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(sessionStorage.getItem(directKey)).toBeNull();
  expect(mocks.toast).not.toHaveBeenCalled();
});

it.each(['CHECKOUT_REVIEW_REQUIRED', 'CHECKOUT_OPERATOR_RECONCILIATION_REQUIRED'])('preserves a newer domain claim when the previous request reports %s late', async code => {
  mocks.state.user.id = `newer-claim-${code}`;
  const key = checkoutReplayKey(mocks.state.user.id, props.listingId, version.versionId);
  const old = deferred<never>();
  const current = deferred<never>();
  mocks.checkout.mockReturnValueOnce(old.promise)
    .mockRejectedValueOnce(refusal('CHECKOUT_ALREADY_IN_PROGRESS'))
    .mockReturnValueOnce(current.promise);
  const first = await mount(true, version);
  await buy(true, 'Older signer');
  first.unmount();
  const next = await mount(true, version);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' })));
  expect(mocks.checkout.mock.calls[1]).toEqual(mocks.checkout.mock.calls[0]);
  await reviewAfterPurchases();
  vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
  await buy(true);
  const saved = sessionStorage.getItem(key);
  expect(JSON.parse(saved!).checkoutRequestId).toBe(freshId);
  await act(async () => old.reject(refusal(code)));
  expect(sessionStorage.getItem(key)).toBe(saved);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Checking checkout…' }).disabled).toBe(true);
  expect(mocks.toast).not.toHaveBeenCalled();
  await act(async () => current.reject(new Error('synthetic unknown outcome')));
  const retry = screen.getByRole<HTMLButtonElement>('button', { name: 'Retry checkout' });
  expect(retry.disabled).toBe(false);
  mocks.checkout.mockRejectedValueOnce(new Error('synthetic unknown outcome'));
  await act(async () => fireEvent.click(retry));
  expect(mocks.checkout.mock.calls[3]).toEqual(mocks.checkout.mock.calls[2]);
  if (code === 'CHECKOUT_OPERATOR_RECONCILIATION_REQUIRED') {
    mocks.checkout.mockRejectedValueOnce(refusal('CHECKOUT_TERMINAL'));
    await act(async () => fireEvent.click(retry));
    next.unmount();
    await mount(true, version);
    expect(readCheckoutReplay(key, false)).toEqual({
      acceptance: mocks.checkout.mock.calls[0][2], ...mocks.checkout.mock.calls[0][3],
    });
    const heldRetry = screen.getByRole<HTMLButtonElement>('button', { name: 'Retry checkout' });
    expect(heldRetry.disabled).toBe(true);
    fireEvent.click(heldRetry);
    expect(mocks.checkout).toHaveBeenCalledTimes(5);
  }
});

it('keeps the previous notice when a fresh domain request finds an active order after departure', async () => {
  const current = deferred<never>();
  mocks.checkout.mockRejectedValueOnce(refusal('STALE_ORDER_NEEDS_RECONCILIATION')).mockReturnValueOnce(current.promise);
  const first = await mount(true, version);
  await buy(true);
  await reviewAfterPurchases();
  vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
  await buy(true);
  first.unmount();
  await mount(true, version);
  expect(screen.getByRole('button', { name: 'Retry checkout' })).toBeTruthy();
  await act(async () => current.reject(refusal('ACTIVE_ORDER')));
  expect(sessionStorage.getItem(directKey)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(screen.getByRole('link', { name: 'My Purchases' })).toBeTruthy();
  expect(mocks.toast).not.toHaveBeenCalled();
});

function disableSessionStorage() {
  for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
    vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error('Storage disabled'); });
  }
}

const listingKey = () => checkoutReplayKey(mocks.state.user.id, props.listingId);
const purchaseCheckButton = () => screen.getByRole<HTMLButtonElement>('button', { name: /I checked My Purchases/ });

describe.each([false, true])('refusal recovery across visits, domain=%s', domain => {
  describe.each([false, true])('session storage enabled=%s', storage => {
    beforeEach(() => { if (!storage) disableSessionStorage(); });

    it.each(['older first', 'newer first'])('keeps the newer refusal across remounts (%s)', async order => {
      mocks.state.user.id = `race-${domain}-${storage}-${order}`;
      const older = deferred<never>();
      const newer = deferred<never>();
      mocks.checkout.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
      const first = await mount(domain, version);
      await buy(domain);
      first.unmount();
      const second = await mount(domain, { ...version, versionId: 'v2' });
      vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
      await buy(domain, 'New signer');
      expect(mocks.checkout.mock.calls.map(call => call[1])).toEqual(['v1', 'v2']);
      if (domain) expect(mocks.checkout.mock.calls[0][3]).not.toEqual(mocks.checkout.mock.calls[1][3]);

      const settleOlder = () => act(async () => older.reject(refusal('CHECKOUT_REVIEW_REQUIRED')));
      const settleNewer = () => act(async () => newer.reject(refusal('CHECKOUT_ALREADY_IN_PROGRESS')));
      if (order === 'older first') {
        await settleOlder();
        expect(screen.queryByRole('alert')).toBeNull();
        await settleNewer();
      } else {
        await settleNewer();
        await settleOlder();
      }

      if (domain && storage) {
        expect(sessionStorage.getItem(checkoutReplayKey(mocks.state.user.id, props.listingId, 'v1'))).toBeNull();
        expect(sessionStorage.getItem(checkoutReplayKey(mocks.state.user.id, props.listingId, 'v2'))).toBeNull();
      }
      expect(readDirectCheckoutRefusal(listingKey())).toBe('CHECKOUT_ALREADY_IN_PROGRESS');
      second.unmount();
      await mount(domain, { ...version, versionId: 'v2' });
      expect(screen.getByRole('alert').textContent).toMatch(/A checkout is already in progress/);
      expect(screen.getByRole('link', { name: 'My Purchases' })).toBeTruthy();
      expect(screen.queryByLabelText('Typed full name')).toBeNull();
      expect(mocks.checkout).toHaveBeenCalledTimes(2);
    });

    it.each(['older first', 'retry first'])('preserves a successful checkout retry over a departed refusal (%s)', async order => {
      mocks.state.user.id = `success-${domain}-${storage}-${order}`;
      const older = deferred<never>();
      const retry = deferred<{ checkout_url: string }>();
      mocks.checkout.mockReturnValueOnce(older.promise)
        .mockRejectedValueOnce(refusal('CHECKOUT_ALREADY_IN_PROGRESS'))
        .mockReturnValueOnce(retry.promise);
      const first = await mount(domain, version);
      await buy(domain);
      first.unmount();
      const second = await mount(domain, { ...version, versionId: 'v2' });
      vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
      await buy(domain);
      await reviewAfterPurchases();
      vi.mocked(crypto.randomUUID).mockReturnValueOnce('00000000-0000-4000-8000-000000000003');
      await buy(domain, 'Fresh signer');

      const settleOlder = () => act(async () => older.reject(refusal('CHECKOUT_REVIEW_REQUIRED')));
      const settleRetry = () => act(async () => retry.resolve({ checkout_url: 'https://checkout.stripe.com/c/pay/synthetic' }));
      if (order === 'older first') {
        await settleOlder();
        expect(screen.getByRole('link', { name: 'My Purchases' })).toBeTruthy();
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Checking checkout…' }).disabled).toBe(true);
        await settleRetry();
      } else {
        await settleRetry();
        await settleOlder();
      }
      expect(readDirectCheckoutRefusal(listingKey())).toBeUndefined();
      expect(mocks.checkout).toHaveBeenCalledTimes(3);
      expect(mocks.toast).not.toHaveBeenCalled();
      second.unmount();
      await mount(domain, { ...version, versionId: 'v2' });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
      expect(screen.getByLabelText<HTMLInputElement>('Typed full name').value).toBe('');
    });

    it('shows a departed refusal on a mounted different version and scopes it to this buyer and listing', async () => {
      mocks.state.user.id = `late-${domain}-${storage}`;
      const buyer = mocks.state.user;
      const older = deferred<never>();
      mocks.checkout.mockReturnValueOnce(older.promise);
      const first = await mount(domain, version);
      await buy(domain);
      first.unmount();
      const second = await mount(domain, { ...version, versionId: 'v2' });
      fireEvent.change(screen.getByLabelText('Typed full name'), { target: { value: 'Unsubmitted review' } });
      await act(async () => older.reject(refusal('CHECKOUT_ALREADY_IN_PROGRESS')));
      expect(screen.getByRole('link', { name: 'My Purchases' })).toBeTruthy();
      expect(screen.queryByLabelText('Typed full name')).toBeNull();

      await second.change({ listingId: 'listing-other' });
      expect(screen.queryByRole('alert')).toBeNull();
      mocks.state.user = { id: 'buyer-other' };
      await second.change();
      expect(screen.queryByRole('alert')).toBeNull();
      mocks.state.user = buyer;
      await second.change();
      expect(screen.getByRole('link', { name: 'My Purchases' })).toBeTruthy();
      await reviewAfterPurchases();
      expect(screen.getByLabelText<HTMLInputElement>('Typed full name').value).toBe('');
    });

    it.each([false, true])('blocks pending and repeatedly failed explicit checks until success (existing purchase=%s)', async existing => {
      mocks.state.user.id = `check-${domain}-${storage}-${existing}`;
      mocks.checkout.mockRejectedValueOnce(refusal('CHECKOUT_ALREADY_IN_PROGRESS'));
      const first = await mount(domain, version);
      await buy(domain);
      const pending = deferred<never>();
      mocks.orders.mockReturnValueOnce(pending.promise);
      await reviewAfterPurchases();
      expect(screen.getByRole('link', { name: 'My Purchases' })).toBeTruthy();
      expect(screen.queryByLabelText('Typed full name')).toBeNull();
      expect(purchaseCheckButton().disabled).toBe(true);
      await first.change({ versionId: undefined, disabledReason: 'Superseded' });
      await first.change();
      expect(purchaseCheckButton().disabled).toBe(true);
      await act(async () => pending.reject(new Error('synthetic lookup failure')));
      expect(purchaseCheckButton().disabled).toBe(false);
      expect(screen.getByRole('alert').textContent).toMatch(/couldn’t check your purchases/);
      expect(screen.queryByLabelText('Typed full name')).toBeNull();

      first.unmount();
      const second = await mount(domain, { ...version, versionId: 'v2' });
      expect(screen.queryByLabelText('Typed full name')).toBeNull();
      mocks.orders.mockRejectedValueOnce(new Error('synthetic lookup failure again'));
      await reviewAfterPurchases();
      expect(purchaseCheckButton().disabled).toBe(false);
      await second.change({ versionId: undefined, disabledReason: 'Superseded' });
      expect(screen.getByRole('link', { name: 'My Purchases' })).toBeTruthy();
      await second.change();
      expect(screen.queryByLabelText('Typed full name')).toBeNull();

      const departedCheck = deferred<[]>();
      mocks.orders.mockReturnValueOnce(departedCheck.promise);
      await reviewAfterPurchases();
      expect(purchaseCheckButton().disabled).toBe(true);
      second.unmount();
      await mount(domain, version);
      await act(async () => departedCheck.resolve([]));
      expect(screen.queryByLabelText('Typed full name')).toBeNull();
      expect(purchaseCheckButton().disabled).toBe(false);

      const successful = deferred<{ id: string; listing_id: string; status: string }[]>();
      mocks.orders.mockReturnValueOnce(successful.promise);
      await reviewAfterPurchases();
      expect(purchaseCheckButton().disabled).toBe(true);
      expect(mocks.checkout).toHaveBeenCalledOnce();
      await act(async () => successful.resolve([
        { id: 'created-order', listing_id: props.listingId, status: 'created' },
        ...(existing ? [{ id: 'paid-order', listing_id: props.listingId, status: 'delivered' }] : []),
      ]));
      if (existing) {
        expect(screen.getByRole('link', { name: 'Access Data' }).getAttribute('href')).toBe('/dashboard/orders/paid-order');
        expect(screen.queryByRole('alert')).toBeNull();
        expect(readDirectCheckoutRefusal(listingKey())).toBeUndefined();
        expect(screen.queryByLabelText('Typed full name')).toBeNull();
        expect(mocks.checkout).toHaveBeenCalledOnce();
      } else {
        expect(screen.getByLabelText<HTMLInputElement>('Typed full name').value).toBe('');
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and check checkout' }).disabled).toBe(true);
        vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
        mocks.checkout.mockResolvedValueOnce({ checkout_url: 'invalid' });
        await buy(domain, 'New signer after check');
        expect(mocks.checkout).toHaveBeenCalledTimes(2);
        if (domain) expect(mocks.checkout.mock.calls[1][3]).toEqual({ checkoutRequestId: freshId });
      }
    });
  });

  it('consolidates ACTIVE_ORDER after fresh review and retains guidance on return', async () => {
    mocks.realToast = true;
    const activeOrder = refusal('ACTIVE_ORDER');
    if (!domain) activeOrder.response = { status: 400, data: {
      detail: 'You already have an active order for this listing (#SYNTHETIC-123)',
    } } as never;
    mocks.checkout.mockRejectedValueOnce(refusal('STALE_ORDER_NEEDS_RECONCILIATION')).mockRejectedValueOnce(activeOrder);
    const first = await mount(domain, version);
    await buy(domain);
    await reviewAfterPurchases();
    vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
    await buy(domain);
    const assertNotice = () => {
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(screen.getByRole('alert').textContent).toContain('You already have an order for this listing. View it in My Purchases.');
      expect(screen.getByRole('link', { name: 'My Purchases' }).getAttribute('href')).toBe('/dashboard/orders');
      expect(screen.queryByRole('button', { name: 'Dismiss notification' })).toBeNull();
      expect(screen.queryByText(/SYNTHETIC-123|raw provider detail|synthetic rejection/)).toBeNull();
      expect(readDirectCheckoutRefusal(listingKey())).toBe('ACTIVE_ORDER');
    };
    assertNotice();
    expect(screen.queryByRole('button', { name: /Accept and|Retry checkout/ })).toBeNull();
    first.unmount();
    await mount(domain, version);
    assertNotice();
    expect(mocks.checkout).toHaveBeenCalledTimes(2);
  });
});

function purchasePage(offset: number, includeCreated = false) {
  const page = Array.from({ length: 100 }, (_, index) => ({
    id: `other-${offset + index}`, status: 'paid', listing_id: 'other-listing',
  }));
  if (includeCreated) page[0] = { id: 'new-created', status: 'created', listing_id: props.listingId };
  return page;
}

const checkOffsets = () => mocks.orders.mock.calls.map(([page]) => page.offset);

describe.each([false, true])('direct scoped purchase rechecks, domain=%s', domain => {
  it.each(['buyer switch', 'buyer switch after re-review', 'sign-out', 'unavailable identity'] as const)(
    'clears fresh licence consent on %s with unchanged licence hashes', async transition => {
      mocks.realToast = true;
      const afterReview = transition === 'buyer switch after re-review';
      const view = await mount(domain, version);
      if (afterReview) {
        mocks.checkout.mockRejectedValueOnce(refusal('CHECKOUT_ALREADY_IN_PROGRESS'))
          .mockResolvedValueOnce({ checkout_url: 'https://checkout.stripe.com/c/pay/synthetic' });
        await buy(domain);
        await reviewAfterPurchases();
        await buy(domain, 'Buyer A confirmed after review');
        expect(readDirectCheckoutRefusal(listingKey())).toBeUndefined();
        // Refresh the purchase result in place so the cleared notice is no longer active.
        mocks.state.token = 'synthetic-renewal';
        await view.change();
      } else {
        confirmLicence('Buyer A confirmed');
      }

      const submit = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and continue to payment' });
      const authority = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Confirm licence authority' });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(authority().checked).toBe(true);
      expect(submit().disabled).toBe(false);
      const checkoutCount = mocks.checkout.mock.calls.length;
      mocks.orders.mockClear();

      if (transition === 'sign-out') {
        mocks.state.isAuthenticated = false;
        await view.change();
        expect(screen.queryByLabelText('Typed full name')).toBeNull();
        mocks.state.isAuthenticated = true;
      } else if (transition === 'unavailable identity') {
        mocks.state.user = { id: '' };
        await view.change();
        mocks.state.user = { id: 'buyer-a' };
      } else {
        mocks.state.user = { id: 'buyer-b' };
      }
      await view.change();
      expect(checkOffsets()).toEqual([0]);
      expect(screen.queryByRole('alert')).toBeNull();
      for (const label of ['Typed full name', 'Signer title', 'Business legal name', 'Country']) {
        expect(screen.getByLabelText<HTMLInputElement>(label).value).toBe('');
      }
      expect(authority().checked).toBe(false);
      expect(submit().disabled).toBe(true);
      fireEvent.click(submit());
      expect(mocks.checkout).toHaveBeenCalledTimes(checkoutCount);

      vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
      mocks.checkout.mockRejectedValueOnce(refusal('CHECKOUT_ALREADY_IN_PROGRESS'));
      await buy(domain, 'Newly confirmed signer');
      expect(mocks.checkout).toHaveBeenCalledTimes(checkoutCount + 1);
      expect(mocks.checkout.mock.calls.at(-1)?.[2]).toMatchObject({ typed_name: 'Newly confirmed signer', authority_confirmed: true });
    },
  );
  it.each(['absent', 'created', 'paid'])('keeps pages with incomplete results blocked until a verified %s result', async result => {
    mocks.checkout.mockRejectedValueOnce(refusal('CHECKOUT_ALREADY_IN_PROGRESS'));
    await mount(domain, version);
    await buy(domain);

    const assertBlocked = () => {
      expect(screen.getByRole('link', { name: 'My Purchases' })).toBeTruthy();
      expect(screen.queryByRole('link', { name: /View purchase|Access Data/ })).toBeNull();
      expect(screen.queryByLabelText('Typed full name')).toBeNull();
      expect(screen.queryByRole('button', { name: /Retry checkout|Accept and|Check checkout/ })).toBeNull();
      expect(mocks.checkout).toHaveBeenCalledOnce();
    };

    mocks.orders.mockClear();
    mocks.orders.mockResolvedValueOnce(purchasePage(0, true))
      .mockRejectedValueOnce(new Error('raw page 2 error'));
    await reviewAfterPurchases();
    expect(checkOffsets()).toEqual([0, 100]);
    expect(screen.getByRole('alert').textContent).toContain('We couldn’t check your purchases.');
    expect(screen.queryByText(/raw page 2 error/)).toBeNull();
    assertBlocked();

    mocks.orders.mockClear();
    for (let offset = 0; offset < 2000; offset += 100) {
      mocks.orders.mockResolvedValueOnce(purchasePage(offset, offset === 0));
    }
    await reviewAfterPurchases();
    expect(checkOffsets()).toEqual(Array.from({ length: 20 }, (_, page) => page * 100));
    expect(screen.getByRole('alert').textContent).toContain('We couldn’t check your purchases.');
    assertBlocked();

    mocks.orders.mockClear();
    const next = deferred<ReturnType<typeof purchasePage>>();
    mocks.orders.mockResolvedValueOnce(purchasePage(0, result !== 'absent')).mockReturnValueOnce(next.promise);
    await reviewAfterPurchases();
    expect(checkOffsets()).toEqual([0, 100]);
    expect(purchaseCheckButton().disabled).toBe(true);
    fireEvent.click(purchaseCheckButton());
    assertBlocked();

    if (result === 'paid') {
      await act(async () => next.resolve([{ id: 'older-paid', status: 'paid', listing_id: props.listingId }]));
      expect(screen.getByRole('link', { name: 'View purchase' }).getAttribute('href')).toBe('/dashboard/orders/older-paid');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(readDirectCheckoutRefusal(listingKey())).toBeUndefined();
      expect(mocks.checkout).toHaveBeenCalledOnce();
      return;
    }

    // An exact second page needs a third, short page before review can begin.
    const last = deferred<[]>();
    mocks.orders.mockReturnValueOnce(last.promise);
    await act(async () => next.resolve(purchasePage(100)));
    expect(checkOffsets()).toEqual([0, 100, 200]);
    assertBlocked();
    await act(async () => last.resolve([]));
    expect(screen.queryByRole('link', { name: 'View purchase' })).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and check checkout' }).disabled).toBe(true);
    expect(mocks.checkout).toHaveBeenCalledOnce();
    mocks.checkout.mockRejectedValueOnce(refusal('CHECKOUT_ALREADY_IN_PROGRESS'));
    vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
    await buy(domain, 'Signer after verification');
    expect(mocks.checkout).toHaveBeenCalledTimes(2);
  });

  it.each(['buyer', 'listing', 'session'] as const)('never renders a retired marker’s purchase after a %s change', async scope => {
    mocks.checkout.mockRejectedValueOnce(refusal('STALE_ORDER_NEEDS_RECONCILIATION'));
    const leakedLinks: string[] = [];
    const purchasePath = '/dashboard/orders/previous-purchase';
    const view = await mount(domain, version, () => {
      if (document.querySelector(`a[href="${purchasePath}"]`)) leakedLinks.push(purchasePath);
    });
    await buy(domain);
    mocks.orders.mockResolvedValueOnce([{ id: 'previous-purchase', listing_id: props.listingId, status: 'paid' }]);
    await reviewAfterPurchases();
    expect(screen.getByRole('link', { name: 'View purchase' }).getAttribute('href')).toBe(purchasePath);
    expect(readDirectCheckoutRefusal(listingKey())).toBeUndefined();
    expect(leakedLinks.length).toBeGreaterThan(0);
    leakedLinks.length = 0;

    const pending = deferred<never>();
    mocks.orders.mockReturnValueOnce(pending.promise);
    if (scope === 'buyer') mocks.state.user = { id: 'buyer-b' };
    if (scope === 'session') mocks.state.token = 'synthetic-rotated';
    await view.change(scope === 'listing' ? { listingId: 'listing-b' } : {});
    expect(screen.queryByRole('link', { name: 'View purchase' })).toBeNull();
    await act(async () => pending.reject(new Error('temporary synthetic failure')));
    expect(screen.queryByRole('link', { name: 'View purchase' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('We couldn’t check your purchases.');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check purchases again' })));
    expect(screen.queryByRole('link', { name: 'View purchase' })).toBeNull();
    expect(leakedLinks).toEqual([]);

    mocks.state.user = { id: 'buyer-a' };
    mocks.state.token = 'synthetic';
    await view.change();
    expect(screen.queryByRole('link', { name: 'View purchase' })).toBeNull();
    expect(leakedLinks).toEqual([]);
    expect(mocks.checkout).toHaveBeenCalledOnce();
  });

  it.each(['buyer', 'listing', 'session', 'sign-out'] as const)('retires pending pagination on %s departure and return', async scope => {
    mocks.checkout.mockRejectedValueOnce(refusal('CHECKOUT_ALREADY_IN_PROGRESS'));
    const view = await mount(domain, version);
    await buy(domain);
    const refusalKey = listingKey();

    const departed = deferred<ReturnType<typeof purchasePage>>();
    mocks.orders.mockClear();
    mocks.orders.mockReturnValueOnce(departed.promise);
    await reviewAfterPurchases();
    expect(checkOffsets()).toEqual([0]);
    expect(purchaseCheckButton().disabled).toBe(true);

    const intermediate = deferred<ReturnType<typeof purchasePage>>();
    if (scope === 'buyer') mocks.state.user = { id: 'buyer-b' };
    if (scope === 'session') mocks.state.token = 'synthetic-rotated';
    if (scope === 'sign-out') {
      mocks.state.isAuthenticated = false;
      mocks.state.token = null;
    } else {
      mocks.orders.mockReturnValueOnce(intermediate.promise);
    }
    await view.change(scope === 'listing' ? { listingId: 'listing-b' } : {});
    expect(checkOffsets()).toEqual(scope === 'sign-out' ? [0] : [0, 0]);

    // A full page would normally trigger a second request. Finish it while away.
    await act(async () => departed.resolve(purchasePage(0, true)));
    expect(checkOffsets()).toEqual(scope === 'sign-out' ? [0] : [0, 0]);
    expect(screen.queryByRole('link', { name: /View purchase|Access Data/ })).toBeNull();
    expect(readDirectCheckoutRefusal(refusalKey)).toBe('CHECKOUT_ALREADY_IN_PROGRESS');

    const returned = deferred<ReturnType<typeof purchasePage>>();
    mocks.orders.mockReturnValueOnce(returned.promise);
    mocks.state.user = { id: 'buyer-a' };
    mocks.state.isAuthenticated = true;
    mocks.state.token = 'synthetic';
    await view.change();
    const offsetsOnReturn = scope === 'sign-out' ? [0, 0] : [0, 0, 0];
    expect(checkOffsets()).toEqual(offsetsOnReturn);
    expect(purchaseCheckButton().disabled).toBe(true);

    if (scope !== 'sign-out') {
      await act(async () => intermediate.resolve(purchasePage(0)));
      expect(checkOffsets()).toEqual(offsetsOnReturn);
      expect(purchaseCheckButton().disabled).toBe(true);
    }
    expect(screen.queryByRole('link', { name: /View purchase|Access Data/ })).toBeNull();
    expect(readDirectCheckoutRefusal(refusalKey)).toBe('CHECKOUT_ALREADY_IN_PROGRESS');

    await act(async () => returned.resolve([{ id: 'current-order', listing_id: props.listingId, status: 'paid' }]));
    expect(screen.getByRole('link', { name: 'View purchase' }).getAttribute('href')).toBe('/dashboard/orders/current-order');
    expect(readDirectCheckoutRefusal(refusalKey)).toBeUndefined();
    expect(mocks.checkout).toHaveBeenCalledOnce();
  });

  it.each([
    ['malformed page', { orders: [] }],
    ['unknown status', [{ id: 'unknown-order', listing_id: props.listingId, status: 'future_state' }]],
  ] as const)('keeps review required after a later %s on the same listing', async (_label, incompletePage) => {
    mocks.realToast = true;
    mocks.checkout.mockRejectedValueOnce(refusal('CHECKOUT_REVIEW_REQUIRED'));
    const first = await mount(domain, version);
    await buy(domain);
    first.unmount();

    mocks.orders.mockResolvedValueOnce(purchasePage(0, true)).mockRejectedValueOnce(new Error('second page'));
    await mount(domain, version);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Review the current listing' })).toBeTruthy();
    expect(screen.queryByLabelText('Typed full name')).toBeNull();
    expect(mocks.checkout).toHaveBeenCalledOnce();

    mocks.orders.mockClear();
    mocks.orders.mockResolvedValueOnce(purchasePage(0, true)).mockResolvedValueOnce(incompletePage);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check purchases again' })));
    expect(checkOffsets()).toEqual([0, 100]);
    expect(screen.getByRole('alert').textContent).toContain('We couldn’t check your purchases.');
    expect(screen.queryByRole('link', { name: /View purchase|Access Data/ })).toBeNull();
    expect(screen.queryByLabelText('Typed full name')).toBeNull();
    expect(mocks.checkout).toHaveBeenCalledOnce();

    mocks.orders.mockResolvedValueOnce(['refunded', 'cancelled', 'payment_failed'].map(status => ({
      id: status, listing_id: props.listingId, status,
    })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check purchases again' })));
    expect(screen.getByRole('link', { name: 'Review the current listing' })).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Typed full name').value).toBe('');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and check checkout' }).disabled).toBe(true);
    expect(mocks.checkout).toHaveBeenCalledOnce();
  });
});

it('keeps a frozen replay after an ambiguous response and retires it only on a direct refusal', async () => {
  mocks.realToast = true;
  mocks.checkout.mockRejectedValueOnce(refusal('STALE_ORDER_NEEDS_RECONCILIATION', 500))
    .mockRejectedValueOnce(refusal('STALE_ORDER_NEEDS_RECONCILIATION'));
  const view = await mount(true, version);
  await buy(true);
  expect(readCheckoutReplay(directKey, false)?.acceptance.typed_name).toBe('Synthetic Buyer');
  expect(screen.queryByRole('alert')).toBeNull();

  const removeItem = vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => {
    throw new Error('Temporary storage failure');
  });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' })));
  removeItem.mockRestore();
  expect(mocks.checkout.mock.calls[1]).toEqual(mocks.checkout.mock.calls[0]);
  expect(readCheckoutReplay(directKey, false)).toBeNull();
  view.unmount();
  await mount(true, version);
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('link', { name: 'My Purchases' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(mocks.checkout).toHaveBeenCalledTimes(2);
});

it.each(['unresolved', 'settled'] as const)('publishes the current v1 retry refusal with a %s v2 claim', async other => {
  mocks.realToast = true;
  mocks.checkout.mockRejectedValueOnce(new Error('unknown A'))
    .mockRejectedValueOnce(other === 'settled' ? refusal('CHECKOUT_ALREADY_IN_PROGRESS') : new Error('unknown B'))
    .mockRejectedValueOnce(refusal('CHECKOUT_REVIEW_REQUIRED'));
  const view = await mount(true, version);
  await buy(true, 'Signer A');
  const first = mocks.checkout.mock.calls[0];
  expect(sessionStorage.getItem(directKey)).toContain('Signer A');

  const keyB = checkoutReplayKey('buyer-a', props.listingId, 'v2');
  await view.change({ versionId: 'v2' });
  vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
  await buy(true, 'Signer B');
  const savedB = sessionStorage.getItem(keyB);
  if (other === 'settled') {
    expect(savedB).toBeNull();
    expect(screen.getByRole('link', { name: 'My Purchases' })).toBeTruthy();
  } else {
    expect(readCheckoutReplay(keyB, false)).toMatchObject({ checkoutRequestId: freshId, acceptance: { typed_name: 'Signer B' } });
  }

  await view.change();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' })));
  expect(mocks.checkout.mock.calls[2]).toEqual(first);
  expect(sessionStorage.getItem(directKey)).toBeNull();
  expect(sessionStorage.getItem(keyB)).toBe(savedB);
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('link', { name: 'Review the current listing' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'My Purchases' })).toBeNull();
  expect(screen.queryByLabelText('Typed full name')).toBeNull();
  expect(screen.queryByRole('button', { name: /Retry checkout|Accept and/ })).toBeNull();
  expect(readDirectCheckoutRefusal(listingKey())).toBe('CHECKOUT_REVIEW_REQUIRED');

  view.unmount();
  const next = deferred<[]>();
  mocks.orders.mockResolvedValueOnce(purchasePage(0)).mockReturnValueOnce(next.promise);
  await mount(true, version);
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('link', { name: 'Review the current listing' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Dismiss notification' })).toBeNull();
  expect(screen.queryByText(/raw provider detail|synthetic rejection/)).toBeNull();
  expect(screen.queryByRole('button', { name: /Retry checkout|Accept and/ })).toBeNull();
  await act(async () => next.resolve([]));
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and check checkout' }).disabled).toBe(true);
  expect(sessionStorage.getItem(keyB)).toBe(savedB);
  expect(mocks.checkout).toHaveBeenCalledTimes(3);
});

it('keeps an operator-blocked replay when a different version publishes a departed refusal', async () => {
  const buyerId = 'buyer-with-operator-hold';
  mocks.state.user = { id: buyerId };
  const olderKey = checkoutReplayKey(buyerId, props.listingId, version.versionId);
  mocks.realToast = true;
  const pending = deferred<never>();
  mocks.checkout.mockRejectedValueOnce(refusal('CHECKOUT_OPERATOR_RECONCILIATION_REQUIRED', 503))
    .mockReturnValueOnce(pending.promise);
  const older = await mount(true, version);
  await buy(true, 'Older signer');
  const olderUi = within(older.container);
  const blockedRetry = () => olderUi.getByRole<HTMLButtonElement>('button', { name: 'Retry checkout' });
  expect(blockedRetry().disabled).toBe(true);
  const olderReplay = readCheckoutReplay(olderKey, false);

  const newer = await mount(true, { ...version, versionId: 'v2' });
  const newerUi = within(newer.container);
  vi.mocked(crypto.randomUUID).mockReturnValueOnce(freshId);
  confirmLicence('Later signer', newerUi);
  await act(async () => fireEvent.click(newerUi.getByRole('button', { name: 'Accept and continue to payment' })));
  expect(mocks.checkout.mock.calls[1][3]).toEqual({ checkoutRequestId: freshId });
  newer.unmount();
  await act(async () => pending.reject(refusal('CHECKOUT_REVIEW_REQUIRED')));

  expect(readDirectCheckoutRefusal(listingKey())).toBe('CHECKOUT_REVIEW_REQUIRED');
  expect(readCheckoutReplay(olderKey, false)).toEqual(olderReplay);
  expect(readCheckoutReplay(checkoutReplayKey(buyerId, props.listingId, 'v2'), false)).toBeNull();
  expect(olderUi.getAllByRole('alert')).toHaveLength(1);
  expect(olderUi.getByRole('alert').textContent).toBe('This purchase requires operator reconciliation. Keep this checkout for recovery.');
  expect(blockedRetry().disabled).toBe(true);

  mocks.state.token = 'synthetic-renewal';
  await older.change();
  expect(olderUi.getAllByRole('alert')).toHaveLength(1);
  expect(olderUi.getByRole('alert').textContent).toBe('This purchase requires operator reconciliation. Keep this checkout for recovery.');
  expect(blockedRetry().disabled).toBe(true);
  fireEvent.click(blockedRetry());
  expect(mocks.checkout).toHaveBeenCalledTimes(2);
});

it('offers frozen replay only to its matching buyer after sign-out and a buyer switch', async () => {
  mocks.checkout.mockRejectedValue(new Error('unknown outcome'));
  const view = await mount(true, version);
  await buy(true, 'Buyer A frozen signer');
  const first = mocks.checkout.mock.calls[0];
  const frozen = readCheckoutReplay(directKey, false);
  expect(frozen?.acceptance.typed_name).toBe('Buyer A frozen signer');

  mocks.state.isAuthenticated = false;
  await view.change();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();

  mocks.state.user = { id: 'buyer-b' };
  mocks.state.isAuthenticated = true;
  await view.change();
  expect(screen.queryByRole('button', { name: 'Retry checkout' })).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>('Typed full name').value).toBe('');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and continue to payment' }).disabled).toBe(true);
  expect(mocks.checkout).toHaveBeenCalledOnce();
  expect(readCheckoutReplay(directKey, false)).toEqual(frozen);

  mocks.state.user = { id: 'buyer-a' };
  await view.change();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' })));
  expect(mocks.checkout.mock.calls[1]).toEqual(first);
  expect(readCheckoutReplay(directKey, false)).toEqual(frozen);
});

it('ignores a departed response for the same request while its explicit retry is current', async () => {
  const departed = deferred<never>();
  const retry = deferred<never>();
  mocks.checkout.mockReturnValueOnce(departed.promise).mockReturnValueOnce(retry.promise);
  mocks.realToast = true;
  const first = await mount(true, version);
  await buy(true);
  const saved = readCheckoutReplay(directKey, false);
  first.unmount();
  await mount(true, version);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' })));
  expect(mocks.checkout.mock.calls[1]).toEqual(mocks.checkout.mock.calls[0]);

  await act(async () => departed.reject(refusal('CHECKOUT_ALREADY_IN_PROGRESS')));
  expect(readCheckoutReplay(directKey, false)).toEqual(saved);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Checking checkout…' }).disabled).toBe(true);

  await act(async () => retry.reject(refusal('CHECKOUT_REVIEW_REQUIRED')));
  expect(readCheckoutReplay(directKey, false)).toBeNull();
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('link', { name: 'Review the current listing' })).toBeTruthy();
});

describe.each([false, true])('purchase visit lifetime, domain=%s', domain => {
  it.each(['accepted', 'failure'] as const)('retires pending terms %s on unmount', async outcome => {
    const terms = deferred<{ accepted: boolean }>();
    mocks.terms.mockReturnValue(terms.promise);
    const view = await mount(domain);
    await buy(domain);
    expect(mocks.terms).toHaveBeenCalledOnce();
    view.unmount();
    await act(async () => { if (outcome === 'accepted') terms.resolve({ accepted: true }); else terms.reject(new Error('synthetic')); });
    expect(mocks.checkout).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it.each(['success', 'rejected', 'unknown'] as const)('preserves recovery and suppresses late checkout %s after unmount/remount', async outcome => {
    const old = deferred<{ checkout_url: string }>();
    const current = deferred<{ checkout_url: string }>();
    mocks.checkout.mockReturnValueOnce(old.promise).mockReturnValue(current.promise);
    const view = await mount(domain);
    await buy(domain);
    expect(mocks.checkout).toHaveBeenCalledOnce();
    const first = mocks.checkout.mock.calls[0];
    const key = checkoutReplayKey('buyer-a', props.listingId);
    const stored = sessionStorage.getItem(key);
    if (domain) expect(stored).toContain('Synthetic Buyer');
    view.unmount();
    await mount(domain);
    if (domain) await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' })));
    else await buy(domain);
    expect(mocks.checkout).toHaveBeenCalledTimes(2);
    if (domain) expect(mocks.checkout.mock.calls[1]).toEqual(first);
    await act(async () => {
      if (outcome === 'success') old.resolve({ checkout_url: 'https://checkout.stripe.com/c/pay/synthetic' });
      else old.reject(outcome === 'rejected' ? refusal() : new Error('unknown'));
    });
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(key)).toBe(stored);
    expect((screen.getByRole('button', { name: domain ? /Checking checkout/ : /Opening Stripe/ }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => current.resolve({ checkout_url: 'invalid' }));
    expect(mocks.toast).toHaveBeenCalledOnce();
  });

  it.each(['account', 'listing', 'version', 'handoff', 'party'] as const)('retires terms when %s changes and never revives on return', async kind => {
    const old = deferred<{ accepted: boolean }>();
    mocks.terms.mockReturnValueOnce(old.promise).mockResolvedValue({ accepted: true });
    mocks.checkout.mockResolvedValue({ checkout_url: 'invalid' });
    const view = await mount(domain);
    await buy(domain);
    if (kind === 'account') mocks.state.user = { id: 'buyer-b' };
    if (kind === 'party') mocks.state.user = { id: 'buyer-a', org_id: 'org-b' };
    await view.change(kind === 'listing' ? { listingId: 'listing-b' } : kind === 'version' ? { versionId: 'v2' } : kind === 'handoff' ? { checkoutContext: { handoffToken: 'a'.repeat(42) + 'A' } } : {});
    mocks.state.user = { id: 'buyer-a' };
    await view.change();
    await act(async () => old.resolve({ accepted: true }));
    expect(mocks.checkout).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    await buy(domain);
    expect(mocks.checkout).toHaveBeenCalledOnce();
  });

  it('keeps pending work on same-account object/token refresh and ordinary error feedback', async () => {
    const terms = deferred<{ accepted: boolean }>();
    mocks.terms.mockReturnValue(terms.promise);
    mocks.checkout.mockRejectedValue(refusal());
    const view = await mount(domain);
    await buy(domain);
    mocks.state.user = { ...mocks.state.user };
    mocks.state.token = 'synthetic-renewal';
    await view.change({ price: 21 });
    await act(async () => terms.resolve({ accepted: true }));
    expect(mocks.checkout).toHaveBeenCalledOnce();
    expect(mocks.toast).toHaveBeenCalledOnce();
    if (domain) expect(sessionStorage.length).toBe(0);
  });

  it('keeps an admitted purchase across same-account refresh and incidental metadata edits', async () => {
    const checkout = deferred<{ checkout_url: string }>();
    mocks.checkout.mockReturnValue(checkout.promise);
    const view = await mount(domain);
    await buy(domain);
    mocks.state.user = { ...mocks.state.user };
    mocks.state.token = 'synthetic-renewal';
    await view.change({ price: 21, licenseDetails: undefined, disabledReason: 'Changed after admission' });
    await act(async () => checkout.resolve({ checkout_url: 'invalid' }));
    expect(mocks.checkout).toHaveBeenCalledOnce();
    expect(mocks.toast).toHaveBeenCalledOnce();
    if (domain) {
      const first = mocks.checkout.mock.calls[0];
      expect(sessionStorage.getItem(checkoutReplayKey('buyer-a', props.listingId))).toContain('Synthetic Buyer');
      mocks.checkout.mockRejectedValue(new Error('unknown'));
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry checkout' })));
      expect(mocks.checkout.mock.calls[1]).toEqual(first);
    }
  });

  it.each(['https://checkout.stripe.com/c/pay/synthetic', 'https://pay.ai.market/c/pay/synthetic'])('accepts current-visit success at %s and releases its recovery claim', async checkout_url => {
    mocks.checkout.mockResolvedValue({ checkout_url });
    await mount(domain);
    await buy(domain);
    expect(mocks.checkout).toHaveBeenCalledOnce();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it.each([
    'http://pay.ai.market/c/pay/test',
    'https://evil.pay.ai.market/c/pay/test',
    'https://pay.ai.market.evil.com/c/pay/test',
    'https://user@pay.ai.market/c/pay/test',
    'https://pay.ai.market:8443/c/pay/test',
    'https://checkout.stripe.com.evil.com/c/pay/test',
    'https://checkout.stripe.com/\\evil.test',
  ])('blocks an unsafe Checkout response at %s', async checkout_url => {
    mocks.checkout.mockResolvedValue({ checkout_url });
    await mount(domain);
    await buy(domain);
    expect(mocks.checkout).toHaveBeenCalledOnce();
    expect(mocks.toast).toHaveBeenCalledWith(domain
      ? 'Invalid checkout URL received. Retry to check the same purchase.'
      : 'Invalid checkout URL received. Please try again.', 'error');
  });

  it('does not let old finally unlock a new checkout after an in-place context change', async () => {
    const old = deferred<never>();
    const current = deferred<never>();
    mocks.checkout.mockReturnValueOnce(old.promise).mockReturnValue(current.promise);
    const view = await mount(domain);
    await buy(domain);
    mocks.state.user = { id: 'buyer-b' };
    await view.change();
    await buy(domain);
    expect(mocks.checkout).toHaveBeenCalledTimes(2);
    await act(async () => old.reject(refusal()));
    expect(mocks.toast).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: /Opening Stripe/ }) as HTMLButtonElement).disabled).toBe(true);
    if (domain) expect(sessionStorage.getItem(checkoutReplayKey('buyer-b', props.listingId))).toContain('Synthetic Buyer');
    await act(async () => current.reject(refusal()));
    expect(mocks.toast).toHaveBeenCalledOnce();
  });

  it('retires a pending modal callback on departure, including after a later visit opens its modal', async () => {
    mocks.terms.mockResolvedValue({ accepted: false });
    const view = await mount(domain);
    await buy(domain);
    const old = mocks.forms.at(-1)!;
    if (domain) expect(old.prefill).toEqual({ signerFullName: 'Synthetic Buyer', signerTitle: 'Director', businessLegalName: 'Synthetic Ltd', jurisdiction: 'GB' });
    view.unmount();
    await mount(domain);
    await buy(domain);
    const current = mocks.forms.at(-1)!;
    await act(async () => old.onAccepted());
    expect(mocks.checkout).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Synthetic modal acceptance' })).toBeTruthy();
    mocks.checkout.mockResolvedValue({ checkout_url: 'invalid' });
    await act(async () => current.onAccepted());
    expect(mocks.checkout).toHaveBeenCalledOnce();
  });
});
