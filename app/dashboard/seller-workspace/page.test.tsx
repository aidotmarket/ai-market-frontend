// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SellerWorkspaceApiError } from '@/api/sellerWorkspace';
import { emptyGuidedDraft, guidedConnection } from '@/tests/guidedListingFixture';
import { SAMPLE_AMENDMENT_CONFIRMATION, type SamplePreviewChoice } from '@/api/sellerListingReview';
import { LICENSE_HASHES_1_0, type LicenseSelection } from '@/api/listingLicenses';
import { hash, id, instrument } from '@/tests/fixtures/seller-authority';
import { nativeClient } from '@/api/connector-seller-settings';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import SellerWorkspacePage from './page';

vi.mock('next/navigation', async original => ({
  ...await original<object>(),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const sellerWorkspaceApi = vi.hoisted(() => ({
  createIdempotencyKey: vi.fn(),
  createSellerWorkspaceConnection: vi.fn(),
  disconnectSellerWorkspaceConnection: vi.fn(),
  getSellerWorkspaceAuthorization: vi.fn(),
  getSellerWorkspaceCapabilities: vi.fn(),
  listSellerWorkspaceConnections: vi.fn(),
  rotateSellerWorkspaceConnection: vi.fn(),
  verifySellerWorkspaceConnection: vi.fn(),
  uploadWorkspaceSample: vi.fn(),
}));
const draftsApi = vi.hoisted(() => ({ readListingDraft: vi.fn(), saveListingDraft: vi.fn(), readSampleAmendment: vi.fn(), saveSampleAmendment: vi.fn() }));
vi.mock('@/api/sellerListingDraft', () => draftsApi);

vi.mock('@/api/sellerWorkspace', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/sellerWorkspace')>()),
  ...sellerWorkspaceApi,
}));

const amendmentApi = vi.hoisted(() => ({
  readSampleAmendmentSource: vi.fn(), rebindSampleAmendmentSource: vi.fn(), readSampleAmendmentReview: vi.fn(), reviewSampleAmendment: vi.fn(),
  approveListingReview: vi.fn(), readPreview: vi.fn(), lookupPreparation: vi.fn(),
  readCurrentWorkspacePublication: vi.fn(), readPublicationPage: vi.fn(), readPublication: vi.fn(), publishListing: vi.fn(),
}));
vi.mock('@/api/sellerListingSource', async original => ({
  ...await original<object>(), readSampleAmendmentSource: amendmentApi.readSampleAmendmentSource,
  rebindSampleAmendmentSource: amendmentApi.rebindSampleAmendmentSource,
}));
vi.mock('@/api/sellerListingReview', async original => ({
  ...await original<object>(), readSampleAmendmentReview: amendmentApi.readSampleAmendmentReview,
  reviewSampleAmendment: amendmentApi.reviewSampleAmendment, approveListingReview: amendmentApi.approveListingReview,
}));
vi.mock('@/api/connector-seller-settings', async original => ({
  ...await original<object>(), readPreview: amendmentApi.readPreview,
}));
vi.mock('@/api/sellerListingPreparation', async original => ({
  ...await original<object>(), lookupPreparation: amendmentApi.lookupPreparation,
}));
vi.mock('@/api/sellerListingPublication', async original => ({
  ...await original<object>(), readCurrentWorkspacePublication: amendmentApi.readCurrentWorkspacePublication,
  readPublicationPage: amendmentApi.readPublicationPage, readPublication: amendmentApi.readPublication,
  publishListing: amendmentApi.publishListing,
}));

async function openAwsSetup() {
  const button = await screen.findByRole('button', { name: 'Open setup values' });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  await act(async () => {
    fireEvent.click(button);
  });
}

async function verifyAwsConnection() {
  const button = screen.getByRole('button', { name: 'Verify AWS connection' });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  await act(async () => {
    fireEvent.click(button);
  });
}

const enabledCapabilities = {
  master: { enabled: true, status: 'available' as const, reason: 'enabled' },
  providers: {
    aws: {
      connect: { enabled: true, status: 'available' as const, reason: 'enabled' },
      profile: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      publish: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      delivery: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
    },
    r2: {
      connect: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      profile: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      publish: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
      delivery: { enabled: false, status: 'unavailable' as const, reason: 'not_implemented' },
    },
  },
};

const pendingConnection = {
  id: 'connection-1',
  provider: 'aws' as const,
  status: 'pending_authorization' as const,
  rotation_substate: 'none' as const,
  version: 1,
  provider_account_id: null,
  role_arn: null,
  bucket: null,
  prefix: null,
  region: null,
  authorization_expires_at: '2099-09-01T00:00:00Z',
  rotation_deadline: null,
  verified_at: null,
  rotated_at: null,
  revoked_at: null,
  disabled_at: null,
  expired_at: null,
  last_verification_status: null,
  redacted_error_code: null,
};

const authorization = {
  principal_arn: 'arn:aws:iam::123456789012:role/server-principal',
  external_id: 'server-external-id',
  trust_policy: { server: 'trust-policy-secret' },
  expires_at: '2026-09-01T00:00:00Z',
  expires_in_seconds: 60,
  purpose: 'aws_external_id' as const,
};

describe('Workspace owner listings', () => {
  const listing = {
    listing_id: 'listing-one', title: 'First owner listing', slug: 'first-owner-listing',
    status: 'published', seller_status: 'published', staff_restriction: 'none', is_listed: true,
    allowed_actions: ['withdraw'], protected_buyer_count: 1,
  };

  beforeEach(() => {
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockReset();
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockReset().mockResolvedValue([]);
    useAuthStore.setState({user: {id: 'first-owner'} as User, token: 'first-token'});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useAuthStore.setState({user: null, token: null});
  });

  it.each(['same owner', 'account switch'])('preserves a lost withdraw response only for the %s', async scenario => {
    let ready!: (caps: typeof enabledCapabilities) => void;
    let loseResponse!: (error: Error) => void;
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockReturnValueOnce(new Promise(resolve => { ready = resolve; }));
    vi.spyOn(nativeClient, 'get').mockResolvedValueOnce({data: {items: [listing], cursor: null}})
      .mockResolvedValue({data: {items: [], cursor: null}});
    const write = vi.spyOn(nativeClient, 'post')
      .mockReturnValueOnce(new Promise((_resolve, reject) => { loseResponse = reject; }))
      .mockResolvedValueOnce({data: {...listing, seller_status: 'withdrawn', action_id: 'stored-withdrawal'}});
    render(<SellerWorkspacePage />);
    fireEvent.click(await screen.findByRole('button', {name: 'Withdraw listing permanently'}));
    fireEvent.click(screen.getByRole('button', {name: 'Confirm permanent withdrawal'}));
    expect(write).toHaveBeenCalledOnce();
    await act(async () => ready(enabledCapabilities));
    expect(screen.queryByText('Checking AWS connection availability...')).toBeNull();
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    const signal = write.mock.calls[0][2]?.signal;
    expect(signal?.aborted).toBe(false);
    if (scenario === 'account switch') {
      await act(async () => useAuthStore.setState({user: {id: 'second-owner'} as User, token: 'second-token'}));
      await act(async () => loseResponse(new Error('Response lost')));
      expect(signal?.aborted).toBe(true);
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.queryByText(listing.title)).toBeNull();
      expect(write).toHaveBeenCalledOnce();
    } else {
      await act(async () => loseResponse(new Error('Response lost')));
      const dialog = within(screen.getByRole('alertdialog'));
      expect(dialog.getByRole('button', {name: 'Refresh listings'})).toBeTruthy();
      fireEvent.click(dialog.getByRole('button', {name: 'Try again'}));
      await screen.findByText('Listing permanently withdrawn.');
      expect(write.mock.calls[1].slice(0, 2)).toEqual(write.mock.calls[0].slice(0, 2));
      expect(write.mock.calls[1][1]).toMatchObject({request_id: expect.any(String), confirm_permanent: true});
    }
  });

  it('hides routine listing controls on Storage after a completed hide', async () => {
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue(enabledCapabilities);
    const published = {...listing, allowed_actions: ['hide']};
    const hidden = {...listing, status: 'hidden', seller_status: 'hidden', allowed_actions: ['unhide']};
    const read = vi.spyOn(nativeClient, 'get').mockResolvedValue({data: {items: [published], cursor: null}});
    const write = vi.spyOn(nativeClient, 'post').mockImplementation(async () => {
      read.mockResolvedValue({data: {items: [hidden], cursor: null}});
      return {data: {...hidden, action_id: 'stored-hide'}};
    });
    render(<SellerWorkspacePage />);
    const navigation = within(await screen.findByRole('navigation', {name: 'Workspace sections'}));
    fireEvent.click(navigation.getByRole('button', {name: 'Your listings'}));
    const hide = await screen.findByRole<HTMLButtonElement>('button', {name: 'Hide listing'});
    await waitFor(() => expect(hide.disabled).toBe(false));
    fireEvent.click(hide);
    fireEvent.click(screen.getByRole('button', {name: 'Confirm hide'}));
    await screen.findByText('Listing hidden.');
    await screen.findByRole('button', {name: 'Unhide listing'});
    expect(write).toHaveBeenCalledOnce();

    const readsBeforeSwitch = read.mock.calls.length;
    fireEvent.click(navigation.getByRole('button', {name: 'Connect your storage'}));
    expect(screen.queryByRole('region', {name: 'Listing visibility'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Refresh listing visibility'})).toBeNull();
    expect(screen.queryByText('Checking your listings…')).toBeNull();
    expect(read).toHaveBeenCalledTimes(readsBeforeSwitch);

    fireEvent.click(navigation.getByRole('button', {name: 'Your listings'}));
    expect(await screen.findByText('Listing hidden.')).toBeTruthy();
  });

  it.each(['loading', 'unavailable', 'error'])('keeps an unverified owner read out of the %s fallback', async state => {
    if (state === 'loading') sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockReturnValueOnce(new Promise(() => {}));
    if (state === 'unavailable') sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockRejectedValueOnce(new SellerWorkspaceApiError('unavailable'));
    if (state === 'error') sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockRejectedValueOnce(new Error('offline'));
    const read = vi.spyOn(nativeClient, 'get').mockRejectedValueOnce(new Error('Network error'));
    render(<SellerWorkspacePage />);
    await act(async () => {});
    expect(read).toHaveBeenCalledOnce();
    expect(screen.queryByRole('region', {name: 'Listing visibility'})).toBeNull();
    expect(screen.queryByText('Your Workspace listings')).toBeNull();
  });

  it.each([
    ['active_seller_required', /Complete seller setup in Settings/],
    ['unavailable', /requires Workspace setup to be available/],
  ] as const)('explains the recovery prerequisite when Workspace reports %s', async (code, prerequisite) => {
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockRejectedValueOnce(new SellerWorkspaceApiError(code));
    vi.spyOn(nativeClient, 'get').mockResolvedValueOnce({data: {items: [{...listing, seller_status: 'hidden'}], cursor: null}});
    render(<SellerWorkspacePage />);
    expect(await screen.findByText(prerequisite)).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Prepare listing'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Check storage'})).toBeNull();
  });
});

