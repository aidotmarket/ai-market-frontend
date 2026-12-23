// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,it,expect,vi} from 'vitest';
import {useState} from 'react';
import {AxiosError} from 'axios';
import type {WorkspaceView} from './WorkspaceOverview';
import SavedListingEditor from './SavedListingEditor';
import SavedLicenseStep from './SavedLicenseStep';
import SellerReview from './SellerReview';
import {GuidedListingFlow,useListingFlow} from './GuidedListingFlow';
import {SellerListingDraftProvider,resetSellerListingDraftOwnerForTests} from './SellerListingDraftStore';
import {categoryRows,guidedCapabilities,guidedConnection,emptyGuidedDraft} from '@/tests/guidedListingFixture';
import {createStandardSelection} from '@/api/listingLicenses';
const mocks=vi.hoisted(()=>({get:vi.fn(),draft:vi.fn(),save:vi.fn(),review:vi.fn()}));
vi.mock('@/api/client', async original => ({ ...await original<typeof import('@/api/client')>(), api: { get: mocks.get } }));
vi.mock('@/api/sellerListingDraft',()=>({readListingDraft:mocks.draft,saveListingDraft:mocks.save}));
vi.mock('@/api/sellerListingReview',async original=>({...await original<typeof import('@/api/sellerListingReview')>(),readListingReview:mocks.review}));
vi.mock('@/api/capabilities',()=>({getCapabilities:vi.fn().mockResolvedValue({})}));
vi.mock('@/api/sellerLegalIdentity',async original=>({...await original<typeof import('@/api/sellerLegalIdentity')>(),getSellerLegalIdentity:vi.fn().mockResolvedValue({status:'known',source:'stripe_connect',legal_name:'Synthetic Seller',jurisdiction:'ES',version:1})}));
const source={version:1,connection_current:true,content:{connection_id:guidedConnection.id,connection_version:1,objects:[],version_mode:'current' as const}};
const draft={version:1,updated_at:'now',content:{...emptyGuidedDraft,title:'Sales',description:'Sales description',description_source_version:1,category:'financial-data',tags:'sales',price:'25',license_selection:{...createStandardSelection(),seller_acceptance:{signer_name:'Sam',signer_title:'Owner',authority_confirmed:true}}}};
function Probe(){const flow=useListingFlow()!;return <><SellerReview active enabled/><output data-testid="completion">{flow.steps[3].state}</output></>;}
const navigate = vi.fn();
function start(){render(<SellerListingDraftProvider enabled sampleCapability={false}><GuidedListingFlow capabilities={guidedCapabilities} connections={[guidedConnection]} view="review" navigate={navigate}><Probe/></GuidedListingFlow></SellerListingDraftProvider>);}
async function readyApproval(){
 await screen.findByRole('button',{name:'Approve this review'});fireEvent.load(screen.getByTitle('Saved original seller review'));screen.getAllByRole('checkbox').forEach(box=>fireEvent.click(box));
 await waitFor(()=>expect((screen.getByRole('button',{name:'Approve this review'}) as HTMLButtonElement).disabled).toBe(false));
}
beforeEach(()=>{let id=0;vi.spyOn(globalThis.crypto,'randomUUID').mockImplementation(()=>`00000000-0000-4000-8000-${String(++id).padStart(12,'0')}`);vi.stubGlobal('fetch',vi.fn(()=>{throw new Error('Unexpected network request');}));resetSellerListingDraftOwnerForTests();mocks.get.mockImplementation(async url=>({data:url.endsWith('categories')?categoryRows:{source,current_draft_id:null}}));mocks.draft.mockResolvedValue(draft);mocks.review.mockResolvedValue({approval_available:true,review_hash:'r',render_hash:'r',rendered_html:'<p>Saved listing</p>',confirmation_statements:{},draft_version:1,source_version:1,missing_fields:[],approval:null});});
afterEach(()=>{cleanup();vi.clearAllMocks();vi.restoreAllMocks();vi.unstubAllGlobals();});
it('reloads an externally changed source and draft on Review refresh and blocks a stale description',async()=>{
 start();await readyApproval();expect(screen.getByTestId('completion').textContent).toBe('done');
 let finishSource!:(value:unknown)=>void;
 mocks.get.mockImplementation(url=>url.endsWith('categories')?Promise.resolve({data:categoryRows}):new Promise(resolve=>{finishSource=resolve;}));
 mocks.draft.mockResolvedValue({...draft,version:2});mocks.review.mockResolvedValue({approval_available:true,review_hash:'r',render_hash:'r',rendered_html:'<p>Saved listing</p>',confirmation_statements:{},draft_version:2,source_version:2,missing_fields:[],approval:null});
 fireEvent.click(screen.getByRole('button',{name:'Refresh saved review'}));
 await waitFor(()=>expect(screen.getAllByText(/The saved review changed elsewhere/).length).toBeGreaterThan(0));expect(screen.queryByRole('button',{name:'Approve this review'})).toBeNull();
 const status = screen.getByText('The saved review changed elsewhere. Reloading your saved files and draft…');
 expect(status.getAttribute('role')).toBe('status');
 expect(status.textContent).toBe('The saved review changed elsewhere. Reloading your saved files and draft…');
 expect(status.querySelector('button')).toBeNull();
 expect(screen.queryByRole('alert')).toBeNull();
 expect(screen.queryByRole('button',{name:'Retry review'})).toBeNull();
 await waitFor(()=>expect(finishSource).toBeTruthy());finishSource({data:{source:{...source,version:2},current_draft_id:null}});
 await waitFor(()=>expect(screen.getAllByText(/Your files changed after this description/).length).toBeGreaterThan(0));expect(screen.getByTestId('completion').textContent).not.toBe('done');expect(mocks.draft).toHaveBeenCalledTimes(2);expect(mocks.save).not.toHaveBeenCalled();
});
it('withdraws step 4 for a refreshed missing-fields refusal after an external draft change',async()=>{
 start();await readyApproval();expect(screen.getByTestId('completion').textContent).toBe('done');
 mocks.draft.mockResolvedValue({...draft,version:2});mocks.review.mockResolvedValue({approval_available:true,review_hash:'r',render_hash:'r',rendered_html:'<p>Saved listing</p>',confirmation_statements:{},draft_version:2,source_version:1,missing_fields:['tags'],approval:null});
 fireEvent.click(screen.getByRole('button',{name:'Refresh saved review'}));
 await waitFor(()=>expect(screen.getAllByText('Add at least one tag in Describe and price, then save.').length).toBeGreaterThan(0));expect(screen.getByTestId('completion').textContent).not.toBe('done');expect(screen.queryByRole('button',{name:'Approve this review'})).toBeNull();expect(mocks.draft).toHaveBeenCalledTimes(2);
});
it.each([{},[{slug:'x'}],[{slug:1,name:'Invalid'}]])('routes invalid category response %j through read recovery',async data=>{
 mocks.get.mockImplementation(async url=>({data:url.endsWith('categories')?data:{source,current_draft_id:null}}));start();await screen.findByText(/Your saved files and category list could not be loaded/);expect(screen.getByTestId('completion').textContent).not.toBe('done');expect(mocks.save).not.toHaveBeenCalled();
});
it('keeps a pre-stamp existing approval visible without saving while step 4 asks for confirmation',async()=>{
 mocks.draft.mockResolvedValue({...draft,content:{...draft.content,description_source_version:null}});
 mocks.review.mockResolvedValue({approval_available:true,review_hash:'r',render_hash:'r',rendered_html:'<p>Saved listing</p>',confirmation_statements:{},draft_version:1,source_version:1,missing_fields:[],approval:{id:'existing'}});
 start();await screen.findByText('Review approved and saved.');expect(screen.getByTestId('completion').textContent).not.toBe('done');expect(screen.getAllByText(/Your files changed after this description/).length).toBeGreaterThan(0);expect(mocks.save).not.toHaveBeenCalled();
});
it('keeps approval blocked with a recovery reason when authoritative reload fails',async()=>{
 start();await readyApproval();expect(screen.getByTestId('completion').textContent).toBe('done');
 mocks.review.mockResolvedValue({approval_available:true,review_hash:'r2',render_hash:'r2',rendered_html:'<p>Saved listing</p>',confirmation_statements:{},draft_version:2,source_version:2,missing_fields:[],approval:null});mocks.get.mockRejectedValue(new Error('offline'));
 fireEvent.click(screen.getByRole('button',{name:'Refresh saved review'}));await waitFor(()=>expect(screen.getAllByText(/We couldn't load your saved review/).length).toBeGreaterThan(0));expect(screen.getByTestId('completion').textContent).not.toBe('done');expect(screen.queryByRole('button',{name:'Approve this review'})).toBeNull();expect(mocks.save).not.toHaveBeenCalled();
 expect(screen.queryByRole('button',{name:'Choose files'})).toBeNull();
 expect(screen.getByRole('button',{name:'Retry review'})).toBeTruthy();
});

function MountedEditorFlow({withLicense=false}:{withLicense?:boolean}){
 const [view,setView]=useState<WorkspaceView>('listing');
 return <SellerListingDraftProvider enabled sampleCapability={false}><GuidedListingFlow capabilities={guidedCapabilities} connections={[guidedConnection]} view={view} navigate={setView}>
  <div hidden={view!=='listing'}><SavedListingEditor active={view==='listing'}/></div>
  {withLicense&&<div hidden={view!=='license'}><SavedLicenseStep/></div>}
  <div hidden={view!=='review'}><SellerReview active={view==='review'} enabled/></div>
 </GuidedListingFlow></SellerListingDraftProvider>;
}
it('advances a dirty mounted editor baseline after saving a licence without losing either edit',async()=>{
 mocks.draft.mockResolvedValue({...draft,content:{...draft.content,license_selection:{...draft.content.license_selection,identity_version:1}}});
 let version=1;
 mocks.save.mockImplementation(async(content,expectedVersion)=>{
  if(expectedVersion!==version)throw new AxiosError('Conflict',undefined,undefined,undefined,{status:409,data:{},headers:{},statusText:'Conflict',config:{} as never});
  const saved={version:++version,updated_at:'now',content};
  mocks.draft.mockResolvedValue(saved);
  mocks.review.mockResolvedValue({approval_available:true,review_hash:'r',render_hash:'r',rendered_html:'<p>Saved listing</p>',confirmation_statements:{},draft_version:version,source_version:1,missing_fields:[],approval:null});
  return saved;
 });
 render(<MountedEditorFlow withLicense/>);
 await screen.findByDisplayValue('Sales');
 fireEvent.change(screen.getByLabelText('Title'),{target:{value:'My dirty title'}});
 fireEvent.click(screen.getByRole('button',{name:/3\. Choose a licence/}));
 await screen.findByText('Legal name on the licence: Synthetic Seller (ES)');
 fireEvent.change(screen.getByLabelText('Signer title'),{target:{value:'Director'}});
 fireEvent.click(screen.getByRole('button',{name:'Save licence choice'}));
 await waitFor(()=>expect(mocks.save).toHaveBeenCalledOnce());
 await waitFor(()=>expect(screen.queryByRole('button',{name:'Save licence choice'})).toBeNull());
 expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({title:'Sales',license_selection:expect.objectContaining({seller_acceptance:expect.objectContaining({signer_title:'Director'})})}),1,expect.any(String));
 fireEvent.click(screen.getByRole('button',{name:/4\. Describe and price/}));
 expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('My dirty title');
 fireEvent.click(screen.getByRole('button',{name:'Save private draft'}));
 await waitFor(()=>expect(mocks.save).toHaveBeenCalledTimes(2));
 expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({title:'My dirty title',license_selection:mocks.save.mock.calls[0][0].license_selection}),2,expect.any(String));
 await waitFor(()=>expect(screen.queryByRole('button',{name:'Save private draft'})).toBeNull());
 expect(version).toBe(3);
});
async function refreshExternalTitle(){
 mocks.draft.mockResolvedValue({...draft,version:2,content:{...draft.content,title:'New external title'}});
 mocks.review.mockResolvedValue({approval_available:true,review_hash:'r2',render_hash:'r2',rendered_html:'<p>New external title</p>',confirmation_statements:{},draft_version:2,source_version:1,missing_fields:[],approval:null});
 fireEvent.click(screen.getByRole('button',{name:/5\. Review/}));
 fireEvent.click(await screen.findByRole('button',{name:'Refresh saved review'}));
 await waitFor(()=>expect(mocks.draft).toHaveBeenCalledTimes(2));
 await waitFor(()=>expect(screen.queryByText(/The saved review changed elsewhere/)).toBeNull());
 fireEvent.click(screen.getByRole('button',{name:/4\. Describe and price/}));
}
it('reconciles a pristine mounted editor and its baseline before saving a different field',async()=>{
 let version=2;
 mocks.save.mockImplementation(async content=>{
  const saved={version:++version,updated_at:'now',content};
  mocks.draft.mockResolvedValue(saved);
  mocks.review.mockResolvedValue({approval_available:true,review_hash:`r${version}`,render_hash:`r${version}`,rendered_html:'<p>New external title</p>',confirmation_statements:{},draft_version:version,source_version:1,missing_fields:[],approval:null});
  return saved;
 });
 render(<MountedEditorFlow/>);
 await screen.findByDisplayValue('Sales');
 expect(screen.queryByRole('button',{name:'Save private draft'})).toBeNull();
 await refreshExternalTitle();
 await screen.findByDisplayValue('New external title');
 expect(screen.queryByRole('button',{name:'Save private draft'})).toBeNull();
 fireEvent.change(screen.getByLabelText('Your price (USD)'),{target:{value:'30'}});
 fireEvent.click(screen.getByRole('button',{name:'Save private draft'}));
 await waitFor(()=>expect(mocks.save).toHaveBeenCalledOnce());
 expect(mocks.save).toHaveBeenNthCalledWith(1,expect.objectContaining({title:'New external title',price:'30'}),2,expect.any(String));
 // The save button also disappears while it says Saving draft. Wait for the
 // committed saved snapshot, which advances the baseline to version 3.
 await waitFor(()=>{
  expect(screen.getByText(/^Draft saved to your account\./)).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Saving draft…'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Save private draft'})).toBeNull();
 });
 // A successful save advances the editor baseline for its next edit as well.
 fireEvent.change(screen.getByLabelText('Your price (USD)'),{target:{value:'35'}});
 fireEvent.click(screen.getByRole('button',{name:'Save private draft'}));
 await waitFor(()=>expect(mocks.save).toHaveBeenCalledTimes(2));
 expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({title:'New external title',price:'35'}),3,expect.any(String));
});
it('keeps dirty mounted edits on their original baseline and conflicts instead of overwriting an external title',async()=>{
 let saved={...draft,version:2,content:{...draft.content,title:'New external title'}};
 mocks.save.mockImplementation(async(content,version)=>{
  if(version!==saved.version)throw new AxiosError('Conflict',undefined,undefined,undefined,{status:409,data:{},headers:{},statusText:'Conflict',config:{} as never});
  saved={...saved,version:version+1,content};return saved;
 });
 render(<MountedEditorFlow/>);
 await screen.findByDisplayValue('Sales');
 fireEvent.change(screen.getByLabelText('Your price (USD)'),{target:{value:'30'}});
 await refreshExternalTitle();
 expect((screen.getByLabelText('Title') as HTMLTextAreaElement).value).toBe('Sales');
 expect((screen.getByLabelText('Your price (USD)') as HTMLInputElement).value).toBe('30');
 fireEvent.click(screen.getByRole('button',{name:'Remove tag sales'}));
 fireEvent.change(screen.getByLabelText('Tags'),{target:{value:'edited tags'}});
 fireEvent.click(screen.getByRole('button',{name:'Save private draft'}));
 await screen.findByText(/This draft was saved elsewhere\. Your edits are still here\./);
 expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({title:'Sales',price:'30',tags:'edited tags'}),1,expect.any(String));
 expect(saved.content.title).toBe('New external title');expect(saved.version).toBe(2);
 expect((screen.getByLabelText('Your price (USD)') as HTMLInputElement).value).toBe('30');
 expect(screen.getByRole('button',{name:'Save private draft'})).toBeTruthy();
});

it.each([
 ['draft_required', 'Save your listing in Describe and price before reviewing it.', false],
 ['source_required', 'Choose and save your files before reviewing the listing.', true],
 ['source_connection_changed', 'Your storage changed since you last saved. Choose your files again, then review.', true],
 ['unknown_private_error', "We couldn't load your saved review. Try again.", false],
])('shows one mapped review failure and the appropriate recovery for %s', async (code, message, files) => {
 mocks.review.mockRejectedValue(new AxiosError('refused',undefined,undefined,undefined,{status:409,data:{detail:{code,message:'private diagnostic'}},headers:{},statusText:'Conflict',config:{} as never}));
 start();
 expect(await screen.findByText(message)).toBeTruthy();
 expect(screen.getAllByText(message)).toHaveLength(1);
 expect(screen.queryByRole('button',{name:'Choose files'})!==null).toBe(files);
 expect(screen.queryByText('private diagnostic')).toBeNull();
 expect(screen.queryByRole('button',{name:'Approve this review'})).toBeNull();
 if(files){expect(screen.queryByRole('button',{name:'Retry review'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Choose files'}));expect(navigate).toHaveBeenCalledWith('data');}
 else expect(screen.getByRole('button',{name:'Retry review'})).toBeTruthy();
});
