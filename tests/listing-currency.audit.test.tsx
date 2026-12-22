// @vitest-environment jsdom
import React from 'react';
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EditPage from '@/app/dashboard/listings/[id]/edit/page';

const api = vi.hoisted(() => ({
  getListing: vi.fn(), updateListing: vi.fn(), publishListing: vi.fn(),
  unpublishListing: vi.fn(), toast: vi.fn(), router: { push: vi.fn() },
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'listing' }), useRouter: () => api.router }));
vi.mock('@/api/listings', () => api);
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: api.toast }) }));
vi.mock('@/api/sellerWorkspace', () => ({ getSellerWorkspaceCapabilities: async () => ({}) }));
vi.mock('@/api/sellerLegalIdentity', () => ({ getSellerLegalIdentity: vi.fn(), refreshSellerLegalIdentity: vi.fn(), legalIdentityFailure: () => null, LEGAL_IDENTITY_SUPPORT_PATH: '/support' }));
vi.mock('@/components/listings/SellerAtAGlance', () => ({ default: () => null }));
vi.mock('@/components/listings/SellerShareControls', () => ({ default: () => null }));
vi.mock('@/components/seller-workspace/SellerLicenseSelection', () => ({ default: () => null }));
vi.mock('@/components/gateways/ListingGatewaySource', () => ({ default: () => null }));
vi.mock('@/components/onboarding/SellerSetupProgressBar', () => ({ notifyCapabilitiesChanged: vi.fn() }));

const listing = {
  title: 'Synthetic listing', description: 'Synthetic description', category: 'Technology',
  tags: ['existing tag'], pricing: { price: 25, pricing_type: 'one_time' },
  data_format: 'json', source_row_count: 42, compliance_frameworks: ['GDPR'],
  compliance_notes: 'Synthetic notes', status: 'draft',
};
const networkDenied = vi.fn(() => { throw new Error('Network forbidden'); });
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', networkDenied);
  vi.stubGlobal('XMLHttpRequest', networkDenied);
  vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000000');
  api.getListing.mockResolvedValue(listing);
  api.updateListing.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  expect(api.publishListing).not.toHaveBeenCalled();
  expect(api.unpublishListing).not.toHaveBeenCalled();
  expect(networkDenied).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount() {
  render(<EditPage />);
  await screen.findByRole('button', { name: 'Save Draft' });
}
function fixedUSD() {
  expect(screen.queryAllByRole('option', { name: /^(EUR|GBP)$/ })).toHaveLength(0);
  const currency = screen.getByRole<HTMLInputElement>('textbox', { name: 'Currency' });
  expect(currency.value).toBe('USD');
  expect(currency.readOnly).toBe(true);
  expect(screen.queryByRole('combobox', { name: /currency/i })).toBeNull();
  expect(screen.queryByRole('option', { name: /^(USD|EUR|GBP)$/ })).toBeNull();
  expect(screen.queryByText(/EUR|GBP/)).toBeNull();
  expect(screen.getByText('Price (USD)')).toBeTruthy();
}
async function save() {
  fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));
  await waitFor(() => expect(api.toast).toHaveBeenCalledWith('Listing saved', 'success'));
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save Draft' }).disabled).toBe(false);
  expect(api.updateListing).toHaveBeenCalledOnce();
}

it.each(['true', 'false'])('shows accessible fixed USD before and after a changed-price save with floor=%s', async flag => {
  vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
  await mount();
  fixedUSD();
  const price = screen.getByRole<HTMLInputElement>('textbox', { name: 'Price (USD)' });
  expect(price.value).toBe('25');
  expect(price.inputMode).toBe('decimal');
  for (const value of ['30.751', '-0.01']) {
    fireEvent.change(price, { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));
    expect(price.value).toBe(value);
    expect(price.getAttribute('aria-invalid')).toBe('true');
    const guidance = screen.getByText(/Enter a USD amount/, { selector: '[role="alert"]' });
    expect(price.getAttribute('aria-describedby')).toBe(guidance.id);
    expect(guidance.textContent).toContain('up to two decimal places');
    expect(api.updateListing).not.toHaveBeenCalled();
  }
  fireEvent.change(price, { target: { value: '30.75' } });
  expect(price.getAttribute('aria-invalid')).toBe('false');
  fireEvent.click(screen.getByRole('radio', { name: 'Subscription' }));
  fireEvent.change(screen.getByDisplayValue('Synthetic listing'), { target: { value: 'Updated synthetic listing' } });
  const tag = screen.getByPlaceholderText<HTMLInputElement>('Add a tag');
  fireEvent.change(tag, { target: { value: '  composed tag  ' } });
  fireEvent.compositionStart(tag);
  const composing = createEvent.keyDown(tag, { key: 'Enter', isComposing: true, keyCode: 13, bubbles: true, cancelable: true });
  fireEvent(tag, composing);
  expect(composing.defaultPrevented).toBe(false);
  expect(tag.value).toBe('  composed tag  ');
  expect(screen.queryByText('composed tag')).toBeNull();
  fireEvent.compositionEnd(tag);
  fireEvent.keyDown(tag, { key: 'Enter', isComposing: false, keyCode: 13 });
  expect(screen.getAllByText('composed tag')).toHaveLength(1);
  await save();
  expect(api.updateListing).toHaveBeenCalledWith('listing', {
    title: 'Updated synthetic listing', description: listing.description, category: listing.category,
    tags: ['existing tag', 'composed tag'], price: 30.75, pricing_type: 'subscription',
    data_format: 'json', source_row_count: 42, compliance_frameworks: ['GDPR'],
    compliance_notes: 'Synthetic notes',
  });
  expect(api.updateListing.mock.calls[0][1]).not.toHaveProperty('currency');
  expect(price.value).toBe('30.75');
  fixedUSD();
});

describe.each(['true', 'false'])('unchanged draft pricing with floor=%s', flag => {
  it.each([
    { name: 'nested price takes precedence', pricing: { price: 25, pricing_type: 'subscription' }, price: 99, storedPrice: 25, type: 'subscription' },
    { name: 'flat price', pricing: undefined, price: 18.45, storedPrice: 18.45, type: 'one_time' },
    { name: 'zero is preserved', pricing: { price: 0, pricing_type: 'one_time' }, price: 99, storedPrice: 0, type: 'one_time' },
    { name: 'missing price', pricing: undefined, price: undefined, storedPrice: undefined, type: 'one_time' },
  ])('$name on Save Draft', async ({ pricing, price, storedPrice, type }) => {
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
    api.getListing.mockResolvedValue({ ...listing, pricing, price });
    const legacyPrice = storedPrice ?? 10;
    const displayedPrice = flag === 'true' ? String(storedPrice ?? '') : String(legacyPrice);
    const pricingLabel = type === 'subscription' ? 'Subscription' : 'One-time purchase';
    await mount();
    fixedUSD();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Price (USD)' }).value).toBe(displayedPrice);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: pricingLabel }).checked).toBe(true);
    await save();
    expect(api.updateListing.mock.lastCall).toStrictEqual(['listing', {
      title: listing.title, description: listing.description, category: listing.category,
      tags: ['existing tag'], data_format: 'json',
      source_row_count: 42, compliance_frameworks: ['GDPR'], compliance_notes: 'Synthetic notes',
      ...(flag === 'false' ? { price: legacyPrice, pricing_type: type } : {}),
    }]);
    fixedUSD();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Price (USD)' }).value).toBe(displayedPrice);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: pricingLabel }).checked).toBe(true);
  });
});
