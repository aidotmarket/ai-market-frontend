// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {useState} from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {AxiosError,AxiosHeaders,type AxiosAdapter} from 'axios';
import {api} from '@/api/client';
import {nativeClient} from '@/api/connector-seller-settings';
import {EMPTY_LISTING_DRAFT,saveListingDraft,type SavedListingDraft} from '@/api/sellerListingDraft';
import type {SourceRead} from '@/api/sellerListingSource';
import {useAuthStore} from '@/store/auth';
import {categoryRows,guidedCapabilities,guidedConnection,guidedObjects} from '@/tests/guidedListingFixture';
import {SellerListingDraftProvider,resetSellerListingDraftOwnerForTests,useSellerListingDraft} from './SellerListingDraftStore';
import SavedListingEditor from './SavedListingEditor';
import SavedWorkspaceData from './SavedWorkspaceData';
import {GuidedListingFlow} from './GuidedListingFlow';
import SellerReview from './SellerReview';
import {WorkspacePanel} from './WorkspacePanel';
import type {WorkspaceView} from './WorkspaceOverview';
vi.mock('@/api/capabilities',()=>({getCapabilities:vi.fn(async()=>({}))}));

vi.mock('@/api/sellerWorkspace',async original=>({...await original<typeof import('@/api/sellerWorkspace')>(),
  listWorkspaceObjects:vi.fn(async()=>({objects:[...guidedObjects,{...guidedObjects[0],key:'weekly/extra.csv'}],next_cursor:null}))}));
const a='00000000-0000-4000-8000-000000000001';
const b='00000000-0000-4000-8000-000000000002';
const org='00000000-0000-4000-8000-000000000003';
const token=`header.${btoa(JSON.stringify({sub:a,org_id:org,exp:4102444800}))}.signature`;
const originalApiAdapter=api.defaults.adapter,originalNativeAdapter=nativeClient.defaults.adapter;
beforeEach(()=>{useAuthStore.setState({token,user:{id:a} as never});resetSellerListingDraftOwnerForTests();});
afterEach(()=>{cleanup();api.defaults.adapter=originalApiAdapter;nativeClient.defaults.adapter=originalNativeAdapter;vi.restoreAllMocks();});

