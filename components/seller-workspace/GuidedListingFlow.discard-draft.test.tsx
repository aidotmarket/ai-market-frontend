// @vitest-environment jsdom
import {useState} from 'react';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {AxiosError,type AxiosAdapter,type InternalAxiosRequestConfig} from 'axios';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {api} from '@/api/client';
import {nativeClient} from '@/api/connector-seller-settings';
import {EMPTY_LISTING_DRAFT,type SavedListingDraft} from '@/api/sellerListingDraft';
import {advanceAuthSessionOwner} from '@/lib/auth-session-owner';
import {sessionCsrf} from '@/lib/session-csrf';
import {useAuthStore} from '@/store/auth';
import {GuidedListingFlow,useListingFlow} from './GuidedListingFlow';
import SavedListingEditor from './SavedListingEditor';
import {resetSellerListingDraftOwnerForTests,SellerListingDraftProvider,useSellerListingDraft} from './SellerListingDraftStore';

vi.mock('@/api/capabilities',()=>({getCapabilities:async()=>({seller:{effective_status:'active'}})}));

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const a=id(1),b=id(2),c=id(3);
const token='discard-test-session';
const makeDraft=(draft_id:string,fields:Partial<SavedListingDraft>={}):SavedListingDraft=>({
  draft_id,version:1,updated_at:'2026-12-18T10:00:00Z',content:EMPTY_LISTING_DRAFT,status:'draft',...fields,
});
const empty=makeDraft(b,{discard_eligible:false});
const work=makeDraft(a,{discard_eligible:true,content:{...EMPTY_LISTING_DRAFT,listing_language:'en'}});
const ok=(config:InternalAxiosRequestConfig,data:unknown)=>({data,status:200,statusText:'OK',headers:{},config});
const conflict=(config:InternalAxiosRequestConfig,code:string)=>new AxiosError('Conflict','ERR_BAD_REQUEST',config,undefined,{
  ...ok(config,{detail:{code}}),status:409,
});
const discardPath=`/seller-workspace/listing-drafts/${a}/discard`;
const receipt={discarded_draft_id:a,status:'superseded',replacement_draft:empty};
const navigate=vi.fn();
let store:ReturnType<typeof useSellerListingDraft>;
let applyLocalEdit:(value:string)=>void;
let current:SavedListingDraft|null;
let eligibility:AxiosAdapter;
let ordinaryRead:AxiosAdapter;
let write:AxiosAdapter;
let nativePost:AxiosAdapter;
const nativeCalls:InternalAxiosRequestConfig[]=[];
const puts:Record<string,unknown>[]=[];
const ordinaryAdapter=api.defaults.adapter,nativeAdapter=nativeClient.defaults.adapter;
function Probe(){
  store=useSellerListingDraft();
  const flow=useListingFlow()!;
  const [local,setLocal]=useState('');
  applyLocalEdit=value=>{setLocal(value);flow.setFilesDirty(true);};
  return <>
    <output aria-label="Current draft">{store.draft?.draft_id}</output>
    <input aria-label="Local text" value={local} onChange={event=>applyLocalEdit(event.target.value)}/>
    <button onClick={()=>flow.startAnotherListing()}>Start from panel</button>
    <button onClick={()=>flow.sourceSaved({source:{version:2} as never,current_draft_id:a})}>Source changed</button>
    <button onClick={()=>flow.beginDraftStatusWrite()?.()}>Status changed</button>
  </>;
}
function mount(){
  render(<SellerListingDraftProvider enabled sampleCapability={false}>
    <GuidedListingFlow connections={[]} capabilities={null} view="listing" navigate={navigate}>
      <Probe/><SavedListingEditor active/>
    </GuidedListingFlow>
  </SellerListingDraftProvider>);
}
const discardButton=()=>screen.queryByRole('button',{name:'Discard draft'});
const confirmDiscard=async()=>{
  fireEvent.click(await screen.findByRole('button',{name:'Discard draft'}));
  fireEvent.click(screen.getByRole('button',{name:'Confirm discard'}));
};
const hintReads=()=>nativeCalls.filter(call=>call.method==='get');
const posts=()=>nativeCalls.filter(call=>call.method==='post');
beforeEach(()=>{
  vi.stubEnv('NEXT_PUBLIC_LISTING_REVIEW_ENABLED','');
  navigate.mockClear();nativeCalls.length=0;puts.length=0;
  useAuthStore.setState({token,user:{id:a} as never});resetSellerListingDraftOwnerForTests();
  current=work;
  ordinaryRead=async config=>ok(config,{draft:current});
  eligibility=async config=>ok(config,{draft:current});
  write=async config=>{throw new Error(`Unexpected write ${config.url}`);};
  nativePost=async config=>{throw new Error(`Unexpected POST ${config.url}`);};
  api.defaults.adapter=async config=>{
    if(config.method==='get')return ordinaryRead(config);
    puts.push(JSON.parse(config.data));
    return write(config);
  };
  nativeClient.defaults.adapter=async config=>{
    nativeCalls.push(config);
    return config.method==='get'?eligibility(config):nativePost(config);
  };
});
afterEach(()=>{
  cleanup();api.defaults.adapter=ordinaryAdapter;nativeClient.defaults.adapter=nativeAdapter;vi.unstubAllEnvs();
});

