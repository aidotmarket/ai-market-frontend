// @vitest-environment jsdom
import {useState} from 'react';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {GuidedListingFlow,useListingFlow} from './GuidedListingFlow';
import {DraftChangedError,SellerListingDraftProvider,resetSellerListingDraftOwnerForTests,useSellerListingDraft} from './SellerListingDraftStore';
import SavedListingEditor from './SavedListingEditor';
import {api} from '@/api/client';
import {nativeClient} from '@/api/connector-seller-settings';
import {useAuthStore} from '@/store/auth';
import {advanceAuthSessionOwner} from '@/lib/auth-session-owner';
import {sessionCsrf} from '@/lib/session-csrf';
import {EMPTY_LISTING_DRAFT,type SavedListingDraft} from '@/api/sellerListingDraft';
import {createStandardSelection} from '@/api/listingLicenses';
import {categoryRows,guidedCapabilities,guidedConnection} from '@/tests/guidedListingFixture';

const mocks = vi.hoisted(() => ({
  source: vi.fn(),
  review: vi.fn(),
  publication: vi.fn(),
  categories: vi.fn(),
  account: vi.fn(),
}));

const sampleObject = vi.hoisted(() => ({
  key: 'data/example.csv',
  version_id: null,
  etag: 'example',
  size: 42,
  last_modified: null,
  format_candidate: 'csv',
}));

vi.mock('@/api/sellerWorkspace', async original => ({
  ...await original<object>(),
  listWorkspaceObjects: vi.fn(async () => ({objects: [sampleObject], next_cursor: null})),
}));
vi.mock('@/api/sellerLegalIdentity', async original => ({
  ...await original<object>(),
  getSellerLegalIdentity: vi.fn(async () => ({
    status: 'known',
    source: 'stripe_connect',
    legal_name: 'Sam Seller Ltd',
    jurisdiction: 'US',
    version: 4,
    seller_editable: false,
  })),
}));
vi.mock('@/api/sellerListingSource', () => ({
  readListingSource: async (id?: string) => ({
    source: await mocks.source(id),
    current_draft_id: id ?? null,
  }),
  readSellerCategories: mocks.categories,
}));
vi.mock('@/api/sellerListingReview', async original => ({
  ...await original<object>(),
  readListingReview: mocks.review,
}));
vi.mock('@/api/sellerListingPublication', () => ({
  readPublication: mocks.publication,
}));
vi.mock('@/api/capabilities', () => ({
  getCapabilities: mocks.account,
}));

const wipDraft: SavedListingDraft = {
  draft_id: '00000000-0000-4000-8000-000000000101',
  version: 3,
  status: 'draft',
  history: {ever_approved: false, ever_published: false},
  updated_at: '2026-12-01T00:00:00Z',
  content: {
    ...EMPTY_LISTING_DRAFT,
    title: 'Private WIP Dataset',
    description: 'Draft description',
    description_source_version: 1,
    category: 'financial-data',
    tags: 'finance',
    price: '49',
    license_selection: {
      ...createStandardSelection(),
      seller_acceptance: {signer_name: 'Sam', signer_title: 'Owner', authority_confirmed: true},
    },
  },
};

const replacementDraft: SavedListingDraft = {
  draft_id: '00000000-0000-4000-8000-000000000102',
  version: 1,
  status: 'draft',
  history: {ever_approved: false, ever_published: false},
  updated_at: '2026-12-02T00:00:00Z',
  content: EMPTY_LISTING_DRAFT,
};

const advancedDraft = {
  ...replacementDraft,
  version: 2,
  content: {...EMPTY_LISTING_DRAFT, title: 'Newer private draft'},
};

const discardReceipt = {
  discarded_draft_id: wipDraft.draft_id,
  prior_status: 'draft',
  status: 'superseded',
  already_discarded: false,
  current_draft_cleared: true,
  replacement_draft: replacementDraft,
  expired_sample_bindings: 0,
};

const navigate = vi.fn();
let store: ReturnType<typeof useSellerListingDraft>;

