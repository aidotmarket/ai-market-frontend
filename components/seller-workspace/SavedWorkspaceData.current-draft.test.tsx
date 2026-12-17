// @vitest-environment jsdom
import {isDeepStrictEqual} from 'node:util';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {AxiosError,type AxiosAdapter} from 'axios';
import {api} from '@/api/client';
import {nativeClient} from '@/api/connector-seller-settings';
import {EMPTY_LISTING_DRAFT,saveListingDraft,type SavedListingDraft} from '@/api/sellerListingDraft';
import type {SourceRead} from '@/api/sellerListingSource';
import {useAuthStore} from '@/store/auth';
import {categoryRows,guidedCapabilities,guidedConnection,guidedObjects} from '@/tests/guidedListingFixture';
import {SellerListingDraftProvider,resetSellerListingDraftOwnerForTests,useSellerListingDraft} from './SellerListingDraftStore';
import SavedWorkspaceData from './SavedWorkspaceData';
import {GuidedListingFlow,useListingFlow} from './GuidedListingFlow';
import {uploadWorkspaceSample} from '@/api/sellerWorkspace';
vi.mock('@/api/capabilities',()=>({getCapabilities:vi.fn(async()=>({}))}));

vi.mock('@/api/sellerWorkspace',async original=>({...await original<typeof import('@/api/sellerWorkspace')>(),
  uploadWorkspaceSample:vi.fn(),
  listWorkspaceObjects:vi.fn(async()=>({objects:[...guidedObjects,{...guidedObjects[0],key:'weekly/extra.csv'}],next_cursor:null}))}));
const a='00000000-0000-4000-8000-000000000001';
const b='00000000-0000-4000-8000-000000000002';
const org='00000000-0000-4000-8000-000000000003';
const token=`header.${btoa(JSON.stringify({sub:a,org_id:org,exp:4102444800}))}.signature`;
const originalApiAdapter=api.defaults.adapter,originalNativeAdapter=nativeClient.defaults.adapter;
beforeEach(()=>{useAuthStore.setState({token,user:{id:a} as never});resetSellerListingDraftOwnerForTests();});
afterEach(()=>{cleanup();sessionStorage.clear();api.defaults.adapter=originalApiAdapter;nativeClient.defaults.adapter=originalNativeAdapter;vi.restoreAllMocks();});

