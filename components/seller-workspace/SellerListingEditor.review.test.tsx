// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {AxiosError} from 'axios';
import {createHash, webcrypto} from 'node:crypto';
import {useState} from 'react';
import {GuidedListingFlow} from './GuidedListingFlow';
import SavedListingEditor from './SavedListingEditor';
import SellerReview from './SellerReview';
import SampleAmendmentEditor from './SampleAmendmentEditor';
import {SellerListingDraftProvider,resetSellerListingDraftOwnerForTests} from './SellerListingDraftStore';
import type {WorkspaceView} from './WorkspaceOverview';
import {categoryRows,guidedCapabilities,guidedConnection,emptyGuidedDraft} from '@/tests/guidedListingFixture';
import type {SavedListingDraft} from '@/api/sellerListingDraft';
import {nativeClient} from '@/api/connector-seller-settings';
import {SAMPLE_AMENDMENT_CONFIRMATION, type SamplePreviewChoice} from '@/api/sellerListingReview';
import {id, hash, instrument} from '@/tests/fixtures/seller-authority';
import {useAuthStore} from '@/store/auth';
const mocks=vi.hoisted(()=>({source:vi.fn(),categories:vi.fn(),review:vi.fn(),publication:vi.fn(),account:vi.fn(),read:vi.fn(),save:vi.fn(),amendment:vi.fn(),amendmentSource:vi.fn(),amendmentSave:vi.fn(),amendmentReview:vi.fn(),cancel:vi.fn(),currentPublication:vi.fn(),preview:vi.fn(),readAmendmentReview:vi.fn(),buyer:vi.fn(),upload:vi.fn()}));
vi.mock('@/api/sellerListingSource',()=>({readListingSource:async(id?:string)=>({source:await mocks.source(id),current_draft_id:id??null}),readSellerCategories:mocks.categories,readSampleAmendmentSource:mocks.amendmentSource}));
vi.mock('@/api/sellerListingDraft',()=>({readListingDraft:mocks.read,saveListingDraft:mocks.save,readSampleAmendment:mocks.amendment,saveSampleAmendment:mocks.amendmentSave,cancelSampleAmendment:mocks.cancel}));
vi.mock('@/api/sellerListingReview',async original=>({...await original<object>(),readListingReview:mocks.review,reviewSampleAmendment:mocks.amendmentReview,readSampleAmendmentReview:mocks.readAmendmentReview}));
vi.mock('@/api/sellerListingPublication',()=>({readPublication:mocks.publication,readCurrentWorkspacePublication:mocks.currentPublication}));
vi.mock('@/lib/api', async original => ({...await original<object>(), fetchBuyerSummary: mocks.buyer}));
vi.mock('@/api/sellerWorkspace', async original => ({...await original<object>(), uploadWorkspaceSample: mocks.upload}));
vi.mock('@/api/capabilities',()=>({getCapabilities:mocks.account}));
vi.mock('@/api/connector-seller-settings', async original => ({
  ...await original<object>(), readPreview: mocks.preview,
}));
afterEach(()=>{cleanup();sessionStorage.clear();resetSellerListingDraftOwnerForTests();vi.resetAllMocks();});
const refusal = (detail: string) => new AxiosError(detail, undefined, undefined, undefined, {status: 409, data: {detail}} as never);
const draftConflict = () => refusal('Draft changed. Reload the saved draft before saving again.');
it.each([false,true])('shows an accepted and saved title in Review; repeated stale response: %s',async repeated=>{
 let saved:SavedListingDraft={version:1,updated_at:'2026-10-01T00:00:00Z',content:{...emptyGuidedDraft,brief:'Weekly sales',title:'Old title',description:'Regional sales',description_source_version:1,category:'financial-data',tags:'sales',price:'25'}};
 const source={version:1,connection_current:true,content:{connection_id:guidedConnection.id,connection_version:1,objects:[],version_mode:'current'}};
 mocks.source.mockResolvedValue(source);mocks.categories.mockResolvedValue(categoryRows);mocks.account.mockResolvedValue({seller:{effective_status:'active'}});
 mocks.read.mockImplementation(async()=>saved);
 mocks.save.mockImplementation(async content=>{saved={...saved,version:2,content};return saved;});
 const review=(title:string,version:number)=>({draft_version:version,source_version:1,render_hash:title,review_hash:title,rendered_html:`<h1>${title}</h1>`,missing_fields:[],approval_available:false});
 const old=review('Old title',1);
 let release!:(value:typeof saved)=>void;
 mocks.review.mockResolvedValue(old);
 function EditorFlow() {
  const [view, setView] = useState<WorkspaceView>('review');
  return <SellerListingDraftProvider enabled sampleCapability={false}>
   <GuidedListingFlow capabilities={{...guidedCapabilities,listing_licenses:false}} connections={[guidedConnection]} view={view} navigate={setView}>
    <div hidden={view !== 'listing'}>
     <SavedListingEditor active={view === 'listing'} assistant={async()=>({source_version:1,message:'New suggestion',proposals:[{field:'title',value:'Accepted title',reasoning:''}]})}/>
    </div>
    <div hidden={view !== 'review'}><SellerReview active={view === 'review'} enabled/></div>
   </GuidedListingFlow>
  </SellerListingDraftProvider>;
 }
 await act(async()=>{render(<EditorFlow/>);});
 expect(screen.getByTitle('Saved original seller review')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:/^\d+\. Describe and price\b/}));
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Ask allAI to draft my listing'}));});
 expect(screen.getByText('New suggestion')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Use suggestion'}));
 mocks.read.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Save private draft'}));});
 expect(saved.content.title).toBe('Accepted title');
 expect(mocks.read).toHaveBeenCalledTimes(2);
 expect(screen.queryByTitle('Saved original seller review')).toBeNull();
 if(!repeated)mocks.review.mockResolvedValue(review('Accepted title',2));
 await act(async()=>release({...saved}));
 expect(screen.queryByRole('alert')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:/^\d+\. Review\b/}));
 if(repeated){
  expect(screen.getByRole('alert')).toHaveProperty('textContent', 'Your saved draft changed. Save your listing in Describe and price, then try again. Retry review');
  expect(screen.queryByTitle('Saved original seller review')).toBeNull();
  expect(screen.queryByRole('button',{name:'Choose files'})).toBeNull();
  mocks.review.mockResolvedValue(review('Accepted title',2));
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Refresh saved review'}));});
 }
 expect(screen.getByTitle('Saved original seller review').getAttribute('srcdoc')).toBe('<h1>Accepted title</h1>');
 expect(mocks.save.mock.calls[0][0].title).toBe('Accepted title');
});

