// @vitest-environment jsdom

import React from 'react';
import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import BuyButton from './BuyButton';
import { ToastProvider } from './Toast';
import type { ListingLicenseDetails } from '@/types';
import type { TermsAcceptResponse } from '@/api/legal';
import { hashLicenseComponentBytes } from '@/lib/customLicenseVerification';

const mocks = vi.hoisted(() => ({
  state: {
    user: { id: 'synthetic-prefill-buyer', first_name: 'Account', last_name: 'Default', company_name: 'Account Default Ltd', org_id: 'synthetic-org-a' },
    isAuthenticated: true, hydrated: true, isLoading: false,
  },
  status: vi.fn(), current: vi.fn(), acceptTerms: vi.fn(), checkout: vi.fn(),
  ownership: vi.fn(), orders: vi.fn(), request: vi.fn(),
}));

vi.mock('@/store/auth', () => ({
  useAuthStore: (select?: (state: typeof mocks.state) => unknown) => select ? select(mocks.state) : mocks.state,
}));
vi.mock('@/api/legal', () => ({
  getTermsAcceptanceStatus: mocks.status, getCurrentTerms: mocks.current, acceptTerms: mocks.acceptTerms,
}));
// This boundary covers both domain and legacy checkout dispatch.
vi.mock('@/api/checkout', () => ({ createCheckout: mocks.checkout }));
vi.mock('@/api/listings', () => ({ getListingOwnership: mocks.ownership }));
vi.mock('@/api/orders', () => ({ getMyOrders: mocks.orders }));
vi.mock('@/api/client', () => ({ api: { get: mocks.request, post: mocks.request, request: mocks.request } }));

// Same synthetic document bytes and hashes used by BuyButton.test.tsx;
// the real disclosure must verify them before licence authority is enabled.
const license: ListingLicenseDetails = {
  code: 'standard', version: '1.0', covenant_version: '1.0', params: { ai_training: true }, summary: [],
  full_text_url: '/licenses/standard/1.0/ai-training',
  download_url: '/licenses/standard/1.0/ai-training?download=1',
  sha256: 'f91f4e012a318e5e709e8fe0b830b903bf8fbc05f17beab7bba2bb329af104e8',
  covenant_sha256: '2d900715ffc29f256a556f44b3ecf2e0efa01916e4a467d8add9a3ff124ea17e',
  rider_sha256: null,
};
const originalDocuments: Record<string, string> = {
  [license.download_url]: 'Exact licence text\n',
  '/licenses/marketplace-listing/1.0?download=1': 'Exact covenant text\n',
};

let documents: Record<string, string>;
const acceptedTerms: TermsAcceptResponse = { accepted: true, current_version: '1.2', accepted_version: '1.2' };

function deferredAcceptance() {
  let resolve!: (value: TermsAcceptResponse) => void;
  const promise = new Promise<TermsAcceptResponse>(done => { resolve = done; });
  return { promise, resolve: () => resolve(acceptedTerms) };
}

