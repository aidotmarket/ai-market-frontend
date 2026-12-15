// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';
import EditListingPage from './page';
import { ToastProvider, useToast } from '@/components/Toast';
import { ACTION_AUTH_REFRESH } from '@/lib/action-auth-error';
import { LISTING_ACTION_FALLBACK } from '@/lib/listing-action-error';
import { nativeClient } from '@/api/connector-seller-settings';
import { ESTATE_INVENTORY, ESTATE_PRESENTATION } from '@/api/listingAuthority';
import { EMPTY_LISTING_DRAFT } from '@/api/sellerListingDraft';
import { useAuthStore } from '@/store/auth';
import estateInventory from '@/tests/fixtures/estate/public-surface-inventory-estate-v1.json';
import { publicListingPriceCopy } from '@/lib/public-listing-price';

const routerPush = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ push: routerPush }));

const listingsApi = vi.hoisted(() => ({
  getListing: vi.fn(),
  updateListing: vi.fn(),
  unpublishListing: vi.fn(),
  publishListing: vi.fn(),
  getListingAccessWindow: vi.fn(),
}));
const capabilitiesApi = vi.hoisted(() => ({getSellerWorkspaceCapabilities:vi.fn(), getAuthorityCapabilities: vi.fn(), readAuthorityReview: vi.fn()}));
const draftApi = vi.hoisted(() => ({readListingDraft: vi.fn()}));
const gatewayApi = vi.hoisted(() => ({getGatewayListingSource: vi.fn()}));
const gatewaySource = vi.hoisted(() => vi.fn());
vi.mock('@/components/gateways/ListingGatewaySource', () => ({ default: gatewaySource }));
vi.mock('@/components/listing/ListingDocumentsEditor', () => ({default: () => null}));
vi.mock('@/api/sellerWorkspace', async original => ({...await original<typeof import('@/api/sellerWorkspace')>(), ...capabilitiesApi}));
vi.mock('@/api/sellerListingDraft', async original => ({...await original<typeof import('@/api/sellerListingDraft')>(), ...draftApi}));
vi.mock('@/api/sellerGateways', async original => ({...await original<typeof import('@/api/sellerGateways')>(), ...gatewayApi}));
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

