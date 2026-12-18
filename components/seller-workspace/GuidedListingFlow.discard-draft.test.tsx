// @vitest-environment jsdom
import {useState} from 'react';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {GuidedListingFlow,useListingFlow} from './GuidedListingFlow';
import {DraftChangedError,SellerListingDraftProvider,resetSellerListingDraftOwnerForTests,useSellerListingDraft} from './SellerListingDraftStore';
import SavedListingEditor from './SavedListingEditor';
import SavedLicenseStep from './SavedLicenseStep';
import GuidedPublishStep from './GuidedPublishStep';
import type {PublicationReceipt} from '@/api/sellerListingPublication';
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
  publish: vi.fn(),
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
  readLatestSellerSigner: vi.fn(async () => null),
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
  publishListing: mocks.publish,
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
      <button onClick={() => flow?.openPublicationPolish({
        listing_id: 'published-listing', listing_version_id: 'published-version', title: 'Published dataset',
      } as PublicationReceipt, true)}>Edit published description</button>
      <output aria-label="Licence with saved selection">{flow?.stepsForContent(wipDraft.content)[2].state}</output>
      <output aria-label="Draft identity">{store.draft?.draft_id ?? ''}</output>
      <output aria-label="Source saved">{flow?.source ? 'yes' : 'no'}</output>
      <output aria-label="Review saved">{flow?.review ? 'yes' : 'no'}</output>
    </>
  );
}

