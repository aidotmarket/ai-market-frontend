// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EditListingPage from './page';
import { ToastProvider, useToast } from '@/components/Toast';
import { ACTION_AUTH_REFRESH } from '@/lib/action-auth-error';
import { LISTING_ACTION_FALLBACK } from '@/lib/listing-action-error';
import { publicListingPriceCopy } from '@/lib/public-listing-price';
import { useAuthStore } from '@/store/auth';
import { api } from '@/api/client';
import * as provenance from '@/api/sellerProvenance';
import { ai, card, empty, receipt } from '@/tests/sellerProvenanceFixture';
import { copy } from '@/components/seller/provenance/copy';

const routerPush = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ push: routerPush }));

const listingsApi = vi.hoisted(() => ({
  getListing: vi.fn(),
  updateListing: vi.fn(),
  unpublishListing: vi.fn(),
  publishListing: vi.fn(),
}));
const capabilitiesApi = vi.hoisted(() => ({getSellerWorkspaceCapabilities:vi.fn()}));
const gatewaySource = vi.hoisted(() => vi.fn());
vi.mock('@/components/gateways/ListingGatewaySource', () => ({ default: gatewaySource }));
vi.mock('@/components/listing/ListingDocumentsEditor', () => ({default: () => null}));
vi.mock('@/api/sellerWorkspace',()=>capabilitiesApi);
const identityApi = vi.hoisted(() => ({getSellerLegalIdentity:vi.fn(),refreshSellerLegalIdentity:vi.fn(),saveSellerLegalIdentity:vi.fn()}));
vi.mock('@/api/sellerLegalIdentity',async(importOriginal)=>({...(await importOriginal<typeof import('@/api/sellerLegalIdentity')>()),...identityApi}));
const knownIdentity={status:'known',source:'stripe_connect',legal_name:'Sam Seller Ltd',jurisdiction:'US',version:4,seller_editable:false};

const toast = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'listing-1' }),
  useRouter: () => router,
}));

vi.mock('@/api/listings', () => listingsApi);
vi.mock('@/components/Toast', async importOriginal => ({
  ...await importOriginal<typeof import('@/components/Toast')>(),
  useToast: vi.fn(() => ({ toast })),
}));
vi.mock('@/components/listings/SellerShareControls', () => ({
  default: () => <div data-testid="seller-share-controls" />,
}));

const baseListing = {
  title: 'Example listing',
  description: 'Useful dataset',
  category: 'Technology',
  tags: ['finance'],
  pricing: { price: 25, pricing_type: 'one_time' },
  data_format: 'csv',
  row_count: 100,
  compliance_frameworks: ['GDPR'],
  compliance_notes: 'Reviewed by legal.',
  status: 'published',
};

const { pricing, status: _status, row_count, ...listingMetadata } = baseListing;
const basePatch = { ...listingMetadata, source_row_count: row_count };
const publishedSaveModes = [
  { flag: 'true', saveLabel: 'Save changes', expectedPricing: {} },
  { flag: 'false', saveLabel: 'Save Draft', expectedPricing: pricing },
] as const;
const amountFormat = 'Enter a USD amount. Use a dot or comma for up to two decimal places and omit thousands separators.';

