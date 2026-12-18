// @vitest-environment jsdom
import {act,cleanup,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {AxiosError,type AxiosAdapter} from 'axios';
import {api} from '@/api/client';
import {nativeClient,nativeSession} from '@/api/connector-seller-settings';
import {createStandardSelection} from '@/api/listingLicenses';
import {EMPTY_LISTING_DRAFT,type SavedListingDraft} from '@/api/sellerListingDraft';
import type {SellerWorkspaceConnection,WorkspaceObject} from '@/api/sellerWorkspace';
import {useAuthStore} from '@/store/auth';
import {SellerListingDraftProvider,useSellerListingDraft,resetSellerListingDraftOwnerForTests} from './SellerListingDraftStore';
import SavedWorkspaceData from './SavedWorkspaceData';
const view=vi.hoisted(()=>({save:null as null|((connection:SellerWorkspaceConnection,objects:WorkspaceObject[])=>Promise<unknown>)}));
vi.mock('./WorkspaceData',()=>({WorkspaceData:(props:{onSaveSelection:typeof view.save})=>{view.save=props.onSaveSelection;return null;}}));
const a='00000000-0000-4000-8000-000000000001',b='00000000-0000-4000-8000-000000000002';
const draftA={draft_id:a,authority_version_id:'authority-a',version:1,content:{...EMPTY_LISTING_DRAFT,title:'Imported A'},updated_at:''};
const draftB={draft_id:b,version:1,content:{...EMPTY_LISTING_DRAFT,title:'New B'},updated_at:''};
let store:ReturnType<typeof useSellerListingDraft>;
function Capture(){store=useSellerListingDraft();return null;}
const oldApiAdapter=api.defaults.adapter,oldNativeAdapter=nativeClient.defaults.adapter;

function mountIndependentEditor() {
 resetSellerListingDraftOwnerForTests();
 let editor:ReturnType<typeof useSellerListingDraft>;
 function Editor(){editor=useSellerListingDraft();return null;}
 return {...render(<SellerListingDraftProvider enabled sampleCapability><Editor/></SellerListingDraftProvider>),get store(){return editor;}};
}

it.each(['listing','licence','sample'] as const)('fences stale ordinary %s saves across independent editors and a reload', async kind=>{
 const original={...draftA,authority_version_id:null};
 let current:SavedListingDraft=original;
 const writes:Array<Record<string,unknown>>=[];
 const adapter:AxiosAdapter=async config=>{
   if(config.method==='put'){
     const body=JSON.parse(config.data);
     writes.push(body);
     if(body.expected_current_draft_id&&body.expected_current_draft_id!==current.draft_id){
       throw new AxiosError('current draft changed','ERR_BAD_REQUEST',config,undefined,{
         status:409,statusText:'Conflict',headers:{},config,data:{detail:{code:'CURRENT_DRAFT_CHANGED'}},
       });
     }
     if(body.expected_version!==current.version)throw new Error('version conflict');
     current={...current,version:current.version+1,content:body.content};
   }
   return {data:{draft:structuredClone(current)},status:200,statusText:'OK',headers:{},config};
 };
 api.defaults.adapter=adapter;
 nativeClient.defaults.adapter=async()=>{throw new Error('Unexpected native write');};
 const first=mountIndependentEditor();
 const second=mountIndependentEditor();
 await waitFor(()=>expect([first.store.draft,second.store.draft]).toEqual([original,original]));
 second.unmount();
 const reloaded=mountIndependentEditor();
 await waitFor(()=>expect(reloaded.store.draft).toEqual(original));
 // A discard whose response was lost completes after both reads of A at v1.
 current=structuredClone(draftB);
 for(const editor of [first,reloaded]){
   const old=editor.store;
   await act(async()=>{
     const saving=kind==='listing' ? old.saveListingFields({...original.content,title:'Local listing'},1)
       : kind==='licence' ? old.saveLicenseSelection(createStandardSelection()) : old.saveSamples([0]);
     await expect(saving).rejects.toMatchObject({response:{status:409,data:{detail:{code:'CURRENT_DRAFT_CHANGED'}}}});
   });
   expect(editor.store.draftRecovery).toBe('draft-changed');
   expect(editor.store.draft).toEqual(original);
   await expect(editor.store.reload()).rejects.toThrow('changed');
   await act(async()=>{await editor.store.reconcileCurrentDraft();});
   expect(editor.store.draft).toEqual(draftB);
   await expect(old.saveListingFields(original.content,1)).rejects.toThrow('changed');
 }
 expect(writes).toHaveLength(2);
 for(const write of writes){
   expect(write).toMatchObject({expected_current_draft_id:a,expected_version:1,request_id:expect.any(String)});
   expect(write).not.toHaveProperty('draft_id');
   expect(write).not.toHaveProperty('csrf');
 }
 expect(current).toEqual(draftB);
});

it.each([
 {initial:null,precondition:{expected_current_draft_id:null}},
 {initial:draftB,precondition:{expected_current_draft_id:b}},
 {initial:{...draftB,draft_id:null},precondition:{}},
])('keeps the ordinary PUT body identical after a lost response (%j)',async ({initial,precondition})=>{
 const read=vi.spyOn(api,'get').mockResolvedValue({data:{draft:initial}});
 const content={...EMPTY_LISTING_DRAFT,title:'Saved title',description_source_version:null};
 const saved={...draftB,version:(initial?.version??0)+1,content};
 const put=vi.spyOn(api,'put').mockRejectedValueOnce(new Error('response lost')).mockResolvedValueOnce({data:{draft:saved}});
 const editor=mountIndependentEditor();
 await waitFor(()=>expect(editor.store.loaded).toBe(true));
 await act(async()=>{
   await expect(editor.store.saveListingFields(content)).rejects.toThrow('response lost');
   await expect(editor.store.saveListingFields(content)).resolves.toBe(saved.version);
 });
 const body={content,expected_version:initial?.version??0,request_id:expect.any(String),...precondition};
 expect(put.mock.calls[0]).toStrictEqual(['/seller-workspace/listing-draft',body]);
 expect(put.mock.calls[1]).toEqual(put.mock.calls[0]);
 expect(read).toHaveBeenCalledOnce();
});
afterEach(()=>{cleanup();api.defaults.adapter=oldApiAdapter;nativeClient.defaults.adapter=oldNativeAdapter;vi.restoreAllMocks();});
beforeEach(()=>{useAuthStore.setState({token:'token',user:{id:a} as never});resetSellerListingDraftOwnerForTests();});
it.each(['content','source'] as const)('binds stale imported %s writes at the serialized HTTP boundary; B survives and the editor reloads B',async kind=>{
 // Stateful model of backend 63a274a6: omitted IDs resolve to current, while
 // explicit IDs resolve before the superseded guard and version check.
 const rows=new Map<string,SavedListingDraft>([[a,structuredClone(draftA)],[b,structuredClone(draftB)]]);
 let current=a;const superseded=new Set<string>();const writes:Array<Record<string,unknown>>=[];
 const adapter:AxiosAdapter=async config=>{
   let data:unknown;
   if(config.method==='get')data=config.url?.endsWith('listing-source')?{source:null,current_draft_id:current}:{draft:rows.get(current)};
   else{
     const body=JSON.parse(config.data);writes.push(body);
     if(body.draft_id){expect(body.csrf).toBe(nativeSession().csrf);expect(config.headers.get('X-CSRF-Token')).toBe(nativeSession().csrf);}
     const target=body.draft_id??current;
     if(superseded.has(target))throw new AxiosError('superseded','ERR_BAD_REQUEST',config,undefined,{status:409,statusText:'Conflict',headers:{},config,data:{detail:{code:'DRAFT_SUPERSEDED'}}});
     const row=rows.get(target)!;
     if(body.expected_version!==row.version)throw new Error('version conflict');
     row.content=body.content;row.version+=1;data={draft:row,current_draft_id:current,source:{version:row.version,content:body.content,connection_current:true}};
   }
   return {data,status:200,statusText:'OK',headers:{},config};
 };
 api.defaults.adapter=adapter;nativeClient.defaults.adapter=adapter;
 render(<SellerListingDraftProvider enabled sampleCapability={false}><Capture/>{kind==='source'&&<SavedWorkspaceData enabled connections={[]}/>}</SellerListingDraftProvider>);
 await waitFor(()=>expect(store.loaded).toBe(true));
 const oldSave=store.saveListingFields;
 // Another tab starts B. Both drafts have version 1.
 superseded.add(a);current=b;
 await act(async()=>{
   const saving=kind==='content'?oldSave({...draftA.content,title:'Stale A edit'},1):view.save!({id:a,version:1} as SellerWorkspaceConnection,[{key:'data.csv',version_id:null,etag:'etag',size:42} as WorkspaceObject]);
   await expect(saving).rejects.toMatchObject({response:{status:409,data:{detail:{code:'DRAFT_SUPERSEDED'}}}});
 });
 expect(writes).toHaveLength(1);expect(writes[0]).toMatchObject({draft_id:a,expected_version:kind==='content'?1:0,request_id:expect.any(String)});
 if(kind==='source')expect(writes[0]).toMatchObject({expected_current_draft_id:a,draft_id:a});
 expect(rows.get(b)).toEqual(draftB);expect(store.draft).toEqual(draftB);
 await expect(oldSave(draftA.content,1)).rejects.toThrow('changed');
});

it('merges only the description from the editor snapshot when saving a successor',async()=>{
 const successor={...draftB,base_listing_version_id:a,content:{...draftB.content,description_source_version:5,price:'25'}};
 const content={...successor.content,description:'Edited description'};
 const put=vi.spyOn(nativeClient,'put').mockResolvedValue({data:{draft:{...successor,version:2,content}}});
 vi.spyOn(api,'get').mockResolvedValue({data:{draft:successor}});
 render(<SellerListingDraftProvider enabled sampleCapability={false}><Capture/></SellerListingDraftProvider>);
 await waitFor(()=>expect(store.loaded).toBe(true));
 // The editor snapshot need not contain the latest values for read-only fields.
 const {description}=content;
 await act(async()=>{await store.saveListingFields({...EMPTY_LISTING_DRAFT,title:'Stale title',description},1,true);});
 expect(put).toHaveBeenCalledExactlyOnceWith('/seller-workspace/listing-draft',{
   draft_id:successor.draft_id,content,expected_version:1,request_id:expect.any(String),csrf:nativeSession().csrf,
 },expect.any(Object));
});