function backend(){
  // Model bf46896b: pointer precondition precedes creation/mutation, while
  // explicit draft_id alone enters native organization/lineage authorization.
  const drafts=new Map<string,SavedListingDraft & {organization_id:string|null}>();
  const sources=new Map<string,SourceRead>();
  const receipts=new Map<string,{source:SourceRead;current_draft_id:string}>();
  let loseResponse=false;let draftReads=0;
  let beforeSourceRead:((id:string|null)=>void|Promise<void>)|undefined;
  let afterSourceSave:(()=>void)|undefined;
  let readDraft:(()=>Promise<SavedListingDraft|null>)|undefined;
  const sourceReads:Array<string|null>=[];
  const writes:Array<Record<string,unknown>>=[];
  let current:string|null=null;
  const createOrdinary=(id:string)=>{
    const draft={draft_id:id,authority_version_id:null,organization_id:null,version:1,content:{...EMPTY_LISTING_DRAFT},updated_at:''};
    drafts.set(id,draft);current=id;return draft;
  };
  const adapter:AxiosAdapter=async config=>{
    expect(config.headers.get('Authorization')).toBe(`Bearer ${token}`);
    let data:unknown;
    if(config.method==='get'){
      if(config.url?.endsWith('/listing-draft')){draftReads++;data={draft:readDraft?await readDraft():current?drafts.get(current):null};}
      else if(config.url?.endsWith('/categories'))data=categoryRows;
      else if(config.url?.endsWith('/listing-source')){
        const requested=config.params?.draft_id??null;sourceReads.push(requested);
        if(beforeSourceRead)await beforeSourceRead(requested);
        const target=requested??current;
        data={source:target?sources.get(target)??null:null,current_draft_id:current};
      }
      else throw new Error(`Unexpected GET ${config.url}`);
    }else{
      const body=JSON.parse(config.data);writes.push(body);
      if(config.url?.endsWith('/listing-draft')){
        expect(body.draft_id).toBeUndefined();
        if(Object.hasOwn(body,'expected_current_draft_id'))expect(body.expected_current_draft_id).toBe(current);
        const existing=current?drafts.get(current):undefined;
        expect(body.expected_version).toBe(existing?.version??0);
        const row=existing??createOrdinary(a);
        row.version=body.expected_version+1;row.content=body.content;data={draft:row};
      }else if(config.url?.endsWith('/listing-source')){
        const conflict=(code:string,message:string):never=>{throw new AxiosError('conflict','ERR_BAD_REQUEST',config,undefined,
          {status:409,statusText:'Conflict',headers:{},config,data:{detail:{code,message}}});};
        const receipt=receipts.get(body.request_id);
        if(receipt&&receipt.current_draft_id===current&&receipt.source===sources.get(current!))return {data:receipt,status:200,statusText:'OK',headers:{},config};
        if(Object.hasOwn(body,'expected_current_draft_id')&&body.expected_current_draft_id!==current)
          conflict('CURRENT_DRAFT_CHANGED','The current listing draft changed. Reload it before saving again.');
        // Ordinary rows have no organization; an explicit target must fail in
        // this org-scoped session, even if the source version matches.
        if(body.draft_id&&drafts.get(body.draft_id)?.organization_id!==org)
          conflict('NATIVE_DRAFT_FORBIDDEN','Native draft authorization failed.');
        const existing=current?sources.get(current):undefined;
        expect(body.expected_version).toBe(existing?.version??0);
        if(!current)createOrdinary(a);
        const source={version:(existing?.version??0)+1,content:body.content,connection_current:true};
        sources.set(current!,source);
        receipts.set(body.request_id,{source,current_draft_id:current!});
        afterSourceSave?.();data={source,current_draft_id:current};
        if(loseResponse){loseResponse=false;throw new Error("lost response");}
      }else throw new Error(`Unexpected write ${config.url}`);
    }
    return {data,status:200,statusText:'OK',headers:{},config};
  };
  api.defaults.adapter=adapter;nativeClient.defaults.adapter=adapter;
  return {drafts,sources,writes,sourceReads,createOrdinary,onSourceSave:(callback:()=>void)=>{afterSourceSave=callback;},onDraftRead:(callback:()=>Promise<SavedListingDraft|null>)=>{readDraft=callback;},onSourceRead:(callback:typeof beforeSourceRead)=>{beforeSourceRead=callback;},get draftReads(){return draftReads;},loseNextResponse:()=>{loseResponse=true;}};
}
function DraftStatus(){const {draft,sampleIndices,selectionSavePending,selectionSaveFailed}=useSellerListingDraft();return <output data-testid="draft-id" data-sample-decision={draft?.content.sample_decision} data-sample-indices={JSON.stringify(sampleIndices)} data-samples-blocked={selectionSavePending||selectionSaveFailed}>{draft?.draft_id??"empty"}</output>;}
function mount(enabled=true,guided=false,sampleCapability=false){
  const editor=<><DraftStatus/><SavedWorkspaceData enabled connections={[guidedConnection]}/></>;
  return render(<SellerListingDraftProvider enabled={enabled} sampleCapability={sampleCapability}>{guided?<GuidedListingFlow capabilities={{...guidedCapabilities,review:{enabled:false,status:'unavailable',reason:'disabled'},listing_licenses:false}} connections={[guidedConnection]} view="data" navigate={vi.fn()}>{editor}</GuidedListingFlow>:editor}</SellerListingDraftProvider>);
}
async function select(){fireEvent.click(await screen.findByRole('checkbox',{name:'Select weekly/sales.csv'}));}
function save(){fireEvent.click(screen.getByRole('button',{name:'Save selected files'}));fireEvent.click(screen.getByRole('button',{name:'Confirm selection'}));}

it('saves an uncontended first selection with an explicit null current-draft precondition',async()=>{
  const model=backend();mount();await select();save();
  await screen.findByText(/File selection saved to your account\./);
  expect(model.writes).toHaveLength(1);
  expect(model.writes[0]).toMatchObject({expected_current_draft_id:null,expected_version:0,request_id:expect.any(String)});
  expect(model.writes[0]).not.toHaveProperty('draft_id');
  expect(model.sources.get(a)?.content.objects).toEqual(guidedObjects.map(({key,etag,size,version_id})=>({key,etag,size,version_id})));
});

it('uses the reloaded draft ID and version for listing saves after source selection creates the draft',async()=>{
  const model=backend();
  render(<SellerListingDraftProvider enabled sampleCapability={false}>
    <DraftStatus/><SavedWorkspaceData enabled connections={[guidedConnection]}/><SavedListingEditor active/>
  </SellerListingDraftProvider>);
  await select();save();
  await waitFor(()=>expect(screen.getByTestId('draft-id').textContent).toBe(a));
  fireEvent.click(await screen.findByRole('checkbox',{name:'Select weekly/extra.csv'}));save();
  await screen.findByText(/File selection saved to your account/);
  expect(model.sources.get(a)?.version).toBe(2);
  expect(model.drafts.get(a)?.version).toBe(1);

  fireEvent.change(screen.getByLabelText('Title'),{target:{value:'First listing edit'}});
  fireEvent.click(screen.getByRole('button',{name:'Save private draft'}));
  await screen.findByText('Draft saved to your account.',{exact:false});
  expect(model.writes).toHaveLength(3);
  expect(model.writes[2]).toMatchObject({expected_current_draft_id:a,expected_version:1});
  expect(model.writes[2]).not.toHaveProperty('draft_id');
  expect(model.drafts.get(a)).toMatchObject({version:2,content:{title:'First listing edit'}});
});