it('loads the explicit sample draft again after reload, reviews removal, and cancels that same draft', async () => {
  let draft = {
    purpose: 'sample_amendment', draft_id: 'sample-draft', listing_id: 'original-listing',
    base_listing_version_id: 'base-version', version: 1, updated_at: '2026-12-05T00:00:00Z',
    content: {...emptyGuidedDraft, title: 'Regional sales', sample_decision: 'member_files', sample_object_indices: [0]},
  };
  mocks.amendment.mockImplementation(async () => draft);
  mocks.amendmentSave.mockImplementation(async (baseline, indices) => {
    draft = {...baseline, version: 2, content: {...baseline.content, sample_decision: 'none', sample_object_indices: indices}};
    return draft;
  });
  mocks.amendmentSource.mockResolvedValue({
    version: 1, connection_current: true, content: {
      connection_id: guidedConnection.id, connection_version: guidedConnection.version, version_mode: 'current',
      objects: [{key: 'datasets/sales.csv', version_id: null, etag: 'etag', size: 32}],
    },
  });
  mocks.currentPublication.mockResolvedValue({listing_version_id: 'base-version', status: 'unlisted', is_listed: false});
  mocks.readAmendmentReview.mockImplementation(async () => ({
    sample_files: draft.content.sample_object_indices.map(index => ({index, state: 'available'})),
  }));
  mocks.preview.mockResolvedValue({version: 5, publication_version_id: 'base-version', eligible_grant_ids: []});
  mocks.amendmentReview.mockResolvedValue({
    fields: draft.content,
    sample_amendment: {before: [{index: 0}], ai_preview: {enabled: false, grant_ids: []}},
    sample_files: [], sample_changes: {removed: [0], retained: [], added_or_replaced: []},
    approval_available: false, missing_fields: [],
    rendered_html: '<h1>Review</h1>', review_hash: 'review',
  });
  const returned = vi.fn();
  const editor = () => <SampleAmendmentEditor draftId="sample-draft" connections={[guidedConnection]} refreshConnections={async () => [guidedConnection]}
    onReturn={returned} onDisabled={vi.fn()} />;
  const first = render(editor());
  expect(await screen.findByText('Your sample will appear when you resume sales.')).toBeTruthy();
  const member = screen.getByRole<HTMLInputElement>('checkbox', {name: 'Offer sales.csv (file 1) as free sample'});
  expect(member.checked).toBe(true);
  fireEvent.click(member);
  await waitFor(() => expect(mocks.amendmentSave).toHaveBeenCalledWith(
    expect.objectContaining({draft_id: 'sample-draft', version: 1}), [], expect.any(String), expect.any(AbortSignal), undefined));
  first.unmount();
  render(editor());
  expect((await screen.findByRole<HTMLInputElement>('checkbox', {name: 'Offer sales.csv (file 1) as free sample'})).checked).toBe(false);
  await waitFor(() => expect(screen.getByRole('button', {name: 'Review sample change'}).hasAttribute('disabled')).toBe(false));
  fireEvent.click(screen.getByRole('button', {name: 'Review sample change'}));
  expect(await screen.findByText('This listing will have no public sample files.')).toBeTruthy();
  expect(screen.getByText(/remain private for 30 days/)).toBeTruthy();
  expect(mocks.amendmentReview).toHaveBeenCalledWith(expect.objectContaining({draft_id: 'sample-draft', version: 2}),
    {enabled: false, consent_revision: 5, grant_ids: [], profile: null}, expect.any(AbortSignal));
  fireEvent.click(screen.getByRole('button', {name: 'Cancel sample change'}));
  await waitFor(() => expect(returned).toHaveBeenCalledWith('original-listing'));
  expect(mocks.cancel).toHaveBeenCalledWith('sample-draft', expect.any(AbortSignal));
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
});

it('retains the backed copy and requires confirmed upload for a connector proposal', async () => {
  let draft = {
    purpose: 'sample_amendment', draft_id: 'sample-draft', listing_id: 'original-listing',
    base_listing_version_id: 'base-version', version: 1, updated_at: '2026-12-05T00:00:00Z',
    content: {...emptyGuidedDraft, title: 'Connector proposal', sample_decision: 'member_files', sample_object_indices: [0, 1]},
  };
  mocks.amendment.mockImplementation(async () => draft);
  let uploaded = false;
  mocks.amendmentSave.mockImplementation(async (baseline, indices) => {
    if (indices.includes(1) && !uploaded) throw draftConflict();
    draft = {...baseline, version: baseline.version + 1, content: {...baseline.content,
      sample_decision: indices.length ? 'member_files' : 'none', sample_object_indices: indices}};
    return draft;
  });
  mocks.amendmentSource.mockResolvedValue({
    version: 1, connection_current: true, content: {
      connection_id: guidedConnection.id, connection_version: guidedConnection.version, version_mode: 'current',
      objects: ['sales.csv', 'regions.csv'].map(key => ({key, version_id: null, etag: 'etag', size: 32})),
    },
  });
  mocks.currentPublication.mockResolvedValue({listing_id: 'original-listing', listing_version_id: 'base-version',
    slug: 'regional-sales', status: 'published', is_listed: true});
  mocks.preview.mockResolvedValue({version: 5, publication_version_id: 'base-version', eligible_grant_ids: []});
  mocks.readAmendmentReview.mockImplementation(async () => {
    if (!uploaded) throw refusal('sample_selection_changed');
    return {sample_files: draft.content.sample_object_indices.map(index => ({index, state: 'available'}))};
  });
  mocks.buyer.mockResolvedValue({sample_files: [{index: 0, state: 'available'}]});
  let confirmUpload!: () => void;
  mocks.upload.mockImplementation(() => new Promise<void>(resolve => {
    confirmUpload = () => {
      uploaded = true;
      draft = {...draft, version: draft.version + 1};
      resolve();
    };
  }));

  await act(async () => {
    render(<SampleAmendmentEditor draftId="sample-draft" connections={[guidedConnection]} refreshConnections={async () => [guidedConnection]}
      onReturn={vi.fn()} onDisabled={vi.fn()} />);
  });
  const review = await screen.findByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
  expect(screen.queryByText('Replace sample copy')).toBeNull();
  expect(screen.getAllByText('Upload local copy')).toHaveLength(2);
  expect(screen.queryByRole('progressbar', {name: /regions.csv/})).toBeNull();
  expect(review.disabled).toBe(true);

  const retained = screen.getByRole<HTMLInputElement>('checkbox', {name: /Offer sales.csv/});
  await act(async () => { fireEvent.click(retained); });
  expect(retained.disabled).toBe(false);
  await act(async () => { fireEvent.click(retained); });
  expect(retained.disabled).toBe(false);
  expect(mocks.amendmentSave.mock.calls.map(call => call[1])).toEqual([[1], [0, 1]]);
  expect(screen.queryByText('Replace sample copy')).toBeNull();
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(review.disabled).toBe(true);

  fireEvent.change(screen.getByLabelText('Upload sample regions.csv (file 2)'), {
    target: {files: [new File(['region'], 'regions.csv')]},
  });
  expect(mocks.upload).toHaveBeenCalledOnce();
  expect(review.disabled).toBe(true);
  await act(async () => confirmUpload());
  await waitFor(() => expect(review.disabled).toBe(false));
  expect(mocks.amendmentSave.mock.calls.at(-1)?.[1]).toEqual([0, 1]);
  expect(screen.getAllByText('Replace sample copy')).toHaveLength(2);
});