it('confirms a language-only v1, re-reads the replacement, then creates a fresh draft',async()=>{
  current=makeDraft(a,{discard_eligible:false});
  write=async config=>{
    expect(JSON.parse(config.data)).toMatchObject({expected_current_draft_id:a,content:{listing_language:'en'}});
    current=work;
    return ok(config,{draft:{...work,discard_eligible:undefined}});
  };
  nativePost=async config=>{
    if(config.url===discardPath){current=empty;return ok(config,receipt);}
    expect(config.url).toBe('/seller-workspace/listing-drafts');
    expect(current).toEqual(empty);
    current=makeDraft(c,{discard_eligible:false});
    return ok(config,{draft:current});
  };
  mount();
  await waitFor(()=>expect(hintReads()).toHaveLength(1));
  expect(discardButton()).toBeNull();
  expect(hintReads()[0].params).toEqual({include_discard_eligibility:true});
  expect(hintReads()[0].headers.get('Authorization')).toBe(`Bearer ${token}`);
  expect(hintReads()[0].headers.get('X-CSRF-Token')).toBe(sessionCsrf(token));
  await act(async()=>{await store.saveListingFields(work.content,1);});
  fireEvent.click(await screen.findByRole('button',{name:'Discard draft'}));
  expect(document.activeElement).toBe(screen.getByRole('button',{name:'Keep draft'}));
  fireEvent.click(screen.getByRole('button',{name:'Keep draft'}));
  expect(posts()).toHaveLength(0);
  await confirmDiscard();
  await screen.findByText(/Private draft discarded/);
  expect(store.draft).toEqual(empty);
  expect(discardButton()).toBeNull();
  expect(posts()[0].url).toBe(discardPath);
  expect(JSON.parse(posts()[0].data)).toEqual({csrf:sessionCsrf(token)});
  expect(posts()[0].headers.get('X-CSRF-Token')).toBe(sessionCsrf(token));
  expect(nativeCalls[nativeCalls.indexOf(posts()[0])+1].params).toEqual({include_discard_eligibility:true});
  fireEvent.click(screen.getByRole('button',{name:'Start from panel'}));
  await waitFor(()=>expect(store.draft?.draft_id).toBe(c));
  expect(posts()).toHaveLength(2);
});

it.each([
  ['untouched v1', makeDraft(a,{discard_eligible:false})],
  ['protected references', {...work,status:'prepared',discard_eligible:false}],
  ['legacy response', {...work,discard_eligible:undefined}],
  ['another draft', {...work,draft_id:b}],
  ['another version', {...work,version:2}],
] as const)('shows no discard action for %s',async(_name,hint)=>{
  eligibility=async config=>ok(config,{draft:hint});
  mount();
  await waitFor(()=>expect(hintReads()).toHaveLength(1));
  await act(async()=>{});
  expect(discardButton()).toBeNull();
});