it('handles a draft created after the empty GET without touching it and offers a plain reload action',async()=>{
  const model=backend();mount();await select();
  // This tab has observed no draft. Another tab now creates B, with no source.
  const before=structuredClone(model.createOrdinary(b));save();
  const alert=await screen.findByRole('alert');
  expect(alert.textContent).toContain('Your listing draft changed. Reload the current draft before saving your files again.');
  expect(screen.getByRole('button',{name:'Reload current draft'})).toBeTruthy();
  expect(alert.textContent).not.toMatch(/CURRENT_DRAFT_CHANGED|409|precondition|pointer/);
  expect(model.writes).toHaveLength(1);
  expect(model.writes[0]).toMatchObject({expected_current_draft_id:null,expected_version:0});
  expect(model.drafts.size).toBe(1);expect(model.drafts.get(b)).toEqual(before);
  expect(model.sources.size).toBe(0);
  expect((screen.getByRole('checkbox',{name:'Select weekly/sales.csv'}) as HTMLInputElement).checked).toBe(true);
});

it('reloads an ordinary draft created without an organization and saves its source in an org-scoped session',async()=>{
  const model=backend();
  // Exercise the ordinary workspace save, then load its returned ID afresh.
  await saveListingDraft({...EMPTY_LISTING_DRAFT,title:'Ordinary listing'},0,crypto.randomUUID());
  expect(model.drafts.get(a)?.organization_id).toBeNull();
  mount();await select();save();
  await screen.findByText(/File selection saved to your account\./);
  await waitFor(()=>expect(model.sources.get(a)?.version).toBe(1));
  expect(model.writes).toHaveLength(2);
  expect(model.writes[1]).toMatchObject({expected_current_draft_id:a,expected_version:0});
  expect(model.writes[1]).not.toHaveProperty('draft_id');
  expect(model.drafts.get(a)?.content.title).toBe('Ordinary listing');
});

it.each([{enabled:true,guided:false},{enabled:true,guided:true},{enabled:false,guided:false},{enabled:false,guided:true}])('saves two successive selections from empty: %j',async({enabled,guided})=>{
  const model=backend();mount(enabled,guided);await select();save();
  await screen.findByText(/File selection saved to your account/);
  if(enabled)expect(model.draftReads).toBeGreaterThan(1);else expect(model.draftReads).toBe(0);
  fireEvent.click(await screen.findByRole('checkbox',{name:'Select weekly/extra.csv'}));save();
  await waitFor(()=>expect(model.sources.get(a)?.version).toBe(2));
  expect(model.writes.map(write=>write.expected_current_draft_id)).toEqual([null,a]);
});

it.each([{replacement:false,hasSource:false},{replacement:true,hasSource:false},{replacement:false,hasSource:true},{replacement:true,hasSource:true}])('uses the source pointer with drafts off: %j',async({replacement,hasSource})=>{
  const model=backend();model.createOrdinary(a);
  if(hasSource)model.sources.set(a,{version:1,connection_current:true,content:{connection_id:guidedConnection.id,connection_version:1,version_mode:'current',objects:guidedObjects}});
  mount(false);
  if(hasSource)fireEvent.click(await screen.findByRole('checkbox',{name:'Select weekly/extra.csv'}));else await select();
  expect(model.draftReads).toBe(0);
  const before=replacement?structuredClone(model.createOrdinary(b)):null;
  save();
  if(replacement){await screen.findByRole('button',{name:'Reload current draft'});expect(model.drafts.get(b)).toEqual(before);expect(model.sources.has(b)).toBe(false);expect(model.sources.get(a)?.version).toBe(hasSource?1:undefined);}
  else {await screen.findByText(/File selection saved to your account/);expect(model.sources.get(a)?.version).toBe(hasSource?2:1);}
  expect(model.writes[0].expected_current_draft_id).toBe(a);
});

it('retries a committed first save after a lost response with exactly the same body',async()=>{
  const model=backend();model.loseNextResponse();mount();await select();save();
  await screen.findByText(/Saving could not be confirmed/);save();
  await screen.findByText(/File selection saved to your account/);
  expect(model.writes).toHaveLength(2);expect(model.writes[1]).toEqual(model.writes[0]);
  expect(model.sources.get(a)?.version).toBe(1);
});