function pausedAmendment(content: Partial<SavedListingDraft['content']>, version = 1, scope = {
  draft_id: 'sample-draft', listing_id: 'original-listing', base_listing_version_id: 'base-version',
}) {
  let saved: SavedListingDraft = {
    purpose: 'sample_amendment', ...scope, version, updated_at: '2026-12-05T00:00:00Z',
    content: {...emptyGuidedDraft, title: 'Regional sales', sample_decision: 'none', sample_object_indices: [], ...content},
  };
  mocks.amendment.mockImplementation(async () => saved);
  mocks.amendmentSource.mockResolvedValue({
    version: 1, connection_current: true, content: {
      connection_id: guidedConnection.id, connection_version: guidedConnection.version,
      objects: ['sales.csv', 'regions.csv', 'stores.csv'].map(key => ({key, version_id: null, etag: 'etag', size: 32})),
    },
  });
  mocks.currentPublication.mockResolvedValue({listing_id: scope.listing_id, listing_version_id: scope.base_listing_version_id,
    status: 'unlisted', is_listed: false});
  mocks.preview.mockResolvedValue({version: 5, publication_version_id: scope.base_listing_version_id, eligible_grant_ids: []});
  mocks.amendmentSave.mockImplementation(async (_baseline, indices: number[], _request, _signal, language) => {
    saved = {...saved, version: saved.version + 1, content: {...saved.content,
      sample_decision: indices.length ? 'member_files' : 'none', sample_object_indices: indices,
      ...(language && {listing_language: language})}};
    return saved;
  });
  const onReturn = vi.fn();
  const onDisabled = vi.fn();
  return {
    saved: () => saved,
    advanceVersion: () => { saved = {...saved, version: saved.version + 1}; },
    onReturn, onDisabled,
    open: () => render(<SampleAmendmentEditor draftId={scope.draft_id} connections={[guidedConnection]} refreshConnections={async () => [guidedConnection]}
      onReturn={onReturn} onDisabled={onDisabled} />),
  };
}

it.each([
  ['SAMPLE_SELLER_QUOTA_BYTES: 2147483648', 'Your sample storage limit has been reached.', false],
  ['sample_upload_refused', 'This repeated upload was previously refused.', true],
] as const)('reloads after a committed draft-copy removal reported as %s', async (reason, safeCopy, replay) => {
  const {saved, open} = pausedAmendment({sample_decision: 'member_files', sample_object_indices: [0, 1]});
  const grant = id(51);
  const preview = (version: number) => ({
    version, publication_version_id: 'base-version', eligible_grant_ids: [grant],
  });
  let version = 1;
  let draftCopyAvailable = true;
  mocks.amendment.mockImplementation(async () => ({...saved(), version}));
  mocks.currentPublication.mockResolvedValue({listing_id: 'original-listing', listing_version_id: 'base-version',
    slug: 'regional-sales', status: 'published', is_listed: true});
  const liveFiles = [0, 1].map(index => ({index, state: 'available'}));
  mocks.buyer.mockResolvedValue({sample_files: liveFiles});
  mocks.readAmendmentReview.mockImplementation(async () => {
    if (!draftCopyAvailable) throw refusal('sample_selection_changed');
    return {sample_files: liveFiles};
  });
  let releaseConsent!: (value: ReturnType<typeof preview>) => void;
  if (replay) mocks.preview.mockReturnValueOnce(new Promise(resolve => { releaseConsent = resolve; }));
  mocks.preview.mockResolvedValue(preview(5));
  mocks.upload.mockImplementationOnce(async () => {
    version++;
    draftCopyAvailable = false;
    throw refusal(`${reason}. The earlier sample file was removed.`);
  });
  open();
  if (!replay) {
    fireEvent.click(await screen.findByRole('checkbox', {name: /Allow AI preview/}));
    fireEvent.click(screen.getByRole('checkbox', {name: grant}));
  }
  const review = () => screen.getByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
  const upload = () => fireEvent.change(screen.getByLabelText('Upload sample sales.csv (file 1)'), {
    target: {files: [new File(['sales'], 'sales.csv')]},
  });
  await screen.findByLabelText('Upload sample sales.csv (file 1)');
  expect(review().disabled).toBe(replay);
  upload();
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain(safeCopy);
  expect(alert.textContent).toContain('Your previous draft copy was removed.');
  expect(alert.textContent).toContain('The live sample is unchanged.');
  expect(alert.textContent).not.toContain('2147483648');
  expect(alert.textContent).not.toContain('sample_upload_refused');
  if (replay) await act(async () => releaseConsent(preview(5)));
  expect(screen.queryByRole('progressbar', {name: /sales.csv/})).toBeNull();
  expect(screen.queryByRole('checkbox', {name: /Allow AI preview/})).toBeNull();
  expect(review().disabled).toBe(true);
  fireEvent.click(review());
  expect(mocks.amendmentReview).not.toHaveBeenCalled();
  expect(mocks.amendmentSave).not.toHaveBeenCalled();
  expect(mocks.amendment).toHaveBeenCalledTimes(1);

  const reload = () => fireEvent.click(screen.getByRole('button', {name: 'Reload sample draft'}));
  if (replay) {
    mocks.amendment.mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'));
    reload();
    await screen.findByText('The sample change could not be completed. Refresh the draft or try again.');
    expect(screen.queryByRole('button', {name: 'Review sample change'})).toBeNull();
  }
  mocks.preview.mockResolvedValue(preview(6));
  reload();
  const freshOptIn = await screen.findByRole<HTMLInputElement>('checkbox', {name: /Allow AI preview/});
  expect(freshOptIn.checked).toBe(false);
  expect(mocks.buyer).not.toHaveBeenCalled();
  expect(screen.queryByRole('progressbar', {name: /sales.csv/})).toBeNull();
  expect(screen.queryByRole('progressbar', {name: /regions.csv/})).toBeNull();
  expect(review().disabled).toBe(true);
  expect(mocks.amendmentSave).not.toHaveBeenCalled();

  mocks.upload.mockImplementationOnce(async () => {
    version++;
    draftCopyAvailable = true;
  });
  upload();
  await waitFor(() => expect(review().disabled).toBe(false));
  const [failedUpload, recoveredUpload] = mocks.upload.mock.calls;
  expect(recoveredUpload[4]).not.toBe(failedUpload[4]);
  expect(recoveredUpload[6]).toBe('sample-draft');
  expect(mocks.amendmentSave).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({version: 3}), [0, 1], expect.any(String), expect.any(AbortSignal), undefined);
  mocks.amendmentReview.mockImplementation(async (draft, choice) => ({
    fields: draft.content,
    sample_amendment: {before: [{index: 0}, {index: 1}], ai_preview: choice},
    sample_files: liveFiles.map(file => ({...file, key_basename: file.index === 0 ? 'sales.csv' : 'regions.csv', size: 32})),
    sample_changes: {removed: [], retained: [1], added_or_replaced: [0]},
    approval_available: false, missing_fields: [],
    rendered_html: '<h1>Review</h1>', review_hash: 'recovered-review',
  }));
  fireEvent.click(review());
  await screen.findByText('AI preview: Off for the resulting sample');
  expect(mocks.amendmentReview).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({content: expect.objectContaining({sample_object_indices: [0, 1]})}),
    {enabled: false, consent_revision: 6, grant_ids: [], profile: null}, expect.any(AbortSignal));
});