describe('SellerWorkspacePage safety boundaries', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sellerWorkspaceApi.createIdempotencyKey.mockImplementation(
      (operation: string) => `sw.${operation}.00000000-0000-4000-8000-000000000000`
    );
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue(enabledCapabilities);
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([]);
    draftsApi.readListingDraft.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    ['opens the publish step', '/dashboard/seller-workspace?view=publish', true],
    ['ignores another view marker', '/dashboard/seller-workspace?view=manage', false],
  ])('%s after a return from the seller Terms page', async (_name, address, publish) => {
    window.history.replaceState(null, '', address);
    try {
      render(<SellerWorkspacePage />);
      const steps = await screen.findAllByRole('button', { name: /^\d\. / });
      const current = steps.find(step => step.getAttribute('aria-current') === 'step');
      if (publish) {
        expect(current?.textContent).toContain('Publish');
        expect(window.location.search).toBe('');
      } else {
        expect(current?.textContent ?? '').not.toContain('Publish');
        expect(window.location.search).toBe('?view=manage');
      }
    } finally { window.history.replaceState(null, '', '/'); }
  });

  it('defaults AWS to folder scope and hides whole bucket when capabilities omit it', async () => {
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([pendingConnection]);
    sellerWorkspaceApi.getSellerWorkspaceAuthorization.mockResolvedValue(authorization);
    render(<SellerWorkspacePage />);
    await openAwsSetup();
    expect(screen.queryByRole('radio', {name: 'The whole bucket'})).toBeNull();
    expect((screen.getByLabelText('Non-root prefix') as HTMLInputElement).required).toBe(true);
  });

  it('uses server consent and version for AWS and refuses whole bucket without confirmation', async () => {
    const confirmation = {version: 'v7', text: 'Server AWS confirmation <verbatim> & unchanged.'};
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue({...enabledCapabilities, whole_bucket_confirmation: confirmation});
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([pendingConnection]);
    sellerWorkspaceApi.getSellerWorkspaceAuthorization.mockResolvedValue(authorization);
    sellerWorkspaceApi.verifySellerWorkspaceConnection.mockResolvedValue({connection: {...pendingConnection, status: 'verified', scope: 'whole_bucket', bucket: 'seller-bucket', prefix: ''}});
    render(<SellerWorkspacePage />);
    await openAwsSetup();
    expect((screen.getByRole('radio', {name: 'A folder in the bucket'}) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(screen.getByLabelText('Role ARN'), {target: {value: 'arn:aws:iam::123456789012:role/seller-data'}});
    fireEvent.change(screen.getByLabelText('Bucket'), {target: {value: 'seller-bucket'}});
    fireEvent.change(screen.getByLabelText('AWS region'), {target: {value: 'eu-west-1'}});
    fireEvent.change(screen.getByLabelText('Non-root prefix'), {target: {value: 'stale-folder'}});
    fireEvent.click(screen.getByRole('radio', {name: 'The whole bucket'}));
    expect(screen.queryByLabelText('Non-root prefix')).toBeNull();
    const checkbox = screen.getByRole('checkbox', {name: confirmation.text}) as HTMLInputElement;
    expect(checkbox.required).toBe(true);
    expect(checkbox.parentElement?.querySelector('span')?.textContent).toBe(confirmation.text);
    const submit = screen.getByRole('button', {name: 'Verify AWS connection'}) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.submit(submit.closest('form')!);
    expect(sellerWorkspaceApi.verifySellerWorkspaceConnection).not.toHaveBeenCalled();
    fireEvent.click(checkbox);
    await verifyAwsConnection();
    expect(sellerWorkspaceApi.verifySellerWorkspaceConnection).toHaveBeenCalledWith('connection-1', {
      role_arn: 'arn:aws:iam::123456789012:role/seller-data', bucket: 'seller-bucket', region: 'eu-west-1',
      prefix: '', scope: 'whole_bucket', whole_bucket_confirmed: true, confirmation_version: 'v7',
    }, expect.any(String));
    await screen.findByText('AWS S3 · Whole bucket');
    expect(screen.queryByText('AWS S3 · Setup in progress')).toBeNull();
    expect(screen.getByText('Connected scope').nextElementSibling?.textContent).toBe('Whole bucket');
  });

  it('shows usable storage and one pending setup, with duplicate history in compact rows', async () => {
    const duplicates = ['seller-a', 'seller-b'].flatMap(name => Array.from({ length: 10 }, (_, index) => ({
      ...pendingConnection, id: `${name}-${index}`, status: 'revoked' as const,
      bucket: 'synthetic', prefix: name, revoked_at: `2026-09-${String(index + 1).padStart(2, '0')}T00:00:00Z`,
    })));
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([
      { ...pendingConnection, id: 'verified', status: 'verified', bucket: 'usable' },
      ...duplicates,
      { ...pendingConnection, id: 'expired', status: 'expired', bucket: 'expired-setup', expired_at: '2026-09-11T00:00:00Z' },
      pendingConnection,
    ]);
    sellerWorkspaceApi.getSellerWorkspaceAuthorization.mockResolvedValue(authorization);
    render(<SellerWorkspacePage />);
    const history = await screen.findByRole('button', { name: 'Previous connections (21)' });
    expect(history.getAttribute('aria-expanded')).toBe('false');
    expect(within(screen.getByRole('region', { name: 'Storage connections' })).getAllByRole('article')).toHaveLength(2);
    expect(screen.getByText('Pending setup')).toBeTruthy();
    expect(screen.queryByText('synthetic')).toBeNull();
    expect(screen.getByText('Connected storage').nextElementSibling?.textContent).toBe('1');
    expect(screen.getByText('Needs attention').nextElementSibling?.textContent).toBe('1');
    act(() => {
      fireEvent.click(history);
    });
    const rows = within(screen.getByRole('list', { name: 'Previous connections' })).getAllByRole('listitem').filter(item => item.parentElement?.id === 'previous-connections');
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain('expired-setup');
    expect(screen.getAllByText('x10')).toHaveLength(2);
    for (const row of rows) expect(within(row).getByText('Connection details')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Storage connections' })).getAllByRole('article')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Add AWS connection' }));
    await screen.findByText('server-external-id');
    expect(sellerWorkspaceApi.getSellerWorkspaceAuthorization).toHaveBeenCalledWith('connection-1');
    expect(sellerWorkspaceApi.createSellerWorkspaceConnection).not.toHaveBeenCalled();
  });

  it('chooses only the newest unexpired pending setup per provider', async () => {
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([
      { ...pendingConnection, id: 'older', authorization_expires_at: '2098-01-01T00:00:00Z' },
      { ...pendingConnection, id: 'expired-by-deadline', authorization_expires_at: '2000-01-01T00:00:00Z' },
      pendingConnection,
    ]);
    sellerWorkspaceApi.getSellerWorkspaceAuthorization.mockResolvedValue(authorization);
    render(<SellerWorkspacePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add AWS connection' }));
    await screen.findByText('server-external-id');
    expect(within(screen.getByRole('region', { name: 'Storage connections' })).getAllByRole('article')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Previous connections (2)' })).toBeTruthy();
    expect(sellerWorkspaceApi.getSellerWorkspaceAuthorization).toHaveBeenCalledWith('connection-1');
    expect(sellerWorkspaceApi.createSellerWorkspaceConnection).not.toHaveBeenCalled();
  });

  it.each(['revoked', 'pending_authorization'])('removes disconnected pending setup immediately when the response status is %s', async status => {
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([pendingConnection]);
    sellerWorkspaceApi.disconnectSellerWorkspaceConnection.mockResolvedValue({ connection: { ...pendingConnection, status }, replayed: false });
    render(<SellerWorkspacePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm disconnect' }));
    await screen.findByRole('button', { name: 'Previous connections (1)' });
    expect(screen.queryByText('Pending setup')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Storage connections' })).toBeNull();
    expect(screen.getByText('Needs attention').nextElementSibling?.textContent).toBe('0');
  });

  it('uses terminal timestamps ahead of a stale pending label on reload', async () => {
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([{ ...pendingConnection, revoked_at: '2026-09-14T00:00:00Z' }]);
    render(<SellerWorkspacePage />);
    await screen.findByRole('button', { name: 'Previous connections (1)' });
    expect(screen.queryByText('Pending setup')).toBeNull();
  });

  it('reuses pending R2 setup without creating a new connection', async () => {
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue({
      ...enabledCapabilities, providers: { ...enabledCapabilities.providers, r2: { ...enabledCapabilities.providers.r2, connect: { enabled: true, status: 'available', reason: 'enabled' } } },
    });
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([{ ...pendingConnection, provider: 'r2', bucket: 'existing-r2', region: 'default' }]);
    render(<SellerWorkspacePage />);
    const button = await screen.findByRole('button', { name: 'Add Cloudflare R2 connection' });
    act(() => {
      fireEvent.click(button);
    });
    expect((screen.getByLabelText('Bucket name') as HTMLInputElement).value).toBe('existing-r2');
    expect(screen.getByRole('button', { name: 'Verify and replace keys' })).toBeTruthy();
    expect(sellerWorkspaceApi.createSellerWorkspaceConnection).not.toHaveBeenCalled();
  });

  it('can prepare a private draft before connecting AWS when the backend enables drafts', async () => {
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue({
      ...enabledCapabilities,
      drafts: { enabled: true, status: 'available', reason: 'enabled' },
      providers: { ...enabledCapabilities.providers, aws: { ...enabledCapabilities.providers.aws, connect: { enabled: false, status: 'disabled', reason: 'stage_disabled' } } },
    });
    render(<SellerWorkspacePage />);
    const prepare=await screen.findByRole('button', { name: 'Describe and price' });
    fireEvent.click(prepare);
    fireEvent.change(await screen.findByLabelText('Title'),{target:{value:'My listing'}});
    await screen.findByRole('button', { name: 'Save private draft' });
    expect(draftsApi.readListingDraft).toHaveBeenCalledTimes(1);
    expect(sellerWorkspaceApi.listSellerWorkspaceConnections).not.toHaveBeenCalled();
  });

  it('reads one draft eagerly only when the backend enables samples',async()=>{
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue({...enabledCapabilities,
      drafts:{enabled:true,status:'available',reason:'enabled'},samples:{enabled:true,status:'available',reason:'enabled'}});
    render(<SellerWorkspacePage/>);
    await waitFor(()=>expect(draftsApi.readListingDraft).toHaveBeenCalledTimes(1));
  });

  it('does not request saved drafts unless backend capability enables them', async () => {
    render(<SellerWorkspacePage />);
    const button = await screen.findByRole('button', { name: 'Describe and price' });
    act(() => {
      fireEvent.click(button);
    });
    expect(screen.queryByRole('button', { name: 'Save private draft' })).toBeNull();
    expect(draftsApi.readListingDraft).not.toHaveBeenCalled();
  });

  it('clears setup material when choosing a source and excludes profiling from the selling flow', async () => {
    sellerWorkspaceApi.createSellerWorkspaceConnection.mockResolvedValue({ connection: pendingConnection, authorization });
    render(<SellerWorkspacePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add AWS connection' }));
    await screen.findByText('server-external-id');
    expect(screen.queryByRole('button', { name: 'Profiling activity' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Understand your data' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'From your storage to a listing' })).toBeNull();
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Choose your files' }));
    });
    expect(screen.queryByText('server-external-id')).toBeNull();
    expect(screen.getByText("Choose another way to prepare your listing")).toBeTruthy();
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Connect your storage' }));
    });
    expect(screen.queryByText('server-external-id')).toBeNull();
  });

  it('clears initial authorization material when its server deadline passes', async () => {
    const now = new Date('2026-08-31T23:00:00Z');
    sellerWorkspaceApi.createSellerWorkspaceConnection.mockResolvedValue({
      connection: pendingConnection,
      authorization: { ...authorization, expires_at: '2026-08-31T23:01:00Z' },
    });

    render(<SellerWorkspacePage />);
    const createButton = await screen.findByRole('button', { name: 'Add AWS connection' });
    vi.useFakeTimers();
    vi.setSystemTime(now);

    await act(async () => {
      fireEvent.click(createButton);
    });
    expect(screen.getByText('server-external-id')).not.toBeNull();
    expect(screen.getByText(/trust-policy-secret/)).not.toBeNull();
    expect(screen.queryByText('Where your data is and where it goes')).toBeNull();
    expect(screen.queryByText('您的数据存在哪里，传到哪里')).toBeNull();

    act(() => vi.advanceTimersByTime(59_999));
    expect(screen.getByText('server-external-id')).not.toBeNull();

    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText('server-external-id')).toBeNull();
    expect(screen.queryByText(/trust-policy-secret/)).toBeNull();
  });

  it('clears rotation authorization material when its server deadline passes', async () => {
    const now = new Date('2026-08-31T23:00:00Z');
    const verifiedConnection = {
      ...pendingConnection,
      status: 'verified' as const,
      role_arn: 'arn:aws:iam::123456789012:role/seller-data',
      bucket: 'seller-bucket',
      prefix: 'bounded/data',
      region: 'eu-west-1',
    };
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([verifiedConnection]);
    sellerWorkspaceApi.rotateSellerWorkspaceConnection.mockResolvedValue({
      connection: { ...verifiedConnection, rotation_substate: 'pending_verification' },
      authorization: {
        ...authorization,
        expires_at: '2026-08-31T23:01:00Z',
        purpose: 'aws_external_id_rotation',
      },
    });

    render(<SellerWorkspacePage />);
    const rotateButton = await screen.findByRole('button', { name: 'Start reconnect / rotation' });
    vi.useFakeTimers();
    vi.setSystemTime(now);

    await act(async () => {
      fireEvent.click(rotateButton);
    });
    expect(screen.getByText('server-external-id')).not.toBeNull();
    expect(screen.getByText(/trust-policy-secret/)).not.toBeNull();
    expect(screen.queryByText('Where your data is and where it goes')).toBeNull();
    expect(screen.queryByText('您的数据存在哪里，传到哪里')).toBeNull();

    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.queryByText('server-external-id')).toBeNull();
    expect(screen.queryByText(/trust-policy-secret/)).toBeNull();
  });

  it.each([
    ['far ahead', '2040-01-01T00:00:00Z'],
    ['far behind', '2000-01-01T00:00:00Z'],
  ])('ignores a browser wall clock that is %s', async (_description, browserTime) => {
    sellerWorkspaceApi.createSellerWorkspaceConnection.mockResolvedValue({
      connection: pendingConnection,
      authorization: { ...authorization, expires_in_seconds: 1 },
    });

    render(<SellerWorkspacePage />);
    const createButton = await screen.findByRole('button', { name: 'Add AWS connection' });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(browserTime));

    await act(async () => {
      fireEvent.click(createButton);
    });
    expect(screen.getByText('server-external-id')).not.toBeNull();

    act(() => vi.advanceTimersByTime(999));
    expect(screen.getByText('server-external-id')).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText('server-external-id')).toBeNull();
  });

  it('chains timers beyond the browser maximum timeout without expiring early', async () => {
    const ttlSeconds = 2_147_489;
    sellerWorkspaceApi.createSellerWorkspaceConnection.mockResolvedValue({
      connection: pendingConnection,
      authorization: { ...authorization, expires_in_seconds: ttlSeconds },
    });

    render(<SellerWorkspacePage />);
    const createButton = await screen.findByRole('button', { name: 'Add AWS connection' });
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(createButton);
    });

    act(() => vi.advanceTimersByTime(2_147_483_647));
    expect(screen.getByText('server-external-id')).not.toBeNull();
    act(() => vi.advanceTimersByTime(ttlSeconds * 1000 - 2_147_483_647 - 1));
    expect(screen.getByText('server-external-id')).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText('server-external-id')).toBeNull();
  });

  it.each(['visibilitychange', 'focus'])('rechecks an elapsed deadline on %s', async (eventName) => {
    let monotonicTime = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => monotonicTime);
    sellerWorkspaceApi.createSellerWorkspaceConnection.mockResolvedValue({
      connection: pendingConnection,
      authorization: { ...authorization, expires_in_seconds: 60 },
    });

    render(<SellerWorkspacePage />);
    const createButton = await screen.findByRole('button', { name: 'Add AWS connection' });
    const listenerTarget = eventName === 'visibilitychange' ? document : window;
    const addEventListenerSpy = vi.spyOn(listenerTarget, 'addEventListener');
    await act(async () => {
      fireEvent.click(createButton);
    });
    expect(screen.getByText('server-external-id')).not.toBeNull();
    expect(addEventListenerSpy).toHaveBeenCalledWith(eventName, expect.any(Function));

    monotonicTime = 61_001;
    act(() => {
      if (eventName === 'visibilitychange') document.dispatchEvent(new Event(eventName));
      else window.dispatchEvent(new Event(eventName));
    });
    expect(screen.queryByText('server-external-id')).toBeNull();
  });

  it('replaces the active deadline timer without clearing a later ceremony early', async () => {
    sellerWorkspaceApi.createSellerWorkspaceConnection.mockResolvedValue({ connection: pendingConnection, authorization });
    sellerWorkspaceApi.getSellerWorkspaceAuthorization.mockResolvedValue({
      ...authorization, external_id: 'replacement-external-id', expires_in_seconds: 120,
    });

    render(<SellerWorkspacePage />);
    const createButton = await screen.findByRole('button', { name: 'Add AWS connection' });
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(createButton);
    });
    expect(screen.getByText('server-external-id')).not.toBeNull();

    act(() => vi.advanceTimersByTime(10_000));
    act(() => window.dispatchEvent(new Event('focus')));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add AWS connection' }));
    });
    expect(screen.getByText('replacement-external-id')).not.toBeNull();

    act(() => vi.advanceTimersByTime(50_000));
    expect(screen.getByText('replacement-external-id')).not.toBeNull();
    act(() => vi.advanceTimersByTime(69_999));
    expect(screen.getByText('replacement-external-id')).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText('replacement-external-id')).toBeNull();
  });

  it('enables no action when the server capability is unavailable', async () => {
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue({
      ...enabledCapabilities,
      master: { enabled: false, status: 'disabled', reason: 'disabled_by_default' },
    });

    render(<SellerWorkspacePage />);

    await screen.findByRole('heading', { name: 'Cloud storage setup is paused' });
    expect(sellerWorkspaceApi.listSellerWorkspaceConnections).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Add AWS connection' })).toBeNull();
  });

  it('shows setup in progress for an expired connection with no prefix', async () => {
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([
      { ...pendingConnection, status: 'expired', prefix: null, expired_at: '2026-08-31T00:00:00Z' },
    ]);

    render(<SellerWorkspacePage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Previous connections (1)' }));
    const history = screen.getByRole('list', { name: 'Previous connections' });
    expect(within(history).getByText('AWS S3 · Setup in progress')).toBeTruthy();
  });

  it('keeps an expired pending connection terminal with no verification path', async () => {
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([
      {
        ...pendingConnection,
        status: 'expired',
        expired_at: '2026-08-31T00:00:00Z',
      },
    ]);

    render(<SellerWorkspacePage />);

    const button = await screen.findByRole('button', { name: 'Previous connections (1)' });
    act(() => {
      fireEvent.click(button);
    });
    expect(screen.getAllByText('Expired').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Open setup values' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Verify AWS connection' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    expect(sellerWorkspaceApi.getSellerWorkspaceAuthorization).not.toHaveBeenCalled();
  });

  it('clears server authorization on every verify attempt and renders only a safe error', async () => {
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([pendingConnection]);
    sellerWorkspaceApi.getSellerWorkspaceAuthorization.mockResolvedValue(authorization);
    sellerWorkspaceApi.verifySellerWorkspaceConnection.mockRejectedValue(
      new Error('unsafe provider AccessDenied ExternalId=raw-secret')
    );

    render(<SellerWorkspacePage />);
    await openAwsSetup();
    await screen.findByText('server-external-id');

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Role ARN'), {
        target: { value: 'arn:aws:iam::123456789012:role/seller-data' },
      });
      fireEvent.change(screen.getByLabelText('Bucket'), { target: { value: 'seller-bucket' } });
      fireEvent.change(screen.getByLabelText('Non-root prefix'), {
        target: { value: '/bounded/data/' },
      });
      fireEvent.change(screen.getByLabelText('AWS region'), { target: { value: 'eu-west-1' } });
    });
    await verifyAwsConnection();

    await screen.findByText('The action could not be completed. Try again.');
    expect(screen.queryByText('server-external-id')).toBeNull();
    expect(screen.queryByText(/trust-policy-secret/)).toBeNull();
    expect(screen.queryByText(/AccessDenied|raw-secret/)).toBeNull();
    expect(sellerWorkspaceApi.verifySellerWorkspaceConnection).toHaveBeenCalledWith(
      'connection-1',
      {
        role_arn: 'arn:aws:iam::123456789012:role/seller-data',
        bucket: 'seller-bucket',
        prefix: 'bounded/data',
        scope: 'prefix',
        region: 'eu-west-1',
      },
      'sw.verify-connection-1.00000000-0000-4000-8000-000000000000'
    );
  });

  it.each([
    'foo*',
    'foo?bar',
    '${aws:username}/data',
    'bad\u0001prefix',
    'bad\u007fprefix',
    'bad\u0085prefix',
  ])(
    'rejects unsafe prefix %s before any provider request',
    async (prefix) => {
      sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([pendingConnection]);
      sellerWorkspaceApi.getSellerWorkspaceAuthorization.mockResolvedValue(authorization);

      render(<SellerWorkspacePage />);
      await openAwsSetup();
      await screen.findByText('server-external-id');
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Role ARN'), {
          target: { value: 'arn:aws:iam::123456789012:role/seller-data' },
        });
        fireEvent.change(screen.getByLabelText('Bucket'), { target: { value: 'seller-bucket' } });
        fireEvent.change(screen.getByLabelText('Non-root prefix'), { target: { value: prefix } });
        fireEvent.change(screen.getByLabelText('AWS region'), { target: { value: 'eu-west-1' } });
      });
      await waitFor(() => {
        expect((screen.getByLabelText('Role ARN') as HTMLInputElement).value).toBe('arn:aws:iam::123456789012:role/seller-data');
        expect((screen.getByLabelText('Bucket') as HTMLInputElement).value).toBe('seller-bucket');
        expect((screen.getByLabelText('Non-root prefix') as HTMLInputElement).value).toBe(prefix);
        expect((screen.getByLabelText('AWS region') as HTMLInputElement).value).toBe('eu-west-1');
      });
      await verifyAwsConnection();

      expect(await screen.findByText('Choose a valid folder in the bucket, or choose and confirm the whole bucket.')).not.toBeNull();
      expect(sellerWorkspaceApi.verifySellerWorkspaceConnection).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['definitive failure', new SellerWorkspaceApiError('verification_failed'), false],
    ['unknown outcome', new SellerWorkspaceApiError('verification_outcome_unknown'), true],
  ])('uses the correct verification key after a %s', async (_description, failure, reuseKey) => {
    let keyNumber = 0;
    sellerWorkspaceApi.createIdempotencyKey.mockImplementation(
      (operation: string) => `sw.${operation}.00000000-0000-4000-8000-${String(++keyNumber).padStart(12, '0')}`
    );
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([pendingConnection]);
    sellerWorkspaceApi.getSellerWorkspaceAuthorization.mockResolvedValue(authorization);
    sellerWorkspaceApi.verifySellerWorkspaceConnection
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({
        connection: { ...pendingConnection, status: 'verified' },
        replayed: false,
      });

    render(<SellerWorkspacePage />);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await openAwsSetup();
      await screen.findByText('server-external-id');
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Role ARN'), {
          target: { value: 'arn:aws:iam::123456789012:role/seller-data' },
        });
        fireEvent.change(screen.getByLabelText('Bucket'), { target: { value: 'seller-bucket' } });
        fireEvent.change(screen.getByLabelText('Non-root prefix'), {
          target: { value: 'bounded/data' },
        });
        fireEvent.change(screen.getByLabelText('AWS region'), { target: { value: 'eu-west-1' } });
      });
      await verifyAwsConnection();
      await waitFor(() =>
        expect(sellerWorkspaceApi.verifySellerWorkspaceConnection).toHaveBeenCalledTimes(attempt + 1)
      );
      if (attempt === 0) {
        await screen.findByText(/could not be completed|could not verify|did not return a definitive result/);
      }
    }

    const firstKey = sellerWorkspaceApi.verifySellerWorkspaceConnection.mock.calls[0][2];
    const secondKey = sellerWorkspaceApi.verifySellerWorkspaceConnection.mock.calls[1][2];
    expect(secondKey === firstKey).toBe(reuseKey);
  });

  it('uses a new idempotency key when the seller corrects a failed verification scope', async () => {
    let keyNumber = 0;
    sellerWorkspaceApi.createIdempotencyKey.mockImplementation(
      (operation: string) => `sw.${operation}.00000000-0000-4000-8000-${String(++keyNumber).padStart(12, '0')}`
    );
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([pendingConnection]);
    sellerWorkspaceApi.getSellerWorkspaceAuthorization.mockResolvedValue(authorization);
    sellerWorkspaceApi.verifySellerWorkspaceConnection
      .mockRejectedValueOnce(new Error('safe failure'))
      .mockResolvedValueOnce({
        connection: { ...pendingConnection, status: 'verified' },
        replayed: false,
      });

    render(<SellerWorkspacePage />);
    await openAwsSetup();
    await screen.findByText('server-external-id');

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Role ARN'), {
        target: { value: 'arn:aws:iam::123456789012:role/seller-data' },
      });
      fireEvent.change(screen.getByLabelText('Bucket'), { target: { value: 'first-bucket' } });
      fireEvent.change(screen.getByLabelText('Non-root prefix'), {
        target: { value: 'bounded/data' },
      });
      fireEvent.change(screen.getByLabelText('AWS region'), { target: { value: 'eu-west-1' } });
    });
    await verifyAwsConnection();
    await screen.findByText('The action could not be completed. Try again.');

    await openAwsSetup();
    await screen.findByText('server-external-id');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Role ARN'), {
        target: { value: 'arn:aws:iam::123456789012:role/seller-data' },
      });
      fireEvent.change(screen.getByLabelText('Bucket'), { target: { value: 'corrected-bucket' } });
      fireEvent.change(screen.getByLabelText('Non-root prefix'), {
        target: { value: 'bounded/data' },
      });
      fireEvent.change(screen.getByLabelText('AWS region'), { target: { value: 'eu-west-1' } });
    });
    await verifyAwsConnection();

    await waitFor(() => expect(sellerWorkspaceApi.verifySellerWorkspaceConnection).toHaveBeenCalledTimes(2));
    expect(sellerWorkspaceApi.verifySellerWorkspaceConnection.mock.calls[0][2]).not.toBe(
      sellerWorkspaceApi.verifySellerWorkspaceConnection.mock.calls[1][2]
    );
  });

  it('clears server authorization on rotation completion even when completion fails', async () => {
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([
      {
        ...pendingConnection,
        status: 'verified',
        rotation_substate: 'pending_verification',
        role_arn: 'arn:aws:iam::123456789012:role/seller-data',
        bucket: 'seller-bucket',
        prefix: 'bounded/data',
        region: 'eu-west-1',
      },
    ]);
    sellerWorkspaceApi.getSellerWorkspaceAuthorization.mockResolvedValue({
      ...authorization,
      purpose: 'aws_external_id_rotation',
    });
    sellerWorkspaceApi.rotateSellerWorkspaceConnection.mockRejectedValue(
      new Error('unsafe provider rotation payload')
    );

    render(<SellerWorkspacePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Resume reconnect / rotation' }));
    await screen.findByText('server-external-id');
    fireEvent.click(screen.getByRole('button', { name: 'Complete reconnect / rotation' }));

    await waitFor(() => {
      expect(screen.queryByText('server-external-id')).toBeNull();
    });
    expect(screen.getByText('The action could not be completed. Try again.')).not.toBeNull();
    expect(screen.queryByText(/rotation payload/)).toBeNull();
  });

  it.each([
    ['definitive failure', new SellerWorkspaceApiError('verification_failed'), false],
    ['unknown outcome', new SellerWorkspaceApiError('verification_outcome_unknown'), true],
  ])('uses the correct rotation completion key after a %s', async (_description, failure, reuseKey) => {
    let keyNumber = 0;
    sellerWorkspaceApi.createIdempotencyKey.mockImplementation(
      (operation: string) => `sw.${operation}.00000000-0000-4000-8000-${String(++keyNumber).padStart(12, '0')}`
    );
    const rotatingConnection = {
      ...pendingConnection,
      status: 'verified' as const,
      rotation_substate: 'pending_verification' as const,
      role_arn: 'arn:aws:iam::123456789012:role/seller-data',
      bucket: 'seller-bucket',
      prefix: 'bounded/data',
      region: 'eu-west-1',
    };
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([rotatingConnection]);
    sellerWorkspaceApi.getSellerWorkspaceAuthorization.mockResolvedValue({
      ...authorization,
      purpose: 'aws_external_id_rotation',
    });
    sellerWorkspaceApi.rotateSellerWorkspaceConnection
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ connection: rotatingConnection, replayed: false });

    render(<SellerWorkspacePage />);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      fireEvent.click(await screen.findByRole('button', { name: 'Resume reconnect / rotation' }));
      await screen.findByText('server-external-id');
      fireEvent.click(screen.getByRole('button', { name: 'Complete reconnect / rotation' }));
      await waitFor(() =>
        expect(sellerWorkspaceApi.rotateSellerWorkspaceConnection).toHaveBeenCalledTimes(attempt + 1)
      );
      if (attempt === 0) {
        await screen.findByText(/could not be completed|could not verify|did not return a definitive result/);
      }
    }

    const firstKey = sellerWorkspaceApi.rotateSellerWorkspaceConnection.mock.calls[0][2];
    const secondKey = sellerWorkspaceApi.rotateSellerWorkspaceConnection.mock.calls[1][2];
    expect(secondKey === firstKey).toBe(reuseKey);
  });
});