it.each([{guided:false,hasSource:false},{guided:true,hasSource:false},{guided:false,hasSource:true},{guided:true,hasSource:true}])('blocks A source with B current until the seller reloads and reviews B: %j',async({guided,hasSource})=>{
  const model=backend();model.createOrdinary(a);
  const bSource:SourceRead={version:1,connection_current:true,content:{connection_id:guidedConnection.id,connection_version:1,version_mode:'current',objects:[{...guidedObjects[0],key:'weekly/extra.csv'}]}};
  let before:SavedListingDraft|undefined;
  model.onSourceRead(id=>{if(id===a){before=structuredClone(model.createOrdinary(b));if(hasSource)model.sources.set(b,bSource);}});
  mount(true,guided);
  await screen.findByRole('button',{name:'Reload current draft'});
  expect(screen.getByRole('alert').textContent).toContain('Your listing draft changed.');
  expect(screen.queryByRole('button',{name:'Confirm selection'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Save selected files'})).toBeNull();
  expect(model.sourceReads).toContain(a);expect(model.writes).toHaveLength(0);
  expect(model.sources.has(a)).toBe(false);expect(model.sources.get(b)).toEqual(hasSource?bSource:undefined);expect(model.drafts.get(b)).toEqual(before);
  fireEvent.click(screen.getByRole('button',{name:'Reload current draft'}));
  await waitFor(()=>expect(screen.getByTestId('draft-id').textContent).toBe(b));
  const extra=await screen.findByRole('checkbox',{name:'Select weekly/extra.csv'});
  expect((extra as HTMLInputElement).checked).toBe(hasSource);
  expect((screen.getByRole('checkbox',{name:'Select weekly/sales.csv'}) as HTMLInputElement).checked).toBe(false);
  expect(model.sourceReads).toContain(b);expect(model.writes).toHaveLength(0);expect(model.sources.get(b)).toEqual(hasSource?bSource:undefined);
  await select();save();
  await waitFor(()=>expect(model.sources.get(b)?.version).toBe(hasSource?2:1));
  expect(model.writes).toHaveLength(1);expect(model.writes[0]).toMatchObject({expected_current_draft_id:b,expected_version:hasSource?1:0});
  expect(model.writes[0]).not.toHaveProperty('draft_id');
});

it.each([false,true])('saves normally when the loaded draft and source pointer agree: guided=%s',async guided=>{
  const model=backend();model.createOrdinary(a);mount(true,guided);await select();save();
  await waitFor(()=>expect(model.sources.get(a)?.version).toBe(1));
  expect(model.writes).toHaveLength(1);expect(model.writes[0]).toMatchObject({expected_current_draft_id:a,expected_version:0});
});


it.each([false,true])('fences A while the successful PUT reports B and the draft reload is pending: guided=%s',async guided=>{
  const model=backend();model.createOrdinary(a);mount(true,guided);await select();
  let finishReload!:(draft:SavedListingDraft)=>void;
  let replacement!:SavedListingDraft;
  model.onSourceSave(()=>{
    replacement=model.createOrdinary(b);
    model.onDraftRead(()=>new Promise(resolve=>{finishReload=resolve;}));
  });
  save();
  await screen.findByRole('button',{name:'Reload current draft'});
  expect(screen.queryByRole('checkbox',{name:'Select weekly/sales.csv'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Confirm selection'})).toBeNull();
  expect(model.writes).toHaveLength(1);expect(model.sources.has(b)).toBe(false);
  model.onDraftRead(async()=>replacement);
  finishReload(replacement);
  const sales=await screen.findByRole('checkbox',{name:'Select weekly/sales.csv'});
  expect((sales as HTMLInputElement).checked).toBe(false);
  expect(screen.getByTestId('draft-id').textContent).toBe(b);
  expect(model.sourceReads).toContain(b);expect(model.sources.has(b)).toBe(false);expect(model.writes).toHaveLength(1);
});


it.each([false,true])('preserves B samples with zero writes through disagreement and reload: guided=%s',async guided=>{
  const model=backend();const original=model.createOrdinary(a);
  original.content={...original.content,sample_decision:'member_files',sample_object_indices:[0]};
  const bSource:SourceRead={version:7,connection_current:true,content:{connection_id:guidedConnection.id,connection_version:1,version_mode:'current',objects:[{...guidedObjects[0],key:'weekly/extra.csv'},...guidedObjects]}};
  let replacement!:SavedListingDraft;
  model.onSourceRead(id=>{
    if(id===a){
      const next=model.createOrdinary(b);
      next.content={...next.content,sample_decision:'member_files',sample_object_indices:[1]};
      replacement=structuredClone(next);
      model.sources.set(a,{version:1,connection_current:true,content:{connection_id:guidedConnection.id,connection_version:1,version_mode:'current',objects:guidedObjects}});
      model.sources.set(b,bSource);
    }
  });
  mount(true,guided,true);
  await screen.findByRole('button',{name:'Reload current draft'});
  expect(model.writes).toHaveLength(0);expect(model.drafts.get(b)).toEqual(replacement);expect(model.sources.get(b)).toEqual(bSource);
  fireEvent.click(screen.getByRole('button',{name:'Reload current draft'}));
  const sample=await screen.findByRole('checkbox',{name:'Offer sales.csv (file 2) as free sample'});
  await waitFor(()=>{
    expect(screen.getByTestId('draft-id').textContent).toBe(b);
    expect(screen.getByTestId('draft-id').getAttribute('data-sample-decision')).toBe('member_files');
    expect(screen.getByTestId('draft-id').getAttribute('data-sample-indices')).toBe('[1]');
    expect(screen.getByTestId('draft-id').getAttribute('data-samples-blocked')).toBe('false');
  });
  expect((sample as HTMLInputElement).checked).toBe(true);
  expect(model.sourceReads).toContain(b);expect(model.writes).toHaveLength(0);
  expect(model.drafts.get(b)).toEqual(replacement);expect(model.sources.get(b)).toEqual(bSource);
  expect(model.drafts.get(a)).toEqual(original);
});

const sampleSuccess='Uploaded and saved for review.';
const reviewFailure="We couldn't load your saved review. Try again.";
const sampleSourceLost='Your saved file selection changed or is no longer available.';
const sampleSourceCheckFailed='We could not check your saved file selection. Choose the local file again to retry.';

function sampleRefusal(status:number,detail:string){
  const config={headers:new AxiosHeaders()};
  return new AxiosError(detail,'ERR_BAD_REQUEST',config,undefined,
    {status,statusText:'Refused',headers:{},config,data:{detail}});
}

function SampleFlow(){
  const [view,setView]=useState<WorkspaceView>('data');
  return <SellerListingDraftProvider enabled sampleCapability>
    <GuidedListingFlow capabilities={{...guidedCapabilities,listing_licenses:false}} connections={[guidedConnection]} view={view} navigate={setView}>
      <WorkspacePanel active={view==='data'}><SavedWorkspaceData enabled connections={[guidedConnection]}/></WorkspacePanel>
      <WorkspacePanel active={view==='review'}><SellerReview active={view==='review'} enabled/></WorkspacePanel>
    </GuidedListingFlow>
  </SellerListingDraftProvider>;
}

function sampleBackend(){
  const model=backend();
  const baseAdapter=api.defaults.adapter as AxiosAdapter;
  const uploads=vi.fn<(index:number)=>Promise<void>>().mockResolvedValue(undefined);
  const readReview=vi.fn();
  const beforePut=vi.fn();
  const uploadPath=/\/samples\/(\d+)$/;
  api.defaults.adapter=async config=>{
    const upload=uploadPath.exec(config.url??'');
    let data:unknown;
    if(upload){
      const index=Number(upload[1]);
      const total=guidedObjects[0].size;
      config.onUploadProgress?.({loaded:total/2,total,bytes:total/2,lengthComputable:true,upload:true});
      await uploads(index);
      if(!model.sources.get(a)||!config.url?.includes('/'+model.sources.get(a)?.version+'/samples/')){
        throw sampleRefusal(404,'Sample source not found');
      }
      data={index,size:guidedObjects[0].size,sha256:'a'.repeat(64),binding:'size_only'};
    }else if(config.url?.endsWith('/listing-draft')&&config.method==='put'){
      const body=JSON.parse(config.data);
      await beforePut(body);
      return baseAdapter(config);
    }else if(config.url?.endsWith('/listing-review')){
      readReview(config.params?.draft_id);
      throw sampleRefusal(503,'Review unavailable');
    }else return baseAdapter(config);
    return {data,status:200,statusText:'OK',headers:{},config};
  };
  return Object.assign(model,{uploads,readReview,beforePut});
}

async function saveTwoFiles(){
  await select();
  fireEvent.click(screen.getByRole('checkbox',{name:'Select weekly/extra.csv'}));
  save();
  await screen.findByText(/File selection saved to your account/);
}

const rowFor=(name:string)=>within(screen.getByRole('row',{name:new RegExp('weekly/'+name)}));
const sampleChoice=(name:string)=>rowFor(name).getByRole<HTMLInputElement>('checkbox',{name:/as free sample/});
const sampleInput=(name:string)=>rowFor(name).getByLabelText<HTMLInputElement>(/Upload sample/);
const uploadCopy=(name:string)=>fireEvent.change(sampleInput(name),
  {target:{files:[new File([new Uint8Array(guidedObjects[0].size)],name)]}});

it('shows staged, uploading, saving and verified feedback on a fresh draft, then preserves choices on remount',async()=>{
  const model=sampleBackend();
  const fresh=render(<SampleFlow/>);
  await saveTwoFiles();
  await waitFor(()=>expect(model.readReview).toHaveBeenCalledWith(a));
  expect(screen.queryByText(reviewFailure)).toBeNull();

  fireEvent.click(sampleChoice('sales.csv'));
  fireEvent.click(sampleChoice('extra.csv'));
  const first=rowFor('sales.csv');
  expect(first.getByText('Selected. Upload a local copy to save this choice.')).toBeTruthy();
  expect(model.beforePut).not.toHaveBeenCalled();
  let finishUpload!:()=>void;
  let finishSave!:()=>void;
  model.uploads.mockImplementationOnce(()=>new Promise<void>(resolve=>{finishUpload=resolve;}));
  model.beforePut.mockImplementationOnce(()=>new Promise<void>(resolve=>{finishSave=resolve;}));

  uploadCopy('sales.csv');
  await first.findByText('Uploading sample…');
  await waitFor(()=>expect(first.getByRole('progressbar').getAttribute('value')).toBe('50'));
  await waitFor(()=>expect(finishUpload).toBeTypeOf('function'));
  await act(async()=>finishUpload());
  await first.findByText('Saving sample choice…');
  expect(first.queryByText(sampleSuccess)).toBeNull();
  await waitFor(()=>expect(finishSave).toBeTypeOf('function'));
  await act(async()=>finishSave());
  await first.findByText(sampleSuccess);
  expect(sampleChoice('extra.csv').checked).toBe(true);
  expect(model.beforePut.mock.calls[0][0].content.sample_object_indices).toEqual([0]);
  uploadCopy('extra.csv');
  await rowFor('extra.csv').findByText(sampleSuccess);
  expect(first.getByText(sampleSuccess)).toBeTruthy();
  expect(model.beforePut.mock.calls[1][0].content.sample_object_indices).toEqual([0,1]);

  fresh.unmount();
  resetSellerListingDraftOwnerForTests();
  render(<SampleFlow/>);
  await waitFor(()=>expect(sampleChoice('sales.csv').checked).toBe(true));
  expect(sampleChoice('extra.csv').checked).toBe(true);
  expect(rowFor('sales.csv').getByText('Saved sample choice. Check its status in Review.')).toBeTruthy();
  expect(screen.queryByText(new RegExp(sampleSuccess))).toBeNull();
  expect(screen.queryByText(reviewFailure)).toBeNull();
  const next=within(screen.getByRole('region',{name:'Choose your files'}))
    .getByRole<HTMLButtonElement>('button',{name:/Next: Describe and price/});
  await waitFor(()=>expect(next.disabled).toBe(false));
  uploadCopy('extra.csv');
  await rowFor('extra.csv').findByText(sampleSuccess);
  expect(rowFor('sales.csv').queryByText(sampleSuccess)).toBeNull();
  fireEvent.click(next);
  expect(screen.queryByText(reviewFailure)).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:/5\. Review/}));
  await screen.findByText(reviewFailure);
  const reviewReads=model.readReview.mock.calls.length;
  fireEvent.click(screen.getByRole('button',{name:'Retry review'}));
  await waitFor(()=>expect(model.readReview).toHaveBeenCalledTimes(reviewReads+1));
  await screen.findByText(reviewFailure);
  fireEvent.click(screen.getByRole('button',{name:/2\. Choose your files/}));
  expect(screen.queryByText(reviewFailure)).toBeNull();
  expect(rowFor('extra.csv').getByText(sampleSuccess)).toBeTruthy();
  expect(model.writes).toHaveLength(4);
});

it.each([
  ['preflight pointer mismatch',0,0],
  ['preflight lineage refusal',0,0],
  ['Sample source not found',1,0],
  ['Connection not found',1,0],
  ['queued preflight lineage refusal',1,0],
  ['verification lineage refusal',1,1],
] as const)('clears every confirmed sample on %s and reloads without a stale draft PUT',async(loss,additionalUploads,additionalPuts)=>{
  const model=sampleBackend();
  render(<SampleFlow/>);
  await saveTwoFiles();
  await waitFor(()=>expect(sampleChoice('sales.csv').disabled).toBe(false));
  fireEvent.click(sampleChoice('sales.csv'));
  uploadCopy('sales.csv');
  await rowFor('sales.csv').findByText(sampleSuccess);
  const summary=screen.getByRole('status',{name:'Sample upload summary'});
  expect(summary.textContent).toContain(sampleSuccess);
  const putsBeforeLoss=model.beforePut.mock.calls.length;
  expect(putsBeforeLoss).toBe(1);
  const readsBeforeLoss=model.sourceReads.length;

  const refuseNextSourceRead=()=>{
    model.onSourceRead(id=>{
      model.onSourceRead(()=>{});
      expect(id).toBe(a);
      throw sampleRefusal(404,'Not Found');
    });
  };
  if(loss==='preflight pointer mismatch')model.createOrdinary(b);
  else if(loss==='preflight lineage refusal')refuseNextSourceRead();
  else if(loss==='verification lineage refusal')model.beforePut.mockImplementationOnce(refuseNextSourceRead);
  else model.uploads.mockImplementationOnce(async index=>{
    expect(index).toBe(1);
    expect(model.sourceReads.slice(readsBeforeLoss)).toEqual([a]);
    if(loss==='queued preflight lineage refusal')refuseNextSourceRead();
    else if(loss==='Connection not found')throw sampleRefusal(404,loss);
    else{
      const oldSource=model.sources.get(a)!;
      model.sources.set(a,{...oldSource,version:oldSource.version+1});
    }
  });
  fireEvent.click(sampleChoice('extra.csv'));
  uploadCopy(additionalUploads?'extra.csv':'sales.csv');
  const reload=await screen.findByRole('button',{name:'Reload current draft'});
  expect(screen.getByRole('alert').textContent).toContain(sampleSourceLost);
  expect(rowFor('sales.csv').queryByText(sampleSuccess)).toBeNull();
  expect(rowFor('extra.csv').queryByText(sampleSuccess)).toBeNull();
  expect(summary.textContent).not.toContain(sampleSuccess);
  expect(model.beforePut).toHaveBeenCalledTimes(putsBeforeLoss+additionalPuts);
  expect(model.uploads.mock.calls.map(([index])=>index)).toEqual(additionalUploads?[0,1]:[0]);

  const readsBeforeReload=model.sourceReads.length;
  const draftReadsBeforeReload=model.draftReads;
  fireEvent.click(reload);
  const reloadedDraft=loss==='preflight pointer mismatch'?b:a;
  await waitFor(()=>expect(model.sourceReads.slice(readsBeforeReload)).toContain(reloadedDraft));
  if(reloadedDraft===a)await waitFor(()=>expect(sampleChoice('sales.csv').disabled).toBe(false));
  else expect((await screen.findByRole<HTMLInputElement>('checkbox',{name:'Select weekly/sales.csv'})).checked).toBe(false);
  expect(screen.queryByRole('button',{name:'Reload current draft'})).toBeNull();
  expect(model.draftReads).toBeGreaterThan(draftReadsBeforeReload);
  expect(model.beforePut).toHaveBeenCalledTimes(putsBeforeLoss+additionalPuts);
  expect(screen.queryByText(new RegExp(sampleSuccess))).toBeNull();
});

it.each(['disabled upload','unavailable preflight','preflight network failure'] as const)('keeps earlier confirmation after %s',async failure=>{
  const model=sampleBackend();
  render(<SampleFlow/>);
  await saveTwoFiles();
  await waitFor(()=>expect(sampleChoice('sales.csv').disabled).toBe(false));
  fireEvent.click(sampleChoice('sales.csv'));
  uploadCopy('sales.csv');
  await rowFor('sales.csv').findByText(sampleSuccess);

  const disabled=failure==='disabled upload';
  if(disabled)model.uploads.mockRejectedValueOnce(sampleRefusal(404,'Not Found'));
  else model.onSourceRead(()=>{
    throw failure==='unavailable preflight'?sampleRefusal(503,'Saved source selection could not be loaded')
      :new AxiosError('Network Error','ERR_NETWORK');
  });
  fireEvent.click(sampleChoice('extra.csv'));
  uploadCopy('extra.csv');
  await screen.findByText(disabled?/Sample uploads are not enabled here yet/:sampleSourceCheckFailed);
  expect(rowFor('sales.csv').getByText(sampleSuccess)).toBeTruthy();
  expect(screen.getByRole('status',{name:'Sample upload summary'}).textContent).toContain(sampleSuccess);
  expect(screen.queryByText(new RegExp(sampleSourceLost))).toBeNull();
  expect(screen.queryByRole('button',{name:'Reload current draft'})).toBeNull();
  expect(model.beforePut).toHaveBeenCalledTimes(1);
  expect(model.uploads.mock.calls.map(([index])=>index)).toEqual(disabled?[0,1]:[0]);
});

it.each([
  ['503',()=>sampleRefusal(503,'Saved source selection could not be loaded')],
  ['network failure',()=>new AxiosError('Network Error','ERR_NETWORK')],
] as const)('keeps a confirmed sample and a staged choice when replacement preflight fails with %s',async(_failure,sourceError)=>{
  const model=sampleBackend();
  render(<SampleFlow/>);
  await saveTwoFiles();
  await waitFor(()=>expect(sampleChoice('sales.csv').disabled).toBe(false));
  fireEvent.click(sampleChoice('sales.csv'));
  uploadCopy('sales.csv');
  const first=rowFor('sales.csv');
  await first.findByText(sampleSuccess);
  fireEvent.click(sampleChoice('extra.csv'));
  const reviewReads=model.readReview.mock.calls.length;
  const consoleError=vi.spyOn(console,'error');

  let rejectCheck!:(error:Error)=>void;
  model.onSourceRead(id=>{
    expect(id).toBe(a);
    model.onSourceRead(undefined);
    return new Promise<void>((_resolve,reject)=>{rejectCheck=reject;});
  });
  uploadCopy('sales.csv');
  await waitFor(()=>expect(rejectCheck).toBeTypeOf('function'));
  expect(first.getByText('Checking saved file selection…')).toBeTruthy();
  expect(first.queryByRole('progressbar')).toBeNull();
  expect(sampleChoice('extra.csv').disabled).toBe(true);
  expect(sampleInput('extra.csv').disabled).toBe(true);
  await act(async()=>rejectCheck(sourceError()));

  expect((await screen.findByRole('alert')).textContent).toBe(sampleSourceCheckFailed);
  expect(first.getByText(sampleSuccess)).toBeTruthy();
  expect(first.getByText('Replace uploaded copy')).toBeTruthy();
  expect(sampleChoice('sales.csv').checked).toBe(true);
  expect(sampleChoice('extra.csv').checked).toBe(true);
  expect(sampleChoice('extra.csv').disabled).toBe(false);
  expect(sampleInput('extra.csv').disabled).toBe(false);
  expect(screen.queryByRole('button',{name:'Reload current draft'})).toBeNull();
  expect(consoleError.mock.calls.some(([message])=>message==='Sample upload failed')).toBe(false);
  expect(model.uploads.mock.calls.map(([index])=>index)).toEqual([0]);
  expect(model.beforePut).toHaveBeenCalledTimes(1);
  expect(model.drafts.get(a)?.content.sample_object_indices).toEqual([0]);
  fireEvent.click(sampleChoice('extra.csv'));
  expect(sampleChoice('extra.csv').checked).toBe(false);
  expect(model.beforePut).toHaveBeenCalledTimes(1);
  await waitFor(()=>expect(model.readReview.mock.calls.length).toBeGreaterThan(reviewReads));
  fireEvent.click(sampleChoice('extra.csv'));
  uploadCopy('sales.csv');
  await waitFor(()=>expect(model.beforePut).toHaveBeenCalledTimes(2));
  await waitFor(()=>expect(first.getByText(sampleSuccess)).toBeTruthy());
  expect(sampleChoice('extra.csv').checked).toBe(true);
  uploadCopy('extra.csv');
  await rowFor('extra.csv').findByText(sampleSuccess);
  expect(model.uploads.mock.calls.map(([index])=>index)).toEqual([0,0,1]);
  expect(model.drafts.get(a)?.content.sample_object_indices).toEqual([0,1]);
});

it('keeps a lost sample read-back uncertain and lets the seller clear it without saving another staged choice',async()=>{
  const model=sampleBackend();
  render(<SampleFlow/>);
  await saveTwoFiles();
  await waitFor(()=>expect(sampleChoice('sales.csv').disabled).toBe(false));
  fireEvent.click(sampleChoice('sales.csv'));
  fireEvent.click(sampleChoice('extra.csv'));
  model.beforePut.mockImplementationOnce(()=>{
    let loseRead=true;
    model.onDraftRead(async()=>{
      if(loseRead){loseRead=false;throw new Error('Read-back lost');}
      return model.drafts.get(a)!;
    });
  });
  uploadCopy('sales.csv');
  await rowFor('sales.csv').findByText('Sample outcome uncertain.');
  expect(screen.queryByText(new RegExp(sampleSuccess))).toBeNull();
  expect(sampleChoice('extra.csv').checked).toBe(true);
  expect(model.drafts.get(a)?.content.sample_object_indices).toEqual([0]);

  model.onSourceRead(()=>{
    model.onSourceRead(undefined);
    throw sampleRefusal(503,'Saved source selection could not be loaded');
  });
  uploadCopy('sales.csv');
  await screen.findByText(sampleSourceCheckFailed);
  expect(rowFor('sales.csv').getByText('Sample outcome uncertain.')).toBeTruthy();
  expect(screen.getByRole('button',{name:'Reload current draft'})).toBeTruthy();
  expect(model.uploads.mock.calls.map(([index])=>index)).toEqual([0]);
  expect(model.beforePut).toHaveBeenCalledTimes(1);

  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'extra.csv'}});
  fireEvent.click(screen.getByRole('button',{name:'Clear pending sample choice'}));
  await waitFor(()=>expect(model.drafts.get(a)?.content.sample_object_indices).toEqual([]));
  await waitFor(()=>expect(sampleChoice('extra.csv').disabled).toBe(false));
  expect(sampleChoice('extra.csv').checked).toBe(true);
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:''}});
  expect(sampleChoice('sales.csv').checked).toBe(false);
  expect(model.beforePut.mock.calls[1][0].expected_version).toBe(2);
});