function publishedPendingSample() {
  const {saved, open, advanceVersion} = pausedAmendment({sample_decision: 'member_files', sample_object_indices: [0]});
  const grant = id(51);
  let backed = true;
  mocks.currentPublication.mockResolvedValue({listing_id: 'original-listing', listing_version_id: 'base-version',
    slug: 'regional-sales', status: 'published', is_listed: true});
  mocks.buyer.mockResolvedValue({sample_files: [{index: 0, state: 'available'}]});
  mocks.readAmendmentReview.mockImplementation(async () => {
    const indices = saved().content.sample_object_indices ?? [];
    if (!backed && indices.includes(0)) throw refusal('sample_selection_changed');
    return {sample_files: indices.map(index => ({index, state: 'available'}))};
  });
  const preview = (revision: number) => mocks.preview.mockResolvedValue({
    version: revision, publication_version_id: 'base-version', eligible_grant_ids: [grant],
  });
  preview(5);
  const retire = () => { advanceVersion(); backed = false; };
  const install = () => { advanceVersion(); backed = true; };
  const optIn = () => screen.findByRole<HTMLInputElement>('checkbox', {name: /Allow AI preview/});
  const review = () => screen.getByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
  const upload = () => fireEvent.change(screen.getByLabelText('Upload sample sales.csv (file 1)'), {
    target: {files: [new File(['sales'], 'sales.csv')]},
  });
  return {saved, open, grant, preview, retire, install, optIn, review, upload};
}

it.each([502, 504])('requires authoritative recovery after a %s following committed retirement', async status => {
  const {open, grant, preview, retire, install, optIn, review, upload} = publishedPendingSample();
  mocks.upload.mockImplementationOnce(async () => {
    retire();
    throw new AxiosError('Gateway failure', undefined, undefined, undefined, {status, data: {}} as never);
  });
  open();
  fireEvent.click(await optIn());
  fireEvent.click(screen.getByRole('checkbox', {name: grant}));
  expect(review().disabled).toBe(false);

  upload();
  expect((await screen.findByRole('alert')).textContent).toBe(
    'We could not confirm the sample upload outcome. Reload sample draft before continuing.');
  expect(screen.queryByText('Selected for review.')).toBeNull();
  expect(screen.queryByRole('checkbox', {name: /Allow AI preview/})).toBeNull();
  expect(review().disabled).toBe(true);
  fireEvent.click(review());
  expect(mocks.amendmentReview).not.toHaveBeenCalled();
  expect(mocks.amendmentSave).not.toHaveBeenCalled();

  preview(6);
  fireEvent.click(screen.getByRole('button', {name: 'Reload sample draft'}));
  expect((await optIn()).checked).toBe(false);
  expect(screen.queryByText('Selected for review.')).toBeNull();
  expect(review().disabled).toBe(true);
  expect(mocks.amendmentSave).not.toHaveBeenCalled();

  mocks.upload.mockImplementationOnce(async () => install());
  upload();
  await waitFor(() => expect(review().disabled).toBe(false));
  expect(screen.getByText('Selected for review.')).toBeTruthy();
  expect((await optIn()).checked).toBe(false);
  expect(mocks.amendmentSave).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({version: 3}), [0], expect.any(String), expect.any(AbortSignal), undefined);
  expect(mocks.amendmentReview).not.toHaveBeenCalled();
});

it('reconciles a successful two-revision pending replacement before allowing review', async () => {
  const {open, grant, preview, retire, install, optIn, review, upload} = publishedPendingSample();
  mocks.upload.mockImplementationOnce(async () => {
    retire();
    install();
  });
  open();
  fireEvent.click(await optIn());
  fireEvent.click(screen.getByRole('checkbox', {name: grant}));
  expect(review().disabled).toBe(false);

  upload();
  expect((await screen.findByRole('alert')).textContent).toBe(
    'The upload completed, but we could not verify the saved sample draft. Reload sample draft before continuing.');
  expect(screen.queryByText('Selected for review.')).toBeNull();
  expect(screen.queryByRole('checkbox', {name: /Allow AI preview/})).toBeNull();
  expect(review().disabled).toBe(true);
  expect(mocks.amendmentSave).not.toHaveBeenCalled();
  expect(mocks.amendmentReview).not.toHaveBeenCalled();

  preview(6);
  fireEvent.click(screen.getByRole('button', {name: 'Reload sample draft'}));
  expect((await optIn()).checked).toBe(false);
  await waitFor(() => expect(review().disabled).toBe(false));
  expect(screen.getByText('Selected for review.')).toBeTruthy();
  expect(mocks.upload).toHaveBeenCalledOnce();
  expect(mocks.amendmentSave).not.toHaveBeenCalled();
  mocks.amendmentReview.mockRejectedValueOnce(new Error('Review request captured'));
  fireEvent.click(review());
  await waitFor(() => expect(mocks.amendmentReview).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({version: 3}),
    {enabled: false, consent_revision: 6, grant_ids: [], profile: null}, expect.any(AbortSignal)));
});

function existingDraftSample() {
  const {saved, open, advanceVersion, onDisabled} = pausedAmendment({sample_decision: 'member_files', sample_object_indices: [0]});
  const installed = new Set([0]);
  const persist = mocks.amendmentSave.getMockImplementation()!;
  mocks.amendmentSave.mockImplementation(async (...args) => {
    const [baseline, indices] = args;
    if (baseline.version !== saved().version || indices.some((index: number) => !installed.has(index))) throw draftConflict();
    return persist(...args);
  });
  const grant = id(51);
  const preview = (version: number) => mocks.preview.mockResolvedValue({
    version, publication_version_id: 'base-version', eligible_grant_ids: [grant],
  });
  preview(5);
  mocks.buyer.mockResolvedValue({sample_files: [{index: 1, state: 'available'}]});
  const ownerReview = async () => {
    const indices = saved().content.sample_object_indices ?? [];
    if (indices.some(index => !installed.has(index))) throw refusal('sample_selection_changed');
    return {draft_version: saved().version, sample_files: indices.map(index => ({
      index, key_basename: ['sales.csv', 'regions.csv'][index], size: 32, state: 'available',
    }))};
  };
  mocks.readAmendmentReview.mockImplementation(ownerReview);
  const member = (name = 'regions.csv') => screen.getByRole<HTMLInputElement>('checkbox', {name: new RegExp(`Offer ${name}`)});
  const selectExisting = () => screen.getByRole<HTMLButtonElement>('button', {name: 'Use existing file for regions.csv (file 2)'});
  const review = () => screen.getByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
  const optIn = () => screen.findByRole<HTMLInputElement>('checkbox', {name: /Allow AI preview/});
  const install = () => {installed.add(1); advanceVersion();};
  return {saved, open, advanceVersion, onDisabled, grant, preview, ownerReview, member, selectExisting, review, optIn, install};
}