beforeEach(() => {
  mocks.state.user = { ...mocks.state.user, id: 'synthetic-prefill-buyer', org_id: 'synthetic-org-a' };
  mocks.state.isAuthenticated = true;
  documents = { ...originalDocuments };
  sessionStorage.clear();
  vi.stubEnv('NEXT_PUBLIC_TERMS_GATE_ENFORCE', 'true');
  vi.stubGlobal('crypto', webcrypto);
  mocks.ownership.mockResolvedValue(false);
  mocks.orders.mockResolvedValue([]);
  mocks.status.mockResolvedValue({ accepted: false, current_version: '1.2', accepted_version: null });
  mocks.current.mockResolvedValue({ terms_version: '1.2', terms_hash_sha256: 'a'.repeat(64) });
  for (const boundary of [mocks.acceptTerms, mocks.checkout, mocks.request]) {
    boundary.mockImplementation(() => { throw new Error('Unexpected acceptance or financial transport'); });
  }
  vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => { throw new Error('Unexpected HTTP/provider request'); });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const text = documents[String(input)];
    if (text === undefined) throw new Error(`Unexpected document/financial fetch: ${String(input)}`);
    const bytes = new TextEncoder().encode(text);
    return { ok: true, arrayBuffer: async () => bytes.buffer, headers: new Headers({ 'content-type': 'text/plain' }) };
  }));
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([false, true])('preserves listing signer details in the real Terms prompt without checkout (domain=%s)', async domain => {
  vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', String(domain));
  await act(async () => {
    render(<ToastProvider><BuyButton listingId="synthetic-prefill-listing" slug="synthetic-prefill" price={20} pricingType="one_time" licenseDetails={license} /></ToastProvider>);
  });

  const authority = await screen.findByRole('checkbox', { name: 'Confirm licence authority' });
  await waitFor(() => expect((authority as HTMLInputElement).disabled).toBe(false));
  expect(screen.getAllByText('Verified licence')).toHaveLength(1);
  for (const [label, value] of [
    ['Typed full name', 'Maxwell Synthetic Prefill Buyer'],
    ['Signer title', 'President'],
    ['Business legal name', 'Synthetic Prefill Research Ltd'],
    ['Country', 'GB'],
  ]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(authority);
  const purchase = screen.getByRole('button', { name: 'Accept and continue to payment' });
  await waitFor(() => expect((purchase as HTMLButtonElement).disabled).toBe(false));
  await act(async () => { fireEvent.click(purchase); });

  expect(await screen.findByRole('heading', { name: 'Accept Terms and Conditions' })).toBeTruthy();
  const sign = screen.getByRole('button', { name: 'Accept and sign' });
  const prompt = within(sign.closest('form')!);
  // Only listing fields were edited: these values must travel through BuyButton
  // and the real useTermsGate to the real TermsAcceptanceForm.
  expect((prompt.getByLabelText(/^Title\s*\*/) as HTMLInputElement).value).toBe('President');
  expect((prompt.getByLabelText(/^Full legal name/) as HTMLInputElement).value).toBe('Maxwell Synthetic Prefill Buyer');
  expect((prompt.getByLabelText(/^Business legal name/) as HTMLInputElement).value).toBe('Synthetic Prefill Research Ltd');
  expect((await prompt.findByLabelText(/^Country/) as HTMLSelectElement).value).toBe('GB');
  expect(prompt.getAllByRole('checkbox').every(box => !(box as HTMLInputElement).checked)).toBe(true);
  expect((sign as HTMLButtonElement).disabled).toBe(true);
  expect(mocks.status).toHaveBeenCalledExactlyOnceWith({ scope: 'organization', party_id: mocks.state.user.id, org_id: mocks.state.user.org_id });
  expect(mocks.ownership).toHaveBeenCalledWith('synthetic-prefill-listing');
  expect(mocks.orders).toHaveBeenCalledOnce();

  function expectNoAcceptanceOrCheckout() {
    expect(mocks.acceptTerms).not.toHaveBeenCalled();
    expect(mocks.checkout).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(XMLHttpRequest.prototype.send).not.toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url)).sort()).toEqual(Object.keys(documents).sort());
    expect(sessionStorage.length).toBe(0);
  }
  expectNoAcceptanceOrCheckout();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })); });
  expect(screen.queryByRole('heading', { name: 'Accept Terms and Conditions' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Accept and sign' })).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Dismiss' })); });
  expect(screen.queryByRole('link', { name: 'Review and accept' })).toBeNull();
  expectNoAcceptanceOrCheckout();
});


const purchaseProps = { listingId: 'synthetic-prefill-listing', slug: 'synthetic-prefill', price: 20, pricingType: 'one_time' };
const purchaseButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and continue to payment' });
const authority = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'Confirm licence authority' });
const typedName = () => screen.getByLabelText<HTMLInputElement>('Typed full name');