function backend(){
  // Model bf46896b: pointer precondition precedes creation/mutation, while
  // explicit draft_id alone enters native organization/lineage authorization.
  const drafts=new Map<string,SavedListingDraft & {organization_id:string|null}>();
  const sources=new Map<string,SourceRead>();
  const receipts=new Map<string,{source:SourceRead;current_draft_id:string}>();
  const draftRequestIds=new Map<string,string>();
  let loseResponse=false;let draftReads=0;
  let loseDraftResponse=false;
  let beforeSourceRead:((id:string|null)=>void)|undefined;
  let afterSourceSave:(()=>void)|undefined;
  let holdSourceResponse:(()=>Promise<void>)|undefined;
  let readDraft:(()=>Promise<SavedListingDraft|null>)|undefined;
  let saveDraft:((draft:SavedListingDraft)=>Promise<SavedListingDraft>)|undefined;
  let replayDraft:((draft:SavedListingDraft)=>Promise<SavedListingDraft>)|undefined;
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
        const requested=config.params?.draft_id??null;sourceReads.push(requested);beforeSourceRead?.(requested);
        const target=requested??current;
        data={source:target?sources.get(target)??null:null,current_draft_id:current};
      }
      else throw new Error(`Unexpected GET ${config.url}`);
    }else{
      const body=JSON.parse(config.data);writes.push(body);
      const conflict=(code:string,message:string):never=>{throw new AxiosError('conflict','ERR_BAD_REQUEST',config,undefined,
        {status:409,statusText:'Conflict',headers:{},config,data:{detail:{code,message}}});};
      if(config.url?.endsWith('/listing-draft')){
        expect(body.draft_id).toBeUndefined();
        const row=current?drafts.get(current)!:null;
        const versionConflict=()=>conflict('DRAFT_CONFLICT','Draft changed. Reload the saved draft before saving again.');
        if(row?.draft_id&&draftRequestIds.get(row.draft_id)===body.request_id){
          if(row.version!==body.expected_version+1||!isDeepStrictEqual(row.content,body.content))versionConflict();
          data={draft:replayDraft?await replayDraft(row):row};
        }else{
          if((row?.version??0)!==body.expected_version)versionConflict();
          const previous=row??createOrdinary(a);
          const next={...previous,version:body.expected_version+1,content:body.content};
          const saved=saveDraft?await saveDraft(next):next;
          if(saved===next && previous.draft_id){
            drafts.set(previous.draft_id,next);
            draftRequestIds.set(previous.draft_id,body.request_id);
            if(loseDraftResponse){loseDraftResponse=false;throw new Error('lost draft response');}
          }
          data={draft:saved};
        }
      }else if(config.url?.endsWith('/listing-source')){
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
        await holdSourceResponse?.();
        if(loseResponse){loseResponse=false;throw new Error("lost response");}
      }else throw new Error(`Unexpected write ${config.url}`);
    }
    return {data,status:200,statusText:'OK',headers:{},config};
  };
  api.defaults.adapter=adapter;nativeClient.defaults.adapter=adapter;
  return {drafts,sources,writes,sourceReads,createOrdinary,onSourceSave:(callback:()=>void)=>{afterSourceSave=callback;},holdSourceResponse:(callback:()=>Promise<void>)=>{holdSourceResponse=callback;},onDraftRead:(callback:()=>Promise<SavedListingDraft|null>)=>{readDraft=callback;},onDraftSave:(callback:typeof saveDraft)=>{saveDraft=callback;},onDraftReplay:(callback:typeof replayDraft)=>{replayDraft=callback;},onSourceRead:(callback:(id:string|null)=>void)=>{beforeSourceRead=callback;},get draftReads(){return draftReads;},loseNextResponse:()=>{loseResponse=true;},loseNextDraftResponse:()=>{loseDraftResponse=true;}};
}
function DraftStatus(){const {draft,sampleIndices,selectionSavePending,selectionSaveFailed,retry,sampleCapability}=useSellerListingDraft();const flow=useListingFlow();return <><output data-testid="draft-id" data-sample-decision={draft?.content.sample_decision} data-sample-indices={JSON.stringify(sampleIndices)} data-samples-blocked={flow?.samplesBlocked??(selectionSavePending||selectionSaveFailed)}>{draft?.draft_id??"empty"}</output>{sampleCapability&&<button onClick={retry}>Retry draft read</button>}</>;}
const otherConnection={...guidedConnection,id:'other-connection',bucket:'other-bucket'};
function mount(enabled=true,guided=false,sampleCapability=false,navigate=vi.fn()){
  const connections=sampleCapability?[guidedConnection,otherConnection]:[guidedConnection];
  const editor=<><DraftStatus/><SavedWorkspaceData enabled connections={connections}/></>;
  return render(<SellerListingDraftProvider enabled={enabled} sampleCapability={sampleCapability}>{guided?<GuidedListingFlow capabilities={{...guidedCapabilities,review:{enabled:false,status:'unavailable',reason:'disabled'},listing_licenses:false}} connections={connections} view="data" navigate={navigate}>{editor}</GuidedListingFlow>:editor}</SellerListingDraftProvider>);
}
async function select(){fireEvent.click(await screen.findByRole('checkbox',{name:'Select weekly/sales.csv'}));}
function save(){fireEvent.click(screen.getByRole('button',{name:'Save selected files'}));fireEvent.click(screen.getByRole('button',{name:'Confirm selection'}));}

const sampleSuccess='Uploaded and saved for review.';
const sampleCheckbox=()=>screen.findByRole<HTMLInputElement>('checkbox',{name:'Offer sales.csv (file 1) as free sample'});
const sampleNext=()=>within(screen.getByRole('region',{name:'Choose your files'}))
  .getByRole<HTMLButtonElement>('button',{name:'Next: Describe and price →'});