it('keeps the first enabled amendment checkbox click before passive effects', async () => {
  const {saved, open, member, review, optIn, grant} = existingDraftSample();
  let releaseConsent!: () => void;
  mocks.preview.mockReturnValueOnce(new Promise(resolve => {
    releaseConsent = () => resolve({version: 5, publication_version_id: 'base-version', eligible_grant_ids: [grant]});
  }));

  let observer!: MutationObserver;
  const firstClick = new Promise<{checked: boolean; consentVisible: boolean}>(resolve => {
    // Observe the DOM commit directly so the native click can precede React's passive effects.
    observer = new MutationObserver(() => {
      const input = screen.queryByRole<HTMLInputElement>('checkbox', {name: 'Offer stores.csv (file 3) as free sample'});
      if (!input || input.matches(':disabled')) return;
      observer.disconnect();
      const checked = input.checked;
      const consentVisible = !!screen.queryByRole('checkbox', {name: /Allow AI preview/});
      input.click();
      resolve({checked, consentVisible});
    });
  });
  try {
    observer.observe(document.body, {subtree: true, childList: true, attributes: true, attributeFilter: ['disabled']});
    open();
    expect(await firstClick).toEqual({checked: false, consentVisible: false});
    await act(async () => {});
    const checkedBeforeConsent = member('stores.csv').checked;
    await act(async () => releaseConsent());
    await optIn();

    expect({
      checkedBeforeConsent,
      checkedAfterConsent: member('stores.csv').checked,
      savedIndices: saved().content.sample_object_indices,
      saves: mocks.amendmentSave.mock.calls.length,
      reviewDisabled: review().disabled,
    }).toEqual({checkedBeforeConsent: true, checkedAfterConsent: true, savedIndices: [0], saves: 0, reviewDisabled: true});
  } finally {
    observer.disconnect();
  }
});

it.each([502, 504, 'deselection'])('selects an existing draft file on remount after %s', async outcome => {
  const {saved, open, grant, preview, ownerReview, member, selectExisting, review, optIn, install} = existingDraftSample();
  if (outcome === 'deselection') {
    install();
    await mocks.amendmentSave(saved(), [0, 1]);
    mocks.amendmentSave.mockClear();
  }
  let first!: ReturnType<typeof open>;
  await act(async () => { first = open(); });
  await optIn();
  if (outcome === 'deselection') {
    fireEvent.click(member());
    await waitFor(() => expect(saved().content.sample_object_indices).toEqual([0]));
    mocks.amendmentSave.mockClear();
  } else {
    fireEvent.click(member());
    mocks.upload.mockImplementationOnce(async () => {
      install();
      throw new AxiosError('Gateway failure', undefined, undefined, undefined, {status: outcome, data: {}} as never);
    });
    fireEvent.change(screen.getByLabelText('Upload sample regions.csv (file 2)'), {
      target: {files: [new File(['regions'], 'regions.csv')]},
    });
    await screen.findByText(/could not confirm the sample upload outcome/);
  }
  expect(mocks.amendmentSave).not.toHaveBeenCalled();
  first.unmount();
  const baseline = saved().version;
  expect(saved().content.sample_object_indices).toEqual([0]);

  await act(async () => { open(); });
  fireEvent.click(await optIn());
  fireEvent.click(screen.getByRole('checkbox', {name: grant}));
  expect(member().checked).toBe(false);
  expect(member('sales.csv').checked).toBe(true);
  fireEvent.click(member());
  expect(review().disabled).toBe(true);
  expect(mocks.amendmentSave).not.toHaveBeenCalled();
  expect(mocks.amendmentReview).not.toHaveBeenCalled();

  let releaseReview!: () => void;
  mocks.readAmendmentReview.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => {releaseReview = resolve;});
    return ownerReview();
  });
  preview(6);
  fireEvent.click(selectExisting());
  await waitFor(() => expect(releaseReview).toBeTypeOf('function'));
  expect(saved().content.sample_object_indices).toEqual([0, 1]);
  expect(selectExisting().disabled).toBe(true);
  fireEvent.click(selectExisting());
  expect(mocks.amendmentSave).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({version: baseline}), [0, 1], expect.any(String), expect.any(AbortSignal), undefined);
  expect(review().disabled).toBe(true);
  expect(mocks.amendmentReview).not.toHaveBeenCalled();
  await act(async () => releaseReview());
  await waitFor(() => expect(review().disabled).toBe(false));
  expect((await optIn()).checked).toBe(false);
  expect(mocks.upload).toHaveBeenCalledTimes(outcome === 'deselection' ? 0 : 1);
  expect(mocks.buyer).not.toHaveBeenCalled();

  mocks.amendmentReview.mockImplementationOnce(async (_draft, choice) => ({
    ...await ownerReview(), fields: saved().content, rendered_html: '<h1>Regional sales</h1>',
    approval_available: true, missing_fields: [],
    sample_amendment: {before: [{index: 0}], ai_preview: choice},
    sample_changes: {retained: [0], removed: []},
    confirmation_statements: {},
  }));
  fireEvent.click(review());
  await screen.findByText('regions.csv · 32 B · Added');
  expect(mocks.amendmentReview).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({version: baseline + 1}),
    {enabled: false, consent_revision: 6, grant_ids: [], profile: null}, expect.any(AbortSignal));
});

it.each(['missing', 'stale', 'disabled'])('preserves local sample choices when selecting an existing file is refused (%s)', async failure => {
  const {saved, open, advanceVersion, onDisabled, member, selectExisting, review, optIn, install} = existingDraftSample();
  if (failure !== 'missing') install();
  await act(async () => { open(); });
  await optIn();
  fireEvent.click(member('stores.csv'));
  fireEvent.click(member());
  const baseline = saved().version;
  if (failure === 'stale') advanceVersion();
  if (failure === 'disabled') mocks.amendmentSave.mockRejectedValueOnce(refusal('SAMPLE_AMENDMENT_DISABLED'));

  fireEvent.click(selectExisting());
  await screen.findByRole('alert');
  expect(saved().content.sample_object_indices).toEqual([0]);
  expect(mocks.amendmentSave).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({version: baseline}), [0, 1], expect.any(String), expect.any(AbortSignal), undefined);
  expect(member().checked).toBe(true);
  expect(member('stores.csv').checked).toBe(true);
  expect(member('sales.csv').checked).toBe(true);
  expect(review().disabled).toBe(true);
  expect(onDisabled).toHaveBeenCalledTimes(failure === 'disabled' ? 1 : 0);
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.amendmentReview).not.toHaveBeenCalled();
  expect(screen.getByRole('button', {name: 'Reload sample draft'})).toBeTruthy();
  expect(screen.getByLabelText('Upload sample regions.csv (file 2)')).toBeTruthy();
});