async function mountPurchase() {
  vi.stubEnv('NEXT_PUBLIC_CHECKOUT_DOMAIN_SERVICE_ENABLED', 'true');
  mocks.checkout.mockResolvedValue({ checkout_url: 'invalid' });
  const ui = (details: ListingLicenseDetails, disabledReason?: string, recoveryOnly = false) => (
    <ToastProvider><BuyButton {...purchaseProps} licenseDetails={details} disabledReason={disabledReason} recoveryOnly={recoveryOnly} /></ToastProvider>
  );
  const view = render(ui(license));
  await waitFor(() => expect(authority().disabled).toBe(false));
  for (const [label, value] of [
    ['Typed full name', 'Synthetic Buyer A'], ['Signer title', 'Director'],
    ['Business legal name', 'Synthetic A Ltd'], ['Country', 'GB'],
  ]) fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(authority());
  await waitFor(() => expect(purchaseButton().disabled).toBe(false));
  return async (details = license, disabledReason?: string, recoveryOnly = false) => {
    await act(async () => view.rerender(ui(details, disabledReason, recoveryOnly)));
  };
}

async function signPrompt() {
  const sign = screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and sign' });
  const prompt = within(sign.closest('form')!);
  for (const box of await prompt.findAllByRole('checkbox')) fireEvent.click(box);
  expect(sign.disabled).toBe(false);
  await act(async () => fireEvent.click(sign));
}

it('keeps prompt B frozen when dismissed prompt A completes on the same listing', async () => {
  const first = deferredAcceptance();
  const second = deferredAcceptance();
  mocks.acceptTerms.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  await mountPurchase();
  await act(async () => fireEvent.click(purchaseButton()));
  await signPrompt();
  expect(mocks.acceptTerms).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));

  fireEvent.change(typedName(), { target: { value: 'Synthetic Buyer B' } });
  fireEvent.change(screen.getByLabelText('Signer title'), { target: { value: 'President' } });
  fireEvent.change(screen.getByLabelText('Business legal name'), { target: { value: 'Synthetic B Ltd' } });
  fireEvent.change(screen.getByLabelText('Country'), { target: { value: 'IE' } });
  expect(authority().checked).toBe(false);
  fireEvent.click(authority());
  await act(async () => fireEvent.click(purchaseButton()));
  await act(async () => first.resolve());

  expect(screen.getByRole('heading', { name: 'Accept Terms and Conditions' })).toBeTruthy();
  expect(typedName().disabled).toBe(true);
  expect(typedName().value).toBe('Synthetic Buyer B');
  expect(purchaseButton().disabled).toBe(true);
  expect(mocks.checkout).not.toHaveBeenCalled();
  expect(sessionStorage.length).toBe(0);

  await signPrompt();
  expect(mocks.acceptTerms).toHaveBeenCalledTimes(2);
  await act(async () => second.resolve());
  expect(mocks.checkout).toHaveBeenCalledExactlyOnceWith(purchaseProps.listingId, undefined, {
    accept_license_sha256: license.sha256, accept_covenant_sha256: license.covenant_sha256,
    accept_rider_sha256: null, authority_confirmed: true, typed_name: 'Synthetic Buyer B',
    signer_title: 'President', business_legal_name: 'Synthetic B Ltd', jurisdiction: 'IE',
  }, { checkoutRequestId: expect.any(String) });
});

const bindingChanges = {
  sha256: { kind: 'license', code: 'standard', params: license.params, url: license.download_url },
  covenant_sha256: { kind: 'covenant', code: 'marketplace-listing', params: {}, url: '/licenses/marketplace-listing/1.0?download=1' },
  rider_sha256: { kind: 'rider', code: 'ai-training', params: license.params, url: '/licenses/ai-training-rider/1.0/permitted?download=1' },
} as const;

async function updateBinding(key: keyof typeof bindingChanges) {
  const { url, ...reference } = bindingChanges[key];
  const text = 'Updated synthetic document';
  documents[url] = text;
  const hash = await hashLicenseComponentBytes(new TextEncoder().encode(text), { ...reference, version: '1.0' });
  return { ...license, [key]: hash };
}