const secondObject={...guidedObjects[0],key:'weekly/extra.csv'};
function mountSampleEditor(persisted:boolean,withSecondObject=false,navigate=vi.fn()){
  const model=backend();
  const draft=model.createOrdinary(a);
  draft.content={...draft.content,sample_decision:persisted?'member_files':'none',sample_object_indices:persisted?[0]:[]};
  model.sources.set(a,{version:2,connection_current:true,content:{
    connection_id:guidedConnection.id,connection_version:guidedConnection.version,version_mode:'current',objects:withSecondObject?[...guidedObjects,secondObject]:guidedObjects,
  }});
  vi.mocked(uploadWorkspaceSample).mockReset().mockResolvedValue({index:0,size:2048,sha256:'a'.repeat(64),binding:'size_only'});
  mount(true,true,true,navigate);
  return model;
}
function uploadSample(){
  fireEvent.change(screen.getByLabelText('Upload sample sales.csv (file 1)'),{
    target:{files:[new File([new Uint8Array(2048)],'sales.csv')]},
  });
}
const uploadInput=()=>screen.getByLabelText<HTMLInputElement>('Upload sample sales.csv (file 1)');
const secondSampleCheckbox=()=>screen.findByRole<HTMLInputElement>('checkbox',{name:'Offer extra.csv (file 2) as free sample'});
const connectionPicker=()=>screen.getByRole<HTMLSelectElement>('combobox',{name:'Storage connection'});

it.each([false,true])('waits for the matching ordinary selection PUT with a persisted copy=%s',async persisted=>{
  const model=mountSampleEditor(persisted);
  let confirm!:()=>void;
  model.onDraftSave(next=>new Promise(resolve=>{confirm=()=>resolve(next);}));
  const tick=await sampleCheckbox();
  if(persisted){
    expect(tick.checked).toBe(true);
    expect(screen.getByText(sampleSuccess)).toBeTruthy();
    expect(sampleNext().disabled).toBe(false);
  }else fireEvent.click(tick);
  uploadSample();
  await screen.findByText('Saving sample choice…');
  expect(model.writes).toHaveLength(1);
  expect(model.writes[0]).toMatchObject({expected_version:1,content:{sample_decision:'member_files',sample_object_indices:[0]}});
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(sampleNext().disabled).toBe(true);
  await act(async()=>confirm());
  expect(await screen.findByText(sampleSuccess)).toBeTruthy();
  await waitFor(()=>expect(sampleNext().disabled).toBe(false));
});

it.each(['indices','decision','draft','version','error'])('keeps an unconfirmed replacement from advancing after a %s response',async failure=>{
  const model=mountSampleEditor(true);
  model.onDraftSave(async next=>{
    if(failure==='error')throw new Error('network');
    if(failure==='draft')return {...next,draft_id:b};
    if(failure==='version')return {...next,version:next.version-1};
    if(failure==='decision')return {...next,content:{...next.content,sample_decision:'none'}};
    return {...next,content:{...next.content,sample_object_indices:[1]}};
  });
  const tick=await sampleCheckbox();
  uploadSample();
  expect(await screen.findByText(/Your sample choice could not be saved/)).toBeTruthy();
  expect(tick.checked).toBe(true);
  expect(screen.getByTestId('draft-id').textContent).toBe(a);
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(sampleNext().disabled).toBe(true);
  expect(model.writes).toHaveLength(1);
});

it('replays a committed selection whose response was lost, and waits for the replay receipt',async()=>{
  const model=mountSampleEditor(true);
  model.loseNextDraftResponse();
  await sampleCheckbox();
  uploadSample();
  await screen.findByText(/Your sample choice could not be saved/);
  const committed=model.drafts.get(a)!;
  expect(committed.version).toBe(2);
  expect(committed.content.sample_object_indices).toEqual([0]);
  // The actual endpoint refuses a new request ID with the old version.
  await expect(saveListingDraft(committed.content,1,crypto.randomUUID())).rejects.toMatchObject({response:{status:409}});
  let releaseReplay!:()=>void;
  model.onDraftReplay(row=>new Promise(resolve=>{releaseReplay=()=>resolve(row);}));
  uploadSample();
  await screen.findByText('Saving sample choice…');
  await waitFor(()=>expect(model.writes).toHaveLength(3));
  expect(model.writes[2]).toEqual(model.writes[0]);
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(sampleNext().disabled).toBe(true);
  await act(async()=>releaseReplay());
  await screen.findByText(sampleSuccess);
  expect(model.drafts.get(a)).toBe(committed);
  await waitFor(()=>expect(sampleNext().disabled).toBe(false));
});

