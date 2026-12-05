// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {GuidedListingFlow} from './GuidedListingFlow';
import SavedListingEditor from './SavedListingEditor';
import SellerReview from './SellerReview';
import SampleAmendmentEditor from './SampleAmendmentEditor';
import {SellerListingDraftProvider,resetSellerListingDraftOwnerForTests} from './SellerListingDraftStore';
import {categoryRows,guidedCapabilities,guidedConnection,emptyGuidedDraft} from '@/tests/guidedListingFixture';
import type {SavedListingDraft} from '@/api/sellerListingDraft';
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
afterEach(()=>{cleanup();resetSellerListingDraftOwnerForTests();vi.resetAllMocks();});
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
 render(<SellerListingDraftProvider enabled sampleCapability={false}><GuidedListingFlow capabilities={{...guidedCapabilities,listing_licenses:false}} connections={[guidedConnection]} view="listing" navigate={vi.fn()}><SavedListingEditor active assistant={async()=>({source_version:1,message:'New suggestion',proposals:[{field:'title',value:'Accepted title',reasoning:''}]})}/><SellerReview active enabled/></GuidedListingFlow></SellerListingDraftProvider>);
 await screen.findByTitle('Saved original seller review');
 fireEvent.click(screen.getByRole('button',{name:'Ask allAI to draft my listing'}));await screen.findByText('New suggestion');fireEvent.click(screen.getByRole('button',{name:'Use suggestion'}));
 mocks.read.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
 fireEvent.click(screen.getByRole('button',{name:'Save private draft'}));
 await waitFor(()=>expect(saved.content.title).toBe('Accepted title'));
 await waitFor(()=>expect(mocks.read).toHaveBeenCalledTimes(2));
 expect(screen.queryByTitle('Saved original seller review')).toBeNull();
 if(!repeated)mocks.review.mockResolvedValue(review('Accepted title',2));
 await act(async()=>release({...saved}));
 if(repeated){
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Your saved draft changed. Save your listing in Describe and price, then try again. Retry review');
  expect(screen.queryByTitle('Saved original seller review')).toBeNull();
  expect(screen.queryByRole('button',{name:'Choose files'})).toBeNull();
  mocks.review.mockResolvedValue(review('Accepted title',2));fireEvent.click(screen.getByRole('button',{name:'Refresh saved review'}));
 }
 await waitFor(()=>expect(screen.getByTitle('Saved original seller review').getAttribute('srcdoc')).toBe('<h1>Accepted title</h1>'));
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
  const editor = () => <SampleAmendmentEditor draftId="sample-draft" connections={[guidedConnection]}
    onReturn={returned} onDisabled={vi.fn()} />;
  const first = render(editor());
  expect(await screen.findByText('Your sample will appear when you resume sales.')).toBeTruthy();
  const member = screen.getByRole<HTMLInputElement>('checkbox', {name: 'Offer sales.csv (file 1) as free sample'});
  expect(member.checked).toBe(true);
  fireEvent.click(member);
  await waitFor(() => expect(mocks.amendmentSave).toHaveBeenCalledWith(
    expect.objectContaining({draft_id: 'sample-draft', version: 1}), [], expect.any(String), expect.any(AbortSignal)));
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
  mocks.amendmentSave.mockImplementation(async (baseline, indices) => {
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
  mocks.readAmendmentReview.mockRejectedValue({response: {status: 409, data: {detail: 'sample_selection_changed'}}});
  mocks.buyer.mockResolvedValue({sample_files: [{index: 0, state: 'available'}]});
  let confirmUpload!: () => void;
  mocks.upload.mockImplementation(() => new Promise<void>(resolve => {
    confirmUpload = () => {
      draft = {...draft, version: draft.version + 1};
      resolve();
    };
  }));

  render(<SampleAmendmentEditor draftId="sample-draft" connections={[guidedConnection]}
    onReturn={vi.fn()} onDisabled={vi.fn()} />);
  const review = await screen.findByRole<HTMLButtonElement>('button', {name: 'Review sample change'});
  expect(screen.getByText('Replace uploaded copy')).toBeTruthy();
  expect(screen.getByText('Upload local copy')).toBeTruthy();
  expect(screen.queryByRole('progressbar', {name: /regions.csv/})).toBeNull();
  expect(review.disabled).toBe(true);

  const retained = screen.getByRole<HTMLInputElement>('checkbox', {name: /Offer sales.csv/});
  fireEvent.click(retained);
  await waitFor(() => expect(retained.disabled).toBe(false));
  fireEvent.click(retained);
  await waitFor(() => expect(retained.disabled).toBe(false));
  expect(mocks.amendmentSave.mock.calls.map(call => call[1])).toEqual([[], [0]]);
  expect(screen.getByText('Replace uploaded copy')).toBeTruthy();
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
  expect(screen.getAllByText('Replace uploaded copy')).toHaveLength(2);
});