it('refreshes for approved/prepared status and source changes at the same draft version',async()=>{
  current=makeDraft(a,{discard_eligible:false});
  mount();
  await waitFor(()=>expect(hintReads()).toHaveLength(1));
  expect(discardButton()).toBeNull();
  current={...current,status:'prepared',discard_eligible:true};
  fireEvent.click(screen.getByRole('button',{name:'Status changed'}));
  await screen.findByRole('button',{name:'Discard draft'});
  current={...current,discard_eligible:false};
  fireEvent.click(screen.getByRole('button',{name:'Source changed'}));
  await waitFor(()=>expect(hintReads()).toHaveLength(3));
  expect(discardButton()).toBeNull();
});

it('ignores a delayed positive answer after a source change and a failed refresh',async()=>{
  let release!:()=>void;
  eligibility=config=>hintReads().length===1
    ? new Promise(resolve=>{release=()=>resolve(ok(config,{draft:work}));})
    : Promise.reject(new Error('Eligibility read unavailable'));
  mount();
  await waitFor(()=>expect(hintReads()).toHaveLength(1));
  fireEvent.click(screen.getByRole('button',{name:'Source changed'}));
  await waitFor(()=>expect(hintReads()).toHaveLength(2));
  await act(async()=>release());
  expect(discardButton()).toBeNull();
});

it('fences pending source and unsaved editor work and rechecks the confirmed draft version',async()=>{
  mount();
  await screen.findByRole('button',{name:'Discard draft'});
  act(()=>store.beginSelectionSave());
  expect(discardButton()).toBeNull();
  act(()=>store.finishSelectionSave(true));
  fireEvent.click(await screen.findByRole('button',{name:'Discard draft'}));
  fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Local listing edit'}});
  expect(screen.getByRole('button',{name:'Confirm discard'}).matches(':disabled')).toBe(true);
  expect(posts()).toHaveLength(0);
  fireEvent.change(screen.getByLabelText('Title'),{target:{value:''}});
  current={...work,version:2};
  fireEvent.click(screen.getByRole('button',{name:'Confirm discard'}));
  await screen.findByRole('button',{name:'Load current draft and replace unsaved edits'});
  expect(posts()).toHaveLength(0);
  expect(store.draft).toEqual(work);
});

it('retains the editor on a protected discard refusal and invalidates the previous hint',async()=>{
  nativePost=async config=>{
    current={...work,discard_eligible:false};
    throw conflict(config,'DRAFT_HAS_ACTIVE_ORDERS');
  };
  mount();
  await confirmDiscard();
  await screen.findByText('This draft is linked to orders and cannot be discarded.');
  expect(discardButton()).toBeNull();
  expect(store.draft).toEqual(work);
  expect(navigate).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Title').matches(':disabled')).toBe(false);
});

it.each([b,c])('retries the same discard after a lost response and keeps newer work on %s',async draftId=>{
  const updated=makeDraft(draftId,{version:2,discard_eligible:true,content:{...EMPTY_LISTING_DRAFT,title:'Saved in another tab'}});
  nativePost=async config=>{
    if(posts().length===1){current=empty;throw new Error('Connection lost after commit');}
    return ok(config,{...receipt,already_discarded:true,replacement_draft:null});
  };
  mount();
  await confirmDiscard();
  const retry=await screen.findByRole('button',{name:'Retry discard'});
  expect(store.draft).toEqual(work);
  expect(screen.getByLabelText('Title').matches(':disabled')).toBe(true);
  await expect(store.saveListingFields(work.content,1)).rejects.toThrow('changed');
  expect(puts).toHaveLength(0);
  current=updated;
  fireEvent.click(retry);
  await screen.findByDisplayValue('Saved in another tab');
  expect(posts().map(call=>[call.url,call.data])).toEqual([[discardPath,posts()[0].data],[discardPath,posts()[0].data]]);
  expect(store.draft).toEqual(updated);
  expect(screen.queryByText(/you can start a new listing/i)).toBeNull();
});