it.each(['upload','selection PUT'])('serializes sample edits and switches during a delayed %s, then allows retry',async phase=>{
  const model=mountSampleEditor(true,true);
  const tick=await sampleCheckbox();
  const second=await secondSampleCheckbox();
  fireEvent.click(second);
  let reject!:()=>void;
  if(phase==='upload')vi.mocked(uploadWorkspaceSample).mockImplementationOnce(()=>new Promise((_,fail)=>{reject=()=>fail(new Error('upload rejected'));}));
  else model.onDraftSave(()=>new Promise((_,fail)=>{reject=()=>fail(new Error('selection rejected'));}));
  uploadSample();
  await screen.findByText(phase==='upload'?'Uploading local copy…':'Saving sample choice…');
  await waitFor(()=>expect(reject).toBeTypeOf('function'));
  expect(connectionPicker().disabled).toBe(true);
  expect(tick.disabled).toBe(true);
  expect(second.disabled).toBe(true);
  const secondUpload=screen.getByLabelText<HTMLInputElement>('Upload sample extra.csv (file 2)');
  expect(secondUpload.disabled).toBe(true);
  fireEvent.change(secondUpload,{target:{files:[new File(['test'],'extra.csv')]}});
  expect(uploadWorkspaceSample).toHaveBeenCalledTimes(1);
  fireEvent.change(connectionPicker(),{target:{value:otherConnection.id}});
  expect(connectionPicker().value).toBe(guidedConnection.id);
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(sampleNext().disabled).toBe(true);
  await act(async()=>reject());
  expect(tick.checked).toBe(true);
  expect(second.checked).toBe(true);
  expect(uploadInput().disabled).toBe(false);
  expect(connectionPicker().disabled).toBe(false);
  fireEvent.change(connectionPicker(),{target:{value:otherConnection.id}});
  expect(connectionPicker().value).toBe(otherConnection.id);
  fireEvent.change(connectionPicker(),{target:{value:guidedConnection.id}});
  expect((await sampleCheckbox()).checked).toBe(true);
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(sampleNext().disabled).toBe(true);
  model.onDraftSave(undefined);
  uploadSample();
  expect(await screen.findByText(sampleSuccess)).toBeTruthy();
  await waitFor(()=>expect(sampleNext().disabled).toBe(false));
  expect(model.writes).toHaveLength(phase==='upload'?1:2);
});

it('allows a clear only after a replacement settles and restores its retry input when the clear fails',async()=>{
  const model=mountSampleEditor(true);
  const tick=await sampleCheckbox();
  let finishUpload!:()=>void;
  vi.mocked(uploadWorkspaceSample).mockImplementationOnce(()=>new Promise(resolve=>{
    finishUpload=()=>resolve({index:0,size:2048,sha256:'a'.repeat(64),binding:'size_only'});
  }));
  let rejectReplacement!:()=>void;
  let rejectClear!:()=>void;
  model.onDraftSave(next=>new Promise((_,reject)=>{
    if(next.content.sample_decision==='member_files')rejectReplacement=()=>reject(new Error('replacement refused'));
    else rejectClear=()=>reject(new Error('clear refused'));
  }));
  uploadSample();
  fireEvent.click(tick);
  expect(tick.checked).toBe(true);
  expect(model.writes).toHaveLength(0);
  await act(async()=>finishUpload());
  await screen.findByText('Saving sample choice…');
  await waitFor(()=>expect(rejectReplacement).toBeTypeOf('function'));
  await act(async()=>rejectReplacement());

  fireEvent.click(tick);
  await waitFor(()=>expect(rejectClear).toBeTypeOf('function'));
  expect(tick.checked).toBe(false);
  expect(tick.disabled).toBe(true);
  expect(connectionPicker().disabled).toBe(true);
  expect(sampleNext().disabled).toBe(true);
  await act(async()=>rejectClear());
  expect(tick.checked).toBe(true);
  expect(uploadInput().disabled).toBe(false);
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(screen.getByText(/could not be cleared/)).toBeTruthy();
  model.onDraftSave(undefined);
  fireEvent.click(tick);
  await waitFor(()=>expect(sampleNext().disabled).toBe(false));
  expect(model.writes[2]).toEqual(model.writes[1]);
  expect(model.drafts.get(a)?.content.sample_object_indices).toEqual([]);
});

