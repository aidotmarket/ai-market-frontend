// @vitest-environment jsdom
import React, { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ListingPage from './page';
import { getMyListings, getSellerListing, getListingOwnership, getPendingSellerTermsListings } from '@/api/listings';
import { getConnectStatus } from '@/api/connect';
import licenceFixture from '@/tests/fixtures/s1931-listing-license-display.json';
import { getGatewayListingSource } from '@/api/sellerGateways';
import { getCloudflareVerifierStatus, getAwsVerifierStatus, setupAwsVerifier, type AWSVerifierStatus } from '@/api/dataVerificationGateway';
const auth = vi.hoisted(() => ({ user: { id: 'seller' }, isAuthenticated: true, hydrated: true }));
vi.mock('@/store/auth', () => ({ useAuthStore: () => auth }));
vi.mock('@/api/listings', () => ({ getMyListings: vi.fn(), getSellerListing: vi.fn(), getListingOwnership: vi.fn(), getPendingSellerTermsListings: vi.fn() }));
vi.mock('@/api/connect', () => ({ getConnectStatus: vi.fn() }));
vi.mock('@/api/sellerGateways', () => ({ getGatewayListingSource: vi.fn() }));
vi.mock('@/api/dataVerificationGateway', async importOriginal => ({ ...await importOriginal<typeof import('@/api/dataVerificationGateway')>(), getCloudflareVerifierStatus: vi.fn(), getAwsVerifierStatus: vi.fn(), setupAwsVerifier: vi.fn() }));
const originalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage')!;
const awsStatus: AWSVerifierStatus = {
  state: 'none', eligible: true, connection_id: 'verified-aws-connection',
  runner_id: null, region: 'eu-north-1', code_sha256: null,
  registered_at: null, last_seen_at: null, poll_interval_minutes: 1, setup_expires_at: null,
};
async function page(id = 'listing') {
  const params = Promise.resolve({ id });
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(<Suspense fallback={<p>Loading…</p>}><ListingPage params={params} /></Suspense>); await params; });
  return view;
}
async function rerenderPage(view: ReturnType<typeof render>, id: string) {
  const params = Promise.resolve({ id });
  await act(async () => { view.rerender(<Suspense fallback={<p>Loading…</p>}><ListingPage params={params} /></Suspense>); await params; });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const optionalOptions = { timeout: 10_000, signal: expect.any(AbortSignal) };
const pendingTermsResponse = (...ids: string[]) => ({ status: 200, data: {
  count: ids.length,
  listings: ids.map(id => ({ id, slug: id, title: 'My data', status: 'published', license_status: 'pending_seller_terms' })),
} } as Awaited<ReturnType<typeof getPendingSellerTermsListings>>);
const payoutsResponse = (enabled: boolean, status = 200) =>
  ({ status, data: { payouts_enabled: enabled } } as Awaited<ReturnType<typeof getConnectStatus>>);

function expectOwnerActions() {
  expect(screen.getByRole('link', { name: 'Edit listing' }).getAttribute('href')).toBe('/dashboard/listings/listing/edit');
  expect(screen.getByRole('link', { name: 'Back to listings' }).getAttribute('href')).toBe('/dashboard/listings');
}

describe('seller listing verification entry', () => {
  it.each(['published', 'unlisted'] as const)('uses the same owner overview for a %s listing', async status => {
    const title = `Synthetic dataset ${'longUnbrokenTitle'.repeat(20)}`;
    vi.mocked(getSellerListing).mockResolvedValue({
      id: 'listing', title, status, price: 0, updated_at: '2026-09-01T12:00:00Z',
      raw_metadata: { object_count: 1234, file_size_bytes: 2_500_000 },
      at_a_glance: { profile: 'aim-listing-enrichment-profile-v2', license: {
        value: 'Example licence', provenance: 'seller_entered', authority: 'seller_entered',
        source_reference: 'Listing.license', source_revision: 'example',
      } },
    });
    await page();
    expect(await screen.findByRole('heading', { name: title })).toBeTruthy();
    for (const value of ['1,234', '2.5 MB', '$0.00', 'Example licence', 'Sep 1, 2026']) {
      expect(screen.getByText(value, { exact: true })).toBeTruthy();
    }
    expect(screen.getByRole('link', { name: 'Edit listing' }).getAttribute('href')).toBe('/dashboard/listings/listing/edit');
  });

  it.each([
    ['verified', licenceFixture.license_display, licenceFixture.license_display.license_label],
    ['unverified label', { ...licenceFixture.license_display, license_label: 'Unverified licence' }, 'Licence unavailable'],
    ['bad digest', { ...licenceFixture.license_display, correction_digest: 'invalid' }, 'Licence unavailable'],
    ['extra field', { ...licenceFixture.license_display, unexpected: true }, 'Licence unavailable'],
  ])('keeps the owner overview with a %s licence display', async (_case, licenseDisplay, expected) => {
    vi.mocked(getSellerListing).mockResolvedValue({
      id: 'listing', title: 'My data', status: 'published',
      license_display: licenseDisplay as Awaited<ReturnType<typeof getSellerListing>>['license_display'],
    });
    await page();
    expect(screen.getByRole('heading', { name: 'My data' })).toBeTruthy();
    expect(screen.getByText('Live', { exact: true })).toBeTruthy();
    expect(screen.getByText(expected, { exact: true })).toBeTruthy();
    expect(screen.queryByText('Unverified licence')).toBeNull();
    expectOwnerActions();
  });

  it('uses the existing summary licence when the display fails verification', async () => {
    vi.mocked(getSellerListing).mockResolvedValue({
      id: 'listing', title: 'My data', status: 'published',
      license_display: { ...licenceFixture.license_display, correction_id: 'invalid' } as Awaited<ReturnType<typeof getSellerListing>>['license_display'],
      at_a_glance: licenceFixture.at_a_glance as Awaited<ReturnType<typeof getSellerListing>>['at_a_glance'],
    });
    await page();
    expect(screen.getByText(licenceFixture.at_a_glance.license.value)).toBeTruthy();
    expect(screen.queryByText(licenceFixture.license_display.license_label)).toBeNull();
    expectOwnerActions();
  });

  it.each([
    ['listing', 'Seller Terms need to be accepted.', 'Fix seller Terms', '/legal/terms/accept?context=seller&redirect=%2Fdashboard%2Flistings'],
    ['another-listing', 'Payout setup is incomplete.', 'Fix payout setup', '/dashboard'],
  ])('shows one held reason when the Terms response contains %s and payouts are disabled', async (pendingId, reason, fix, href) => {
    vi.mocked(getPendingSellerTermsListings).mockResolvedValue(pendingTermsResponse(pendingId));
    vi.mocked(getConnectStatus).mockResolvedValue(payoutsResponse(false));
    await page();
    expect(screen.getByText('Live — not buyable yet')).toBeTruthy();
    expect(screen.getByText(reason)).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /^Fix / })).toHaveLength(1);
    expect(screen.getByRole('link', { name: fix }).getAttribute('href')).toBe(href);
    expect(screen.queryByText(pendingId === 'listing' ? 'Payout setup is incomplete.' : 'Seller Terms need to be accepted.')).toBeNull();
    expectOwnerActions();
  });

  it('uses the existing public-reference presentation and skips readiness reads', async () => {
    vi.mocked(getSellerListing).mockResolvedValue({
      id: 'listing', title: 'My data', status: 'published', structured_metadata: { public_reference: null },
    });
    await page();
    expect(screen.getByText('Live', { exact: true })).toBeTruthy();
    expect(screen.getByText('Public source reference — no checkout.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^Fix / })).toBeNull();
    expect(getPendingSellerTermsListings).not.toHaveBeenCalled();
    expect(getConnectStatus).not.toHaveBeenCalled();
    expectOwnerActions();
  });

  it('keeps the overview visible while readiness is pending and after both reads fail', async () => {
    vi.useFakeTimers();
    vi.mocked(getPendingSellerTermsListings).mockReturnValue(new Promise(() => {}));
    vi.mocked(getConnectStatus).mockRejectedValue(new Error('Private readiness error'));
    await page();
    expectOwnerActions();
    const readinessOptions = { ...optionalOptions, validateStatus: expect.any(Function) };
    expect(getPendingSellerTermsListings).toHaveBeenCalledWith(readinessOptions);
    expect(getConnectStatus).toHaveBeenCalledWith(readinessOptions);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.getByRole('heading', { name: 'My data' })).toBeTruthy();
    expect(screen.getByText('Live', { exact: true })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^Fix / })).toBeNull();
    expect(screen.queryByText(/Private readiness error/)).toBeNull();
    expectOwnerActions();
  });

  it('ignores error response bodies from the optional readiness reads', async () => {
    vi.mocked(getPendingSellerTermsListings).mockResolvedValue({ ...pendingTermsResponse('listing'), status: 403 });
    vi.mocked(getConnectStatus).mockResolvedValue(payoutsResponse(false, 401));
    await page();
    expect(screen.getByText('Live', { exact: true })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^Fix / })).toBeNull();
    expectOwnerActions();
  });

  it.each(['unlisted', 'hidden', 'withdrawn', 'held', 'suspended'])('retains the authenticated owner view for %s listings', async status => {
    vi.mocked(getSellerListing).mockResolvedValue({ id: 'listing', title: 'My retained listing', status } as Awaited<ReturnType<typeof getSellerListing>>);
    await page();
    expect(await screen.findByRole('heading', { name: 'My retained listing' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Edit listing' }).getAttribute('href')).toBe('/dashboard/listings/listing/edit');
    expect(screen.getByText(status === 'hidden' || status === 'unlisted' ? 'Not public' : status[0].toUpperCase() + status.slice(1))).toBeTruthy();
    expect(screen.getByText('Count unavailable')).toBeTruthy();
    expect(getListingOwnership).toHaveBeenCalledWith('listing');
    expect(getSellerListing).toHaveBeenCalledWith('listing');
    expect(screen.queryByRole('heading', { name: 'Check verification availability' })).toBeNull();
  });
  const HELD_REASON = 'ai.market has put this listing on hold. New buyers can’t find, open or buy it while it’s on hold, and editing it won’t lift the hold. The hold doesn’t change access for people who already bought it.';
  const HELD_FIX = 'Contact support to find out why and what to do next';
  it.each([
    ['held', 'Held', null],
    ['draft', 'Draft', 'Finish your draft in the editor.'],
    ['unlisted', 'Not public', 'Open the editor to publish this listing.'],
    ['published', 'Live', 'Open the editor to review your listing.'],
    ['hidden', 'Not public', 'Open the editor to review your listing.'],
    ['withdrawn', 'Withdrawn', 'Open the editor to review your listing.'],
    ['pending_review', 'Pending review', 'Open the editor to review your listing.'],
    ['suspended', 'Suspended', 'Open the editor to review your listing.'],
    ['archived', 'Archived', 'Open the editor to review your listing.'],
    ['future_state', 'future_state', 'Open the editor to review your listing.'],
  ])('shows the %s status with its own next step', async (status, label, nextStep) => {
    vi.mocked(getSellerListing).mockResolvedValue({ id: 'listing', title: 'My data', status } as Awaited<ReturnType<typeof getSellerListing>>);
    await page(); await screen.findByRole('heading', { name: 'My data' });
    expect(screen.getByText(label, { exact: true })).toBeTruthy();
    const support = screen.queryByRole('link', { name: HELD_FIX });
    if (nextStep === null) {
      expect(screen.getByText(HELD_REASON, { exact: false })).toBeTruthy();
      expect(support?.getAttribute('href')).toBe('/support#email-support');
      expect(screen.queryByText(/Open the editor/)).toBeNull();
    } else {
      expect(screen.getByText(nextStep, { exact: true })).toBeTruthy();
      expect(screen.queryByText(/on hold/)).toBeNull();
      expect(support).toBeNull();
    }
    expectOwnerActions();
  });
  it('keeps the Terms fix, not the held note, on a live listing that is not buyable yet', async () => {
    vi.mocked(getPendingSellerTermsListings).mockResolvedValue(pendingTermsResponse('listing'));
    await page();
    expect(await screen.findByText('Live — not buyable yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Fix seller Terms' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: HELD_FIX })).toBeNull();
    expect(screen.queryByText(/on hold/)).toBeNull();
  });
  it('does not read Terms or payouts for a held listing', async () => {
    vi.mocked(getSellerListing).mockResolvedValue({ id: 'listing', title: 'My data', status: 'held' } as Awaited<ReturnType<typeof getSellerListing>>);
    await page(); await screen.findByRole('link', { name: HELD_FIX });
    expect(getPendingSellerTermsListings).not.toHaveBeenCalled();
    expect(getConnectStatus).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: /^Fix / })).toBeNull();
  });
  beforeEach(() => {
    vi.resetAllMocks(); auth.user = { id: 'seller' }; auth.isAuthenticated = true; auth.hydrated = true;
    Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: () => null } });
    vi.mocked(getMyListings).mockResolvedValue({ data: [] } as Awaited<ReturnType<typeof getMyListings>>);
    vi.mocked(getListingOwnership).mockResolvedValue(true);
    vi.mocked(getPendingSellerTermsListings).mockResolvedValue(pendingTermsResponse());
    vi.mocked(getConnectStatus).mockResolvedValue(payoutsResponse(true));
    vi.mocked(getSellerListing).mockResolvedValue({ id: 'listing', title: 'My data', status: 'published' } as Awaited<ReturnType<typeof getSellerListing>>);
    vi.mocked(getGatewayListingSource).mockResolvedValue({ type: 'gateway', gateway_id: 'gateway', file_ids: ['a'.repeat(32)] });
    vi.mocked(getCloudflareVerifierStatus).mockResolvedValue({ eligible: false, connection_id: null } as Awaited<ReturnType<typeof getCloudflareVerifierStatus>>);
    vi.mocked(getAwsVerifierStatus).mockResolvedValue(awsStatus);
    vi.mocked(setupAwsVerifier).mockResolvedValue({ connection_id: 'verified-aws-connection', quick_create_url: 'https://console.aws.amazon.com/cloudformation/', expires_at_utc: '2026-10-05T12:30:00Z', scanner_version: '1.2.3', image_digest: 'sha256:hash' });
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); Object.defineProperty(window, 'localStorage', originalStorage); });
  it.each([
    [undefined, 'published', false],
    ['false', 'published', false],
    ['true', 'draft', false],
    ['true', 'published', true],
  ] as const)('gates promotion with flag %s and listing status %s', async (flag, status, visible) => {
    vi.stubEnv('NEXT_PUBLIC_SPONSORED_SLOTS_ENABLED', flag);
    try {
      vi.mocked(getSellerListing).mockResolvedValue({ id: 'listing', title: 'My data', status });
      await page();
      await screen.findByRole('heading', { name: 'My data' });
      const link = screen.queryByRole('link', { name: 'Promote listing' });
      expect(link?.getAttribute('href')).toBe(visible ? '/dashboard/listings/listing/promote' : undefined);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('offers verification for an owned published gateway listing absent from the inventory', async () => {
    await page(); await screen.findByRole('heading', { name: 'Check verification availability' });
    expect(screen.getByText(/Check your data in your own gateway/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Check data and get quote' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up the verifier' })).toBeNull();
    expect(getAwsVerifierStatus).not.toHaveBeenCalled();
    expect(getGatewayListingSource).toHaveBeenCalledWith('listing', optionalOptions);
    expect(getListingOwnership).toHaveBeenCalledWith('listing');
    expect(getMyListings).not.toHaveBeenCalled();
  });
  it('does not query a gateway or show verification for another seller’s listing', async () => {
    vi.mocked(getListingOwnership).mockResolvedValue(false);
    await page('someone-else'); await screen.findByText("We could not find a listing you can manage here. Open Your listings to choose another listing.");
    expect(getGatewayListingSource).not.toHaveBeenCalled();
    expect(getSellerListing).not.toHaveBeenCalled();
    expect(getAwsVerifierStatus).not.toHaveBeenCalled();
    expect(screen.queryByText(/Verify this data/)).toBeNull();
  });
  it.each([403, 404])('handles a core listing %s without exposing cross-seller details', async status => {
    vi.mocked(getSellerListing).mockRejectedValue({ response: { status, data: { detail: 'unowned' } } });
    await page(); await screen.findByText("We could not find a listing you can manage here. Open Your listings to choose another listing.");
    expect(screen.queryByText(/Verify this data/)).toBeNull();
    expect(getAwsVerifierStatus).not.toHaveBeenCalled();
    expect(getPendingSellerTermsListings).not.toHaveBeenCalled();
    expect(getConnectStatus).not.toHaveBeenCalled();
  });
  it('makes no seller calls while signed out', async () => {
    auth.isAuthenticated = false; await page(); await screen.findByRole('link', { name: 'Sign in' });
    expect(getListingOwnership).not.toHaveBeenCalled(); expect(getSellerListing).not.toHaveBeenCalled(); expect(getMyListings).not.toHaveBeenCalled(); expect(getGatewayListingSource).not.toHaveBeenCalled();
    expect(getAwsVerifierStatus).not.toHaveBeenCalled();
  });
  it('keeps the opened verification panel when a token refresh replaces the user object', async () => {
    vi.mocked(getGatewayListingSource).mockResolvedValue(null);
    const params = Promise.resolve({ id: 'listing' });
    const tree = <Suspense fallback={<p>Loading…</p>}><ListingPage params={params} /></Suspense>;
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(tree); await params; });
    fireEvent.click(await screen.findByRole('button', { name: 'Verify this data' }));
    await screen.findByRole('heading', { level: 2 });
    auth.user = { id: 'seller' };
    await act(async () => { view.rerender(<Suspense fallback={<p>Loading…</p>}><ListingPage params={params} /></Suspense>); });
    expect(screen.getByRole('heading', { level: 2 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Verify this data' })).toBeNull();
    expect(getListingOwnership).toHaveBeenCalledTimes(1);
  });
  it('offers verification for an eligible AWS listing and sets up its verified connection', async () => {
    vi.mocked(getGatewayListingSource).mockResolvedValue(null);
    const replace = vi.fn();
    vi.spyOn(window, 'open').mockReturnValue({ opener: window, location: { replace }, close: vi.fn() } as unknown as Window);
    await page('aws-listing');
    fireEvent.click(await screen.findByRole('button', { name: 'Verify this data' }));
    const setup = await screen.findByRole('button', { name: 'Set up the verifier' });
    await waitFor(() => expect((setup as HTMLButtonElement).disabled).toBe(false));
    expect(getAwsVerifierStatus).toHaveBeenCalledWith('aws-listing', optionalOptions);
    fireEvent.click(setup);
    expect(setupAwsVerifier).not.toHaveBeenCalled();
    vi.mocked(getAwsVerifierStatus).mockResolvedValue({ ...awsStatus, state: 'waiting' });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm setup' }));
    await screen.findByText('Waiting for verifier');
    expect(setupAwsVerifier).toHaveBeenCalledExactlyOnceWith({ connection_id: 'verified-aws-connection' });
    expect(replace).toHaveBeenCalledWith('https://console.aws.amazon.com/cloudformation/');
  });
  it.each(['ineligible S3', 'other source'])('does not offer verification for an %s listing', async () => {
    vi.mocked(getGatewayListingSource).mockResolvedValue(null);
    vi.mocked(getAwsVerifierStatus).mockResolvedValue({ ...awsStatus, eligible: false, connection_id: null });
    await page(); await screen.findByRole('heading', { name: 'My data' });
    expect(getAwsVerifierStatus).toHaveBeenCalledWith('listing', optionalOptions);
    expect(screen.queryByText(/Verify this data/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('does not offer AWS verification without a connection ID', async () => {
    vi.mocked(getGatewayListingSource).mockResolvedValue(null);
    vi.mocked(getAwsVerifierStatus).mockResolvedValue({ ...awsStatus, connection_id: null });
    await page(); await screen.findByRole('heading', { name: 'My data' });
    expect(screen.queryByText(/Verify this data/)).toBeNull();
  });
  it.each([
    ['404/unowned', { response: { status: 404, data: { detail: 'unowned' } } }],
    ['server error', { response: { status: 500 } }],
    ['network error', new Error('offline')],
  ])('hides verification without a listing error when AWS status returns %s', async (_label, error) => {
    vi.mocked(getGatewayListingSource).mockResolvedValue(null);
    vi.mocked(getAwsVerifierStatus).mockRejectedValue(error);
    await page(); await screen.findByRole('heading', { name: 'My data' });
    expect(screen.queryByText(/Verify this data|unowned|could not load|not available/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it.each(['gateway', 'aws'])('does not offer verification for a draft %s listing', async kind => {
    if (kind === 'aws') vi.mocked(getGatewayListingSource).mockResolvedValue(null);
    vi.mocked(getSellerListing).mockResolvedValue({ id: 'listing', title: 'Draft data', status: 'draft' } as Awaited<ReturnType<typeof getSellerListing>>);
    await page(); await screen.findByRole('heading', { name: 'Draft data' }); expect(screen.queryByText(/Verify this data/)).toBeNull();
  });
  it.each([true, false])('uses Cloudflare server eligibility (%s) rather than source naming', async eligible => {
    vi.mocked(getGatewayListingSource).mockResolvedValue(null);
    vi.mocked(getAwsVerifierStatus).mockResolvedValue({ ...awsStatus, eligible: false });
    vi.mocked(getCloudflareVerifierStatus).mockResolvedValue({ eligible, connection_id: 'r2-connection', state: 'none' } as Awaited<ReturnType<typeof getCloudflareVerifierStatus>>);
    await page('s3-looking-name'); await screen.findByRole('heading', { name: 'My data' });
    expect(getCloudflareVerifierStatus).toHaveBeenCalledWith('s3-looking-name', optionalOptions);
    if (eligible) { fireEvent.click(screen.getByRole('button', { name: 'Verify this data' })); await screen.findByRole('heading', { name: 'Cloudflare verifier' }); }
    else expect(screen.queryByText('Verify this data')).toBeNull();
  });
  it('hides Cloudflare verification when status has no registered connection pair', async () => {
    vi.mocked(getGatewayListingSource).mockResolvedValue(null);
    vi.mocked(getAwsVerifierStatus).mockResolvedValue({ ...awsStatus, eligible: false });
    vi.mocked(getCloudflareVerifierStatus).mockResolvedValue({ eligible: true, connection_id: null } as Awaited<ReturnType<typeof getCloudflareVerifierStatus>>);
    await page(); await screen.findByRole('heading', { name: 'My data' }); expect(screen.queryByText('Verify this data')).toBeNull();
  });

  it.each(['AWS', 'Cloudflare', 'both'])('renders the core listing while %s status never settles, then fails closed', async kind => {
    vi.useFakeTimers();
    vi.mocked(getGatewayListingSource).mockResolvedValue(null);
    vi.mocked(getAwsVerifierStatus).mockResolvedValue({ ...awsStatus, eligible: false });
    const aws = deferred<Awaited<ReturnType<typeof getAwsVerifierStatus>>>();
    const cloudflare = deferred<Awaited<ReturnType<typeof getCloudflareVerifierStatus>>>();
    if (kind !== 'Cloudflare') vi.mocked(getAwsVerifierStatus).mockReturnValue(aws.promise);
    if (kind !== 'AWS') vi.mocked(getCloudflareVerifierStatus).mockReturnValue(cloudflare.promise);
    await page();
    expect(screen.getByRole('heading', { name: 'My data' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Edit listing' }).getAttribute('href')).toBe('/dashboard/listings/listing/edit');
    expect(getAwsVerifierStatus).toHaveBeenCalledExactlyOnceWith('listing', optionalOptions);
    expect(getCloudflareVerifierStatus).toHaveBeenCalledExactlyOnceWith('listing', optionalOptions);
    for (const provider of kind === 'both' ? ['AWS', 'Cloudflare'] : [kind]) {
      expect(screen.getByText(`Loading ${provider} verification status…`)).toBeTruthy();
    }
    expect(screen.queryByRole('button', { name: 'Verify this data' })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    for (const provider of kind === 'both' ? ['AWS', 'Cloudflare'] : [kind]) {
      expect(screen.getByText(`We could not check your ${provider} data verification status. Try again, or contact support if it keeps happening.`)).toBeTruthy();
    }
    if (kind !== 'Cloudflare') expect(vi.mocked(getAwsVerifierStatus).mock.calls[0][1]?.signal?.aborted).toBe(true);
    if (kind !== 'AWS') expect(vi.mocked(getCloudflareVerifierStatus).mock.calls[0][1]?.signal?.aborted).toBe(true);
    // Even an eligible response arriving after the deadline cannot enable actions.
    await act(async () => {
      aws.resolve(awsStatus);
      cloudflare.resolve({ eligible: true, connection_id: 'late-r2' } as Awaited<ReturnType<typeof getCloudflareVerifierStatus>>);
    });
    expect(screen.getByRole('heading', { name: 'My data' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Verify this data' })).toBeNull();
    expect(setupAwsVerifier).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('loads Cloudflare independently of a never-settling AWS status', async () => {
    vi.mocked(getGatewayListingSource).mockResolvedValue(null);
    vi.mocked(getAwsVerifierStatus).mockReturnValue(new Promise(() => {}));
    vi.mocked(getCloudflareVerifierStatus).mockResolvedValue({ eligible: true, connection_id: 'r2-connection' } as Awaited<ReturnType<typeof getCloudflareVerifierStatus>>);
    await page();
    fireEvent.click(screen.getByRole('button', { name: 'Verify this data' }));
    expect(screen.getByRole('heading', { name: 'Cloudflare verifier' })).toBeTruthy();
    expect(screen.getByText('Loading AWS verification status…')).toBeTruthy();
  });

  it('does not select AWS when the higher-priority Cloudflare eligibility is unknown', async () => {
    vi.useFakeTimers();
    vi.mocked(getGatewayListingSource).mockResolvedValue(null);
    vi.mocked(getCloudflareVerifierStatus).mockReturnValue(new Promise(() => {}));
    await page();
    expect(screen.queryByRole('button', { name: 'Verify this data' })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.getByText("We could not check your Cloudflare data verification status. Try again, or contact support if it keeps happening.")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Verify this data' })).toBeNull();
  });

  it.each(['AWS', 'Cloudflare'])('keeps the listing visible when %s status rejects', async provider => {
    vi.mocked(getGatewayListingSource).mockResolvedValue(null);
    vi.mocked(getAwsVerifierStatus).mockResolvedValue({ ...awsStatus, eligible: false });
    vi.mocked(provider === 'AWS' ? getAwsVerifierStatus : getCloudflareVerifierStatus).mockRejectedValue(new Error('private details'));
    await page();
    expect(screen.getByRole('heading', { name: 'My data' })).toBeTruthy();
    expect(screen.getByText(`We could not check your ${provider} data verification status. Try again, or contact support if it keeps happening.`)).toBeTruthy();
    expect(screen.queryByText(/private details|could not load your listing/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Verify this data' })).toBeNull();
  });

  it.each(['timeout', 'rejection'])('keeps the core listing visible on gateway source %s', async failure => {
    vi.useFakeTimers();
    vi.mocked(getGatewayListingSource).mockImplementation(() => failure === 'timeout' ? new Promise(() => {}) : Promise.reject({ response: { status: 404, data: { detail: 'unowned' } } }));
    await page();
    expect(screen.getByRole('heading', { name: 'My data' })).toBeTruthy();
    if (failure === 'timeout') expect(screen.getByText('Loading verification availability…')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.getByText("We could not check whether this listing can be verified. Try again, or contact support if it keeps happening.")).toBeTruthy();
    expect(screen.queryByText(/unowned|could not load your listing/)).toBeNull();
    expect(getAwsVerifierStatus).not.toHaveBeenCalled();
    expect(getCloudflareVerifierStatus).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it.each(['id', 'user'])('ignores late optional responses after a change of %s', async change => {
    const oldAws = deferred<Awaited<ReturnType<typeof getAwsVerifierStatus>>>();
    const oldCloudflare = deferred<Awaited<ReturnType<typeof getCloudflareVerifierStatus>>>();
    vi.mocked(getGatewayListingSource).mockResolvedValue(null);
    vi.mocked(getAwsVerifierStatus).mockReturnValueOnce(oldAws.promise).mockResolvedValue({ ...awsStatus, eligible: false });
    vi.mocked(getCloudflareVerifierStatus).mockReturnValueOnce(oldCloudflare.promise);
    const view = await page();
    const awsSignal = vi.mocked(getAwsVerifierStatus).mock.calls[0][1]?.signal;
    const cloudflareSignal = vi.mocked(getCloudflareVerifierStatus).mock.calls[0][1]?.signal;
    const nextId = change === 'id' ? 'next-listing' : 'listing';
    if (change === 'user') auth.user = { id: 'next-seller' };
    vi.mocked(getSellerListing).mockResolvedValue({ id: nextId, title: 'Next data', status: 'published' } as Awaited<ReturnType<typeof getSellerListing>>);
    await rerenderPage(view, nextId);
    expect(awsSignal?.aborted).toBe(true);
    expect(cloudflareSignal?.aborted).toBe(true);
    await act(async () => {
      oldAws.resolve(awsStatus);
      oldCloudflare.resolve({ eligible: true, connection_id: 'old-r2' } as Awaited<ReturnType<typeof getCloudflareVerifierStatus>>);
    });
    expect(screen.getByRole('heading', { name: 'Next data' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Edit listing' }).getAttribute('href')).toBe(`/dashboard/listings/${nextId}/edit`);
    expect(screen.queryByText('My data')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Verify this data' })).toBeNull();
    expect(getListingOwnership).toHaveBeenCalledTimes(2);
  });

  it.each(['id', 'user'])('ignores a late gateway source after a change of %s', async change => {
    const source = deferred<Awaited<ReturnType<typeof getGatewayListingSource>>>();
    vi.mocked(getGatewayListingSource).mockReturnValueOnce(source.promise).mockResolvedValue(null);
    vi.mocked(getAwsVerifierStatus).mockResolvedValue({ ...awsStatus, eligible: false });
    const view = await page();
    if (change === 'user') auth.user = { id: 'next-seller' };
    await rerenderPage(view, change === 'id' ? 'next-listing' : 'listing');
    await act(async () => { source.resolve({ type: 'gateway', gateway_id: 'old-gateway', file_ids: [] }); });
    expect(screen.queryByRole('button')).toBeNull();
    expect(getAwsVerifierStatus).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['ownership', 'id'], ['ownership', 'user'], ['core listing', 'id'], ['core listing', 'user'],
  ])('ignores a late %s read after a change of %s', async (stage, change) => {
    const ownership = deferred<boolean>();
    const listing = deferred<Awaited<ReturnType<typeof getSellerListing>>>();
    if (stage === 'ownership') vi.mocked(getListingOwnership).mockReturnValueOnce(ownership.promise);
    else vi.mocked(getSellerListing).mockReturnValueOnce(listing.promise);
    const view = await page();
    expect(screen.getByText('Loading your listing…')).toBeTruthy();
    expect(getGatewayListingSource).not.toHaveBeenCalled();
    if (change === 'user') auth.user = { id: 'next-seller' };
    vi.mocked(getSellerListing).mockResolvedValue({ id: 'next-listing', title: 'Next data', status: 'draft' } as Awaited<ReturnType<typeof getSellerListing>>);
    await rerenderPage(view, change === 'id' ? 'next-listing' : 'listing');
    await act(async () => {
      ownership.resolve(true);
      listing.resolve({ id: 'listing', title: 'Old private data', status: 'published' } as Awaited<ReturnType<typeof getSellerListing>>);
    });
    expect(screen.getByRole('heading', { name: 'Next data' })).toBeTruthy();
    expect(screen.queryByText('Old private data')).toBeNull();
    expect(getSellerListing).toHaveBeenCalledTimes(stage === 'ownership' ? 1 : 2);
    expect(getGatewayListingSource).toHaveBeenCalledTimes(1);
  });

  it('aborts optional reads and clears their deadlines on unmount', async () => {
    vi.useFakeTimers();
    vi.mocked(getGatewayListingSource).mockResolvedValue(null);
    vi.mocked(getAwsVerifierStatus).mockReturnValue(new Promise(() => {}));
    vi.mocked(getCloudflareVerifierStatus).mockReturnValue(new Promise(() => {}));
    const view = await page();
    // The rendered links can also schedule prefetch work; count only the two
    // optional deadlines removed by cleanup rather than all UI timers.
    const timersBeforeUnmount = vi.getTimerCount();
    view.unmount();
    expect(vi.getTimerCount()).toBeLessThanOrEqual(timersBeforeUnmount - 2);
    expect(vi.mocked(getAwsVerifierStatus).mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(vi.mocked(getCloudflareVerifierStatus).mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it('waits for ownership before starting any private reads', async () => {
    const ownership = deferred<boolean>();
    vi.mocked(getListingOwnership).mockReturnValue(ownership.promise);
    await page();
    expect(getSellerListing).not.toHaveBeenCalled();
    expect(getGatewayListingSource).not.toHaveBeenCalled();
    expect(getAwsVerifierStatus).not.toHaveBeenCalled();
    expect(getCloudflareVerifierStatus).not.toHaveBeenCalled();
    expect(getPendingSellerTermsListings).not.toHaveBeenCalled();
    expect(getConnectStatus).not.toHaveBeenCalled();
    await act(async () => { ownership.resolve(false); });
    expect(screen.getByText("We could not find a listing you can manage here. Open Your listings to choose another listing.")).toBeTruthy();
    expect(getSellerListing).not.toHaveBeenCalled();
    expect(getPendingSellerTermsListings).not.toHaveBeenCalled();
    expect(getConnectStatus).not.toHaveBeenCalled();
  });
});