it.each([false, true])('preserves a separate unsaved choice after selecting an existing file (intervening edit: %s)', async stale => {
  const {saved, open, advanceVersion, ownerReview, member, selectExisting, review, optIn, install} = existingDraftSample();
  install();
  await act(async () => { open(); });
  await optIn();
  fireEvent.click(member('stores.csv'));
  fireEvent.click(member());
  if (stale) mocks.readAmendmentReview.mockImplementationOnce(async () => {
    advanceVersion();
    return ownerReview();
  });

  await act(async () => { fireEvent.click(selectExisting()); });
  expect(member().disabled).toBe(false);
  expect(saved().content.sample_object_indices).toEqual([0, 1]);
  expect(member().checked).toBe(true);
  expect(member('stores.csv').checked).toBe(true);
  expect(member('sales.csv').checked).toBe(true);
  expect(review().disabled).toBe(true);
  if (stale) {
    expect(await screen.findByText('Your private draft changed. Reload it before continuing.')).toBeTruthy();
    expect(screen.queryByRole('checkbox', {name: /Allow AI preview/})).toBeNull();
    expect(screen.getByLabelText('Upload sample regions.csv (file 2)').parentElement?.textContent).toBe('Upload local copy');
  } else {
    expect((await optIn()).checked).toBe(false);
    expect(screen.getByLabelText('Upload sample regions.csv (file 2)').parentElement?.textContent).toBe('Replace sample copy');
  }
  fireEvent.click(review());
  expect(mocks.amendmentSave).toHaveBeenCalledOnce();
  expect(mocks.amendmentReview).not.toHaveBeenCalled();
  expect(mocks.upload).not.toHaveBeenCalled();
});

it('keeps an overlapping live index unverified when reopening a draft after retirement', async () => {
  const {saved, open, grant, preview, retire, optIn, review, upload} = publishedPendingSample();
  mocks.upload.mockImplementationOnce(async () => {
    retire();
    throw refusal('sample_upload_refused. The earlier sample file was removed.');
  });
  const first = open();
  fireEvent.click(await optIn());
  fireEvent.click(screen.getByRole('checkbox', {name: grant}));
  upload();
  await screen.findByText(/Your previous draft copy was removed/);
  first.unmount();

  preview(6);
  open();
  expect((await optIn()).checked).toBe(false);
  const selected = screen.getByRole<HTMLInputElement>('checkbox', {name: /Offer sales.csv/});
  expect(selected.checked).toBe(true);
  expect(saved().content.sample_object_indices).toEqual([0]);
  expect(screen.queryByText('Selected for review.')).toBeNull();
  expect(review().disabled).toBe(true);
  fireEvent.click(review());
  expect(mocks.amendmentReview).not.toHaveBeenCalled();
  expect(mocks.amendmentSave).not.toHaveBeenCalled();

  fireEvent.click(selected);
  await waitFor(() => expect(review().disabled).toBe(false));
  expect(mocks.amendmentSave).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({version: 2}), [], expect.any(String), expect.any(AbortSignal), undefined);
  expect(saved().content.sample_object_indices).toEqual([]);
  expect(screen.queryByRole('checkbox', {name: /Allow AI preview/})).toBeNull();
  mocks.amendmentReview.mockRejectedValueOnce(new Error('Review request captured'));
  fireEvent.click(review());
  await waitFor(() => expect(mocks.amendmentReview).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({content: expect.objectContaining({sample_object_indices: []})}),
    {enabled: false, consent_revision: 6, grant_ids: [], profile: null}, expect.any(AbortSignal)));
});

it.each([
  {detail: 'index 0: sample size mismatch', copy: 'exactly the saved file size'},
  {detail: 'sample_upload_refused', copy: 'previously refused'},
  {detail: 'Unexpected detail. The earlier sample file was removed. More detail.', copy: 'The sample upload was refused'},
  {detail: null, copy: 'We could not confirm the sample upload outcome.'},
])('distinguishes refusals without a committed removal signal ($detail)', async ({detail, copy}) => {
  const {open} = pausedAmendment({sample_decision: 'member_files', sample_object_indices: [0]});
  mocks.readAmendmentReview.mockResolvedValue({sample_files: [{index: 0, state: 'available'}]});
  mocks.upload.mockRejectedValueOnce(detail === null ? new AxiosError('Network Error', 'ERR_NETWORK') : refusal(detail));
  open();
  await screen.findByRole('checkbox', {name: /Allow AI preview/});
  fireEvent.change(screen.getByLabelText('Upload sample sales.csv (file 1)'), {
    target: {files: [new File(['sales'], 'sales.csv')]},
  });
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain(copy);
  expect(alert.textContent).not.toContain('Your previous draft copy was removed.');
  expect(alert.textContent).not.toContain('Unexpected detail');
  const review = () => screen.getByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
  await waitFor(() => expect(review().disabled).toBe(detail === null));
  expect(screen.queryByText('Selected for review.') !== null).toBe(detail !== null);
  expect(mocks.amendmentSave).not.toHaveBeenCalled();
  if (detail === null) {
    fireEvent.click(review());
    expect(mocks.amendmentReview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name: 'Reload sample draft'}));
    await waitFor(() => expect(review().disabled).toBe(false));
    expect(screen.getByText('Selected for review.')).toBeTruthy();
    expect(mocks.amendmentSave).not.toHaveBeenCalled();
  }
});