describe('EditListingPage', () => {
  it.each([null, 'version-1'])('targets the published listing using version %s when available', async version => {
    const initial = useAuthStore.getInitialState();
    useAuthStore.setState({ user: { id: 'seller' } as never, token: 'token' });
    const read = vi.spyOn(provenance, 'readProvenance').mockResolvedValue(empty);
    listingsApi.getListing.mockResolvedValue({ ...baseListing, listing_version_id: version });
    try {
      render(<EditListingPage />);
      await screen.findByText('Provenance & Rights');
      expect(read).toHaveBeenCalledWith(version
        ? { kind: 'listing_version', listing_version_id: version }
        : { kind: 'legacy_listing', listing_id: 'listing-1' }, expect.any(AbortSignal));
    } finally {
      cleanup();
      useAuthStore.setState(initial, true);
    }
  });

  it.each(['draft', 'confirmed card'])('opens a version-only %s and confirms against that version', async kind => {
    const initial = useAuthStore.getInitialState();
    useAuthStore.setState({ user: { id: 'seller' } as never, token: 'token' });
    const target = { kind: 'listing_version', listing_version_id: '720f9390-4b54-4b0e-bb46-c60146b87c8c' };
    listingsApi.getListing.mockResolvedValue({ ...baseListing, listing_version_id: target.listing_version_id });
    const data = kind === 'draft'
      ? { ...empty, latest_ai_draft: { ...ai.latest_ai_draft, target } }
      : { ...empty, latest_confirmed_card: { ...card, target, card_sha256: receipt.expected_card_sha256, attested_at: '2026-01-01T00:00:00Z' } };
    vi.spyOn(api, 'get').mockImplementation(async url => {
      if (url !== '/seller/provenance') throw new Error('Unavailable');
      return { data };
    });
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: receipt });
    try {
      render(<EditListingPage />);
      const editor = within(await screen.findByRole('region', { name: copy.title[0] }));
      if (kind === 'confirmed card') fireEvent.click(editor.getByRole('button', { name: copy.edit[0] }));
      expect(editor.getByDisplayValue(card.seller_notes!)).toBeTruthy();
      for (const radio of editor.getAllByRole('radio', { name: copy.no[0] })) fireEvent.click(radio);
      fireEvent.change(editor.getByLabelText(copy.entity_jurisdiction[0]), { target: { value: 'ES' } });
      fireEvent.click(editor.getByLabelText(copy.confirmed_export_lawful[0]));
      fireEvent.change(editor.getByLabelText(copy.rights_attestation_status[0]), { target: { value: 'self_attested' } });
      fireEvent.click(editor.getByRole('button', { name: copy.preview[0] }));
      fireEvent.click(await editor.findByRole('checkbox'));
      fireEvent.click(editor.getByRole('button', { name: copy.confirm[0] }));
      await editor.findByText(copy.confirmed[0]);
      const confirm = post.mock.calls.find(([url]) => url === '/seller/provenance/confirm');
      expect(confirm?.[1]).toHaveProperty('target', target);
    } finally {
      cleanup();
      useAuthStore.setState(initial, true);
    }
  });

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
    gatewaySource.mockReset().mockReturnValue(null);
    capabilitiesApi.getSellerWorkspaceCapabilities.mockResolvedValue({});
    identityApi.refreshSellerLegalIdentity.mockResolvedValue(knownIdentity);
    identityApi.getSellerLegalIdentity.mockResolvedValue(knownIdentity);
    listingsApi.updateListing.mockResolvedValue({});
    listingsApi.unpublishListing.mockResolvedValue({});
    listingsApi.publishListing.mockResolvedValue({});
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.mocked(useToast).mockReset();
    vi.clearAllMocks();
  });

  describe.each(['en', 'es', 'zh-Hans'] as const)('private draft pricing in %s', locale => {
    it.each([
      ['0', 'draft'], ['0.01', 'storageMinimum'], ['24,99', 'storageMinimum'],
      ['25', 'draft'], ['249,99', 'draft'], ['250', undefined],
    ] as const)('gives the correct guidance for %s and preserves the draft input', async (value, guidance) => {
      vi.spyOn(navigator, 'language', 'get').mockReturnValue(locale);
      vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
      const copy = publicListingPriceCopy[locale];
      listingsApi.getListing.mockResolvedValue({
        ...baseListing, status: 'draft', pricing: { price: 300, pricing_type: 'one_time' },
      });
      if (guidance === 'storageMinimum') {
        gatewaySource.mockReturnValue(<p role="alert">Synthetic gateway source error</p>);
        listingsApi.updateListing.mockRejectedValueOnce({
          response: { status: 422, data: { detail: { code: 'price_below_minimum', minimum: '25.00', currency: 'USD' } } },
        });
      }
      render(<EditListingPage />);
      const price = await screen.findByLabelText<HTMLInputElement>('Price (USD)');
      fireEvent.change(price, { target: { value } });
      for (const key of ['draft', 'storageMinimum'] as const) {
        expect(!!screen.queryByText(copy[key])).toBe(key === guidance);
      }
      fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));
      if (guidance === 'storageMinimum') {
        await waitFor(() => {
          expect(price.getAttribute('aria-invalid')).toBe('true');
          const error = price.ownerDocument.getElementById(price.getAttribute('aria-describedby') ?? '');
          expect(error?.getAttribute('role')).toBe('alert');
          expect(error?.textContent).toBe(copy.storageMinimum);
          expect(screen.getAllByRole('alert')).toContain(screen.getByText('Synthetic gateway source error'));
        });
        expect(screen.queryByText(copy.draft)).toBeNull();
      } else {
        await waitFor(() => expect(toast).toHaveBeenCalledWith('Listing saved', 'success'));
      }
      expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith(
        'listing-1', { ...basePatch, price: Number(value.replace(',', '.')) },
      );
      expect(price.value).toBe(value);
    });
  });

  it('keeps the previous draft save error handling with the flag off', async () => {
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'false');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    listingsApi.getListing.mockResolvedValue({ ...baseListing, status: 'draft' });
    listingsApi.updateListing.mockRejectedValueOnce({
      response: { status: 422, data: { detail: { code: 'price_below_minimum', minimum: '25.00', currency: 'USD' } } },
    });
    render(<EditListingPage />);
    fireEvent.change(await screen.findByLabelText('Price (USD)'), { target: { value: '24.99' } });
    expect(screen.queryByText(publicListingPriceCopy.en.storageMinimum)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Check the listing details and try again.', 'error'));
    expect(screen.queryByText(publicListingPriceCopy.en.storageMinimum)).toBeNull();
    expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith(
      'listing-1', { ...basePatch, ...pricing, price: 24.99 },
    );
  });

  describe.each([
    { flag: undefined, mode: 'default off' },
    { flag: 'false', mode: 'rollback' },
    { flag: 'true', mode: 'flag on' },
  ])('price entry with $mode', ({ flag }) => {
    it.each([
      { status: 'draft', whole: '25', lastDigit: '9', amount: 25.09 },
      { status: 'published', whole: '25', lastDigit: '9', amount: 25.09 },
      { status: 'draft', whole: '99', lastDigit: '5', amount: 99.05 },
      { status: 'published', whole: '99', lastDigit: '5', amount: 99.05 },
      { status: 'draft', whole: '250', lastDigit: '9', amount: 250.09 },
      { status: 'published', whole: '250', lastDigit: '9', amount: 250.09 },
    ])('preserves $amount through each keystroke on a $status listing', async ({ status, whole, lastDigit, amount }) => {
      vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
      listingsApi.getListing.mockResolvedValue({
        ...baseListing, status, pricing: { price: 250, pricing_type: 'one_time' },
      });
      render(<EditListingPage />);
      const price = await screen.findByLabelText<HTMLInputElement>('Price (USD)');
      fireEvent.change(price, { target: { value: '' } });
      for (let index = 0; index < whole.length; index += 1) {
        fireEvent.change(price, { target: { value: price.value + whole[index] } });
        expect(price.value).toBe(whole.slice(0, index + 1));
      }
      fireEvent.change(price, { target: { value: price.value + '.' } });
      expect(price.value).toBe(whole + '.');
      fireEvent.change(price, { target: { value: price.value + '0' } });
      expect(price.value).toBe(whole + '.0');
      fireEvent.change(price, { target: { value: price.value + lastDigit } });
      expect(price.value).toBe(whole + '.0' + lastDigit);
      const save = flag === 'true' && status === 'published' ? 'Save changes' : 'Save Draft';
      expect(screen.queryByRole('button', {
        name: save === 'Save Draft' ? 'Save changes' : 'Save Draft',
      })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: save }));
      await waitFor(() => expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith(
        'listing-1', { ...basePatch, ...(flag === 'true' ? {} : pricing), price: amount },
      ));
      expect(price.value).toBe(whole + '.0' + lastDigit);
    });

    it.each(['draft', 'published'])('requires an explicit valid price on a %s listing', async status => {
      vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
      listingsApi.getListing.mockResolvedValue({ ...baseListing, status });
      render(<EditListingPage />);
      const price = await screen.findByLabelText<HTMLInputElement>('Price (USD)');
      const save = screen.getByRole('button', { name: flag === 'true' && status === 'published' ? 'Save changes' : 'Save Draft' });
      for (const value of ['', ' ', '-', '.', '25.', '25,', '25e', '1,000', '1.000,00', '250.001']) {
        fireEvent.change(price, { target: { value } });
        fireEvent.click(save);
        expect(listingsApi.updateListing).not.toHaveBeenCalled();
        expect(price.value).toBe(value);
        expect(price.getAttribute('aria-invalid')).toBe('true');
        const guidance = screen.getByRole('alert');
        expect(price.getAttribute('aria-describedby')).toBe(guidance.id);
        expect(guidance.textContent).toBe(flag === 'true' ? amountFormat : amountFormat + ' Enter 0 for a free listing.');
      }
      fireEvent.change(price, { target: { value: '0' } });
      fireEvent.click(save);
      await waitFor(() => expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith(
        'listing-1', { ...basePatch, ...(flag === 'true' ? {} : pricing), price: 0 },
      ));
      expect(price.getAttribute('aria-invalid')).toBe('false');

      fireEvent.change(price, { target: { value: '99,05' } });
      fireEvent.click(save);
      await waitFor(() => expect(listingsApi.updateListing).toHaveBeenLastCalledWith(
        'listing-1', { ...basePatch, ...(flag === 'true' ? {} : pricing), price: 99.05 },
      ));
      expect(price.value).toBe('99,05');
    });

    it.each(['draft', 'published'])('submits a million-dollar price unchanged on a %s listing', async status => {
      vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
      listingsApi.getListing.mockResolvedValue({ ...baseListing, status });
      render(<EditListingPage />);
      const price = await screen.findByLabelText<HTMLInputElement>('Price (USD)');
      fireEvent.change(price, { target: { value: '1000000.00' } });
      fireEvent.click(screen.getByRole('button', { name: flag === 'true' && status === 'published' ? 'Save changes' : 'Save Draft' }));
      await waitFor(() => expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith(
        'listing-1', { ...basePatch, ...(flag === 'true' ? {} : pricing), price: 1_000_000 },
      ));
      expect(price.value).toBe('1000000.00');
    });

    it.each(['draft', 'published'])('saves metadata when the unchanged saved price has more than two decimals on a %s listing', async status => {
      vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
      listingsApi.getListing.mockResolvedValue({
        ...baseListing, status, pricing: { price: 24.999, pricing_type: 'one_time' },
      });
      render(<EditListingPage />);
      const price = await screen.findByLabelText<HTMLInputElement>('Price (USD)');
      expect(price.value).toBe('24.999');
      fireEvent.change(screen.getByDisplayValue(baseListing.title), { target: { value: 'Updated listing title' } });
      fireEvent.click(screen.getByRole('button', { name: flag === 'true' && status === 'published' ? 'Save changes' : 'Save Draft' }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith('Listing saved', 'success'));
      expect(listingsApi.updateListing.mock.calls).toStrictEqual([['listing-1', {
        ...basePatch,
        title: 'Updated listing title',
        ...(flag === 'true' ? {} : { ...pricing, price: 24.999 }),
      }]]);
      expect(price.value).toBe('24.999');
    });
  });

  it.each(['one_time', 'subscription', 'both'].flatMap(pricing_type => [0, 249.99].map(price => ({pricing_type, price}))))(
    'guides republication of a $price $pricing_type listing and defers admission to the writer', async ({pricing_type, price: storedPrice}) => {
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
    listingsApi.getListing.mockResolvedValue({
      ...baseListing, status:'unlisted', pricing:{price:storedPrice, pricing_type, subscription_price_monthly:40},
    });
    render(<EditListingPage />);
    const publish = await screen.findByRole<HTMLButtonElement>('button', {name:'Publish'});
    expect(screen.getByText('If publishing this listing starts or resumes public commercial sales, the saved price must be at least US$250.')).toBeTruthy();
    expect(publish.disabled).toBe(false);
    listingsApi.publishListing.mockRejectedValueOnce({
      response: { status: 422, data: { detail: {
        code: 'public_price_below_minimum', field: 'price', minimum_cents: 25000, currency: 'USD',
        message: 'Set the public commercial price to at least USD $250.00, then review and retry.',
      } } },
    });
    fireEvent.click(publish);
    expect((await screen.findByRole('alert')).textContent).toContain('Set the public commercial price');
    expect(listingsApi.publishListing).toHaveBeenCalledOnce();
    const price = screen.getByLabelText<HTMLInputElement>('Price (USD)');
    fireEvent.change(price, {target:{value:'250.00'}});
    expect(publish.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', {name:'Save changes'}));
    await waitFor(() => expect(publish.disabled).toBe(false));
    expect(listingsApi.updateListing.mock.calls).toStrictEqual([['listing-1', { ...basePatch, price: 250 }]]);
    fireEvent.click(publish);
    await waitFor(() => expect(listingsApi.publishListing).toHaveBeenCalledTimes(2));
  });

  it.each(['one_time', 'subscription', 'both'])('keeps grandfathered %s terms out of a metadata-only save', async pricing_type => {
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
    listingsApi.getListing.mockResolvedValue({...baseListing, pricing:{price:249.99, pricing_type, subscription_price_monthly:40}});
    render(<EditListingPage />);
    fireEvent.change(await screen.findByLabelText('Description'), {target:{value:'Changed copy'}});
    fireEvent.change(screen.getByLabelText('Price (USD)'), {target:{value:'249,99'}});
    const mixed = screen.queryByRole<HTMLInputElement>('radio', { name: 'One-time purchase and subscription' });
    expect(mixed?.checked).toBe(pricing_type === 'both' ? true : undefined);
    fireEvent.click(screen.getByRole('button', {name:'Save changes'}));
    await waitFor(() => expect(listingsApi.updateListing).toHaveBeenCalledOnce());
    expect(listingsApi.updateListing.mock.calls).toStrictEqual([['listing-1', {
      ...basePatch, description: 'Changed copy',
    }]]);
  });

  it('keeps the proposed price and label after a server reprice refusal', async () => {
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
    listingsApi.getListing.mockResolvedValue(baseListing);
    listingsApi.updateListing.mockRejectedValueOnce({
      response: { status: 422, data: { detail: { code: 'public_price_below_minimum', field: 'price', minimum_cents: 25000, currency: 'USD' } } },
    });
    render(<EditListingPage />);
    const price = await screen.findByLabelText<HTMLInputElement>('Price (USD)');
    fireEvent.change(price, {target:{value:'0'}});
    expect(screen.queryByRole('radio', { name: 'One-time purchase and subscription' })).toBeNull();
    const subscription = screen.getByRole<HTMLInputElement>('radio', {name:'Subscription'});
    fireEvent.click(subscription);
    fireEvent.click(screen.getByRole('button', {name:'Save changes'}));
    expect((await screen.findByRole('alert')).textContent).toContain('US$250');
    expect(price.value).toBe('0');
    expect(subscription.checked).toBe(true);
    expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith('listing-1', {
      ...basePatch, price: 0, pricing_type: 'subscription',
    });
  });

  it('leaves eligibility to the writer for a zero-priced display-only listing', async () => {
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
    listingsApi.getListing.mockResolvedValue({
      ...baseListing, status:'unlisted', pricing:{price:0, pricing_type:'one_time'},
      structured_metadata:{generated_sample:{version:1, mode:'display_only'}},
    });
    listingsApi.publishListing.mockResolvedValue({status:'published'});
    render(<EditListingPage />);
    const publish = await screen.findByRole<HTMLButtonElement>('button', {name:'Publish'});
    expect(publish.disabled).toBe(false);
    fireEvent.click(publish);
    await waitFor(() => expect(listingsApi.publishListing).toHaveBeenCalledOnce());
    expect(await screen.findByText('published')).toBeTruthy();
  });

  it('sends a label-only change through server pricing admission', async () => {
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', 'true');
    listingsApi.getListing.mockResolvedValue(baseListing);
    render(<EditListingPage />);
    fireEvent.click(await screen.findByRole('radio', {name:'Subscription'}));
    fireEvent.click(screen.getByRole('button', {name:'Save changes'}));
    await waitFor(() => expect(listingsApi.updateListing).toHaveBeenCalledOnce());
    expect(listingsApi.updateListing.mock.calls).toStrictEqual([['listing-1', {
      ...basePatch, pricing_type: 'subscription',
    }]]);
  });

  it.each(publishedSaveModes)('shows the unchanged DRAFT_IN_PROGRESS sentence when updating a published description is refused with flag $flag', async ({ flag, saveLabel, expectedPricing }) => {
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
    const message='You already have a listing in progress. Finish or discard it first.';
    listingsApi.getListing.mockResolvedValue(baseListing);
    listingsApi.updateListing.mockRejectedValueOnce({response:{status:409,data:{detail:{code:'DRAFT_IN_PROGRESS',message}}}});
    render(<EditListingPage/>);
    fireEvent.change(await screen.findByLabelText('Description'),{target:{value:'Amended description'}});
    fireEvent.click(screen.getByRole('button',{name: saveLabel}));
    await waitFor(()=>expect(toast).toHaveBeenCalledWith('You already have a listing draft in progress. Open Seller Workspace to finish it before starting another.','error'));
    expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith('listing-1', {
      ...basePatch, ...expectedPricing, description: 'Amended description',
    });
    expect((screen.getByLabelText('Description') as HTMLTextAreaElement).value).toBe('Amended description');
  });

  it.each(['remove', 'edit'])('requires the seller to %s an overlong legacy tag before saving a title change', async (action) => {
    const invalidTag = '🌱'.repeat(41);
    const correctedTag = '🌱'.repeat(40);
    listingsApi.getListing.mockResolvedValue({
      ...baseListing,
      tags: [` finance ; ${invalidTag}\nCrop   yield`, 'FINANCE'],
    });
    render(<EditListingPage />);

    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Updated listing' } });
    const chips = within(screen.getByRole('list', { name: 'Listing tags' })).getAllByRole('listitem');
    expect(chips).toHaveLength(3);
    expect(within(chips[1]).getByText(invalidTag)).toBeTruthy();
    expect(within(chips[1]).getByText('Too long')).toBeTruthy();
    expect(screen.getByLabelText('Tags').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Shorten or remove tags over the limit to save.')).toBeTruthy();
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save changes' });
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(listingsApi.updateListing).not.toHaveBeenCalled();

    if (action === 'edit') {
      fireEvent.click(within(chips[1]).getByRole('button', { name: `Edit tag ${invalidTag}` }));
      const input = screen.getByLabelText<HTMLInputElement>('Tags');
      expect(input.value).toBe(invalidTag);
      fireEvent.change(input, { target: { value: correctedTag } });
      fireEvent.click(screen.getByRole('button', { name: 'Update tag' }));
    } else {
      fireEvent.click(within(chips[1]).getByRole('button', { name: `Remove tag ${invalidTag}` }));
    }

    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Listing saved', 'success'));
    expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith('listing-1', {
      ...basePatch,
      title: 'Updated listing',
      tags: action === 'edit' ? ['finance', correctedTag, 'Crop yield'] : ['finance', 'Crop yield'],
    });
  });

  it('marks the chip named by an indexed backend tag validation error', async () => {
    listingsApi.getListing.mockResolvedValue({ ...baseListing, tags: ['finance', 'Crop yield'] });
    listingsApi.updateListing.mockRejectedValueOnce({
      response: { status: 422, data: { detail: [{ loc: ['body', 'tags', 1], msg: 'Validation diagnostic' }] } },
    });
    render(<EditListingPage />);
    const save = await screen.findByRole<HTMLButtonElement>('button', { name: 'Save changes' });
    fireEvent.click(save);

    await screen.findByText('Edit or remove the marked tags to save.');
    const chips = within(screen.getByRole('list', { name: 'Listing tags' })).getAllByRole('listitem');
    expect(within(chips[0]).queryByText('Invalid tag')).toBeNull();
    expect(within(chips[1]).getByText('Invalid tag')).toBeTruthy();
    expect(save.disabled).toBe(true);
    fireEvent.click(within(chips[1]).getByRole('button', { name: 'Remove tag Crop yield' }));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Listing saved', 'success'));
    expect(listingsApi.updateListing).toHaveBeenLastCalledWith('listing-1', basePatch);
  });

  it('shows inline guidance for a field-level tag rejection without an identifiable chip', async () => {
    const tags = ['finance', 'Crop yield'];
    listingsApi.getListing.mockResolvedValue({ ...baseListing, tags });
    listingsApi.updateListing.mockRejectedValueOnce({
      response: { status: 422, data: { detail: [{ loc: ['body', 'tags'], type: 'value_error', input: tags }] } },
    });
    render(<EditListingPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Review your tags and try saving again.')).toBeTruthy();
    expect(screen.getByLabelText('Tags').getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByText('Invalid tag')).toBeNull();
  });

  it.each(publishedSaveModes.flatMap(mode => [
    { status: 422, detail: [{ loc: ['body', 'description'], msg: 'Synthetic description validation diagnostic', type: 'value_error' }],
      message: 'Check the listing details and try again.' },
    { status: 401, detail: 'Synthetic authentication diagnostic', message: ACTION_AUTH_REFRESH },
  ].map(error => ({ ...mode, ...error }))))('shows fixed save guidance for HTTP $status and keeps the edit available with flag $flag', async ({
    flag, saveLabel, expectedPricing, status, detail, message,
  }) => {
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
    const { useToast: useActualToast } = await vi.importActual<typeof import('@/components/Toast')>('@/components/Toast');
    vi.mocked(useToast).mockImplementation(useActualToast);
    listingsApi.getListing.mockResolvedValue(baseListing);
    listingsApi.updateListing.mockRejectedValueOnce({ response: { status, data: { detail } } });
    render(<ToastProvider><EditListingPage /></ToastProvider>);

    const description = await screen.findByLabelText<HTMLTextAreaElement>('Description');
    fireEvent.change(description, { target: { value: 'Amended description' } });
    fireEvent.click(screen.getByRole('button', { name: saveLabel }));

    expect(within(await screen.findByRole('alert')).getByText(message)).toBeTruthy();
    expect(description.value).toBe('Amended description');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: saveLabel }).disabled).toBe(false);
    expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith(
      'listing-1', { ...basePatch, ...expectedPricing, description: 'Amended description' },
    );
  });

  it.each([
    { action: 'Unpublish', flag: 'true' },
    { action: 'Publish', flag: 'true' },
    ...publishedSaveModes.map(({ saveLabel, flag }) => ({ action: saveLabel, flag })),
  ])('maps $action readiness failures to a readable toast and setup link', async ({ action, flag }) => {
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
    const error = { response: { data: { detail: {
      error: 'capability_required', capability: 'seller', persisted_status: 'active',
      missing_steps: ['stripe_payouts_live'], reason: 'readiness_gap',
    } } } };
    listingsApi.getListing.mockResolvedValue({ ...baseListing, status: action === 'Publish' ? 'unlisted' : 'published' });
    const mutation = action === 'Unpublish' ? listingsApi.unpublishListing
      : action === 'Publish' ? listingsApi.publishListing : listingsApi.updateListing;
    mutation.mockRejectedValueOnce(error);
    render(<EditListingPage />);
    fireEvent.click(await screen.findByRole('button', { name: action }));
    await waitFor(() => expect(toast).toHaveBeenCalledExactlyOnceWith(
      'Finish seller setup first: Stripe payouts, then try again.', 'error',
    ));
    expect(screen.getByRole('link', { name: 'Finish seller setup' }).getAttribute('href')).toBe('/dashboard');
    expect(screen.getByText(action === 'Publish' ? 'unlisted' : 'published')).toBeTruthy();
    expect(screen.getByRole('button', { name: action }).hasAttribute('disabled')).toBe(false);
    expect(mutation).toHaveBeenCalledOnce();
  });

  it.each(['Unpublish', 'Publish'])('keeps unknown %s response objects out of toast text', async action => {
    const error = { response: { data: { detail: { error: 'unknown_backend_code', diagnostic: 'private details' } } } };
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      listingsApi.getListing.mockResolvedValue({ ...baseListing, status: action === 'Publish' ? 'unlisted' : 'published' });
      (action === 'Unpublish' ? listingsApi.unpublishListing : listingsApi.publishListing).mockRejectedValueOnce(error);
      render(<EditListingPage />);
      fireEvent.click(await screen.findByRole('button', { name: action }));
      await waitFor(() => expect(toast).toHaveBeenCalledExactlyOnceWith(LISTING_ACTION_FALLBACK, 'error'));
      expect(log).toHaveBeenCalledExactlyOnceWith('Listing action failed', error);
    } finally { log.mockRestore(); }
  });

  it('keeps publication usable with a malformed card read and validation error', async () => {
    const initial = useAuthStore.getInitialState();
    useAuthStore.setState({ user: { id: 'seller' } as never, token: 'token' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const get = vi.spyOn(api, 'get').mockImplementation(async url => {
      if (url !== '/seller/provenance') throw new Error('Unavailable');
      return { data: { ...empty, latest_ai_draft: {} } };
    });
    listingsApi.getListing.mockResolvedValue({ ...baseListing, status: 'unlisted' });
    listingsApi.publishListing.mockRejectedValueOnce({
      isAxiosError: true, response: { status: 422, data: { detail: [{ loc: {} }] } },
    });
    try {
      render(<EditListingPage />);
      const publish = await screen.findByRole<HTMLButtonElement>('button', { name: 'Publish' });
      await waitFor(() => expect(get).toHaveBeenCalledWith('/seller/provenance', expect.anything()));
      expect(screen.queryByText('Provenance & Rights')).toBeNull();
      fireEvent.click(publish);
      await waitFor(() => expect(toast).toHaveBeenCalled());
      expect(publish.disabled).toBe(false);
      fireEvent.click(publish);
      await waitFor(() => expect(toast).toHaveBeenCalledWith('Listing published', 'success'));
    } finally {
      cleanup();
      useAuthStore.setState(initial, true);
    }
  });

  it('shows Publish and not Unpublish for unlisted listings, then marks publish success locally', async () => {
    listingsApi.getListing.mockResolvedValue({
      ...baseListing,
      status: 'unlisted',
    });

    render(<EditListingPage />);

    const publishButton = await screen.findByRole('button', { name: /^Publish$/ });
    expect(screen.queryByRole('button', { name: /^Unpublish$/ })).toBeNull();

    fireEvent.click(publishButton);

    await waitFor(() => {
      expect(listingsApi.publishListing).toHaveBeenCalledWith('listing-1');
    });
    expect(identityApi.refreshSellerLegalIdentity).not.toHaveBeenCalled();
    expect(identityApi.getSellerLegalIdentity).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('Listing published', 'success');
    expect(await screen.findByText('published')).toBeTruthy();
    expect(screen.queryByText('How can buyers use this data?')).toBeNull();
  });

  it('keeps publish disabled until licence covenant authority is confirmed and posts the exact selection',async()=>{
    listingsApi.getListing.mockResolvedValue({...baseListing,status:'unlisted'});
    capabilitiesApi.getSellerWorkspaceCapabilities.mockResolvedValue({listing_licenses:true});
    render(<EditListingPage/>);
    const publish=await screen.findByRole('button',{name:'Publish'}) as HTMLButtonElement;
    expect(within(screen.getByText('How can buyers use this data?').closest('fieldset')!).getAllByRole('radio')).toHaveLength(2);expect((screen.getByLabelText('Allow AI/ML training') as HTMLInputElement).checked).toBe(true);
    expect(publish.disabled).toBe(true);
    const details=screen.getByText('Read the summary and full terms').closest('details')!;
    Object.defineProperty(details,'open',{value:true,configurable:true});fireEvent(details,new Event('toggle'));
    fireEvent.change(screen.getByLabelText('Signer full name'),{target:{value:'Sam Seller'}});
    fireEvent.change(screen.getByLabelText('Signer title'),{target:{value:'Director'}});
    fireEvent.click(screen.getByLabelText('Confirm covenant and authority'));
    expect(publish.disabled).toBe(false);fireEvent.click(publish);
    await waitFor(()=>expect(listingsApi.publishListing).toHaveBeenCalledWith('listing-1',{
      kind:'standard',version:'1.1',ai_training:true,license_document_id:null,
      license_sha256:'881266a455d100e6b263ec121523001e5e53f6e3bf3bd97047e29ae39f8959fb',rider_sha256:null,
      covenant_code:'marketplace-listing',covenant_version:'1.1',covenant_sha256:'58eff1def7acb59db75920fe0da89a3f4f87bb12bd6765ec8eae231bbea118b5',
      seller_acceptance:{signer_name:'Sam Seller',signer_title:'Director',authority_confirmed:true},
      identity_version:4,
    }));
  });

  async function completeLicence(){
    const publish=await screen.findByRole('button',{name:'Publish'}) as HTMLButtonElement;
    const details=screen.getByText('Read the summary and full terms').closest('details')!;
    Object.defineProperty(details,'open',{value:true,configurable:true});fireEvent(details,new Event('toggle'));
    fireEvent.change(screen.getByLabelText('Signer full name'),{target:{value:'Sam Seller'}});
    fireEvent.change(screen.getByLabelText('Signer title'),{target:{value:'Director'}});
    fireEvent.click(screen.getByLabelText('Confirm covenant and authority'));
    expect(publish.disabled).toBe(false);
    return publish;
  }

  it('refreshes then reads the legal identity at publish time and sends its version',async()=>{
    const order:string[]=[];
    identityApi.refreshSellerLegalIdentity.mockImplementation(async()=>{order.push('refresh');return knownIdentity;});
    identityApi.getSellerLegalIdentity.mockImplementation(async()=>{order.push('get');return knownIdentity;});
    listingsApi.getListing.mockResolvedValue({...baseListing,status:'unlisted'});
    capabilitiesApi.getSellerWorkspaceCapabilities.mockResolvedValue({listing_licenses:true});
    render(<EditListingPage/>);
    const publish=await completeLicence();
    expect(order).toEqual([]);
    fireEvent.click(publish);
    await waitFor(()=>expect(listingsApi.publishListing).toHaveBeenCalled());
    expect(order).toEqual(['refresh','get']);
    expect(listingsApi.publishListing.mock.calls[0][1].identity_version).toBe(4);
  });

  it('does not block a seller without a personal legal identity (organization sellers resolve identity server-side)',async()=>{
    const required={status:'required',source:null,legal_name:null,jurisdiction:null,version:null,seller_editable:true};
    identityApi.refreshSellerLegalIdentity.mockRejectedValue(new Error('stripe unavailable'));identityApi.getSellerLegalIdentity.mockResolvedValue(required);
    listingsApi.getListing.mockResolvedValue({...baseListing,status:'unlisted'});
    capabilitiesApi.getSellerWorkspaceCapabilities.mockResolvedValue({listing_licenses:true});
    render(<EditListingPage/>);
    fireEvent.click(await completeLicence());
    await waitFor(()=>expect(listingsApi.publishListing).toHaveBeenCalled());
    expect(listingsApi.publishListing.mock.calls[0][1]).not.toHaveProperty('identity_version');
    expect(listingsApi.publishListing.mock.calls[0][1].seller_acceptance.authority_confirmed).toBe(true);
  });

  it('explains a backend legal identity refusal instead of a generic failure',async()=>{
    const required={status:'required',source:null,legal_name:null,jurisdiction:null,version:null,seller_editable:true};
    identityApi.getSellerLegalIdentity.mockResolvedValue(required);
    listingsApi.publishListing.mockRejectedValue({response:{status:409,data:{detail:{code:'SELLER_LEGAL_IDENTITY_REQUIRED'}}}});
    listingsApi.getListing.mockResolvedValue({...baseListing,status:'unlisted'});
    capabilitiesApi.getSellerWorkspaceCapabilities.mockResolvedValue({listing_licenses:true});
    render(<EditListingPage/>);
    fireEvent.click(await completeLicence());
    expect((await screen.findByRole('alert')).textContent).toContain('Save your legal name and country before publishing a licensed listing.');
    expect(toast).not.toHaveBeenCalledWith(expect.anything(),'error');
  });

  it('shows Unpublish and not Publish for published listings, then switches local status to unlisted', async () => {
    listingsApi.getListing.mockResolvedValue(baseListing);

    render(<EditListingPage />);

    const unpublishButton = await screen.findByRole('button', { name: /^Unpublish$/ });
    expect(screen.queryByRole('button', { name: /^Publish$/ })).toBeNull();

    fireEvent.click(unpublishButton);

    await waitFor(() => {
      expect(listingsApi.unpublishListing).toHaveBeenCalledWith('listing-1');
    });
    expect(toast).toHaveBeenCalledWith('Listing unpublished', 'success');
    expect(await screen.findByRole('button', { name: /^Publish$/ })).toBeTruthy();
    expect(screen.getByText('unlisted')).toBeTruthy();
  });

  it.each(publishedSaveModes)('keeps compliance and the fallback row count on a metadata-only save at the unchanged $25 price with flag $flag', async ({ flag, saveLabel, expectedPricing }) => {
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
    listingsApi.getListing.mockResolvedValue(baseListing);
    render(<EditListingPage />);

    expect(await screen.findByDisplayValue('Reviewed by legal.')).toBeTruthy();
    expect(screen.getByDisplayValue('100')).toBeTruthy();
    const price = screen.getByLabelText<HTMLInputElement>('Price (USD)', { exact: true });
    expect(price.value).toBe('25');
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Updated metadata' } });
    fireEvent.click(screen.getByRole('button', { name: saveLabel }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith('Listing saved', 'success'));
    expect(listingsApi.updateListing.mock.calls).toStrictEqual([['listing-1', {
      title: 'Example listing',
      description: 'Updated metadata',
      category: 'Technology',
      tags: ['finance'],
      ...expectedPricing,
      data_format: 'csv',
      source_row_count: 100,
      compliance_frameworks: ['GDPR'],
      compliance_notes: 'Reviewed by legal.',
    }]]);
    expect(price.value).toBe('25');
  });

  it.each(['', null, undefined])('omits an empty stored format on a title-only save (%s)', async (data_format) => {
    listingsApi.getListing.mockResolvedValue({ ...baseListing, data_format });
    render(<EditListingPage />);
    const title = await screen.findByDisplayValue(baseListing.title);
    const initialFormat = screen.getAllByRole('combobox').find(select => within(select).queryByRole('option', { name: 'CSV' })) as HTMLSelectElement;
    expect(within(initialFormat).getByRole('option', { name: 'No common table format' })).toBeTruthy();
    expect(initialFormat.value).toBe('');
    fireEvent.change(title, { target: { value: 'Updated title only' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    const { data_format: _format, ...patchWithoutFormat } = basePatch;
    await waitFor(() => expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith('listing-1', {
      ...patchWithoutFormat, title: 'Updated title only',
    }));
    expect(listingsApi.updateListing.mock.calls[0][1]).not.toHaveProperty('data_format');
    const format = screen.getAllByRole('combobox').find(select => within(select).queryByRole('option', { name: 'CSV' })) as HTMLSelectElement;
    expect(format.value).toBe('');
    expect(within(format).getByRole('option', { name: 'No common table format' })).toBeTruthy();
  });

  it('preserves a stored CSV format on a title-only save', async () => {
    listingsApi.getListing.mockResolvedValue(baseListing);
    render(<EditListingPage />);
    const title = await screen.findByDisplayValue(baseListing.title);
    fireEvent.change(title, { target: { value: 'Updated title only' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith('listing-1', {
      ...basePatch, title: 'Updated title only',
    }));
  });

  it('does not offer an empty option for a stored CSV format', async () => {
    listingsApi.getListing.mockResolvedValue(baseListing);
    render(<EditListingPage />);
    await screen.findByDisplayValue(baseListing.title);
    const format = screen.getAllByRole('combobox').find(select => within(select).queryByRole('option', { name: 'CSV' })) as HTMLSelectElement;
    expect(format.value).toBe('csv');
    expect(Array.from(format.options).map(option => option.value)).not.toContain('');
  });

  it('stops offering an empty option after saving a newly selected format', async () => {
    listingsApi.getListing.mockResolvedValue({ ...baseListing, data_format: null });
    render(<EditListingPage />);
    await screen.findByDisplayValue(baseListing.title);
    const format = screen.getAllByRole('combobox').find(select => within(select).queryByRole('option', { name: 'CSV' })) as HTMLSelectElement;
    fireEvent.change(format, { target: { value: 'parquet' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith('listing-1', {
      ...basePatch, data_format: 'parquet',
    }));
    await waitFor(() => expect(Array.from(format.options).map(option => option.value)).not.toContain(''));
    expect(format.value).toBe('parquet');
  });

  it('keeps a newly selected format consistent through a deferred save and a second title-only save', async () => {
    listingsApi.getListing.mockResolvedValue({ ...baseListing, data_format: null });
    let resolveSave!: (value: object) => void;
    listingsApi.updateListing.mockReturnValueOnce(new Promise(resolve => { resolveSave = resolve; }));
    render(<EditListingPage />);
    const title = await screen.findByDisplayValue(baseListing.title);
    const format = screen.getAllByRole('combobox').find(select => within(select).queryByRole('option', { name: 'CSV' })) as HTMLSelectElement;
    expect(format.value).toBe('');
    expect(format.disabled).toBe(false);
    expect(within(format).getByRole('option', { name: 'No common table format' })).toBeTruthy();

    fireEvent.change(format, { target: { value: 'parquet' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(listingsApi.updateListing).toHaveBeenNthCalledWith(1, 'listing-1', {
      ...basePatch, data_format: 'parquet',
    });
    expect(format.disabled).toBe(true);
    expect(toast).not.toHaveBeenCalledWith('Listing saved', 'success');

    await act(async () => { resolveSave({}); });
    expect(format.disabled).toBe(false);
    expect(format.value).toBe('parquet');
    expect(format.selectedOptions[0].textContent).toBe('PARQUET');
    expect(Array.from(format.options).map(option => option.value)).not.toContain('');
    expect(toast).toHaveBeenCalledWith('Listing saved', 'success');

    fireEvent.change(title, { target: { value: 'Updated title after format save' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(listingsApi.updateListing).toHaveBeenNthCalledWith(2, 'listing-1', {
      ...basePatch, title: 'Updated title after format save', data_format: 'parquet',
    }));
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
    expect(format.value).toBe('parquet');
    expect(Array.from(format.options).map(option => option.value)).not.toContain('');
  });

  it('prefers source_row_count when both row count fields are present', async () => {
    listingsApi.getListing.mockResolvedValue({
      ...baseListing,
      source_row_count: 75,
    });

    render(<EditListingPage />);

    expect(await screen.findByDisplayValue('75')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith('listing-1', {
        ...basePatch, source_row_count: 75,
      });
    });
  });

  it('preserves an explicit zero source_row_count over row_count', async () => {
    listingsApi.getListing.mockResolvedValue({
      ...baseListing,
      source_row_count: 0,
    });

    render(<EditListingPage />);

    expect(await screen.findByDisplayValue('0')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith('listing-1', {
        ...basePatch, source_row_count: 0,
      });
    });
  });

  it('defaults an absent row count to zero and keeps it in the update payload', async () => {
    const { row_count: _rowCount, ...listingWithoutRowCount } = baseListing;
    listingsApi.getListing.mockResolvedValue(listingWithoutRowCount);

    render(<EditListingPage />);

    expect(await screen.findByDisplayValue('0')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith('listing-1', {
        ...basePatch, source_row_count: 0,
      });
    });
  });

  it.each(publishedSaveModes)('loads and pastes over-limit descriptions intact while blocking save with flag $flag', async ({ flag, saveLabel }) => {
    vi.stubEnv('NEXT_PUBLIC_PUBLIC_LISTING_FLOOR_ENABLED', flag);
    listingsApi.getListing.mockResolvedValue({ ...baseListing, description: 'x'.repeat(11000) });
    render(<EditListingPage />);
    const field = await screen.findByLabelText<HTMLTextAreaElement>('Description');
    expect(field.value).toHaveLength(11000);
    expect(field.hasAttribute('maxlength')).toBe(false);
    expect(screen.getByText('Shorten the description to 10,000 characters to save.')).toBeTruthy();
    const save = screen.getByRole<HTMLButtonElement>('button', { name: saveLabel });
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(listingsApi.updateListing).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: '😀'.repeat(11000) } });
    expect([...field.value]).toHaveLength(11000);
    expect(save.disabled).toBe(true);
    fireEvent.change(field, { target: { value: '😀'.repeat(10000) } });
    expect(save.disabled).toBe(false);
  });

  describe('seller Terms before a first publication', () => {
    const required = { response: { status: 403, data: { detail: {
      code: 'TERMS_ACCEPTANCE_REQUIRED', terms_url: 'https://evil.test/terms', acceptance_url: 'https://evil.test/accept',
      web_path: '//evil.test/legal/terms/accept?context=seller',
    } } } };
    const unavailable = { response: { status: 503, data: { detail: { code: 'TERMS_CHECK_UNAVAILABLE', retryable: true } } } };
    const acceptHref = '/legal/terms/accept?context=seller&redirect=%2Fdashboard%2Flistings%2Flisting-1%2Fedit';
    const initialAuth = useAuthStore.getInitialState();
    afterEach(() => { useAuthStore.setState(initialAuth, true); sessionStorage.clear(); });

    async function publishRefused(error: unknown) {
      listingsApi.getListing.mockResolvedValue({ ...baseListing, status: 'unlisted' });
      listingsApi.publishListing.mockRejectedValueOnce(error);
      render(<EditListingPage />);
      fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));
      return screen.findByText(/Terms/, { selector: '[role="alert"] p' });
    }

    it('asks for Terms with a fixed acceptance link that returns to this editor', async () => {
      const message = await publishRefused(required);
      expect(message.textContent).toBe('Accept the current Terms to publish this listing. Your draft is saved.');
      const alert = message.closest('[role="alert"]') as HTMLElement;
      const link = within(alert).getByRole('link', { name: 'Review and accept Terms' });
      expect(link.getAttribute('href')).toBe(acceptHref);
      link.focus();
      expect(document.activeElement).toBe(link);
      expect(toast).not.toHaveBeenCalledWith(expect.anything(), 'error');
      expect(screen.getByText('unlisted')).toBeTruthy();
      expect(document.body.innerHTML).not.toContain('evil.test');
    });

    it('offers a retry when the Terms check is unavailable and publishes on retry', async () => {
      const message = await publishRefused(unavailable);
      expect(message.textContent).toBe("We couldn't check your Terms acceptance. Your draft is saved. Try again.");
      const alert = message.closest('[role="alert"]') as HTMLElement;
      expect(within(alert).queryByRole('link')).toBeNull();
      fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(listingsApi.publishListing).toHaveBeenCalledTimes(2));
      expect(await screen.findByText('published')).toBeTruthy();
      expect(screen.queryByText(/Terms acceptance/)).toBeNull();
    });

    it.each([
      ['Terms refusal', required, 'Accept the current Terms to publish this listing. Your draft is saved, but your latest changes are not. Save them before you review the Terms.'],
      ['Terms check outage', unavailable, "We couldn't check your Terms acceptance. Your draft is saved, but your latest changes are not. Try again."],
    ])('does not claim unsaved edits are saved on a %s, until they are saved', async (_name, error, unsavedText) => {
      listingsApi.getListing.mockResolvedValue({ ...baseListing, status: 'unlisted' });
      listingsApi.publishListing.mockRejectedValueOnce(error);
      render(<EditListingPage />);
      fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Edited title' } });
      fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
      expect((await screen.findByText(unsavedText)).closest('[role="alert"]')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith('Listing saved', 'success'));
      expect(screen.queryByText(unsavedText)).toBeNull();
      expect(screen.getByText(/Your draft is saved\./)).toBeTruthy();
    });

    it.each([
      ['another 403', { response: { status: 403, data: { detail: { code: 'SELLER_SUSPENDED' } } } }],
      ['a 403 string detail', { response: { status: 403, data: { detail: 'TERMS_ACCEPTANCE_REQUIRED' } } }],
      ['the Terms code on a 503', { response: { status: 503, data: { detail: { code: 'TERMS_ACCEPTANCE_REQUIRED' } } } }],
      ['another 503', { response: { status: 503, data: { detail: 'Listing publication is unavailable' } } }],
      ['the outage code on a 403', { response: { status: 403, data: { detail: { code: 'TERMS_CHECK_UNAVAILABLE' } } } }],
    ])('keeps the existing publish error for %s', async (_name, error) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      listingsApi.getListing.mockResolvedValue({ ...baseListing, status: 'unlisted' });
      listingsApi.publishListing.mockRejectedValueOnce(error);
      render(<EditListingPage />);
      fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.any(String), 'error'));
      expect(screen.queryByText(/Terms acceptance|Accept the current Terms/)).toBeNull();
      expect(screen.queryByRole('link', { name: 'Review and accept Terms' })).toBeNull();
    });

    it('keeps the licence choice through the acceptance round trip and publishes it after return', async () => {
      useAuthStore.setState({ ...initialAuth, user: { id: 'seller-1' } as never, token: 'token', isAuthenticated: true, hydrated: true }, true);
      listingsApi.getListing.mockResolvedValue({ ...baseListing, status: 'unlisted' });
      capabilitiesApi.getSellerWorkspaceCapabilities.mockResolvedValue({ listing_licenses: true });
      listingsApi.publishListing.mockRejectedValueOnce(required);
      const first = render(<EditListingPage />);
      await screen.findByRole('button', { name: 'Publish' });
      fireEvent.click(screen.getByLabelText('Allow AI/ML training'));
      const publish = await completeLicence();
      fireEvent.click(publish);
      expect((await screen.findByRole('link', { name: 'Review and accept Terms' })).getAttribute('href')).toBe(acceptHref);
      const sent = listingsApi.publishListing.mock.calls[0][1];
      expect(sent.ai_training).toBe(false);
      first.unmount();

      // The acceptance page sends the seller back to the same editor.
      render(<EditListingPage />);
      const again = await screen.findByRole('button', { name: 'Publish' }) as HTMLButtonElement;
      expect((screen.getByLabelText('Allow AI/ML training') as HTMLInputElement).checked).toBe(false);
      expect((screen.getByLabelText('Signer full name') as HTMLInputElement).value).toBe('Sam Seller');
      await waitFor(() => expect(again.disabled).toBe(false));
      fireEvent.click(again);
      await waitFor(() => expect(listingsApi.publishListing).toHaveBeenCalledTimes(2));
      expect(listingsApi.publishListing.mock.calls[1][1]).toEqual(sent);
      expect(await screen.findByText('published')).toBeTruthy();
      expect(sessionStorage.length).toBe(0);
    });

    const licenceKey = 'seller-terms-licence:seller-1:listing-1';
    async function refusedWithLicence() {
      useAuthStore.setState({ ...initialAuth, user: { id: 'seller-1' } as never, token: 'token', isAuthenticated: true, hydrated: true }, true);
      listingsApi.getListing.mockResolvedValue({ ...baseListing, status: 'unlisted' });
      capabilitiesApi.getSellerWorkspaceCapabilities.mockResolvedValue({ listing_licenses: true });
      listingsApi.publishListing.mockRejectedValueOnce(required);
      render(<EditListingPage />);
      await screen.findByRole('button', { name: 'Publish' });
      const publish = await completeLicence();
      fireEvent.click(publish);
      await screen.findByRole('link', { name: 'Review and accept Terms' });
      expect(sessionStorage.getItem(licenceKey)).not.toBeNull();
      return publish;
    }

    it('removes the kept licence choice once the listing is published in the same tab', async () => {
      const publish = await refusedWithLicence();
      // Terms accepted in another tab; the seller publishes here.
      await waitFor(() => expect(publish.disabled).toBe(false));
      fireEvent.click(publish);
      expect(await screen.findByText('published')).toBeTruthy();
      expect(sessionStorage.getItem(licenceKey)).toBeNull();
    });

    it('stores the licence choice the seller changes after a Terms refusal in place of the kept one', async () => {
      await refusedWithLicence();
      expect(JSON.parse(sessionStorage.getItem(licenceKey)!).ai_training).toBe(true);
      fireEvent.click(screen.getByLabelText('Allow AI/ML training'));
      expect(JSON.parse(sessionStorage.getItem(licenceKey)!).ai_training).toBe(false);
    });

    it('brings back the licence choice the seller changed after a Terms refusal', async () => {
      await refusedWithLicence();
      fireEvent.click(screen.getByLabelText('Allow AI/ML training'));
      cleanup();

      // The acceptance page sends the seller back to the same editor.
      render(<EditListingPage />);
      await screen.findByRole('button', { name: 'Publish' });
      expect((screen.getByLabelText('Allow AI/ML training') as HTMLInputElement).checked).toBe(false);
      expect((screen.getByLabelText('Signer full name') as HTMLInputElement).value).toBe('Sam Seller');
    });

    it('stores no licence choice when the seller changes it after a Terms check outage', async () => {
      useAuthStore.setState({ ...initialAuth, user: { id: 'seller-1' } as never, token: 'token', isAuthenticated: true, hydrated: true }, true);
      listingsApi.getListing.mockResolvedValue({ ...baseListing, status: 'unlisted' });
      capabilitiesApi.getSellerWorkspaceCapabilities.mockResolvedValue({ listing_licenses: true });
      listingsApi.publishListing.mockRejectedValueOnce(unavailable);
      render(<EditListingPage />);
      fireEvent.click(await completeLicence());
      await screen.findByText("We couldn't check your Terms acceptance. Your draft is saved. Try again.");
      fireEvent.click(screen.getByLabelText('Allow AI/ML training'));
      expect(sessionStorage.length).toBe(0);
    });

    it.each([
      ['an array', []],
      ['a string', 'licence'],
      ['a number', 7],
    ])('ignores a kept licence choice that is %s, like a server value', async (_shape, kept) => {
      useAuthStore.setState({ ...initialAuth, user: { id: 'seller-1' } as never, token: 'token', isAuthenticated: true, hydrated: true }, true);
      sessionStorage.setItem(licenceKey, JSON.stringify(kept));
      listingsApi.getListing.mockResolvedValue({ ...baseListing, status: 'unlisted' });
      capabilitiesApi.getSellerWorkspaceCapabilities.mockResolvedValue({ listing_licenses: true });
      render(<EditListingPage />);
      await screen.findByRole('button', { name: 'Publish' });
      expect((screen.getByLabelText('Allow AI/ML training') as HTMLInputElement).checked).toBe(true);
      expect(sessionStorage.getItem(licenceKey)).toBeNull();
      await completeLicence();
      expect(screen.queryByText(/Terms acceptance|Accept the current Terms/)).toBeNull();
    });

    it('keeps the Terms notice and focus on its disabled retry while the retry runs', async () => {
      let settle: (value: unknown) => void = () => {};
      listingsApi.getListing.mockResolvedValue({ ...baseListing, status: 'unlisted' });
      listingsApi.publishListing.mockRejectedValueOnce(unavailable).mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
      render(<EditListingPage />);
      fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));
      const alert = (await screen.findByText("We couldn't check your Terms acceptance. Your draft is saved. Try again.")).closest('[role="alert"]') as HTMLElement;
      const retry = within(alert).getByRole('button', { name: 'Try again' }) as HTMLButtonElement;
      retry.focus();
      fireEvent.click(retry);
      await waitFor(() => expect(listingsApi.publishListing).toHaveBeenCalledTimes(2));
      expect(retry.isConnected).toBe(true);
      expect(retry.disabled).toBe(true);
      expect(document.activeElement).toBe(retry);
      await act(async () => { settle({}); });
      expect(await screen.findByText('published')).toBeTruthy();
      expect(screen.queryByText(/Terms acceptance/)).toBeNull();
    });
  });
});