describe('EditListingPage', () => {
  beforeEach(() => {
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

  it.each(['existing successor', 'reconfirmation receipt', 'stale publication'])(
    'keeps the published mandate and binds the pause action with %s', async mode => {
    const listingId = 'listing-1';
    const publishedAuthority = 'published-authority';
    const publishedVersion = 'published-listing-version';
    const successor = {draft_id: 'successor-draft', authority_version_id: 'successor-authority',
      listing_id: listingId, base_listing_version_id: publishedVersion, version: 1,
      content: EMPTY_LISTING_DRAFT, updated_at: '2026-01-01'};
    const {estate_zip_sha256, authority_document_sha256} = estateInventory.public_fields;
    const published = {authority_version_id: publishedAuthority, binding_hash: 'published-binding',
      published: {listing_version_id: publishedVersion, state: 'current', stop_sequence: 0,
        estate: {effective_deadline: '2027-01-01T00:00:00Z', expired: false, open_ended: true,
          estate_zip_sha256, authority_document_sha256}}};
    const previousAuth = useAuthStore.getState();
    useAuthStore.setState({user: {id: 'estate-seller'} as never, token: 'test-token'});
    listingsApi.getListing.mockResolvedValue(baseListing);
    listingsApi.getListingAccessWindow.mockResolvedValue({authority_version_id: publishedAuthority});
    capabilitiesApi.getAuthorityCapabilities.mockResolvedValue({import_enabled: true, contract_version: 'listing-authority-v1',
      handoff_versions: [1, 2], estate_import_enabled: true, estate_presentation_version: ESTATE_PRESENTATION,
      estate_inventory_version: ESTATE_INVENTORY});
    capabilitiesApi.readAuthorityReview.mockImplementation(async version => version === publishedAuthority ? published : {
      authority_version_id: successor.authority_version_id, binding_hash: 'successor-binding',
      public_review: {...estateInventory, public_fields: {...estateInventory.public_fields, title: 'Successor estate draft'}},
    });
    gatewayApi.getGatewayListingSource.mockResolvedValue({type: 'gateway'});
    draftApi.readListingDraft.mockResolvedValueOnce(mode === 'reconfirmation receipt' ? null : successor);
    const post = vi.spyOn(nativeClient, 'post');
    try {
      render(<EditListingPage/>);
      const mandate = await screen.findByRole('region', {name: 'Estate mandate'});
      if (mode === 'reconfirmation receipt') {
        draftApi.readListingDraft.mockResolvedValueOnce(successor);
        post.mockResolvedValueOnce({data: {draft_id: successor.draft_id, listing_id: listingId,
          authority_version_id: successor.authority_version_id}});
        fireEvent.click(within(mandate).getByRole('button', {name: 'Confirm mandate again'}));
        fireEvent.click(within(mandate).getByRole('button', {name: 'Confirm mandate again'}));
        await waitFor(() => expect(post).toHaveBeenCalledWith(
          `/listing-authority/versions/${publishedAuthority}/estate-reconfirm`,
          expect.objectContaining({expected_current_version: publishedVersion, confirmed: true}), expect.any(Object)));
      }
      await screen.findByRole('heading', {name: 'Successor estate draft'});
      expect(screen.getAllByRole('region', {name: 'Estate mandate'})).toEqual([mandate]);
      expect(within(mandate).getByText(/Current until/)).toBeTruthy();
      expect(within(mandate).getByText('Show details').closest('details')?.open).toBe(false);
      if (mode === 'stale publication') {
        const conflict = new AxiosError('stale version');
        conflict.response = {status: 409} as NonNullable<AxiosError['response']>;
        listingsApi.unpublishListing.mockRejectedValueOnce(conflict);
      }
      fireEvent.click(await screen.findByRole('button', {name: 'Pause sales'}));
      await waitFor(() => expect(listingsApi.unpublishListing).toHaveBeenCalledExactlyOnceWith(
        listingId, {expected_version: publishedVersion}));
      if (mode === 'stale publication') {
        const alert = await screen.findByRole('alert');
        expect(within(alert).getByText('The saved review changed. Refresh the review before continuing.')).toBeTruthy();
        expect(within(alert).getByRole('link', {name: 'Refresh review'}).getAttribute('href')).toBe('/dashboard/listings/listing-1/edit');
        expect(screen.getByRole<HTMLButtonElement>('button', {name: 'Pause sales'}).disabled).toBe(false);
        expect(screen.queryByRole('button', {name: 'Resume sales'})).toBeNull();
        return;
      }
      await screen.findByRole('button', {name: 'Resume sales'});
      post.mockResolvedValueOnce({data: {receipt: 'withdrawal', cutoff_at: '2026-12-08T00:00:00Z', authority_version_id: publishedAuthority}});
      fireEvent.click(within(mandate).getByRole('button', {name: 'Withdraw mandate'}));
      fireEvent.click(within(mandate).getByRole('button', {name: 'Withdraw mandate'}));
      expect(await within(mandate).findByRole('status')).toBeTruthy();
      expect(post).toHaveBeenLastCalledWith(
        `/listing-authority/versions/${publishedAuthority}/estate-withdraw`,
        expect.objectContaining({expected_current_version: publishedVersion, reason: 'mandate_withdrawn'}), expect.any(Object));
    } finally {
      cleanup();
      useAuthStore.setState(previousAuth);
      post.mockRestore();
      capabilitiesApi.getAuthorityCapabilities.mockReset();
      capabilitiesApi.readAuthorityReview.mockReset();
      gatewayApi.getGatewayListingSource.mockReset();
      draftApi.readListingDraft.mockReset();
    }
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
        'listing-1', expect.objectContaining({ price: Number(value.replace(',', '.')) }),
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
      fireEvent.click(screen.getByRole('button', { name: save }));
      await waitFor(() => expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith(
        'listing-1', expect.objectContaining({ price: amount }),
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
        expect(guidance.textContent).toContain('Use a dot or comma');
        expect(guidance.textContent).not.toContain('$999,999.99');
      }
      fireEvent.change(price, { target: { value: '0' } });
      fireEvent.click(save);
      await waitFor(() => expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith(
        'listing-1', expect.objectContaining({ price: 0 }),
      ));
      expect(price.getAttribute('aria-invalid')).toBe('false');

      fireEvent.change(price, { target: { value: '99,05' } });
      fireEvent.click(save);
      await waitFor(() => expect(listingsApi.updateListing).toHaveBeenLastCalledWith(
        'listing-1', expect.objectContaining({ price: 99.05 }),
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
        'listing-1', expect.objectContaining({ price: 1_000_000 }),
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
      expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith(
        'listing-1', expect.objectContaining({ title: 'Updated listing title' }),
      );
      const patch = listingsApi.updateListing.mock.calls[0][1];
      if (flag === 'true') {
        expect(patch).not.toHaveProperty('price');
        expect(patch).not.toHaveProperty('pricing_type');
      } else {
        expect(patch).toMatchObject({ price: 24.999, pricing_type: 'one_time' });
      }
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
    const patch = listingsApi.updateListing.mock.calls[0][1];
    expect(patch.price).toBe(250);
    expect(patch).not.toHaveProperty('subscription_price_monthly');
    expect(patch).not.toHaveProperty('pricing_type');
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
    const patch = listingsApi.updateListing.mock.calls[0][1];
    expect(patch.description).toBe('Changed copy');
    expect(patch).not.toHaveProperty('price');
    expect(patch).not.toHaveProperty('pricing_type');
    expect(patch).not.toHaveProperty('subscription_price_monthly');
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
    expect(listingsApi.updateListing.mock.calls[0][1]).toMatchObject({price:0, pricing_type:'subscription'});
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
    const patch = listingsApi.updateListing.mock.calls[0][1];
    expect(patch.pricing_type).toBe('subscription');
    expect(patch).not.toHaveProperty('price');
  });

  it('shows the unchanged DRAFT_IN_PROGRESS sentence when updating a published description is refused',async()=>{
    const message='You already have a listing in progress. Finish or discard it first.';
    listingsApi.getListing.mockResolvedValue(baseListing);
    listingsApi.updateListing.mockRejectedValueOnce({response:{status:409,data:{detail:{code:'DRAFT_IN_PROGRESS',message}}}});
    render(<EditListingPage/>);
    fireEvent.change(await screen.findByLabelText('Description'),{target:{value:'Amended description'}});
    fireEvent.click(screen.getByRole('button',{name:'Save Draft'}));
    await waitFor(()=>expect(toast).toHaveBeenCalledWith('You already have a listing draft in progress. Open Seller Workspace to finish it before starting another.','error'));
    expect(listingsApi.updateListing).toHaveBeenCalledOnce();
    expect((screen.getByLabelText('Description') as HTMLTextAreaElement).value).toBe('Amended description');
  });

  it.each([
    [422, [{ loc: ['body', 'description'], msg: 'Synthetic description validation diagnostic', type: 'value_error' }],
      'Check the listing details and try again.'],
    [401, 'Synthetic authentication diagnostic', ACTION_AUTH_REFRESH],
  ])('shows fixed Save Draft guidance for HTTP %i and keeps the edit available', async (status, detail, message) => {
    const { useToast: useActualToast } = await vi.importActual<typeof import('@/components/Toast')>('@/components/Toast');
    vi.mocked(useToast).mockImplementation(useActualToast);
    listingsApi.getListing.mockResolvedValue(baseListing);
    listingsApi.updateListing.mockRejectedValueOnce({ response: { status, data: { detail } } });
    render(<ToastProvider><EditListingPage /></ToastProvider>);

    const description = await screen.findByLabelText<HTMLTextAreaElement>('Description');
    fireEvent.change(description, { target: { value: 'Amended description' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));

    expect(within(await screen.findByRole('alert')).getByText(message)).toBeTruthy();
    expect(description.value).toBe('Amended description');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save Draft' }).disabled).toBe(false);
    expect(listingsApi.updateListing).toHaveBeenCalledExactlyOnceWith(
      'listing-1', expect.objectContaining({ description: 'Amended description' }),
    );
  });

  it.each(['Unpublish', 'Publish', 'Save Draft'])('maps %s readiness failures to a readable toast and setup link', async action => {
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

  it('falls back to row_count and saves it with the compliance fields', async () => {
    listingsApi.getListing.mockResolvedValue(baseListing);

    render(<EditListingPage />);

    expect(await screen.findByDisplayValue('Reviewed by legal.')).toBeTruthy();
    expect(screen.getByDisplayValue('100')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));

    await waitFor(() => {
      expect(listingsApi.updateListing).toHaveBeenCalledWith('listing-1', {
        title: 'Example listing',
        description: 'Useful dataset',
        category: 'Technology',
        tags: ['finance'],
        price: 25,
        pricing_type: 'one_time',
        data_format: 'csv',
        source_row_count: 100,
        compliance_frameworks: ['GDPR'],
        compliance_notes: 'Reviewed by legal.',
      });
    });
  });

  it.each(['', null, undefined])('omits an empty stored format on a title-only save (%s)', async (data_format) => {
    listingsApi.getListing.mockResolvedValue({ ...baseListing, data_format });
    render(<EditListingPage />);
    const title = await screen.findByDisplayValue(baseListing.title);
    const initialFormat = screen.getAllByRole('combobox').find(select => within(select).queryByRole('option', { name: 'CSV' })) as HTMLSelectElement;
    expect(within(initialFormat).getByRole('option', { name: 'No common table format' })).toBeTruthy();
    expect(initialFormat.value).toBe('');
    fireEvent.change(title, { target: { value: 'Updated title only' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));
    await waitFor(() => expect(listingsApi.updateListing).toHaveBeenCalledWith('listing-1', expect.objectContaining({
      title: 'Updated title only',
    })));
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
    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));
    await waitFor(() => expect(listingsApi.updateListing).toHaveBeenCalledWith('listing-1', expect.objectContaining({
      title: 'Updated title only', data_format: 'csv',
    })));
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
    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));
    await waitFor(() => expect(listingsApi.updateListing).toHaveBeenCalledWith('listing-1', expect.objectContaining({
      data_format: 'parquet',
    })));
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
    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));
    expect(listingsApi.updateListing).toHaveBeenNthCalledWith(1, 'listing-1', expect.objectContaining({ data_format: 'parquet' }));
    expect(format.disabled).toBe(true);
    expect(toast).not.toHaveBeenCalledWith('Listing saved', 'success');

    await act(async () => { resolveSave({}); });
    expect(format.disabled).toBe(false);
    expect(format.value).toBe('parquet');
    expect(format.selectedOptions[0].textContent).toBe('PARQUET');
    expect(Array.from(format.options).map(option => option.value)).not.toContain('');
    expect(toast).toHaveBeenCalledWith('Listing saved', 'success');

    fireEvent.change(title, { target: { value: 'Updated title after format save' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));
    await waitFor(() => expect(listingsApi.updateListing).toHaveBeenNthCalledWith(2, 'listing-1', expect.objectContaining({
      title: 'Updated title after format save', data_format: 'parquet',
    })));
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

    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));

    await waitFor(() => {
      expect(listingsApi.updateListing).toHaveBeenCalledWith(
        'listing-1',
        expect.objectContaining({ source_row_count: 75 }),
      );
    });
  });

  it('preserves an explicit zero source_row_count over row_count', async () => {
    listingsApi.getListing.mockResolvedValue({
      ...baseListing,
      source_row_count: 0,
    });

    render(<EditListingPage />);

    expect(await screen.findByDisplayValue('0')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));

    await waitFor(() => {
      expect(listingsApi.updateListing).toHaveBeenCalledWith(
        'listing-1',
        expect.objectContaining({ source_row_count: 0 }),
      );
    });
  });

  it('defaults an absent row count to zero and keeps it in the update payload', async () => {
    const { row_count: _rowCount, ...listingWithoutRowCount } = baseListing;
    listingsApi.getListing.mockResolvedValue(listingWithoutRowCount);

    render(<EditListingPage />);

    expect(await screen.findByDisplayValue('0')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save Draft' }));

    await waitFor(() => {
      expect(listingsApi.updateListing).toHaveBeenCalledWith(
        'listing-1',
        expect.objectContaining({ source_row_count: 0 }),
      );
    });
  });
});

it('loads and pastes over-limit descriptions intact while blocking Save Draft',async()=>{
 listingsApi.getListing.mockResolvedValue({...baseListing,description:'x'.repeat(11000)});
 listingsApi.updateListing.mockClear();
 render(<EditListingPage/>);
 const field=await screen.findByLabelText('Description') as HTMLTextAreaElement;
 expect(field.value).toHaveLength(11000);expect(field.hasAttribute('maxlength')).toBe(false);
 expect(screen.getByText('Shorten the description to 10,000 characters to save.')).toBeTruthy();
 const save=screen.getByRole('button',{name:'Save Draft'}) as HTMLButtonElement;
 expect(save.disabled).toBe(true);fireEvent.click(save);expect(listingsApi.updateListing).not.toHaveBeenCalled();
 fireEvent.change(field,{target:{value:'😀'.repeat(11000)}});expect([...field.value]).toHaveLength(11000);expect(save.disabled).toBe(true);
 fireEvent.change(field,{target:{value:'😀'.repeat(10000)}});expect(save.disabled).toBe(false);
});