function Probe() {
  store = useSellerListingDraft();
  const flow = useListingFlow();
  const [local, setLocal] = useState('');
  return (
    <>
      <input
        aria-label="Local file choice"
        value={local}
        onChange={e => {
          setLocal(e.target.value);
          flow?.setFilesDirty(true);
        }}
      />
      <output aria-label="Draft identity">{store.draft?.draft_id ?? ''}</output>
      <output aria-label="Source saved">{flow?.source ? 'yes' : 'no'}</output>
      <output aria-label="Review saved">{flow?.review ? 'yes' : 'no'}</output>
    </>
  );
}

function Harness() {
  return (
    <SellerListingDraftProvider enabled sampleCapability>
      <GuidedListingFlow
        capabilities={guidedCapabilities}
        connections={[guidedConnection]}
        view="listing"
        navigate={navigate}
      >
        <Probe />
        <SavedListingEditor active />
      </GuidedListingFlow>
    </SellerListingDraftProvider>
  );
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_LISTING_REVIEW_ENABLED', '');
  window.history.replaceState(null, '', '/dashboard/seller-workspace');
  resetSellerListingDraftOwnerForTests();
  useAuthStore.setState({token: 'native-discard-session'});
  vi.spyOn(api, 'get').mockResolvedValue({data: {draft: wipDraft}});
  vi.spyOn(api, 'put').mockRejectedValue(new Error('Unexpected draft save'));
  vi.spyOn(nativeClient, 'post').mockRejectedValue(new Error('Unexpected native write'));
  mocks.source.mockImplementation(async (id?: string) => (
    id === replacementDraft.draft_id
      ? null
      : {
        version: 1,
        connection_current: true,
        content: {
          connection_id: guidedConnection.id,
          connection_version: 1,
          objects: [sampleObject],
          version_mode: 'current',
        },
      }
  ));
  mocks.categories.mockResolvedValue(categoryRows);
  mocks.account.mockResolvedValue({seller: {effective_status: 'active'}});
  mocks.review.mockResolvedValue({draft_version: 3, source_version: 1, missing_fields: [], approval: null});
  mocks.publication.mockResolvedValue({publication_available: true, publication: null});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  resetSellerListingDraftOwnerForTests();
});

