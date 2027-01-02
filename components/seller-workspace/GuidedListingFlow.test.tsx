// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {GuidedListingFlow,useListingFlow} from './GuidedListingFlow';
import SellerPublication from './SellerPublication';
import {nativeClient} from '@/api/connector-seller-settings';
import {useAuthStore} from '@/store/auth';
import {instrument,hash} from '@/tests/fixtures/seller-authority';
import {WorkspaceOverview} from './WorkspaceOverview';
import {categoryRows,guidedCapabilities,guidedConnection,emptyGuidedDraft} from '@/tests/guidedListingFixture';
import {createStandardSelection} from '@/api/listingLicenses';
import SellerReview from './SellerReview';
import {api} from '@/api/client';
import * as provenance from '@/api/sellerProvenance';
import {empty, target} from '@/tests/sellerProvenanceFixture';
const mocks=vi.hoisted(()=>({source:vi.fn(),categories:vi.fn(),review:vi.fn(),publication:vi.fn(),publish:vi.fn(),account:vi.fn(),load:vi.fn(),start:vi.fn(),draft:null as unknown}));
vi.mock('@/api/sellerListingSource',()=>({readListingSource:async(id?:string)=>({source:await mocks.source(id),current_draft_id:id??null}),readSellerCategories:mocks.categories}));
vi.mock('@/api/sellerListingReview',()=>({readListingReview:mocks.review}));
vi.mock('@/api/sellerListingPublication',()=>({readPublication:mocks.publication,publishListing:mocks.publish}));
vi.mock('@/api/capabilities',()=>({getCapabilities:mocks.account}));
vi.mock('./SellerListingDraftStore',()=>({
 useSellerListingDraft:()=>({draft:mocks.draft,requestLoad:mocks.load,selectionSavePending:false,selectionSaveFailed:false,startNewDraft:mocks.start}),
 useSellerListingDraftStatus:()=>({draft_id:(mocks.draft as {draft_id?:string})?.draft_id}),
}));
const source={version:1,connection_current:true,content:{connection_id:guidedConnection.id,connection_version:1,objects:[],version_mode:'current' as const}};
const navigate=vi.fn();
function Harness(){return <GuidedListingFlow capabilities={guidedCapabilities} connections={[guidedConnection]} view="manage" navigate={navigate}><WorkspaceOverview connections={[guidedConnection]} view="manage" onViewChange={navigate}/><Probe/></GuidedListingFlow>;}
function Probe(){const flow=useListingFlow();return <button onClick={()=>flow?.sourceSaved({source:{...source,version:2},current_draft_id:null})}>Save new files</button>;}
afterEach(()=>{cleanup();vi.clearAllMocks();});
beforeEach(()=>{
 mocks.start.mockResolvedValue({draft_id:"new",version:1,content:emptyGuidedDraft});
 mocks.source.mockResolvedValue(source);mocks.categories.mockResolvedValue(categoryRows);mocks.account.mockResolvedValue({seller:{effective_status:'active'},next_action:null});
 mocks.draft={version:2,updated_at:'2026-10-01T00:00:00Z',content:{...emptyGuidedDraft,title:'Sales',description:'Sales description',description_source_version:1,category:'financial-data',tags:'sales',price:'25',license_selection:{...createStandardSelection(),seller_acceptance:{signer_name:'Sam',signer_title:'Owner',authority_confirmed:true}}}};
 mocks.review.mockResolvedValue({draft_version:2,source_version:1,missing_fields:[],approval:null});mocks.publication.mockResolvedValue({publication_available:true,publication:null});
});
describe('checklist reads owned at the workspace page',()=>{
 it('keeps Review usable when the seller reason codes are malformed',async()=>{
  const token=useAuthStore.getState().token;
  useAuthStore.setState({token:'seller'});
  mocks.draft={...(mocks.draft as object),draft_id:target.draft_id};
  mocks.review.mockResolvedValue({draft_version:2,source_version:1,fields:{title:'Sales'},rendered_html:'<p>Sales</p>',missing_fields:[],approval:null});
  const get=vi.spyOn(api,'get').mockResolvedValue({data:{...empty,seller_visible_reason_codes:[{}]}});
  try {
   render(<GuidedListingFlow capabilities={guidedCapabilities} connections={[guidedConnection]} view="review" navigate={navigate}>
    <SellerReview active enabled />
   </GuidedListingFlow>);
   const refresh=await screen.findByRole<HTMLButtonElement>('button',{name:'Refresh saved review'});
   await waitFor(()=>expect(get).toHaveBeenCalledWith('/seller/provenance',expect.anything()));
   expect(screen.queryByText('Provenance & Rights')).toBeNull();
   await waitFor(()=>expect(refresh.disabled).toBe(false));
   fireEvent.click(refresh);
   await waitFor(()=>expect(mocks.review).toHaveBeenCalledTimes(2));
  } finally { get.mockRestore(); useAuthStore.setState({token}); }
 });
 it('opens the optional card for this workspace draft and guards replacement of unsaved answers',async()=>{
  mocks.draft={...(mocks.draft as object),draft_id:target.draft_id};
  mocks.source.mockResolvedValue(null);
  const read=vi.spyOn(provenance,'readProvenance').mockResolvedValue(empty);
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
  try {
   render(<GuidedListingFlow capabilities={guidedCapabilities} connections={[guidedConnection]} view="review" navigate={navigate}>
    <SellerReview active enabled />
    <StartProbe />
   </GuidedListingFlow>);
   fireEvent.click(await screen.findByRole('button',{name:'Fill in card'}));
   expect(read).toHaveBeenCalledWith(target,expect.any(AbortSignal));
   fireEvent.change(screen.getByLabelText('Country of the legal entity'),{target:{value:'CN'}});
   fireEvent.click(screen.getByRole('button',{name:'Replace draft'}));
   expect(confirm).toHaveBeenCalledOnce();
   expect(mocks.start).not.toHaveBeenCalled();
  } finally { read.mockRestore();confirm.mockRestore(); }
 });
 it('renders the six task tabs plus Your listings, and one next action on every tab including manage',async()=>{
  render(<Harness/>);const checklist=screen.getByRole('complementary',{name:'Listing checklist'});
  await waitFor(()=>{
   expect(within(checklist).getByRole('button',{name:'Next: Review →'})).toBeTruthy();
   expect(mocks.review).toHaveBeenCalledOnce();
  });
  expect(within(checklist).getAllByRole('listitem')).toHaveLength(6);expect(within(within(checklist).getByRole('list')).getAllByText(/· Next/)).toHaveLength(1);
  const sections=screen.getByRole('navigation',{name:'Workspace sections'});expect(within(sections).getAllByRole('button').map(b=>b.textContent)).toEqual(['Connect your storage','Choose your files','Choose a licence','Describe and price','Review','Publish','Your listings']);
  fireEvent.click(within(checklist).getByRole('button',{name:'Next: Review →'}));expect(navigate).toHaveBeenCalledWith('review');expect(mocks.review).toHaveBeenCalledOnce();
  const collapse=within(checklist).getByRole('button',{name:/Listing checklist/});expect(collapse.getAttribute('aria-expanded')).toBe('false');fireEvent.click(collapse);expect(collapse.getAttribute('aria-expanded')).toBe('true');
 });
 it('labels the first unfinished step To do · Next and done steps Complete',async()=>{
  mocks.source.mockResolvedValue(null);mocks.draft=null;render(<Harness/>);
  const checklist=screen.getByRole('complementary',{name:'Listing checklist'});
  await waitFor(()=>expect(within(checklist).getByRole('button',{name:'Next: Choose your files →'})).toBeTruthy());
  const storage=within(checklist).getByRole('button',{name:/1\. Connect your storage/});
  expect(storage.textContent).toContain('Complete');expect(storage.textContent).not.toContain('Next');
  expect(within(checklist).getByRole('button',{name:/2\. Choose your files/}).textContent).toContain('To do · Next');
  expect(within(checklist).queryByText(/Up to date/)).toBeNull();
 });
 it('shows server refusal and marks Describe and price as Next',async()=>{
  mocks.review.mockResolvedValue({draft_version:2,source_version:1,missing_fields:['tags'],approval:null});render(<Harness/>);
  const checklist=screen.getByRole('complementary',{name:'Listing checklist'});await waitFor(()=>expect(within(checklist).getByRole('button',{name:'Next: Describe and price →'})).toBeTruthy());expect(screen.getByText('Add at least one tag in Describe and price, then save.')).toBeTruthy();
 });
 it('shows publication and start another from the lifted publication read',async()=>{
  mocks.review.mockResolvedValue({draft_version:2,source_version:1,missing_fields:[],approval:{id:'a'}});mocks.publication.mockResolvedValue({publication_available:true,publication:{approval_id:'a',slug:'synthetic-sales'}});render(<Harness/>);
  expect((await screen.findByRole('link',{name:'Published: view your listing'})).getAttribute('href')).toBe('/listings/synthetic-sales');const checklist=screen.getByRole('complementary',{name:'Listing checklist'});expect(within(checklist).queryByRole('button',{name:/^Next:/})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Start another listing'}));await waitFor(()=>expect(navigate).toHaveBeenCalledWith('data'));expect(mocks.start).toHaveBeenCalledOnce();expect(mocks.start.mock.calls[0][0]).toMatch(/^[a-f0-9-]{36}$/);expect(mocks.publication).toHaveBeenCalledOnce();
 });
 it('adds account setup above storage and delegates to the unchanged setup bar next action',async()=>{
  mocks.account.mockResolvedValue({seller:{effective_status:'provisioning'},next_action:{capability:'seller',step:'totp_enabled'}});const listener=vi.fn();window.addEventListener('seller-setup:next',listener);render(<Harness/>);
  fireEvent.click(await screen.findByRole('link',{name:'Finish account setup: 2FA'}));expect(listener).toHaveBeenCalledOnce();window.removeEventListener('seller-setup:next',listener);
 });
 it('withdraws approval and publication on a new source, retaining a plain description warning',async()=>{
  mocks.review.mockResolvedValue({draft_version:2,source_version:1,missing_fields:[],approval:{id:'a'}});mocks.publication.mockResolvedValue({publication_available:true,publication:{approval_id:'a',slug:'synthetic-sales'}});render(<Harness/>);await screen.findByRole('link',{name:'Published: view your listing'});
  mocks.review.mockResolvedValue({draft_version:2,source_version:2,missing_fields:[],approval:null});fireEvent.click(screen.getByRole('button',{name:'Save new files'}));await waitFor(()=>expect(screen.queryByRole('link',{name:'Published: view your listing'})).toBeNull());expect(screen.getByText(/Your files changed after this description was written/)).toBeTruthy();
 });
});

function StartProbe(){
 const flow=useListingFlow();
 return <button onClick={()=>flow?.startAnotherListing()}>Replace draft</button>;
}
function GuidedPublicationProbe(){
 const flow=useListingFlow();
 return flow?.review?.approval?<SellerPublication approval={flow.review.approval} active rendered/>:null;
}
it('unblocks preparation only after guided publication recovery succeeds for the current approval',async()=>{
 const row=instrument();
 const approval={id:row.binding.approval_id,draft_id:row.binding.draft_id,draft_version:3,review_hash:hash,render_hash:hash};
 mocks.draft={...(mocks.draft as object),version:3,draft_id:row.binding.draft_id};
 mocks.review.mockResolvedValue({draft_version:3,source_version:1,missing_fields:[],approval});
 mocks.publish.mockRejectedValue(new Error('publish timeout'));
 useAuthStore.setState({token:'native-session'});
 const get=vi.spyOn(nativeClient,'get').mockRejectedValue({isAxiosError:true,response:{status:404,data:{detail:'NOT_FOUND'}}});
 try {
  render(<GuidedListingFlow capabilities={guidedCapabilities} connections={[guidedConnection]} view="publish" navigate={navigate}><GuidedPublicationProbe/></GuidedListingFlow>);
  const prepare=await screen.findByRole('button',{name:'Prepare for publishing'}) as HTMLButtonElement;
  await waitFor(()=>expect(prepare.disabled).toBe(false));
  fireEvent.click(screen.getByRole('button',{name:'Publish this listing'}));
  await screen.findByText(/Publication could not be confirmed/);
  expect(prepare.disabled).toBe(true);
  mocks.publication.mockRejectedValueOnce(new Error('recovery failed'));
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Refresh publication status'})));
  expect(mocks.publication).toHaveBeenCalledTimes(2);
  expect(prepare.disabled).toBe(true);
  let finish!:(value:unknown)=>void;
  mocks.publication.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  fireEvent.click(screen.getByRole('button',{name:'Refresh publication status'}));
  await waitFor(()=>expect(mocks.publication).toHaveBeenCalledTimes(3));
  expect(prepare.disabled).toBe(true);
  finish({publication_available:true,publication:null});
  await waitFor(()=>expect(prepare.disabled).toBe(false));
 } finally {get.mockRestore();}
});

it('retains the published link while starting and retries the same request identity',async()=>{
 mocks.review.mockResolvedValue({draft_version:2,source_version:1,missing_fields:[],approval:{id:'a'}});
 mocks.publication.mockResolvedValue({publication_available:true,publication:{approval_id:'a',slug:'first'}});
 let reject!:(value:unknown)=>void;
 mocks.start.mockReturnValueOnce(new Promise((_,fail)=>{reject=fail;}));
 render(<Harness/>);
 await screen.findByRole('link',{name:'Published: view your listing'});
 const button=screen.getByRole('button',{name:'Start another listing'}) as HTMLButtonElement;
 fireEvent.click(button);fireEvent.click(button);
 expect(button.disabled).toBe(true);expect(mocks.start).toHaveBeenCalledOnce();
 expect(screen.getByRole('link',{name:'Published: view your listing'})).toBeTruthy();
 await act(async()=>reject({response:{data:{detail:{unexpected:'object'}}}}));
 expect(screen.getByRole('alert').textContent).toContain("We couldn't start a new listing. Refresh and try again.");
 expect(screen.getByRole('alert').textContent).not.toMatch(/\{|\[object Object\]/);
 fireEvent.click(screen.getByRole('button',{name:'Retry'}));
 await waitFor(()=>expect(navigate).toHaveBeenCalledWith('data'));
 expect(mocks.start.mock.calls[1][0]).toBe(mocks.start.mock.calls[0][0]);
});
it('shows customer guidance for a draft already in progress',async()=>{
 const message='You already have a listing in progress. Finish or discard it first.';
 mocks.review.mockResolvedValue({draft_version:2,source_version:1,missing_fields:[],approval:{id:'a'}});
 mocks.publication.mockResolvedValue({publication_available:true,publication:{approval_id:'a',slug:'first'}});
 mocks.start.mockRejectedValueOnce({response:{data:{detail:{code:'DRAFT_IN_PROGRESS',message}}}});
 render(<Harness/>);await screen.findByRole('link',{name:'Published: view your listing'});
 fireEvent.click(screen.getByRole('button',{name:'Start another listing'}));
 expect((await screen.findByRole('alert')).textContent).toBe('You already have a listing draft in progress. Open Seller Workspace to finish it before starting another. Retry');expect(navigate).not.toHaveBeenCalled();
});