it.each([
  {scenario: 'signed preparation', licensed: true},
  {scenario: 'unsigned amendment'},
  {scenario: 'default-off GET recovery', defaultOff: true},
  {scenario: 'missing POST receipt', needsApproval: true},
  {scenario: 'changed grant choice', changedChoice: true, needsApproval: true},
  {scenario: 'stale POST receipt', stale: 'post'},
  {scenario: 'consent moved after POST', stale: 'get'},
])('reopens the existing sample change in a fresh session with $scenario', async ({
  licensed, defaultOff, needsApproval, changedChoice, stale,
}) => {
  const actualReview = await vi.importActual<typeof import('@/api/sellerListingReview')>('@/api/sellerListingReview');
  const actualPublication = await vi.importActual<typeof import('@/api/sellerListingPublication')>('@/api/sellerListingPublication');
  mocks.amendmentReview.mockImplementation(actualReview.reviewSampleAmendment);
  mocks.readAmendmentReview.mockImplementation(actualReview.readSampleAmendmentReview);
  mocks.publication.mockImplementation(actualPublication.readPublication);
  const {token} = useAuthStore.getState();
  useAuthStore.setState({token: 'synthetic-fresh-session'});
  sessionStorage.clear();
  vi.stubGlobal('crypto', webcrypto);

  const fixture = instrument();
  const {draft_id, listing_id, approval_id} = fixture.binding;
  const scope = {draft_id, listing_id, base_listing_version_id: id(50)};
  const selection = {...fixture.license_selection, identity_version: 2};
  const licence = licensed ? {license_selection: selection} : {};
  const {saved, open} = pausedAmendment({
    listing_language: 'es', sample_decision: 'member_files', sample_object_indices: [1], ...licence,
  }, 3, scope);
  const off = {enabled: false, consent_revision: 5, grant_ids: [], profile: null};
  const grant = id(51);
  const otherGrant = id(52);
  const exactChoice = {enabled: true, consent_revision: 5, grant_ids: [grant], profile: 'claude'};
  mocks.preview.mockResolvedValue({...off, version: 5, publication_version_id: scope.base_listing_version_id,
    eligible_grant_ids: [grant, otherGrant]});
  const reviewHash = 'b'.repeat(64);
  const html = '<h1>Regional sales</h1>';
  const renderHash = createHash('sha256').update(html).digest('hex');
  const binding = {
    purpose: 'sample_amendment', state_action_id: id(53), decision: 'member_files',
    before: [{index: 0, asset_id: id(54), sha256: hash}],
    after: [{index: 1, asset_id: id(55), sha256: hash}],
  };
  const reviewFor = (choice: SamplePreviewChoice) => ({
    ...scope, ...licence, purpose: 'sample_amendment', confirmation_version: SAMPLE_AMENDMENT_CONFIRMATION,
    source_version: 1, source_hash: hash, draft_version: saved().version, fields: saved().content,
    presentation_version: 'seller-listing-review-v4', rendered_html: html, render_hash: renderHash,
    review_hash: !choice.enabled ? hash : choice.grant_ids[0] === grant ? reviewHash : 'c'.repeat(64),
    sample_status: 'member_files', sample_decision: 'member_files', sample_object_indices: [1],
    approval_available: true, missing_fields: [],
    sample_amendment: {...binding, ai_preview: choice},
    sample_files: [{index: 1, key_basename: 'regions.csv', sha256: hash, size: 32, state: 'available', binding: 'etag_md5'}],
    sample_changes: {retained: [], added_or_replaced: [1], removed: [0]},
    confirmation_statements: {ownership_confirmed: 'Ownership', privacy_confirmed: 'Privacy',
      public_disclosure_confirmed: 'Disclosure', sample_files_confirmed: 'Files',
      ...(licensed ? {price_confirmed: 'Price', license_confirmed: 'Licence'} : {price_license_confirmed: 'Price and licence'})},
  });
  const receiptFor = (review: ReturnType<typeof reviewFor>) => ({
    ...licence, id: approval_id, approved_at: '2026-12-05T00:00:00Z', review_hash: review.review_hash,
    render_hash: review.render_hash, draft_version: review.draft_version, source_version: review.source_version,
    sample_decision: review.sample_decision, sample_amendment: review.sample_amendment,
  });
  const savedOptIn = receiptFor(reviewFor({...off, enabled: true, profile: 'claude', grant_ids: [grant]}));
  let reviewed = false;
  const get = vi.spyOn(nativeClient, 'get').mockImplementation(async path => {
    if (path === '/seller-workspace/listing-review') {
      const current = reviewFor({...off, consent_revision: stale === 'get' && reviewed ? 6 : 5});
      return {data: {...current, approval: defaultOff ? receiptFor(current) : null}};
    }
    if (path === '/seller-workspace/listing-publication') return {data: {publication_available: true, publication: null}};
    if (path === '/seller-workspace/listing-preparation') {
      throw new AxiosError('Not found', undefined, undefined, undefined, {status: 404, data: {detail: 'NOT_FOUND'}} as never);
    }
    throw new Error(`Unexpected GET ${path}`);
  });
  const post = vi.spyOn(nativeClient, 'post').mockImplementation(async (path, body) => {
    if (path === '/seller-workspace/listing-review') {
      reviewed = true;
      const {ai_preview} = body as {ai_preview: SamplePreviewChoice};
      const review = reviewFor(ai_preview);
      return {data: {...review, ...(review.review_hash === savedOptIn.review_hash && (!needsApproval || changedChoice) ? {
        approval: stale === 'post' ? receiptFor(reviewFor(off)) : savedOptIn,
      } : {})}};
    }
    if (path === '/seller-workspace/listing-preparation') return {data: {
      ...fixture, license_selection: selection, status: 'signed', signing_required: false, signed_coverage_hash: hash,
      acceptance_id: id(56), binding: {...fixture.binding, base_version_id: scope.base_listing_version_id,
        render_hash: renderHash, sample_set_hash: reviewHash,
        licence_carry: {source_version_id: scope.base_listing_version_id, source_acceptance_id: id(56)}},
    }};
    throw new Error(`Unexpected POST ${path}`);
  });

  try {
    open();
    const optIn = await screen.findByRole<HTMLInputElement>('checkbox', {name: /Allow AI preview/});
    expect(optIn.checked).toBe(false);
    expect(post).not.toHaveBeenCalled();
    const reviewButton = screen.getByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
    if (!defaultOff) {
      fireEvent.click(optIn);
      expect(reviewButton.disabled).toBe(true);
      fireEvent.click(screen.getByRole('checkbox', {name: changedChoice ? otherGrant : grant}));
    }
    await waitFor(() => expect(reviewButton.disabled).toBe(false));
    fireEvent.click(reviewButton);
    await waitFor(() => expect(post).toHaveBeenNthCalledWith(1, '/seller-workspace/listing-review', expect.objectContaining({
      draft_id, ai_preview: defaultOff ? off : {...exactChoice, grant_ids: [changedChoice ? otherGrant : grant]},
    }), expect.anything()));
    if (stale) {
      await screen.findByText('The sample change could not be completed. Refresh the draft or try again.');
      expect(screen.queryByTitle('Saved sample change review')).toBeNull();
    } else {
      fireEvent.load(await screen.findByTitle('Saved sample change review'));
      expect(screen.getByText(defaultOff ? /Off for the resulting sample/ : /Allowed for the selected grants on Claude/)).toBeTruthy();
      if (needsApproval) {
        expect(screen.getByRole<HTMLButtonElement>('button', {name: 'Approve this review'}).disabled).toBe(true);
      } else {
        await screen.findByText('Review approved and saved.');
        const publish = await screen.findByRole<HTMLButtonElement>('button', {name: 'Publish sample change'});
        expect(get).toHaveBeenCalledWith('/seller-workspace/listing-publication',
          expect.objectContaining({params: {approval_id}}));
        if (licensed) {
          expect(publish.disabled).toBe(true);
          const prepare = await screen.findByRole<HTMLButtonElement>('button', {name: 'Prepare for publishing'});
          await waitFor(() => expect(prepare.disabled).toBe(false));
          expect(post).toHaveBeenCalledTimes(1);
          fireEvent.click(prepare);
          await screen.findByText('Ready to publish');
          expect(post).toHaveBeenLastCalledWith('/seller-workspace/listing-preparation', expect.objectContaining({
            approval_id, draft_id, expected_draft_version: 3, review_hash: reviewHash, render_hash: renderHash,
          }), expect.anything());
        } else {
          expect(screen.queryByRole('button', {name: 'Prepare for publishing'})).toBeNull();
          expect(get.mock.calls.map(([path]) => path)).not.toContain('/seller-workspace/listing-preparation');
        }
        await waitFor(() => expect(publish.disabled).toBe(false));
      }
    }
    if (stale || needsApproval) {
      expect(screen.queryByText('Review approved and saved.')).toBeNull();
      expect(get.mock.calls.map(([path]) => path)).not.toContain('/seller-workspace/listing-publication');
    }
    expect(post.mock.calls.map(([path]) => path)).toEqual([
      '/seller-workspace/listing-review', ...(licensed ? ['/seller-workspace/listing-preparation'] : []),
    ]);
  } finally {
    get.mockRestore();
    post.mockRestore();
    vi.unstubAllGlobals();
    useAuthStore.setState({token});
  }
});