it.each(['upload','selection PUT'])('retires the local pending marker when a draft reload interrupts a %s',async phase=>{
  const model=mountSampleEditor(true);
  await sampleCheckbox();
  let finishUpload!:()=>void;
  let finishSave!:()=>void;
  let finishRead!:()=>void;
  if(phase==='upload')vi.mocked(uploadWorkspaceSample).mockImplementationOnce(()=>new Promise(resolve=>{
    finishUpload=()=>resolve({index:0,size:2048,sha256:'a'.repeat(64),binding:'size_only'});
  }));
  else model.onDraftSave(next=>new Promise(resolve=>{finishSave=()=>resolve(next);}));
  model.onDraftRead(()=>new Promise(resolve=>{finishRead=()=>resolve(model.drafts.get(a)!);}));
  uploadSample();
  await screen.findByText(phase==='upload'?'Uploading local copy…':'Saving sample choice…');
  if(phase==='selection PUT')await waitFor(()=>expect(finishSave).toBeTypeOf('function'));
  fireEvent.click(screen.getByRole('button',{name:'Retry draft read'}));
  await screen.findByText('Loading your saved draft…');
  await act(async()=>phase==='upload'?finishUpload():finishSave());
  await waitFor(()=>expect(finishRead).toBeTypeOf('function'));
  await act(async()=>finishRead());

  expect((await sampleCheckbox()).checked).toBe(true);
  expect(uploadInput().disabled).toBe(false);
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(screen.queryByText(/^(Saving sample choice|Uploading local copy)/)).toBeNull();
  expect(model.writes).toHaveLength(phase==='upload'?0:1);
  model.onDraftSave(undefined);
  uploadSample();
  await screen.findByText(sampleSuccess);
  await waitFor(()=>expect(sampleNext().disabled).toBe(false));
});

it('resyncs store indices without discarding a locally ticked, unuploaded row',async()=>{
  const model=mountSampleEditor(false,true);
  await sampleCheckbox();
  fireEvent.click(await secondSampleCheckbox());
  const row=model.drafts.get(a)!;
  model.drafts.set(a,{...row,version:2,content:{...row.content,sample_decision:'member_files',sample_object_indices:[0]}});
  fireEvent.click(screen.getByRole('button',{name:'Retry draft read'}));
  await waitFor(()=>expect(screen.getByTestId('draft-id').getAttribute('data-sample-indices')).toBe('[0]'));
  expect((await sampleCheckbox()).checked).toBe(true);
  expect((await secondSampleCheckbox()).checked).toBe(true);
  expect(screen.getAllByText(sampleSuccess)).toHaveLength(1);
  expect(sampleNext().disabled).toBe(true);
  expect(model.writes).toHaveLength(0);
});

it('requires explicit retry after a reload of the tab with an unconfirmed replacement',async()=>{
  const model=mountSampleEditor(true);
  await sampleCheckbox();
  model.loseNextDraftResponse();
  uploadSample();
  await screen.findByText(/Your sample choice could not be saved/);
  cleanup();
  resetSellerListingDraftOwnerForTests();
  mount(true,true,true);

  expect((await sampleCheckbox()).checked).toBe(true);
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(sampleNext().disabled).toBe(true);
  expect(model.writes).toHaveLength(1);
  uploadSample();
  await screen.findByText(sampleSuccess);
  await waitFor(()=>expect(sampleNext().disabled).toBe(false));
  expect(model.writes[1].expected_version).toBe(2);
});