it('keeps the editor fenced if the post succeeds but the current pointer read fails',async()=>{
  nativePost=async config=>{current=empty;return ok(config,receipt);};
  eligibility=async config=>{
    if(posts().length===1)throw new Error('Current draft read failed');
    return ok(config,{draft:current});
  };
  mount();
  await confirmDiscard();
  const retry=await screen.findByRole('button',{name:'Retry discard'});
  await waitFor(()=>expect(retry.matches(':disabled')).toBe(false));
  expect(store.draft).toEqual(work);
  expect(screen.getByLabelText('Title').matches(':disabled')).toBe(true);
  fireEvent.click(retry);
  await screen.findByText(/Private draft discarded/);
  expect(store.draft).toEqual(empty);
});

it('preserves local work that arrives while a successful discard is in flight',async()=>{
  let complete!:()=>void;
  nativePost=config=>new Promise(resolve=>{complete=()=>{current=empty;resolve(ok(config,receipt));};});
  mount();
  await confirmDiscard();
  await waitFor(()=>expect(posts()).toHaveLength(1));
  act(()=>applyLocalEdit('A pending local edit'));
  await act(async()=>complete());
  await screen.findByRole('button',{name:'Load current draft and replace unsaved edits'});
  expect(screen.getByLabelText('Local text')).toHaveProperty('value','A pending local edit');
  expect(store.draft).toEqual(work);
  expect(navigate).not.toHaveBeenCalled();
});

it('ignores a prior owner’s delayed discard response',async()=>{
  let complete!:()=>void;
  nativePost=config=>new Promise(resolve=>{complete=()=>resolve(ok(config,receipt));});
  mount();
  await confirmDiscard();
  await waitFor(()=>expect(posts()).toHaveLength(1));
  await act(async()=>{
    current=makeDraft(c,{content:{...EMPTY_LISTING_DRAFT,title:'Second seller'}});
    advanceAuthSessionOwner(false);
    useAuthStore.setState({user:{id:c} as never,token:'second-seller-session'});
  });
  await screen.findByDisplayValue('Second seller');
  await act(async()=>complete());
  expect(store.draft).toEqual(current);
  expect(navigate).not.toHaveBeenCalled();
  expect(screen.queryByRole('button',{name:'Retry discard'})).toBeNull();
});

it('reconciles an equal-version replacement only on request, preserving local edits on a failed read',async()=>{
  current={...work,content:{...work.content,title:'Old listing'}};
  write=async config=>{throw conflict(config,'CURRENT_DRAFT_CHANGED');};
  mount();
  await screen.findByDisplayValue('Old listing');
  current={...empty,content:{...empty.content,title:'Replacement listing'}};
  fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Unsaved local edit'}});
  fireEvent.click(screen.getByRole('button',{name:'Save private draft'}));
  const reload=await screen.findByRole('button',{name:'Load current draft and replace unsaved edits'});
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({expected_current_draft_id:a,expected_version:1});
  ordinaryRead=async()=>{throw new Error('Read failed');};
  fireEvent.click(reload);
  await screen.findByText(/We couldn't load your current draft/);
  expect(screen.getByLabelText('Title')).toHaveProperty('value','Unsaved local edit');
  expect(store.draft?.draft_id).toBe(a);
  ordinaryRead=async config=>ok(config,{draft:current});
  fireEvent.click(reload);
  await screen.findByDisplayValue('Replacement listing');
  expect(puts).toHaveLength(1);
  expect(store.draft?.draft_id).toBe(b);
});

it.each([null,makeDraft(a,{draft_id:undefined})])('retains an identical save retry and distinguishes absent from legacy identity (%j)',async initial=>{
  current=initial;
  write=async config=>{
    current=makeDraft(a,{content:JSON.parse(config.data).content});
    if(puts.length===1)throw new Error('Lost save response');
    return ok(config,{draft:current});
  };
  mount();
  await waitFor(()=>expect(store.loaded).toBe(true));
  const fields={...EMPTY_LISTING_DRAFT,title:'Keep exact retry'};
  await act(async()=>{
    await expect(store.saveListingFields(fields)).rejects.toThrow('Lost save response');
    await store.saveListingFields(fields);
  });
  expect(puts).toHaveLength(2);
  expect(puts[1]).toEqual(puts[0]);
  if(initial===null)expect(puts[0]).toMatchObject({expected_current_draft_id:null,expected_version:0});
  else expect(puts[0]).not.toHaveProperty('expected_current_draft_id');
});