it.each([{backed: []}, {backed: [0]}])('locally clears two unbacked paused samples while preserving backed indices $backed', async ({backed}) => {
  const {saved, open} = pausedAmendment({sample_decision: 'member_files', sample_object_indices: [...backed, 1, 2]});
  const persist = mocks.amendmentSave.getMockImplementation()!;
  mocks.amendmentSave.mockImplementation(async (...args) => {
    if ((args[1] as number[]).some(index => !backed.includes(index))) throw draftConflict();
    return persist(...args);
  });
  mocks.readAmendmentReview.mockImplementation(async () => {
    const indices = saved().content.sample_object_indices ?? [];
    if (indices.some(index => !backed.includes(index))) throw refusal('sample_selection_changed');
    return {sample_files: indices.map(index => ({index, state: 'available'}))};
  });
  open();
  const regions = await screen.findByRole<HTMLInputElement>('checkbox', {name: /Offer regions.csv/});
  const stores = screen.getByRole<HTMLInputElement>('checkbox', {name: /Offer stores.csv/});
  const review = screen.getByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
  fireEvent.click(regions);
  await screen.findByText(/Your sample choices are unsaved/);
  expect(regions.checked).toBe(false);
  expect(stores.checked).toBe(true);
  expect(saved().version).toBe(1);
  expect(review.disabled).toBe(true);
  fireEvent.click(stores);
  await waitFor(() => expect(review.disabled).toBe(false));
  expect(mocks.amendmentSave.mock.calls.map(call => call[1])).toEqual([[...backed, 2], backed]);
  expect(saved().content.sample_object_indices).toEqual(backed);
  expect(screen.getByRole<HTMLInputElement>('checkbox', {name: /Offer sales.csv/}).checked).toBe(backed.length > 0);
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.buyer).not.toHaveBeenCalled();
});

it.each([
  {initial: {}, version: 1, conflict: false},
  {initial: {listing_language: 'zh-Hans'} as const, version: 3, conflict: true},
])('saves and reloads the original language for an F08 amendment (conflict: $conflict)', async ({initial, version, conflict}) => {
  const {saved, open} = pausedAmendment(initial, version);
  mocks.readAmendmentReview.mockImplementation(async () => {
    if (conflict && saved().content.listing_language !== 'es')
      throw refusal('listing_language_conflicts_with_unchanged_copy');
    return {sample_files: []};
  });
  open();
  const getLanguage = () => screen.findByRole<HTMLSelectElement>('combobox', {name: 'Original listing language'});
  const previous = await getLanguage();
  expect(previous.value).toBe(conflict ? 'zh-Hans' : '');
  if (conflict) {
    expect((await screen.findByRole('alert')).textContent).toMatch(/approved original listing language/);
    fireEvent.click(screen.getByRole('button', {name: 'Reload sample draft'}));
    expect((await getLanguage()).value).toBe('zh-Hans');
    expect((await screen.findByRole<HTMLButtonElement>('button', {name: 'Review sample change'})).disabled).toBe(true);
  }
  fireEvent.change(await getLanguage(), {target: {value: 'es'}});
  fireEvent.click(screen.getByRole('button', {name: 'Save original listing language'}));
  await waitFor(() => expect(saved().content.listing_language).toBe('es'));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', {name: 'Review sample change'}).disabled).toBe(false));
  expect(mocks.amendmentSave).toHaveBeenLastCalledWith(expect.objectContaining({version}), [],
    expect.any(String), expect.any(AbortSignal), 'es');
  fireEvent.click(screen.getByRole('button', {name: 'Reload sample draft'}));
  expect((await getLanguage()).value).toBe('es');
  expect(screen.queryByRole('checkbox', {name: 'Select sales.csv'})).toBeNull();
  if (!conflict) {
    fireEvent.change(await getLanguage(), {target: {value: 'en'}});
    fireEvent.click(screen.getByRole('button', {name: 'Save original listing language'}));
    await waitFor(() => expect(saved().content.listing_language).toBe('en'));
  }
});

it('freezes the approved original language across sample saves and tab reload', async () => {
  const {saved, open} = pausedAmendment({listing_language: 'es', sample_decision: 'member_files', sample_object_indices: [0]});
  mocks.readAmendmentReview.mockImplementation(async () => ({
    sample_files: saved().content.sample_object_indices?.map(index => ({index, state: 'available'})),
  }));
  const first = open();
  const member = await screen.findByRole('checkbox', {name: /Offer sales.csv/});
  expect(screen.getByText('Original listing language: Español')).toBeTruthy();
  expect(screen.queryByRole('combobox', {name: 'Original listing language'})).toBeNull();
  fireEvent.click(member);
  await waitFor(() => expect(saved().version).toBe(2));
  first.unmount();
  open();
  await screen.findByText('Original listing language: Español');
  expect(screen.queryByRole('combobox', {name: 'Original listing language'})).toBeNull();
  expect(saved().content.listing_language).toBe('es');
});

it('keeps sample review available after the pinned C4 schema refuses the F08 language field', async () => {
  const {open} = pausedAmendment({});
  mocks.readAmendmentReview.mockResolvedValue({sample_files: []});
  mocks.amendmentSave.mockRejectedValueOnce(new AxiosError('Invalid field', undefined, undefined, undefined, {
    status: 422, data: {detail: [{type: 'extra_forbidden', loc: ['body', 'content', 'listing_language']}]},
  } as never));
  open();
  fireEvent.change(await screen.findByRole('combobox', {name: 'Original listing language'}), {target: {value: 'es'}});
  fireEvent.click(screen.getByRole('button', {name: 'Save original listing language'}));
  await screen.findByText('Original listing language editing is unavailable.');
  expect(screen.getByRole<HTMLButtonElement>('button', {name: 'Review sample change'}).disabled).toBe(false);
  expect(screen.queryByRole('combobox', {name: 'Original listing language'})).toBeNull();
});

it('returns to the listing for fresh staging when the F08 review rejects an expired stage replay', async () => {
  const {open, onReturn} = pausedAmendment({}, 2);
  mocks.readAmendmentReview.mockRejectedValueOnce(refusal('draft_required'));
  open();
  expect((await screen.findByRole('alert')).textContent).toMatch(/open a fresh sample draft/i);
  expect(screen.queryByRole('button', {name: 'Review sample change'})).toBeNull();
  fireEvent.click(screen.getByRole('button', {name: 'Back to listing'}));
  expect(onReturn).toHaveBeenCalledWith('original-listing');
});