for (const stage of ['status', 'prompt'] as const) {
  it.each([
    'sha256', 'covenant_sha256', 'rider_sha256', 'licence ABA',
    'disabled', 'disabled ABA', 'recovery-only ABA',
    'signed-out ABA', 'owner ABA', 'buyer ABA', 'legal party ABA',
  ] as const)('retires delayed ' + stage + ' on %s and permits only a new purchase', async change => {
    const reply = deferredAcceptance();
    if (stage === 'status') mocks.status.mockReturnValueOnce(reply.promise);
    else mocks.acceptTerms.mockReturnValueOnce(reply.promise);

    const rerender = await mountPurchase();
    await act(async () => fireEvent.click(purchaseButton()));
    if (stage === 'prompt') {
      await signPrompt();
      expect(mocks.acceptTerms).toHaveBeenCalledOnce();
    } else {
      expect(screen.getByRole('button', { name: 'Checking terms...' })).toBeTruthy();
      expect(mocks.status).toHaveBeenCalledOnce();
    }
    expect(typedName().disabled).toBe(true);

    let expectedLicence = license;
    if (change === 'disabled' || change === 'disabled ABA') {
      await rerender(license, 'Purchase withdrawn');
      expect(screen.getByText('Purchase withdrawn')).toBeTruthy();
      if (change === 'disabled ABA') await rerender();
    } else if (change === 'recovery-only ABA') {
      await rerender(license, undefined, true);
      expect(screen.queryByLabelText('Typed full name')).toBeNull();
      await rerender();
    } else if (change === 'signed-out ABA' || change === 'owner ABA' || change === 'buyer ABA' || change === 'legal party ABA') {
      const buyer = mocks.state.user;
      if (change === 'signed-out ABA') {
        mocks.state.isAuthenticated = false;
      } else if (change === 'legal party ABA') {
        mocks.state.user = { ...buyer, org_id: 'synthetic-org-b' };
      } else {
        mocks.state.user = { ...buyer, id: 'synthetic-other-buyer' };
        mocks.ownership.mockResolvedValueOnce(change === 'owner ABA');
      }
      await rerender();
      if (change === 'signed-out ABA') expect(screen.queryByLabelText('Typed full name')).toBeNull();
      if (change === 'owner ABA') expect(screen.getByText('This is your listing')).toBeTruthy();
      mocks.state.isAuthenticated = true;
      mocks.state.user = buyer;
      await rerender();
    } else {
      expectedLicence = await updateBinding(change === 'licence ABA' ? 'sha256' : change);
      await rerender(expectedLicence);
      if (change === 'licence ABA') {
        documents = { ...originalDocuments };
        await rerender();
        expectedLicence = license;
      }
    }

    const promptRetired = !screen.queryByRole('heading', { name: 'Accept Terms and Conditions' });
    const controlsReleased = !typedName().disabled;
    await act(async () => reply.resolve());
    expect(screen.queryByRole('button', { name: 'Accept and sign' })).toBeNull();
    expect(mocks.checkout).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
    expect(promptRetired).toBe(true);
    expect(controlsReleased).toBe(true);

    if (change === 'disabled') {
      expect(authority().checked).toBe(false);
      expect(purchaseButton().disabled).toBe(true);
      await rerender();
    }
    await waitFor(() => expect(authority().disabled).toBe(false));
    expect(authority().checked).toBe(false);
    expect(purchaseButton().disabled).toBe(true);
    mocks.status.mockResolvedValue(acceptedTerms);
    await act(async () => purchaseButton().click());
    expect(mocks.status).toHaveBeenCalledOnce();
    expect(mocks.checkout).not.toHaveBeenCalled();
    fireEvent.click(authority());
    expect(purchaseButton().disabled).toBe(false);
    await act(async () => fireEvent.click(purchaseButton()));
    expect(mocks.checkout).toHaveBeenCalledExactlyOnceWith(purchaseProps.listingId, undefined, expect.objectContaining({
      accept_license_sha256: expectedLicence.sha256, accept_covenant_sha256: expectedLicence.covenant_sha256,
      accept_rider_sha256: expectedLicence.rider_sha256, authority_confirmed: true,
    }), { checkoutRequestId: expect.any(String) });
  });
}