describe('Discard private workspace draft in GuidedListingFlow', () => {
  it('shows confirmation guard on unpublished draft; cancelling keeps draft untouched without calling API', async () => {
    const post = vi.spyOn(nativeClient, 'post');
    render(<Harness />);

    const discardButton = await screen.findByRole('button', {name: 'Discard draft'});
    expect(post).not.toHaveBeenCalled();

    fireEvent.click(discardButton);
    const dialog = screen.getByRole('region', {name: 'Confirm discard private draft'});
    expect(dialog.textContent).toContain('Discard this unpublished private draft?');
    expect(post).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', {name: 'Keep draft'}));
    expect(screen.queryByRole('region', {name: 'Confirm discard private draft'})).toBeNull();
    expect(post).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Draft identity').textContent).toBe(wipDraft.draft_id);
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Private WIP Dataset');
  });

  it('shows Discard draft on approved-unpublished drafts before Publish and resets state cleanly on confirm', async () => {
    window.history.replaceState(null, '', `/dashboard/seller-workspace?draft_id=${wipDraft.draft_id}`);
    vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        draft: {
          ...wipDraft,
          status: 'prepared',
          history: {ever_approved: true, ever_published: false},
        },
      },
    });
    mocks.review.mockResolvedValue({
      draft_version: 3,
      source_version: 1,
      missing_fields: [],
      approval: {id: 'approval-unpublished'},
    });
    mocks.publication.mockResolvedValue({publication_available: true, publication: null});

    let finish!: (value: unknown) => void;
    const post = vi.spyOn(nativeClient, 'post').mockImplementation(() => new Promise(resolve => {
      finish = resolve;
    }));

    render(<Harness />);
    const discardButton = await screen.findByRole('button', {name: 'Discard draft'});
    const oldStore = store;

    fireEvent.click(discardButton);
    const confirmButton = screen.getByRole('button', {name: 'Confirm discard'});
    act(() => {
      fireEvent.click(confirmButton);
      fireEvent.click(confirmButton);
    });

    await waitFor(() => expect(post).toHaveBeenCalledOnce());
    const [path, body, config] = post.mock.calls[0];
    expect(path).toBe(`/seller-workspace/listing-drafts/${wipDraft.draft_id}/discard`);
    expect(body).toEqual({csrf: sessionCsrf('native-discard-session')});
    expect(config?.headers).toMatchObject({'X-CSRF-Token': sessionCsrf('native-discard-session')});
    expect(screen.getByLabelText('Title').matches(':disabled')).toBe(true);

    // Queued stale save from old draft generation is rejected cleanly.
    const staleSave = oldStore.saveListingFields(wipDraft.content);

    await act(async () => {
      finish({data: {...discardReceipt, prior_status: 'prepared'}});
      await expect(staleSave).rejects.toBeInstanceOf(DraftChangedError);
    });

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('data'));
    expect(window.location.search).toBe('');
    expect(screen.getByLabelText('Draft identity').textContent).toBe(replacementDraft.draft_id);
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('');
    expect(screen.getByLabelText('Source saved').textContent).toBe('no');
    expect(screen.getByLabelText('Review saved').textContent).toBe('no');
    expect(screen.queryByRole('button', {name: 'Discard draft'})).toBeNull();
    const checklist = screen.getByRole('complementary', {name: 'Listing checklist'});
    expect(within(checklist).getByRole('status').textContent).toContain('Private draft discarded');
    expect(screen.getByLabelText('Title').matches(':disabled')).toBe(false);
    expect(post).toHaveBeenCalledOnce();
  });

  it('requires a new confirmation after the current draft changes', async () => {
    const post = vi.spyOn(nativeClient, 'post');
    render(<Harness />);
    fireEvent.click(await screen.findByRole('button', {name: 'Discard draft'}));
    const oldStore = store;
    vi.spyOn(api, 'get').mockResolvedValue({data: {draft: advancedDraft}});
    await act(async () => { await oldStore.reload(); });

    expect(screen.queryByRole('region', {name: 'Confirm discard private draft'})).toBeNull();
    expect(await screen.findByRole('button', {name: 'Discard draft'})).toBeTruthy();
    await expect(oldStore.discardDraft(wipDraft.draft_id!)).rejects.toBeInstanceOf(DraftChangedError);
    expect(post).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Title')).toHaveProperty('value', advancedDraft.content.title);
  });

  it('loads the newer current draft when a replay returns no replacement', async () => {
    const post = vi.spyOn(nativeClient, 'post').mockResolvedValue({data: {
      ...discardReceipt,
      already_discarded: true,
      current_draft_cleared: false,
      replacement_draft: null,
    }});
    render(<Harness />);
    fireEvent.click(await screen.findByRole('button', {name: 'Discard draft'}));
    vi.spyOn(api, 'get').mockResolvedValue({data: {draft: advancedDraft}});
    fireEvent.click(screen.getByRole('button', {name: 'Confirm discard'}));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('data'));
    expect(screen.getByLabelText('Draft identity').textContent).toBe(advancedDraft.draft_id);
    expect(screen.getByLabelText('Title')).toHaveProperty('value', advancedDraft.content.title);
    expect(post).toHaveBeenCalledOnce();
  });

  it('ignores a discard response after the authentication owner changes', async () => {
    let finish!: (value: unknown) => void;
    const post = vi.spyOn(nativeClient, 'post').mockImplementation(() => new Promise(resolve => {
      finish = resolve;
    }));
    render(<Harness />);
    window.history.replaceState(null, '', `?draft_id=${wipDraft.draft_id}`);
    fireEvent.click(await screen.findByRole('button', {name: 'Discard draft'}));
    fireEvent.click(screen.getByRole('button', {name: 'Confirm discard'}));
    await waitFor(() => expect(post).toHaveBeenCalledOnce());

    vi.spyOn(api, 'get').mockResolvedValue({data: {draft: advancedDraft}});
    act(() => {
      advanceAuthSessionOwner(false);
      useAuthStore.setState({token: 'new-owner-session'});
    });
    await act(async () => { finish({data: discardReceipt}); });

    await waitFor(() => expect(screen.getByLabelText('Draft identity').textContent).toBe(advancedDraft.draft_id));
    expect(navigate).not.toHaveBeenCalled();
    expect(new URLSearchParams(window.location.search).get('draft_id')).toBe(wipDraft.draft_id);
    expect(screen.getByLabelText('Title')).toHaveProperty('value', advancedDraft.content.title);
  });

  it('hides Discard draft once a listing is published', async () => {
    mocks.review.mockResolvedValue({
      draft_version: 3,
      source_version: 1,
      missing_fields: [],
      approval: {id: 'approval-live'},
    });
    mocks.publication.mockResolvedValue({
      publication_available: true,
      publication: {slug: 'live-dataset', approval_id: 'approval-live'},
    });

    render(<Harness />);
    await screen.findByRole('link', {name: 'Published: view your listing'});
    expect(screen.queryByRole('button', {name: 'Discard draft'})).toBeNull();
  });

  it.each([
    {label: 'status=published', patch: {status: 'published' as const}},
    {label: 'history.ever_published=true', patch: {history: {ever_approved: true, ever_published: true}}},
    {label: 'listing_id present', patch: {listing_id: '00000000-0000-4000-8000-000000000999'}},
    {label: 'base_listing_version_id present', patch: {base_listing_version_id: '00000000-0000-4000-8000-000000000888'}},
  ])('hides Discard draft when $label', async ({patch}) => {
    vi.spyOn(api, 'get').mockResolvedValue({data: {draft: {...wipDraft, ...patch}}});
    render(<Harness />);
    await waitFor(() => expect(screen.getByLabelText('Draft identity').textContent).toBe(wipDraft.draft_id));
    expect(screen.queryByRole('button', {name: 'Discard draft'})).toBeNull();
  });

  it.each([
    [
      'DRAFT_ALREADY_PUBLISHED',
      {isAxiosError: true, response: {status: 409, data: {detail: {code: 'DRAFT_ALREADY_PUBLISHED', message: 'Published'}}}},
      'This draft has already been published and cannot be discarded.',
    ],
    [
      'DRAFT_HAS_LIVE_PUBLICATION',
      {isAxiosError: true, response: {status: 409, data: {detail: {code: 'DRAFT_HAS_LIVE_PUBLICATION', message: 'Live'}}}},
      'This draft has already been published and cannot be discarded.',
    ],
    [
      'DRAFT_HAS_ACTIVE_ORDERS',
      {isAxiosError: true, response: {status: 409, data: {detail: {code: 'DRAFT_HAS_ACTIVE_ORDERS', message: 'Orders'}}}},
      'This listing has active orders and cannot be discarded.',
    ],
    [
      'network error',
      new Error('offline'),
      "We couldn't discard this draft. Refresh and try again.",
    ],
  ])('handles %s gracefully and leaves the draft intact', async (_label, failure, expectedMessage) => {
    vi.spyOn(nativeClient, 'post').mockRejectedValueOnce(failure);
    render(<Harness />);

    const discardButton = await screen.findByRole('button', {name: 'Discard draft'});
    fireEvent.change(screen.getByLabelText('Title'), {target: {value: 'Unsaved private edit'}});
    fireEvent.click(discardButton);
    fireEvent.click(screen.getByRole('button', {name: 'Confirm discard'}));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(expectedMessage);
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Draft identity').textContent).toBe(wipDraft.draft_id);
    expect(screen.getByLabelText('Title')).toHaveProperty('value', 'Unsaved private edit');
    expect(screen.getByLabelText('Title').matches(':disabled')).toBe(false);
  });
});