function Harness({license = false, publish = false} = {}) {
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
        {license && <SavedLicenseStep />}
        {publish && <GuidedPublishStep active showSample={false} />}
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

    const keep = within(dialog).getByRole('button', {name: 'Keep draft'});
    expect(document.activeElement).toBe(keep);
    fireEvent.click(keep);
    expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Discard draft'}));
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
    expect(document.activeElement?.textContent).toBe('Discard this unpublished private draft?');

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
    const status = within(checklist).getByRole('status');
    expect(status.textContent).toContain('Private draft discarded');
    expect(document.activeElement).toBe(status);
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

  it.each(['before', 'after'])('fences saves when discard commits %s the response is lost, then retries the same draft', async commitTiming => {
    const original = {...wipDraft, version: 1};
    let current = original;
    const get = vi.mocked(api.get).mockImplementation(async () => ({data: {draft: current}}));
    mocks.review.mockResolvedValue({draft_version: 1, source_version: 1, missing_fields: [], approval: null});
    let loseResponse!: (failure: Error) => void;
    const post = vi.mocked(nativeClient.post).mockImplementationOnce(() => new Promise((_, reject) => {
      loseResponse = reject;
    })).mockRejectedValueOnce({isAxiosError: true, response: {status: 404}})
      .mockResolvedValueOnce({data: {...discardReceipt, already_discarded: true, replacement_draft: null}});
    render(<Harness license />);
    const trigger = await screen.findByRole('button', {name: 'Discard draft'});
    const oldStore = store;
    const edits = {...original.content, title: 'Unsaved listing'};
    fireEvent.change(screen.getByLabelText('Title'), {target: {value: edits.title}});
    fireEvent.change(await screen.findByLabelText('Signer title'), {target: {value: 'Unsaved role'}});
    const selection = {...original.content.license_selection!, ai_training: true};
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', {name: 'Confirm discard'}));
    await waitFor(() => expect(post).toHaveBeenCalledOnce());

    const queuedSaves = Promise.allSettled([
      oldStore.saveListingFields(edits, 1), oldStore.saveLicenseSelection(selection), oldStore.saveSamples([0]),
    ]);
    await act(async () => {
      if (commitTiming === 'before') current = replacementDraft;
      loseResponse(new Error('Discard response lost'));
      const results = await queuedSaves;
      expect(results).toEqual(Array(3).fill({status: 'rejected', reason: expect.any(DraftChangedError)}));
    });
    expect(screen.getByLabelText('Title')).toHaveProperty('value', edits.title);
    expect(screen.getByLabelText('Signer title')).toHaveProperty('value', 'Unsaved role');
    const readsBeforeReload = get.mock.calls.length;
    await expect(store.reload()).rejects.toBeInstanceOf(DraftChangedError);
    expect(get).toHaveBeenCalledTimes(readsBeforeReload);
    current = replacementDraft;
    await expect(store.saveListingFields(edits, 1)).rejects.toBeInstanceOf(DraftChangedError);
    await expect(store.saveLicenseSelection(selection)).rejects.toBeInstanceOf(DraftChangedError);
    expect(api.put).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', {name: 'Close confirmation'}));
    expect(screen.getByLabelText('Title')).toHaveProperty('value', edits.title);
    fireEvent.click(screen.getByRole('button', {name: 'Discard draft'}));
    fireEvent.click(screen.getByRole('button', {name: 'Retry discard'}));
    await screen.findByText(/This draft is no longer available/);
    await expect(store.saveListingFields(edits, 1)).rejects.toBeInstanceOf(DraftChangedError);
    fireEvent.click(screen.getByRole('button', {name: 'Retry discard'}));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('data'));
    expect(post.mock.calls.map(([path]) => path)).toEqual(Array(3).fill(
      `/seller-workspace/listing-drafts/${original.draft_id}/discard`,
    ));
    expect(screen.getByLabelText('Draft identity').textContent).toBe(replacementDraft.draft_id);
    expect(screen.getByLabelText('Title')).toHaveProperty('value', '');
    expect(screen.getByLabelText('Signer title')).toHaveProperty('value', '');
    expect(screen.getByLabelText('Licence with saved selection').textContent).toBe('done');
    await expect(oldStore.saveListingFields(edits, 1)).rejects.toBeInstanceOf(DraftChangedError);
    expect(api.put).not.toHaveBeenCalled();

    const newContent = {...replacementDraft.content, title: 'New listing edits'};
    vi.mocked(api.put).mockResolvedValueOnce({data: {draft: {...current, version: 2, content: newContent}}});
    await act(async () => { await store.saveListingFields(newContent, 1); });
    expect(screen.queryByText(/Private draft discarded/)).toBeNull();
    expect(api.put).toHaveBeenCalledWith('/seller-workspace/listing-draft', {
      expected_version: 1, expected_current_draft_id: replacementDraft.draft_id, request_id: expect.any(String),
      content: {...newContent, description_source_version: null},
    });
  });

  it('fences a first save when another tab creates and discards a draft after the empty read', async () => {
    let current: SavedListingDraft | null = null;
    vi.mocked(api.get).mockImplementation(async () => ({data: {draft: current}}));
    const put = vi.mocked(api.put).mockImplementation(async (_, body) => {
      const request = body as {expected_current_draft_id?: string | null; expected_version: number; content: SavedListingDraft['content']};
      if (Object.hasOwn(request, 'expected_current_draft_id') && request.expected_current_draft_id !== (current?.draft_id ?? null)) {
        throw {isAxiosError: true, response: {status: 409, data: {detail: {code: 'CURRENT_DRAFT_CHANGED'}}}};
      }
      if (!current) throw new Error('Expected the replacement draft');
      // The legacy version-zero path can initialize the empty v1 replacement.
      expect([0, current.version]).toContain(request.expected_version);
      current = {...current, version: current.version + 1, content: request.content};
      return {data: {draft: current}};
    });
    render(<Harness />);
    const title = await screen.findByLabelText('Title');
    expect(store.draft).toBeNull();
    fireEvent.change(title, {target: {value: 'First local edit'}});
    // The other tab's create and discard leave a fresh, empty v1 draft current.
    current = replacementDraft;
    fireEvent.click(screen.getByRole('button', {name: 'Save private draft'}));

    const reconcile = await screen.findByRole('button', {name: 'Load current draft and replace unsaved edits'});
    expect(title).toHaveProperty('value', 'First local edit');
    expect(store.draft).toBeNull();
    expect(current).toEqual(replacementDraft);
    expect(put).toHaveBeenCalledExactlyOnceWith('/seller-workspace/listing-draft', {
      expected_current_draft_id: null, expected_version: 0, request_id: expect.any(String),
      content: expect.objectContaining({title: 'First local edit'}),
    });

    fireEvent.click(reconcile);
    await screen.findByText('Current draft loaded.');
    expect(put).toHaveBeenCalledOnce();
    expect(store.draft).toEqual(replacementDraft);
    const reloadedTitle = screen.getByLabelText('Title');
    expect(reloadedTitle).toHaveProperty('value', '');
    fireEvent.change(reloadedTitle, {target: {value: 'New edit after reload'}});
    fireEvent.click(screen.getByRole('button', {name: 'Save private draft'}));
    await waitFor(() => expect(store.draft?.version).toBe(2));
    expect(put).toHaveBeenNthCalledWith(2, '/seller-workspace/listing-draft', {
      expected_current_draft_id: replacementDraft.draft_id, expected_version: 1, request_id: expect.any(String),
      content: expect.objectContaining({title: 'New edit after reload'}),
    });
    expect((put.mock.calls[1][1] as {request_id: string}).request_id).not.toBe((put.mock.calls[0][1] as {request_id: string}).request_id);
  });

  it('shows recovery after a narrow checklist remount and stays fenced if a scope refusal leaves the same draft current', async () => {
    const post=vi.mocked(nativeClient.post).mockRejectedValueOnce(new Error('Response lost')).mockRejectedValueOnce({
      isAxiosError:true,response:{status:404,data:{detail:'NOT_FOUND'}},
    });
    const first=render(<Harness />);
    fireEvent.click(await screen.findByRole('button',{name:'Discard draft'}));
    fireEvent.click(screen.getByRole('button',{name:'Confirm discard'}));
    await screen.findByRole('button',{name:'Retry discard'});
    first.unmount();

    render(<Harness />);
    const trigger=await screen.findByRole('button',{name:'Discard draft'});
    expect(screen.getByRole('button',{name:/Listing checklist/}).getAttribute('aria-expanded')).toBe('false');
    expect(trigger.closest('.xl\\:block')?.classList.contains('hidden')).toBe(false);
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button',{name:'Retry discard'}));
    fireEvent.click(await screen.findByRole('button',{name:'Load current draft and replace unsaved edits'}));
    await screen.findByText('The discard is still unconfirmed. Retry the discard or check for a newer draft again.');
    expect(store.draft).toEqual(wipDraft);
    expect(screen.getByLabelText('Title').matches(':disabled')).toBe(true);
    expect(api.put).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it.each(['collapsed','expanded'])('reconciles a permanent discard refusal with the checklist %s', async checklist => {
    const refusal={isAxiosError:true,response:{status:409,data:{detail:{code:'DRAFT_ALREADY_PUBLISHED'}}}};
    const post=vi.mocked(nativeClient.post).mockRejectedValueOnce(new Error('Response lost')).mockRejectedValue(refusal);
    const get=vi.mocked(api.get);
    render(<Harness license />);
    const trigger=await screen.findByRole('button',{name:'Discard draft'});
    const toggle=screen.getByRole('button',{name:/Listing checklist/});
    if(checklist==='expanded')fireEvent.click(toggle);
    fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Local listing edit'}});
    fireEvent.change(await screen.findByLabelText('Signer title'),{target:{value:'Local licence edit'}});
    fireEvent.change(screen.getByLabelText('Local file choice'),{target:{value:'Local file edit'}});

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button',{name:'Confirm discard'}));
    const retry=await screen.findByRole('button',{name:'Retry discard'});
    expect(retry.closest('.xl\\:block')?.classList.contains('hidden')).toBe(false);
    fireEvent.click(retry);
    const load=await screen.findByRole('button',{name:'Load current draft and replace unsaved edits'});
    const recent=store;
    expect(toggle.getAttribute('aria-expanded')).toBe(String(checklist==='expanded'));
    expect(load.closest('.xl\\:block')?.classList.contains('hidden')).toBe(false);
    expect(screen.getByText('The discard was refused. Loading the current draft replaces any unsaved edits.')).toBe(document.activeElement);
    expect(screen.queryByRole('button',{name:'Retry discard'})).toBeNull();
    await expect(recent.discardDraft(wipDraft.draft_id!)).rejects.toBeInstanceOf(DraftChangedError);
    expect(post).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText('Title')).toHaveProperty('value','Local listing edit');
    expect(screen.getByLabelText('Signer title')).toHaveProperty('value','Local licence edit');
    expect(screen.getByLabelText('Local file choice')).toHaveProperty('value','Local file edit');
    await expect(recent.reload()).rejects.toBeInstanceOf(DraftChangedError);
    await expect(recent.saveSamples([0])).rejects.toBeInstanceOf(DraftChangedError);

    get.mockRejectedValueOnce(new Error('Read failed'));
    fireEvent.click(load);
    await screen.findByText('The current draft could not be loaded. Try again.');
    expect(screen.getByLabelText('Title')).toHaveProperty('value','Local listing edit');
    expect(screen.getByLabelText('Signer title')).toHaveProperty('value','Local licence edit');
    expect(screen.getByLabelText('Local file choice')).toHaveProperty('value','Local file edit');
    expect(api.put).not.toHaveBeenCalled();

    const published={...wipDraft,status:'published',history:{ever_approved:true,ever_published:true}};
    get.mockResolvedValue({data:{draft:published}});
    fireEvent.click(load);
    await waitFor(()=>expect(store.draft).toEqual(published));
    expect(screen.getByLabelText('Title')).toHaveProperty('value',wipDraft.content.title);
    expect(screen.getByLabelText('Signer title')).toHaveProperty('value','Owner');
    expect(screen.getByLabelText('Local file choice')).toHaveProperty('value','');
    expect(screen.queryByRole('button',{name:'Discard draft'})).toBeNull();
    expect(screen.queryByText(/Private draft discarded/)).toBeNull();
    expect(screen.getByText('Current draft loaded.')).toBe(document.activeElement);
    await expect(recent.saveListingFields(wipDraft.content)).rejects.toBeInstanceOf(DraftChangedError);
    expect(post).toHaveBeenCalledTimes(2);
    expect(api.put).not.toHaveBeenCalled();
  });

  it('keeps discard hidden when a same-draft save omits publication history', async () => {
    const publishedHistory={ever_approved:true,ever_published:true};
    vi.mocked(api.get).mockResolvedValue({data:{draft:{...wipDraft,history:publishedHistory}}});
    const {status: _status,history: _history,...withoutHistory}=wipDraft;
    vi.mocked(api.put).mockResolvedValue({data:{draft:{...withoutHistory,version:4}}});
    mocks.review.mockRejectedValue(new Error('Review unavailable'));
    render(<Harness />);
    await waitFor(()=>expect(store.loaded).toBe(true));
    await act(async()=>{await store.saveListingFields(wipDraft.content);});
    expect(store.draft?.history).toEqual(publishedHistory);
    expect(screen.queryByRole('button',{name:'Discard draft'})).toBeNull();
  });

  it('reports discard success when an overlapping reload returns the replacement first', async () => {
    let finishRead!: (value: unknown) => void;
    let finishDiscard!: (value: unknown) => void;
    vi.mocked(nativeClient.post).mockImplementationOnce(() => new Promise(resolve => { finishDiscard = resolve; }));
    render(<Harness />);
    const trigger = await screen.findByRole('button', {name: 'Discard draft'});
    vi.mocked(api.get).mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
    const overlappingRead = store.reload();
    await waitFor(() => expect(finishRead).toBeDefined());
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', {name: 'Confirm discard'}));
    await waitFor(() => expect(finishDiscard).toBeDefined());
    await act(async () => {
      finishRead({data: {draft: replacementDraft}});
      await expect(overlappingRead).resolves.toEqual(wipDraft);
      finishDiscard({data: discardReceipt});
    });
    expect(await screen.findByText(/Private draft discarded/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Draft identity').textContent).toBe(replacementDraft.draft_id);
  });

  it('fences writes if a committed discard needs a current-draft read that fails', async () => {
    vi.mocked(nativeClient.post).mockResolvedValueOnce({data: {...discardReceipt, replacement_draft: null}});
    render(<Harness />);
    fireEvent.click(await screen.findByRole('button', {name: 'Discard draft'}));
    vi.mocked(api.get).mockRejectedValueOnce(new Error('Draft read failed'));
    fireEvent.click(screen.getByRole('button', {name: 'Confirm discard'}));
    const retry = await screen.findByRole('button', {name: 'Try loading draft again'});
    expect(store.loaded).toBe(false);
    await expect(store.saveListingFields(wipDraft.content)).rejects.toThrow('Load your saved draft');
    expect(api.put).not.toHaveBeenCalled();
    await expect(store.reload()).rejects.toBeInstanceOf(DraftChangedError);
    expect(store.loaded).toBe(false);
    vi.mocked(api.get).mockResolvedValue({data: {draft: advancedDraft}});
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveProperty('value', advancedDraft.content.title));
  });

  it('closes confirmation while a published description hides the private draft', async () => {
    render(<Harness />);
    fireEvent.click(await screen.findByRole('button', {name: 'Discard draft'}));
    fireEvent.click(screen.getByRole('button', {name: 'Edit published description'}));
    expect(screen.queryByRole('button', {name: 'Discard draft'})).toBeNull();
    expect(screen.queryByRole('region', {name: 'Confirm discard private draft'})).toBeNull();
    expect(nativeClient.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name: /return to.*draft/i}));
    expect(screen.getByRole('button', {name: 'Discard draft'})).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Confirm discard'})).toBeNull();
  });

  it('disables discard confirmation while publication is in flight', async () => {
    mocks.review.mockResolvedValue({
      draft_version: 3, source_version: 1, missing_fields: [], fields: {price: '49'}, approval: {id: 'approval'},
    });
    let failPublish!: (failure: Error) => void;
    mocks.publish.mockImplementationOnce(() => new Promise((_, reject) => { failPublish = reject; }));
    render(<Harness publish />);
    const publish = await screen.findByRole('button', {name: 'Publish this listing'});
    fireEvent.click(screen.getByRole('button', {name: 'Discard draft'}));
    const confirm = screen.getByRole('button', {name: 'Confirm discard'});
    fireEvent.click(publish);
    expect(confirm.matches(':disabled')).toBe(true);
    fireEvent.click(confirm);
    expect(nativeClient.post).not.toHaveBeenCalled();
    await act(async () => { failPublish(new Error('Publish response lost')); });
    expect(confirm.matches(':disabled')).toBe(false);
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
      {isAxiosError: true, response: {status: 409, data: {detail: 'DRAFT_HAS_LIVE_PUBLICATION'}}},
      'This draft has already been published and cannot be discarded.',
    ],
    [
      'DRAFT_HAS_ACTIVE_ORDERS',
      {isAxiosError: true, response: {status: 409, data: {detail: {code: 'DRAFT_HAS_ACTIVE_ORDERS', message: 'Orders'}}}},
      'This listing has active orders and cannot be discarded.',
    ],
    [
      'missing draft',
      {isAxiosError: true, response: {status: 404, data: {detail: 'NOT_FOUND'}}},
      'This draft is no longer available.',
    ],
    [
      'unavailable route',
      {isAxiosError: true, response: {status: 404, data: {detail: 'UNAVAILABLE'}}},
      'Discarding drafts is temporarily unavailable. Try again shortly.',
    ],
    [
      'unavailable service',
      {isAxiosError: true, response: {status: 503}},
      'Discarding drafts is temporarily unavailable. Try again shortly.',
    ],
    [
      'network error',
      new Error('offline'),
      "We couldn't discard this draft. Try again.",
    ],
  ])('handles %s gracefully and leaves the draft intact', async (label, failure, expectedMessage) => {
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
    expect(screen.getByLabelText('Title').matches(':disabled')).toBe(['network error', 'unavailable service'].includes(label));
  });
});