it('reloads a version conflict and retries against the current draft without confirming the copy from the read',async()=>{
  const model=mountSampleEditor(true);
  await sampleCheckbox();
  const row=model.drafts.get(a)!;
  model.drafts.set(a,{...row,version:2,content:{...row.content,title:'Title saved in another tab'}});
  uploadSample();
  fireEvent.click(await screen.findByRole('button',{name:'Reload saved draft'}));
  expect((await sampleCheckbox()).checked).toBe(true);
  expect(uploadInput().disabled).toBe(false);
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(sampleNext().disabled).toBe(true);
  expect(model.writes).toHaveLength(1);
  uploadSample();
  expect(await screen.findByText(sampleSuccess)).toBeTruthy();
  await waitFor(()=>expect(sampleNext().disabled).toBe(false));
  expect(model.writes).toHaveLength(2);
  expect(model.writes[1]).toMatchObject({expected_version:2,content:{title:'Title saved in another tab',sample_object_indices:[0]}});
});

it('requires a new local copy or unticking after clearing and rechecking a saved sample',async()=>{
  const model=mountSampleEditor(true);
  const tick=await sampleCheckbox();
  fireEvent.click(tick);
  await waitFor(()=>expect(sampleNext().disabled).toBe(false));
  expect(model.writes).toHaveLength(1);
  expect(model.writes[0]).toMatchObject({content:{sample_decision:'none',sample_object_indices:[]}});

  fireEvent.click(tick);
  expect(screen.getByText('Upload a local copy or untick this sample to continue.')).toBeTruthy();
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(sampleNext().disabled).toBe(true);
  expect(uploadWorkspaceSample).not.toHaveBeenCalled();
  expect(model.writes).toHaveLength(1);
  uploadSample();
  expect(await screen.findByText(sampleSuccess)).toBeTruthy();
  await waitFor(()=>expect(sampleNext().disabled).toBe(false));
  expect(model.writes).toHaveLength(2);
});

it('ignores a matching sample receipt after the saved source changes',async()=>{
  const model=mountSampleEditor(false);
  let confirmSample!:()=>void;
  let confirmClear!:()=>void;
  model.onDraftSave(next=>new Promise(resolve=>{
    if(next.content.sample_decision==='member_files')confirmSample=()=>resolve(next);
    else confirmClear=()=>resolve(next);
  }));
  const tick=await sampleCheckbox();
  fireEvent.click(tick);
  uploadSample();
  await screen.findByText('Saving sample choice…');
  fireEvent.click(screen.getByRole('checkbox',{name:'Select weekly/extra.csv'}));
  save();
  await waitFor(()=>expect(tick.checked).toBe(false));

  await act(async()=>confirmSample());
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(tick.checked).toBe(false);
  expect(sampleNext().disabled).toBe(true);
  expect(model.writes).toHaveLength(3);
  expect(model.writes[2]).toMatchObject({expected_version:2,content:{sample_decision:'none',sample_object_indices:[]}});
  await act(async()=>confirmClear());
  expect(screen.queryByText(sampleSuccess)).toBeNull();
});

const retryClear=()=>screen.findByRole('button',{name:'Retry clearing sample choice'});
const samplesBlocked=()=>screen.getByTestId('draft-id').getAttribute('data-samples-blocked');