describe('published sample amendments in Seller Workspace', () => {
  const available = {enabled: true, status: 'available', reason: 'enabled'} as const;
  const capabilities = {...enabledCapabilities, review: available, samples: available, sample_amendments: available};
  const disabledCapabilities = {...capabilities,
    sample_amendments: {enabled: false, status: 'unavailable', reason: 'disabled'} as const};
  const originalListing = {
    id: 'original-publication', listing_id: 'original-listing', listing_version_id: 'base-version',
    status: 'published', is_listed: true, title: 'Regional sales', slug: 'regional-sales',
    published_at: '2026-12-05T00:00:00Z',
  };
  const draft = {draft_id: '2d48e8aa-d754-4407-a207-dd5fdf0be97a', purpose: 'sample_amendment', listing_id: originalListing.listing_id,
    base_listing_version_id: originalListing.listing_version_id, version: 1,
    content: {...emptyGuidedDraft, title: originalListing.title, sample_decision: 'none', sample_object_indices: []}};
  const consent = {version: 0, publication_version_id: originalListing.listing_version_id,
    eligible_grant_ids: [], sample_available: false, grant_ids: [], profiles: []};
  const editor = () => screen.queryByRole('region', {name: 'Change free sample'});

  beforeEach(() => {
    vi.resetAllMocks();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/dashboard/seller-workspace?draft_id=2d48e8aa-d754-4407-a207-dd5fdf0be97a');
    useAuthStore.setState({user: {id: 'sample-owner'} as User, token: 'sample-token'});
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue(capabilities);
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([guidedConnection]);
    vi.spyOn(nativeClient, 'get').mockResolvedValue({data: {items: [], cursor: null}});
    draftsApi.readSampleAmendment.mockResolvedValue(draft);
    amendmentApi.readSampleAmendmentSource.mockResolvedValue({version: 1, connection_current: true, content: {
      connection_id: guidedConnection.id, connection_version: guidedConnection.version, version_mode: 'current',
      objects: [{key: 'weekly/sales.csv', version_id: null, etag: 'etag', size: 32}],
    }});
    amendmentApi.rebindSampleAmendmentSource.mockImplementation(() => amendmentApi.readSampleAmendmentSource());
    amendmentApi.readCurrentWorkspacePublication.mockResolvedValue(originalListing);
    amendmentApi.readSampleAmendmentReview.mockResolvedValue({sample_files: []});
    amendmentApi.readPreview.mockResolvedValue(consent);
    amendmentApi.readPublicationPage.mockResolvedValue({items: [originalListing], page: 0, has_more: false});
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
    useAuthStore.setState({user: null, token: null});
    vi.restoreAllMocks();
  });

  it('does not open a deep-linked draft when sample amendments are off', async () => {
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue(disabledCapabilities);
    render(<SellerWorkspacePage />);
    await screen.findByRole('heading', {name: originalListing.title});
    expect(editor()).toBeNull();
    expect(draftsApi.readSampleAmendment).not.toHaveBeenCalled();
  });

  it('preserves listing management against a pre-C4 capability response', async () => {
    const {sample_amendments: _amendments, ...legacyCapabilities} = capabilities;
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue(legacyCapabilities);
    render(<SellerWorkspacePage />);
    await screen.findByRole('heading', {name: originalListing.title});
    expect(screen.getByRole('link', {name: 'View listing'}).getAttribute('href')).toBe('/listings/regional-sales');
    expect(screen.queryByRole('button', {name: 'Change free sample'})).toBeNull();
    expect(draftsApi.readSampleAmendment).not.toHaveBeenCalled();
  });

  it('sends an explicit preview audience and resets it when the consent revision changes', async () => {
    const selected = {...draft, content: {...draft.content, listing_language: 'es', sample_decision: 'member_files', sample_object_indices: [0]}};
    const grant = 'allowed-grant';
    draftsApi.readSampleAmendment.mockResolvedValue(selected);
    amendmentApi.readSampleAmendmentReview.mockResolvedValue({sample_files: [{index: 0, state: 'available'}]});
    amendmentApi.readPreview.mockResolvedValueOnce({...consent, version: 3, eligible_grant_ids: [grant]})
      .mockResolvedValue({...consent, version: 4, eligible_grant_ids: [grant]});
    amendmentApi.reviewSampleAmendment.mockRejectedValue({
      isAxiosError: true, response: {status: 409, data: {detail: 'sample_consent_changed'}},
    });

    render(<SellerWorkspacePage />);
    const optIn = await screen.findByRole<HTMLInputElement>('checkbox', {name: /Allow AI preview/});
    const review = screen.getByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
    expect(screen.getByText('Original listing language: Español')).toBeTruthy();
    expect(optIn.checked).toBe(false);
    fireEvent.click(optIn);
    expect(review.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', {name: grant}));
    fireEvent.click(review);
    await screen.findByText(/AI preview consent changed/);
    expect(amendmentApi.reviewSampleAmendment).toHaveBeenLastCalledWith(selected, {
      enabled: true, grant_ids: [grant], profile: 'claude', consent_revision: 3,
    }, expect.any(AbortSignal));
    expect(screen.getByRole<HTMLInputElement>('checkbox', {name: /Allow AI preview/}).checked).toBe(false);
    fireEvent.click(review);
    await waitFor(() => expect(amendmentApi.reviewSampleAmendment).toHaveBeenLastCalledWith(selected, {
      enabled: false, grant_ids: [], profile: null, consent_revision: 4,
    }, expect.any(AbortSignal)));
  });

  it.each([
    ['explicit empty audience', 'No eligible Claude grants are available for this listing.'],
    ['missing audience field', 'The AI preview audience is unavailable.'],
    ['legacy reader 404', 'The AI preview audience is unavailable.'],
  ] as const)('keeps preview off for %s', async (scenario, message) => {
    const selected = {...draft, content: {...draft.content, sample_decision: 'member_files', sample_object_indices: [0]}};
    draftsApi.readSampleAmendment.mockResolvedValue(selected);
    amendmentApi.readSampleAmendmentReview.mockResolvedValue({sample_files: [{index: 0, state: 'available'}]});
    const get = vi.mocked(nativeClient.get);
    if (scenario === 'legacy reader 404') {
      amendmentApi.readPreview.mockRejectedValue({isAxiosError: true, response: {status: 404}});
      get.mockResolvedValue({data: {purpose: draft.purpose, draft_id: draft.draft_id,
        listing_id: draft.listing_id, base_listing_version_id: draft.base_listing_version_id,
        sample_amendment: {ai_preview: {enabled: false, grant_ids: [], profile: null, consent_revision: 3}}}});
    } else {
      amendmentApi.readPreview.mockResolvedValue({...consent, version: 3, enabled: true, grant_ids: [id(41)],
        eligible_grant_ids: scenario === 'explicit empty audience' ? [] : undefined});
    }

    render(<SellerWorkspacePage />);
    await screen.findByText(text => text.startsWith(message));
    const optIn = screen.getByRole<HTMLInputElement>('checkbox', {name: /Allow AI preview/});
    expect(optIn.checked).toBe(false);
    expect(optIn.disabled).toBe(true);
    expect(screen.queryByRole('checkbox', {name: id(41)})).toBeNull();
    expect(get.mock.calls.filter(([path]) => path.endsWith('/listing-review'))).toHaveLength(scenario === 'legacy reader 404' ? 1 : 0);
    const review = screen.getByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
    await waitFor(() => expect(review.disabled).toBe(false));
    fireEvent.click(review);
    await waitFor(() => expect(amendmentApi.reviewSampleAmendment).toHaveBeenCalledExactlyOnceWith(selected, {
      enabled: false, grant_ids: [], profile: null, consent_revision: 3,
    }, expect.any(AbortSignal)));
  });

  const unavailableConsent = [401, 403, 404, 'different publication version'] as const;
  it.each(unavailableConsent)('withholds the audience and blocks review for %s', async scenario => {
    draftsApi.readSampleAmendment.mockResolvedValue({...draft,
      content: {...draft.content, sample_decision: 'member_files', sample_object_indices: [0]}});
    amendmentApi.readSampleAmendmentReview.mockResolvedValue({sample_files: [{index: 0, state: 'available'}]});
    if (scenario === 'different publication version') {
      amendmentApi.readPreview.mockResolvedValue({...consent, publication_version_id: id(500), eligible_grant_ids: [id(41)]});
    } else {
      amendmentApi.readPreview.mockRejectedValue({isAxiosError: true, response: {status: scenario}});
    }
    const get = vi.mocked(nativeClient.get).mockImplementation(async path => {
      if (path.endsWith('/listing-review')) throw {isAxiosError: true, response: {status: 404}};
      return {data: {items: [], cursor: null}};
    });

    render(<SellerWorkspacePage />);
    await screen.findByRole('alert');
    expect(screen.queryByRole('checkbox', {name: /Allow AI preview/})).toBeNull();
    const review = screen.getByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
    expect(review.disabled).toBe(true);
    fireEvent.click(review);
    expect(amendmentApi.reviewSampleAmendment).not.toHaveBeenCalled();
    expect(get.mock.calls.filter(([path]) => path.endsWith('/listing-review'))).toHaveLength(scenario === 404 ? 1 : 0);
  });

  it('closes the mounted editor when a focus refresh turns off sample amendments', async () => {
    render(<SellerWorkspacePage />);
    await screen.findByRole('heading', {name: 'Change free sample · Regional sales'});
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue(disabledCapabilities);
    await act(async () => fireEvent(window, new Event('focus')));
    expect(editor()).toBeNull();
    await screen.findByRole('heading', {name: originalListing.title});
    expect(screen.queryByRole('button', {name: 'Change free sample'})).toBeNull();
  });

  it('reopens the same URL-bound draft after a page reload', async () => {
    const first = render(<SellerWorkspacePage />);
    await screen.findByRole('heading', {name: 'Change free sample · Regional sales'});
    first.unmount();
    render(<SellerWorkspacePage />);
    await screen.findByRole('heading', {name: 'Change free sample · Regional sales'});
    expect(draftsApi.readSampleAmendment.mock.calls.map(([id]) => id)).toEqual([draft.draft_id, draft.draft_id]);
    expect(new URLSearchParams(location.search).get('draft_id')).toBe(draft.draft_id);
  });

  it('keeps the paused proposal during upload and verifies the retained copy before and after reload', async () => {
    amendmentApi.readCurrentWorkspacePublication.mockResolvedValue({...originalListing, status: 'unlisted', is_listed: false});
    const source = await amendmentApi.readSampleAmendmentSource();
    amendmentApi.readSampleAmendmentSource.mockResolvedValue({...source, content: {...source.content,
      objects: [...source.content.objects, {key: 'weekly/new.csv', version_id: null, etag: 'new-etag', size: 32}],
    }});
    let savedDraft = {...draft, content: {...draft.content, sample_decision: 'member_files', sample_object_indices: [0, 1]}};
    const revision = () => ({...savedDraft, version: savedDraft.version + 1});
    let uploaded = false;
    draftsApi.readSampleAmendment.mockImplementation(async () => savedDraft);
    draftsApi.saveSampleAmendment.mockImplementation(async (_baseline, indices: number[]) => {
      if (JSON.stringify(indices) !== JSON.stringify(savedDraft.content.sample_object_indices)) {
        savedDraft = {...revision(), content: {...savedDraft.content, sample_object_indices: indices}};
      }
      return savedDraft;
    });
    amendmentApi.readSampleAmendmentReview.mockImplementation(async () => {
      if (!uploaded) throw {response: {status: 409, data: {detail: {code: 'sample_selection_changed'}}}};
      return {sample_files: savedDraft.content.sample_object_indices.map(index => ({index, state: 'available'}))};
    });
    sellerWorkspaceApi.createIdempotencyKey.mockReturnValue('sample-upload-key');
    sellerWorkspaceApi.uploadWorkspaceSample.mockImplementation(async () => {
      uploaded = true;
      savedDraft = revision();
    });

    const first = render(<SellerWorkspacePage />);
    const review = await screen.findByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
    expect(review.disabled).toBe(true);
    expect(screen.getByText('Your sample will appear when you resume sales.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Upload sample new.csv (file 2)'), {
      target: {files: [new File(['sales'], 'new.csv')]},
    });
    await waitFor(() => expect(review.disabled).toBe(false));
    expect(draftsApi.saveSampleAmendment).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({version: 2}), [0, 1], expect.any(String), expect.any(AbortSignal), undefined,
    );

    first.unmount();
    render(<SellerWorkspacePage />);
    const reopenedReview = await screen.findByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
    await waitFor(() => expect(reopenedReview.disabled).toBe(false));
    expect(screen.getAllByRole<HTMLInputElement>('checkbox', {name: /as free sample/}).map(box => box.checked)).toEqual([true, true]);
    expect(screen.queryByText('Upload local copy')).toBeNull();
    expect(sellerWorkspaceApi.uploadWorkspaceSample).toHaveBeenCalledExactlyOnceWith(
      guidedConnection.id, 1, 1, expect.any(File), 'sample-upload-key', expect.any(Function), draft.draft_id,
    );
  });

  it('keeps the deep-linked draft and stale-source recovery visible after a late consent response', async () => {
    let resolveConsent!: (value: typeof consent) => void;
    const pendingConsent = new Promise<typeof consent>(resolve => { resolveConsent = resolve; });
    amendmentApi.readPreview.mockReturnValueOnce(pendingConsent);
    sellerWorkspaceApi.uploadWorkspaceSample.mockRejectedValue({
      isAxiosError: true, response: {status: 404, data: {detail: 'Sample source not found'}},
    });
    render(<SellerWorkspacePage />);
    fireEvent.click(await screen.findByRole('checkbox', {name: 'Offer sales.csv (file 1) as free sample'}));
    expect(amendmentApi.readPreview).toHaveBeenCalledWith(originalListing.listing_id, expect.any(AbortSignal));
    fireEvent.change(screen.getByLabelText('Upload sample sales.csv (file 1)'), {
      target: {files: [new File(['sales'], 'sales.csv')]},
    });
    await screen.findByRole('button', {name: 'Verify original paid files'});
    await act(async () => resolveConsent(consent));

    const recover = screen.getByRole('button', {name: 'Verify original paid files'});
    expect(screen.queryByLabelText('Upload sample sales.csv (file 1)')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Review sample change'})).toBeNull();
    expect(new URLSearchParams(location.search).get('draft_id')).toBe(draft.draft_id);
    await act(async () => fireEvent.click(recover));
    expect(amendmentApi.rebindSampleAmendmentSource).toHaveBeenCalledWith(draft.draft_id, expect.any(AbortSignal));
    expect(editor()).toBeTruthy();
    expect(new URLSearchParams(location.search).get('draft_id')).toBe(draft.draft_id);
    expect(screen.queryByText('Sample changes are currently unavailable.')).toBeNull();
  });

  it.each([
    ['Not Found', false],
    ['SAMPLE_AMENDMENT_DISABLED. The earlier sample file was removed.', true],
  ] as const)('closes a deep-linked editor on an upload refusal of %s', async (detail, removed) => {
    if (removed) {
      draftsApi.readSampleAmendment.mockResolvedValue({...draft, content: {
        ...draft.content, sample_decision: 'member_files', sample_object_indices: [0],
      }});
      amendmentApi.readSampleAmendmentReview.mockResolvedValue({sample_files: [{index: 0, state: 'available'}]});
    }
    sellerWorkspaceApi.uploadWorkspaceSample.mockRejectedValue({
      isAxiosError: true, response: {status: 404, data: {detail}},
    });
    render(<SellerWorkspacePage />);
    const sample = await screen.findByRole('checkbox', {name: 'Offer sales.csv (file 1) as free sample'});
    if (!removed) fireEvent.click(sample);
    sellerWorkspaceApi.getSellerWorkspaceCapabilities.mockResolvedValue(disabledCapabilities);
    fireEvent.change(screen.getByLabelText('Upload sample sales.csv (file 1)'), {
      target: {files: [new File(['sales'], 'sales.csv')]},
    });
    const notice = await screen.findByText(/Sample changes are currently unavailable\./);
    expect(notice.textContent?.includes('Your previous draft copy was removed. The live sample is unchanged.')).toBe(removed);
    expect(editor()).toBeNull();
    expect(new URLSearchParams(location.search).has('draft_id')).toBe(false);
    expect(draftsApi.saveSampleAmendment).not.toHaveBeenCalled();
  });

  it.each(['unchanged', 'changed paid files', 'changed inventory revision'])('reconciles a rebind in the same editor with %s', async outcome => {
    const source = await amendmentApi.readSampleAmendmentSource();
    render(<SellerWorkspacePage />);
    const initialEditor = await screen.findByRole('region', {name: 'Change free sample'});
    await screen.findByRole('button', {name: 'Review sample change'});
    const rotated = {...guidedConnection, version: guidedConnection.version + 1};
    sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([rotated]);
    fireEvent.focus(window);
    const verify = await screen.findByRole('button', {name: 'Verify original paid files'});
    const rebound = {...source, content: {...source.content, connection_version: rotated.version,
      objects: outcome === 'changed paid files' ? [{...source.content.objects[0], etag: 'changed'}] : source.content.objects}};
    amendmentApi.rebindSampleAmendmentSource.mockImplementation(async () => {
      if (outcome === 'changed inventory revision') {
        sellerWorkspaceApi.listSellerWorkspaceConnections.mockResolvedValue([{...rotated, version: rotated.version + 1}]);
      }
      amendmentApi.readSampleAmendmentSource.mockResolvedValue(rebound);
      return rebound;
    });
    const readsBefore = sellerWorkspaceApi.listSellerWorkspaceConnections.mock.calls.length;
    fireEvent.click(verify);
    if (outcome === 'unchanged') {
      const review = await screen.findByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
      await waitFor(() => expect(review.disabled).toBe(false));
      expect(screen.queryByRole('button', {name: 'Verify original paid files'})).toBeNull();
      expect(screen.getByRole('checkbox', {name: 'Offer sales.csv (file 1) as free sample'})).toBeTruthy();
    } else {
      await screen.findByText(outcome === 'changed paid files' ? /paid files have changed/ : /Reconnect your storage/);
      expect(screen.queryByRole('button', {name: 'Review sample change'})).toBeNull();
    }
    expect(sellerWorkspaceApi.listSellerWorkspaceConnections).toHaveBeenCalledTimes(readsBefore + (outcome === 'changed paid files' ? 0 : 1));
    expect(editor()).toBe(initialEditor);
    expect(new URLSearchParams(location.search).get('draft_id')).toBe(draft.draft_id);
    expect(draftsApi.saveSampleAmendment).not.toHaveBeenCalled();
  });

  it.each([
    ['historical 1.0 carry', '1.0', '1.0', 'carry'],
    ['standing covenant 1.2 carry', '1.1', '1.2', 'carry'],
    ['current fallback', '1.1', '1.1', 'fallback'],
    ['changed identity', '1.0', '1.0', 'refuse preparation'],
    ['revoked standing signature', '1.1', '1.2', 'refuse publication'],
    ['first sample on a personal legacy publication with preview off', '1.1', '1.1', 'carry', 'off'],
    ['first sample on a paused personal legacy publication with opt-in', '1.1', '1.1', 'carry', 'on'],
  ] as const)('uses the pinned backend v6 wire for %s', async (_name, version, covenant_version, outcome, addition?) => {
    const reviewApi = await vi.importActual<typeof import('@/api/sellerListingReview')>('@/api/sellerListingReview');
    const preparationApi = await vi.importActual<typeof import('@/api/sellerListingPreparation')>('@/api/sellerListingPreparation');
    const publicationApi = await vi.importActual<typeof import('@/api/sellerListingPublication')>('@/api/sellerListingPublication');
    amendmentApi.reviewSampleAmendment.mockImplementation(reviewApi.reviewSampleAmendment);
    amendmentApi.readSampleAmendmentReview.mockImplementation(reviewApi.readSampleAmendmentReview);
    amendmentApi.approveListingReview.mockImplementation(reviewApi.approveListingReview);
    amendmentApi.lookupPreparation.mockImplementation(preparationApi.lookupPreparation);
    amendmentApi.readPublication.mockImplementation(publicationApi.readPublication);
    amendmentApi.publishListing.mockImplementation(publicationApi.publishListing);
    const row = instrument();
    const license_selection: LicenseSelection = {
      ...row.license_selection, version, covenant_version, identity_version: 2,
      ...(version === '1.0' ? {license_sha256: LICENSE_HASHES_1_0.standard.true, covenant_sha256: LICENSE_HASHES_1_0.covenant} :
        covenant_version === '1.2' ? {covenant_sha256: 'b'.repeat(64)} : {}),
    };
    const listing = {...originalListing, listing_id: id(300), listing_version_id: id(400), id: id(20),
      ...(addition === 'on' ? {status: 'unlisted', is_listed: false} : {})};
    // The publication has no draft lineage in storage. The existing read API exposes its base version.
    const stagedDraft = {...draft, listing_id: listing.listing_id, base_listing_version_id: listing.listing_version_id,
      content: {...draft.content, license_selection}};
    const currentDraft = addition ? {...stagedDraft, version: 3, content: {
      ...stagedDraft.content, sample_decision: 'member_files', sample_object_indices: [0],
    }} : stagedDraft;
    let savedDraft: typeof currentDraft = stagedDraft;
    draftsApi.readSampleAmendment.mockImplementation(async () => savedDraft);
    if (addition) {
      const {readPreview} = await vi.importActual<typeof import('@/api/connector-seller-settings')>('@/api/connector-seller-settings');
      amendmentApi.readPreview.mockImplementation(readPreview);
      sellerWorkspaceApi.createIdempotencyKey.mockReturnValue('first-sample-upload');
      sellerWorkspaceApi.uploadWorkspaceSample.mockImplementation(async () => {
        savedDraft = {...stagedDraft, version: 2};
      });
      draftsApi.saveSampleAmendment.mockImplementation(async (_baseline, indices) => {
        expect(indices).toEqual([0]);
        savedDraft = currentDraft;
        return savedDraft;
      });
    } else {
      amendmentApi.readPreview.mockResolvedValue({...consent, publication_version_id: listing.listing_version_id});
    }
    amendmentApi.readCurrentWorkspacePublication.mockResolvedValue(listing);
    const grant = id(41);
    const member = {index: 0, asset_id: id(31), sha256: hash};
    const previewOff: SamplePreviewChoice = {enabled: false, consent_revision: addition ? 3 : 0, grant_ids: [], profile: null};
    const previewChoice: SamplePreviewChoice = addition === 'on'
      ? {...previewOff, enabled: true, grant_ids: [grant], profile: 'claude'} : previewOff;
    const sample_decision = currentDraft.content.sample_decision;
    const sample_amendment = {purpose: 'sample_amendment', decision: sample_decision, state_action_id: id(30),
      before: addition ? [] : [member], after: addition ? [member] : [], ai_preview: previewChoice};
    const rendered_html = addition ? '<h1>Review first sample</h1>' : '<h1>Review sample removal</h1>';
    const render_hash = createHash('sha256').update(rendered_html).digest('hex');
    const approval = {id: id(32), approved_at: '2026-12-05T00:00:00Z', review_hash: hash, render_hash, draft_version: currentDraft.version,
      source_version: 1, sample_decision, sample_amendment, license_selection};
    const wireReview = {...approval, fields: currentDraft.content, draft_id: draft.draft_id, purpose: draft.purpose,
      listing_id: listing.listing_id, base_listing_version_id: listing.listing_version_id,
      presentation_version: 'seller-listing-review-v4', confirmation_version: SAMPLE_AMENDMENT_CONFIRMATION,
      source_hash: hash, approval_available: true, missing_fields: [], rendered_html,
      confirmation_statements: {ownership_confirmed: 'Ownership', privacy_confirmed: 'Privacy',
        price_confirmed: 'Price', license_confirmed: 'Existing licence', public_disclosure_confirmed: 'Disclosure',
        ...(addition ? {sample_files_confirmed: 'Sample files'} : {})},
      sample_status: addition ? 'member_files' : 'not_selected', sample_object_indices: currentDraft.content.sample_object_indices,
      sample_files: addition ? [{...member, state: 'available', key_basename: 'sales.csv', size: 5, binding: 'etag_md5'}] : [],
      sample_changes: {removed: addition ? [] : [0], retained: [], added_or_replaced: addition ? [0] : []}};
    const defaultOffReview = addition === 'on' ? {...wireReview, review_hash: 'b'.repeat(64),
      sample_amendment: {...sample_amendment, ai_preview: previewOff}} : wireReview;
    const {license_selection: _selection, ...prepared} = row;
    const binding = {...prepared.binding, draft_id: draft.draft_id, draft_version: currentDraft.version, approval_id: approval.id,
      base_version_id: listing.listing_version_id, listing_id: listing.listing_id, render_hash};
    const carry = {source_version_id: listing.listing_version_id, source_acceptance_id: id(33)};
    const signed = {...prepared, binding: {...binding, ...(outcome === 'fallback' ? {} : {licence_carry: carry})},
      status: 'signed', signing_required: false, acceptance_id: carry.source_acceptance_id, signed_coverage_hash: hash};
    const savedPreparation = outcome === 'fallback' ? {...prepared, binding} : signed;
    let approved = false;
    let preparedOnce = false;
    const stale = {isAxiosError: true, response: {status: 409, data: {detail: {code: 'LICENSE_ACCEPTANCE_STALE'}}}};
    const get = vi.mocked(nativeClient.get).mockImplementation(async path => {
      if (path.endsWith('/listing-review')) return {data: {...defaultOffReview,
        sample_files: savedDraft.content.sample_object_indices.length ? wireReview.sample_files : [],
        approval: approved && addition !== 'on' ? approval : null}};
      if (path === `/connector-seller-settings/preview-consent/${listing.listing_id}`) return {data: {
        ...consent, listing_id: listing.listing_id, publication_version_id: listing.listing_version_id,
        version: previewOff.consent_revision, enabled: false, eligible_grant_ids: [grant], sample_set_hash: null,
        consent_publication_version_id: null, consent_sample_set_hash: null,
      }};
      if (path.endsWith('/listing-preparation')) {
        if (preparedOnce) return {data: {...savedPreparation, license_selection}};
        throw {isAxiosError: true, response: {status: 404, data: {detail: 'NOT_FOUND'}}};
      }
      if (path.endsWith('/listing-publication')) return {data: {publication_available: true, publication: null}};
      if (path.endsWith('/connector-switches')) return {status: 200, data: {seller: true, bulk: true, floors: true}};
      if (path.startsWith('/licenses/')) return {data: {full_text: 'Fixture legal terms'}};
      return {data: {items: [], cursor: null}};
    });
    const post = vi.spyOn(nativeClient, 'post').mockImplementation(async (path, body) => {
      if (path.endsWith('/listing-review')) {
        expect(body).toMatchObject({draft_id: draft.draft_id, ai_preview: previewChoice});
        return {data: {...wireReview, approval: approved ? approval : null}};
      }
      if (path.endsWith('/listing-approval')) { approved = true; return {data: approval}; }
      if (path.endsWith('/listing-preparation')) {
        if (outcome === 'refuse preparation') throw stale;
        if (preparedOnce) throw {isAxiosError: true, response: {status: 409, data: {detail: 'PREPARATION_EXISTS'}}};
        preparedOnce = true;
        return {data: savedPreparation};
      }
      if (path.endsWith('/listing-licences/sign')) return {data: {instruments: [signed]}};
      if (path.endsWith('/listing-publication')) {
        if (outcome === 'refuse publication') throw stale;
        return {data: {...listing, id: id(34), approval_id: approval.id, listing_version_id: binding.version_id,
          review_hash: approval.review_hash, render_hash, purpose: draft.purpose,
          ...(outcome === 'carry' ? {licence_carry: carry} : {})}};
      }
      throw new Error(`Unexpected write: ${path}`);
    });
    const openReview = async () => {
      const button = await screen.findByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
      await waitFor(() => expect(button.disabled).toBe(false));
      if (addition) {
        const optIn = screen.getByRole<HTMLInputElement>('checkbox', {name: /Allow AI preview/});
        expect(optIn.checked).toBe(false);
        expect(optIn.disabled).toBe(false);
        if (addition === 'on') {
          expect(screen.getByText('Your sample will appear when you resume sales.')).toBeTruthy();
          fireEvent.click(optIn);
          expect(button.disabled).toBe(true);
          const eligibleGrant = screen.getByRole<HTMLInputElement>('checkbox', {name: grant});
          expect(eligibleGrant.checked).toBe(false);
          fireEvent.click(eligibleGrant);
          expect(button.disabled).toBe(false);
        }
      }
      fireEvent.click(button);
      fireEvent.load(await screen.findByTitle('Saved sample change review'));
    };
    const first = render(<SellerWorkspacePage />);
    if (addition) {
      const offerSample = await screen.findByRole<HTMLInputElement>('checkbox', {name: 'Offer sales.csv (file 1) as free sample'});
      await waitFor(() => expect(offerSample.disabled).toBe(false));
      fireEvent.click(offerSample);
      fireEvent.change(await screen.findByLabelText('Upload sample sales.csv (file 1)'), {
        target: {files: [new File(['sales'], 'sales.csv')]},
      });
    }
    await openReview();
    fireEvent.click(screen.getByRole('checkbox', {name: 'I confirm all of the above.'}));
    const approveButton = screen.getByRole<HTMLButtonElement>('button', {name: 'Approve this review'});
    expect(approveButton.disabled).toBe(false);
    fireEvent.click(approveButton);
    const prepare = await screen.findByRole<HTMLButtonElement>('button', {name: 'Prepare for publishing'});
    await waitFor(() => expect(prepare.disabled).toBe(false));
    fireEvent.click(prepare);
    const refusalText = /could not verify the licence acceptance for this sample change/;
    if (outcome === 'refuse preparation') {
      await screen.findByText(refusalText);
      expect(screen.getByRole<HTMLButtonElement>('button', {name: 'Publish sample change'}).disabled).toBe(true);
      expect(post.mock.calls.map(([path]) => path)).toEqual([
        '/seller-workspace/listing-review', '/seller-workspace/listing-approval', '/seller-workspace/listing-preparation',
      ]);
      return;
    }

    await screen.findByText(outcome === 'fallback' ? 'Needs signing' : 'Ready to publish');
    first.unmount();
    sessionStorage.clear();
    render(<SellerWorkspacePage />);
    await openReview();
    await screen.findByText(outcome === 'fallback' ? 'Needs signing' : 'Ready to publish');
    expect(screen.queryByRole('button', {name: 'Approve this review'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Prepare for publishing'})).toBeNull();
    expect(get).toHaveBeenCalledWith('/seller-workspace/listing-preparation', expect.objectContaining({
      params: {draft_id: draft.draft_id, draft_version: currentDraft.version},
    }));
    const publish = await screen.findByRole<HTMLButtonElement>('button', {name: 'Publish sample change'});
    if (outcome === 'fallback') {
      expect(publish.disabled).toBe(true);
      const sign = await screen.findByRole<HTMLButtonElement>('button', {name: 'Sign licence'});
      await waitFor(() => expect(sign.disabled).toBe(false));
      fireEvent.click(sign);
    } else {
      expect(screen.queryByRole('button', {name: 'Sign licence'})).toBeNull();
    }
    await waitFor(() => expect(publish.disabled).toBe(false));
    fireEvent.click(publish);
    if (outcome === 'refuse publication') {
      await screen.findByText(refusalText);
      expect(publish.disabled).toBe(true);
    } else {
      await screen.findByText('Free sample updated.');
    }
    expect(post.mock.calls.filter(([path]) => path.endsWith('/listing-approval')).map(([, body]) => body)).toEqual([
      expect.objectContaining({confirmation_version: SAMPLE_AMENDMENT_CONFIRMATION, license_selection, ai_preview: sample_amendment.ai_preview}),
    ]);
    expect(post.mock.calls.filter(([path]) => path.endsWith('/listing-preparation')).map(([, body]) => body)).toEqual([
      expect.objectContaining({approval_id: approval.id, draft_id: draft.draft_id, review_hash: hash, render_hash}),
    ]);
    expect(post.mock.calls.filter(([path]) => path.endsWith('/listing-publication')).map(([, body]) => body)).toEqual([
      expect.objectContaining({approval_id: approval.id, preparation_id: prepared.id, license_selection}),
    ]);
    expect(post.mock.calls.filter(([path]) => path.endsWith('/listing-licences/sign'))).toHaveLength(outcome === 'fallback' ? 1 : 0);
    expect(draftsApi.saveSampleAmendment).toHaveBeenCalledTimes(addition ? 1 : 0);
  });

  it('publishes the sample change and focuses the original listing with a success notice', async () => {
    const binding = {purpose: 'sample_amendment', before: [], after: [], decision: 'none',
      ai_preview: {enabled: false, consent_revision: 0, grant_ids: [], profile: null}};
    const updated = {...originalListing, id: 'new-publication', listing_version_id: 'new-version', purpose: 'sample_amendment'};
    amendmentApi.reviewSampleAmendment.mockResolvedValue({
      fields: draft.content, approval_available: true, missing_fields: [],
      rendered_html: '<h1>Review</h1>', review_hash: 'sample-review', draft_id: draft.draft_id,
      confirmation_version: SAMPLE_AMENDMENT_CONFIRMATION, confirmation_statements: {},
      sample_decision: 'none', sample_amendment: binding, sample_files: [],
      sample_changes: {removed: [], retained: [], added_or_replaced: []},
    });
    const approval = {id: 'approval', draft_id: draft.draft_id, sample_amendment: binding,
      base_listing_version_id: originalListing.listing_version_id};
    amendmentApi.approveListingReview.mockResolvedValue(approval);
    amendmentApi.readPublication.mockResolvedValue({publication_available: true, publication: null});
    amendmentApi.publishListing.mockImplementation(async () => {
      amendmentApi.readPublicationPage.mockResolvedValue({items: [
        {...originalListing, id: 'other-publication', listing_id: 'other-listing', title: 'Other listing'}, updated,
      ], page: 0, has_more: false});
      return updated;
    });

    render(<SellerWorkspacePage />);
    const review = await screen.findByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
    await waitFor(() => expect(review.disabled).toBe(false));
    fireEvent.click(review);
    fireEvent.load(await screen.findByTitle('Saved sample change review'));
    fireEvent.click(screen.getByRole('checkbox', {name: 'I confirm all of the above.'}));
    fireEvent.click(screen.getByRole('button', {name: 'Approve this review'}));
    const publish = await screen.findByRole<HTMLButtonElement>('button', {name: 'Publish sample change'});
    await waitFor(() => expect(publish.disabled).toBe(false));
    fireEvent.click(publish);

    expect(await screen.findByText('Free sample updated.')).toBeTruthy();
    expect(editor()).toBeNull();
    expect(new URLSearchParams(location.search).has('draft_id')).toBe(false);
    const original = (await screen.findByRole('heading', {name: originalListing.title})).closest('li');
    expect(original).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(original));
    expect(amendmentApi.publishListing).toHaveBeenCalledWith(approval, expect.any(String), expect.any(AbortSignal), undefined);
  });
});