it.each(['manual','Next'])('blocks sample admission throughout a deferred %s source save from an empty sample selection',async entry=>{
  const navigate=vi.fn();
  const model=mountSampleEditor(false,false,navigate);
  let respond!:()=>void;
  model.holdSourceResponse(()=>new Promise(resolve=>{respond=resolve;}));
  const tick=await sampleCheckbox();
  fireEvent.click(screen.getByRole('checkbox',{name:'Select weekly/extra.csv'}));
  if(entry==='manual')save();
  else fireEvent.click(sampleNext());

  await waitFor(()=>expect(respond).toBeTypeOf('function'));
  expect(tick.disabled).toBe(true);
  fireEvent.click(tick);
  expect(tick.checked).toBe(false);
  expect(screen.queryByLabelText('Upload sample sales.csv (file 1)')).toBeNull();
  expect(sampleNext().disabled).toBe(true);
  expect(navigate).not.toHaveBeenCalled();
  expect(model.writes).toHaveLength(1);

  await act(async()=>respond());
  await waitFor(()=>expect(sampleNext().disabled).toBe(false));
  expect(tick.disabled).toBe(false);
  expect(tick.checked).toBe(false);
  expect(uploadWorkspaceSample).not.toHaveBeenCalled();
  expect(model.writes).toHaveLength(1);
  if(entry==='Next')expect(navigate).toHaveBeenCalledExactlyOnceWith('listing');
  else expect(navigate).not.toHaveBeenCalled();
});

it.each(['rejection','lost response','version conflict'])('retries a source-change clear after %s with zero visible ticks and verifies the new receipt',async failure=>{
  const navigate=vi.fn();
  const model=mountSampleEditor(true,false,navigate);
  let respond!:()=>void;
  model.holdSourceResponse(()=>new Promise(resolve=>{respond=resolve;}));
  if(failure==='lost response')model.loseNextDraftResponse();
  else if(failure==='rejection')model.onDraftSave(async()=>{throw new Error('clear rejected');});
  else model.onSourceSave(()=>{
    const row=model.drafts.get(a)!;
    model.drafts.set(a,{...row,version:row.version+1,content:{...row.content,title:'Concurrent draft title'}});
  });
  const tick=await sampleCheckbox();
  expect(tick.checked).toBe(true);
  fireEvent.click(screen.getByRole('checkbox',{name:'Select weekly/extra.csv'}));
  fireEvent.click(sampleNext());
  await waitFor(()=>expect(respond).toBeTypeOf('function'));
  expect(tick.disabled).toBe(true);
  expect(uploadInput().disabled).toBe(true);
  uploadSample();
  expect(uploadWorkspaceSample).not.toHaveBeenCalled();
  expect(model.writes).toHaveLength(1);

  await act(async()=>respond());
  const retry=await retryClear();
  expect(tick.checked).toBe(false);
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(sampleNext().disabled).toBe(true);
  expect(samplesBlocked()).toBe('true');
  expect(navigate).not.toHaveBeenCalled();
  expect(model.writes).toHaveLength(2);
  const current=model.drafts.get(a)!;
  expect(current.content.sample_object_indices).toEqual(failure==='lost response'?[]:[0]);

  let confirm!:()=>void;
  model.onDraftSave(next=>new Promise(resolve=>{confirm=()=>resolve(next);}));
  fireEvent.click(retry);
  fireEvent.click(retry);
  await waitFor(()=>expect(confirm).toBeTypeOf('function'));
  expect(model.writes).toHaveLength(3);
  expect(model.writes[2]).toMatchObject({expected_version:current.version,content:{...current.content,sample_decision:'none',sample_object_indices:[]}});
  expect(sampleNext().disabled).toBe(true);
  expect(samplesBlocked()).toBe('true');

  await act(async()=>confirm());
  await waitFor(()=>expect(sampleNext().disabled).toBe(false));
  expect(samplesBlocked()).toBe('false');
  expect(model.drafts.get(a)).toMatchObject({version:current.version+1,content:{title:current.content.title,sample_decision:'none',sample_object_indices:[]}});
  fireEvent.click(sampleNext());
  expect(navigate).toHaveBeenCalledExactlyOnceWith('listing');
  expect(model.writes).toHaveLength(3);
});

it('keeps the source reconciliation guard when an explicit clear retry returns a mismatched receipt',async()=>{
  const model=mountSampleEditor(true);
  await sampleCheckbox();
  model.onDraftSave(async()=>{throw new Error('clear rejected');});
  fireEvent.click(screen.getByRole('checkbox',{name:'Select weekly/extra.csv'}));
  save();
  const retry=await retryClear();
  model.onDraftSave(async next=>({...next,draft_id:b}));
  await act(async()=>fireEvent.click(retry));
  await retryClear();
  expect(model.writes).toHaveLength(3);
  expect((await sampleCheckbox()).checked).toBe(false);
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(sampleNext().disabled).toBe(true);
  expect(samplesBlocked()).toBe('true');

  model.onDraftSave(undefined);
  fireEvent.click(await retryClear());
  await waitFor(()=>expect(sampleNext().disabled).toBe(false));
  expect(model.writes).toHaveLength(4);
  expect(model.writes[3]).toEqual(model.writes[2]);
  expect(samplesBlocked()).toBe('false');
});

it('keeps an old sample receipt unverified after the queued clear fails, the draft reloads, and connections remount',async()=>{
  const model=mountSampleEditor(false);
  let confirmSample!:()=>void;
  let rejectClear!:()=>void;
  model.onDraftSave(next=>new Promise((resolve,reject)=>{
    if(next.content.sample_decision==='member_files')confirmSample=()=>resolve(next);
    else rejectClear=()=>reject(new Error('clear rejected'));
  }));
  fireEvent.click(await sampleCheckbox());
  uploadSample();
  await screen.findByText('Saving sample choice…');
  fireEvent.click(screen.getByRole('checkbox',{name:'Select weekly/extra.csv'}));
  save();
  await screen.findByText('Clearing the sample choice for your saved files…');
  await act(async()=>confirmSample());
  expect(rejectClear).toBeTypeOf('function');
  expect(model.writes).toHaveLength(3);
  expect(model.drafts.get(a)?.content.sample_object_indices).toEqual([0]);
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(sampleNext().disabled).toBe(true);
  expect(samplesBlocked()).toBe('true');
  await act(async()=>rejectClear());
  await retryClear();

  const reads=model.draftReads;
  fireEvent.click(screen.getByRole('button',{name:'Retry draft read'}));
  await waitFor(()=>expect(model.draftReads).toBeGreaterThan(reads));
  expect((await sampleCheckbox()).checked).toBe(false);
  fireEvent.change(connectionPicker(),{target:{value:otherConnection.id}});
  expect(connectionPicker().value).toBe(otherConnection.id);
  expect(samplesBlocked()).toBe('true');
  fireEvent.change(connectionPicker(),{target:{value:guidedConnection.id}});
  expect((await sampleCheckbox()).checked).toBe(false);
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(sampleNext().disabled).toBe(true);
  expect(samplesBlocked()).toBe('true');
  expect(model.writes).toHaveLength(3);

  cleanup();
  resetSellerListingDraftOwnerForTests();
  mount(true,true,true);
  expect((await sampleCheckbox()).checked).toBe(false);
  expect(screen.queryByText(sampleSuccess)).toBeNull();
  expect(sampleNext().disabled).toBe(true);
  expect(samplesBlocked()).toBe('true');
  expect(model.writes).toHaveLength(3);

  model.onDraftSave(undefined);
  fireEvent.click(await retryClear());
  await waitFor(()=>expect(sampleNext().disabled).toBe(false));
  expect(samplesBlocked()).toBe('false');
  expect(model.writes).toHaveLength(4);
  expect(model.writes[3]).toMatchObject({expected_version:2,content:{sample_decision:'none',sample_object_indices:[]}});
  expect(model.drafts.get(a)?.content.sample_object_indices).toEqual([]);
});

it('saves an uncontended first selection with an explicit null current-draft precondition',async()=>{
  const model=backend();mount();await select();save();
  await screen.findByText(/File selection saved to your account\./);
  expect(model.writes).toHaveLength(1);
  expect(model.writes[0]).toMatchObject({expected_current_draft_id:null,expected_version:0,request_id:expect.any(String)});
  expect(model.writes[0]).not.toHaveProperty('draft_id');
  expect(model.sources.get(a)?.content.objects).toEqual(guidedObjects.map(({key,etag,size,version_id})=>({key,etag,size,version_id})));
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
