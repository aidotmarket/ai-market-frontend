// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SellerWorkspaceConnection } from '@/api/sellerWorkspace';
import type { SavedListingDraft } from '@/api/sellerListingDraft';
import SavedWorkspaceData from './SavedWorkspaceData';
import SavedListingEditor from './SavedListingEditor';
import {createStandardSelection} from '@/api/listingLicenses';
import {DraftNotLoadedError,resetSellerListingDraftOwnerForTests,SellerListingDraftProvider,useSellerListingDraft,useSellerListingDraftStatus} from './SellerListingDraftStore';
const api = vi.hoisted(() => ({readListingSource:vi.fn(), saveListingSource:vi.fn(), listWorkspaceObjects:vi.fn(),readListingDraft:vi.fn(),saveListingDraft:vi.fn(),
  createIdempotencyKey:vi.fn(()=> 'sample-key'),uploadWorkspaceSample:vi.fn(),SAMPLE_MAX_FILES:10,SAMPLE_MAX_FILE_BYTES:64*1024*1024,SAMPLE_MAX_TOTAL_BYTES:256*1024*1024}));
vi.mock('@/api/sellerListingSource', () => ({readListingSource:async(id?:string)=>({source:await api.readListingSource(id),current_draft_id:id??null}),saveListingSource:async(...args:unknown[])=>({source:await api.saveListingSource(...args),current_draft_id:args[3]??null})}));
vi.mock('@/api/sellerListingDraft',()=>api);
vi.mock('@/api/sellerWorkspace', () => api);
const legal=vi.hoisted(()=>({getSellerLegalIdentity:vi.fn(),refreshSellerLegalIdentity:vi.fn()}));
vi.mock('@/api/sellerLegalIdentity',async(importOriginal)=>({...await importOriginal<typeof import('@/api/sellerLegalIdentity')>(),...legal}));
const connection = {id:'connection-1',version:1,status:'verified',bucket:'synthetic',prefix:'data'} as SellerWorkspaceConnection;
const object = {key:'data/example.csv',version_id:null,etag:'synthetic',size:42,last_modified:null,format_candidate:'csv'};
const content = {connection_id:connection.id,connection_version:1,version_mode:'current',objects:[{key:object.key,version_id:null,etag:object.etag,size:42}]};
afterEach(()=>{cleanup();resetSellerListingDraftOwnerForTests();});
beforeEach(() => {vi.resetAllMocks(); api.listWorkspaceObjects.mockResolvedValue({objects:[object],next_cursor:null});api.readListingDraft.mockResolvedValue(null);
  const known={status:'known',source:'stripe_connect',legal_name:'Seller Ltd',jurisdiction:'GB',version:1};
  legal.refreshSellerLegalIdentity.mockResolvedValue(known);legal.getSellerLegalIdentity.mockResolvedValue(known);
});
const renderData=(connections=[connection],sampleCapability=false)=>render(<SellerListingDraftProvider enabled sampleCapability={sampleCapability}><SavedWorkspaceData enabled connections={connections} /></SellerListingDraftProvider>);

it.each(['exact','changed'] as const)('source save %s retry on a superseded draft shows plain guidance and reloads the current draft',async kind=>{
 const original={draft_id:'original',authority_version_id:'authority',version:1,content:{brief:'',title:'Old',description:'',category:'',tags:'',price:'',license:''},updated_at:''};
 api.readListingDraft.mockResolvedValueOnce(original);
 api.readListingSource.mockResolvedValue(null);
 api.listWorkspaceObjects.mockResolvedValue({objects:[object,{...object,key:'data/other.csv'}],next_cursor:null});
 api.saveListingSource.mockRejectedValueOnce(new Error('lost response')).mockRejectedValueOnce({isAxiosError:true,response:{status:409,data:{detail:{code:'DRAFT_SUPERSEDED'}}}});
 let store!:ReturnType<typeof useSellerListingDraft>;
 function Capture(){store=useSellerListingDraft();return null;}
 render(<SellerListingDraftProvider enabled sampleCapability={false}><Capture/><SavedWorkspaceData enabled connections={[connection]}/></SellerListingDraftProvider>);
 await waitFor(()=>expect(store.draft?.draft_id).toBe('original'));
 fireEvent.click(await screen.findByRole('checkbox',{name:'Select data/example.csv'}));
 fireEvent.click(screen.getByRole('button',{name:'Save selected files'}));
 fireEvent.click(screen.getByRole('button',{name:'Confirm selection'}));
 await screen.findByText(/Saving could not be confirmed/);
 if(kind==='changed')fireEvent.click(screen.getByRole('checkbox',{name:'Select data/other.csv'}));
 api.readListingDraft.mockResolvedValueOnce({...original,draft_id:'current',authority_version_id:null,content:{...original.content,title:'Current'}});
 fireEvent.click(screen.getByRole('button',{name:'Save selected files'}));
 fireEvent.click(screen.getByRole('button',{name:'Confirm selection'}));
 await screen.findByText(/This import was replaced by a newer import or a new listing/);
 await waitFor(()=>expect(store.draft?.draft_id).toBe('current'));
 expect(api.readListingDraft).toHaveBeenCalledTimes(2);
 expect(api.saveListingSource).toHaveBeenCalledTimes(2);
 const [first,second]=api.saveListingSource.mock.calls;
 expect(first[3]).toBe('original');expect(second[3]).toBe('original');
 if(kind==='exact')expect(second).toEqual(first);
 else{expect(second[2]).not.toBe(first[2]);expect(second[0].objects).toHaveLength(2);}
});
const renderLicensedData=(sampleCapability=false)=>render(<SellerListingDraftProvider enabled sampleCapability={sampleCapability}><SavedWorkspaceData enabled connections={[connection]} listingLicensesEnabled /></SellerListingDraftProvider>);
const DraftStatus=()=>{const status=useSellerListingDraftStatus();return <p data-testid="draft-status">{status.selectionSavePending?`pending:${status.sampleIndices.join(',')}`:status.selectionSaveFailed?'failed':'ready'}</p>;};
function openTerms(){
 fireEvent.click(screen.getByRole('link',{name:'Read licence'}));fireEvent.keyDown(document,{key:'Escape'});
 fireEvent.click(screen.getByRole('button',{name:'Read Marketplace Listing Covenant'}));fireEvent.keyDown(document,{key:'Escape'});
}

it('refuses any store save before the draft has been read',async()=>{
 let save!:ReturnType<typeof useSellerListingDraft>['saveListingFields'];
 function Capture(){save=useSellerListingDraft().saveListingFields;return null;}
 render(<SellerListingDraftProvider enabled sampleCapability={false}><Capture/></SellerListingDraftProvider>);
 await expect(save({brief:'',title:'',description:'',category:'',tags:'',price:'',license:''})).rejects.toBeInstanceOf(DraftNotLoadedError);
 expect(api.saveListingDraft).not.toHaveBeenCalled();
});
it('releases pending sample state when the first save assigns the empty draft an ID',async()=>{
 let store!:ReturnType<typeof useSellerListingDraft>;
 function Capture(){store=useSellerListingDraft();return null;}
 api.saveListingDraft.mockImplementation(async content=>({draft_id:'first-draft',version:1,updated_at:'now',content}));
 render(<SellerListingDraftProvider enabled sampleCapability><Capture/></SellerListingDraftProvider>);
 await waitFor(()=>expect(store.loaded).toBe(true));
 await act(async()=>{await store.saveSamples([0]);});
 expect(store.draft?.draft_id).toBe('first-draft');expect(store.sampleIndices).toEqual([0]);
 expect(store.selectionSavePending).toBe(false);expect(store.selectionSaveFailed).toBe(false);
});
it('persists a queued untick after the first save assigns a draft ID without retry',async()=>{
 let store!:ReturnType<typeof useSellerListingDraft>;
 function Capture(){store=useSellerListingDraft();return null;}
 let finishFirst!:(value:unknown)=>void;
 api.saveListingDraft.mockImplementationOnce(()=>new Promise(resolve=>{finishFirst=resolve;}))
   .mockImplementationOnce(async content=>({draft_id:'first-draft',version:2,updated_at:'now',content}));
 render(<SellerListingDraftProvider enabled sampleCapability><Capture/></SellerListingDraftProvider>);
 await waitFor(()=>expect(store.loaded).toBe(true));
 expect(store.draft).toBeNull();
 let queued!:Promise<PromiseSettledResult<Awaited<ReturnType<typeof store.saveSamples>>>[]>;
 await act(async()=>{
   queued=Promise.allSettled([store.saveSamples([0]),store.saveSamples([])]);
   await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledOnce());
 });
 expect(api.saveListingDraft.mock.calls[0][1]).toBe(0);
 expect(store.selectionSavePending).toBe(true);
 await act(async()=>{finishFirst({draft_id:'first-draft',version:1,updated_at:'now',content:api.saveListingDraft.mock.calls[0][0]});await queued;});
 expect((await queued).map(result=>result.status)).toEqual(['fulfilled','fulfilled']);
 expect(api.saveListingDraft).toHaveBeenCalledTimes(2);
 expect(api.saveListingDraft.mock.calls[1][1]).toBe(1);
 expect(api.saveListingDraft.mock.calls[1][0]).toEqual({...api.saveListingDraft.mock.calls[0][0],sample_decision:'none',sample_object_indices:[]});
 expect(store.draft?.draft_id).toBe('first-draft');expect(store.draft?.version).toBe(2);expect(store.sampleIndices).toEqual([]);
 expect(store.selectionSavePending).toBe(false);expect(store.selectionSaveFailed).toBe(false);
});
it('merges a queued licence save over the latest same-draft listing write without retry',async()=>{
 const selection=createStandardSelection();
 const draft={draft_id:'same-draft',version:4,content:{brief:'brief',title:'Offer',description:'Description',category:'Retail',tags:'retail',price:'25',license:'Research',sample_decision:'member_files' as const,sample_object_indices:[0]},updated_at:'2026-09-18T12:00:00Z'};
 api.readListingDraft.mockResolvedValue(draft);
 let finishFirst!:(value:unknown)=>void;
 api.saveListingDraft.mockImplementationOnce(()=>new Promise(resolve=>{finishFirst=resolve;}))
   .mockImplementationOnce(async saved=>({...draft,version:6,content:saved}));
 let store!:ReturnType<typeof useSellerListingDraft>;
 function Capture(){store=useSellerListingDraft();return null;}
 render(<SellerListingDraftProvider enabled sampleCapability><Capture/></SellerListingDraftProvider>);
 await waitFor(()=>expect(store.loaded).toBe(true));
 let first!:Promise<number>;let second!:Promise<void>;
 let queued!:Promise<PromiseSettledResult<unknown>[]>;
 await act(async()=>{first=store.saveListingFields({...draft.content,title:'Updated title',description_source_version:null});second=store.saveLicenseSelection(selection);queued=Promise.allSettled([first,second]);await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledOnce());});
 await act(async()=>{finishFirst({...draft,version:5,content:{...draft.content,title:'Updated title',description_source_version:null}});await queued;});
 expect((await queued).map(result=>result.status)).toEqual(['fulfilled','fulfilled']);
 expect(api.saveListingDraft).toHaveBeenCalledTimes(2);
 expect(api.saveListingDraft.mock.calls[1][0]).toEqual({...draft.content,title:'Updated title',description_source_version:null,license_selection:selection});
 expect(api.saveListingDraft.mock.calls[1][1]).toBe(5);
});
it.each([undefined,4])('uses the latest queued listing version unless an editor baseline is explicit (%s)',async baselineVersion=>{
 const draft={draft_id:'same-draft',version:4,content:{brief:'',title:'Offer',description:'',category:'',tags:'',price:'',license:''},updated_at:'now'};
 api.readListingDraft.mockResolvedValue(draft);
 let finishFirst!:(value:unknown)=>void;
 api.saveListingDraft.mockImplementationOnce(()=>new Promise(resolve=>{finishFirst=resolve;}))
   .mockImplementationOnce(async(content,version)=>({...draft,content,version:version+1}));
 let store!:ReturnType<typeof useSellerListingDraft>;
 function Capture(){store=useSellerListingDraft();return null;}
 render(<SellerListingDraftProvider enabled sampleCapability><Capture/></SellerListingDraftProvider>);
 await waitFor(()=>expect(store.loaded).toBe(true));
 let queued!:Promise<unknown[]>;
 await act(async()=>{
   queued=Promise.all([store.saveSamples([0]),store.saveListingFields({...draft.content,title:'Updated title'},baselineVersion)]);
   await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledOnce());
 });
 await act(async()=>{finishFirst({...draft,version:5,content:{...draft.content,sample_decision:'member_files',sample_object_indices:[0]}});await queued;});
 expect(api.saveListingDraft).toHaveBeenCalledTimes(2);
 expect(api.saveListingDraft.mock.calls[1][0]).toMatchObject({title:'Updated title',sample_decision:'member_files',sample_object_indices:[0]});
 expect(api.saveListingDraft.mock.calls[1][1]).toBe(baselineVersion??5);
 expect(store.selectionSavePending).toBe(false);expect(store.selectionSaveFailed).toBe(false);
});
it('restores the selected files from the account', async () => {
  api.readListingSource.mockResolvedValue({version:2, content, connection_current:true});
  renderData();
  const checkbox = await screen.findByRole('checkbox', {name:`Select ${object.key}`});
  expect((checkbox as HTMLInputElement).checked).toBe(true);
  expect(screen.getByText(/File selection saved to your account/)).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Save selected files'})).toBeNull();
});
it('does not save an incomplete unchanged licence choice',async()=>{
 const draft={version:4,content:{brief:'brief',title:'Offer',description:'Description',category:'Retail',tags:'retail',price:'25',license:'Research'},updated_at:'2026-09-18T12:00:00Z'};
 api.readListingSource.mockResolvedValue({version:2,content,connection_current:true});
 api.readListingDraft.mockResolvedValue(draft);
 api.saveListingDraft.mockImplementation(async saved=>({version:5,content:saved,updated_at:draft.updated_at}));
 renderLicensedData();
 const button=await screen.findByRole('button',{name:'Save licence choice'});
 expect((button as HTMLButtonElement).disabled).toBe(true);
 expect(screen.getByText(/Licence choice incomplete/)).toBeTruthy();
 expect(api.saveListingDraft).not.toHaveBeenCalled();
});
it('blocks licence saving and explains why when legal identity is required',async()=>{
 const draft={version:4,content:{brief:'brief',title:'Offer',description:'Description',category:'Retail',tags:'retail',price:'25',license:'Research'},updated_at:'2026-09-18T12:00:00Z'};
 const required={status:'required',source:null,legal_name:null,jurisdiction:null,version:null};
 legal.refreshSellerLegalIdentity.mockResolvedValue(required);legal.getSellerLegalIdentity.mockResolvedValue(required);
 api.readListingSource.mockResolvedValue({version:2,content,connection_current:true});api.readListingDraft.mockResolvedValue(draft);
 renderLicensedData();
 await screen.findByText(/Your legal name and country are not saved/);
 expect((screen.getByRole('button',{name:'Save licence choice'}) as HTMLButtonElement).disabled).toBe(true);
 expect(screen.getByText(/Licence choice is not saved because your legal identity is not confirmed/)).toBeTruthy();
 expect(api.saveListingDraft).not.toHaveBeenCalled();
});
it('saves only a complete licence selection',async()=>{
 const draft={version:4,content:{brief:'brief',title:'Offer',description:'Description',category:'Retail',tags:'retail',price:'25',license:'Research',sample_decision:'member_files',sample_object_indices:[0],other_metadata:{source:'unchanged'}},updated_at:'2026-09-18T12:00:00Z'};
 api.readListingSource.mockResolvedValue({version:2,content,connection_current:true});
 api.readListingDraft.mockResolvedValue(draft);
 api.saveListingDraft.mockImplementation(async saved=>({version:5,content:saved,updated_at:draft.updated_at}));
 renderLicensedData();
 await screen.findByRole('button',{name:'Save licence choice'});
 fireEvent.change(await screen.findByLabelText('Signer full name'),{target:{value:'Sam Seller'}});
 fireEvent.change(screen.getByLabelText('Signer title'),{target:{value:'Director'}});
 const details=screen.getByText('Read the summary and full terms').closest('details')!;
 Object.defineProperty(details,'open',{value:true,configurable:true});
 fireEvent(details,new Event('toggle'));
 openTerms();
 fireEvent.click(screen.getByLabelText('Confirm covenant and authority'));
 fireEvent.click(screen.getByRole('button',{name:'Save licence choice'}));
 await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledOnce());
 expect(api.readListingDraft).toHaveBeenCalledOnce();
 expect(api.saveListingDraft.mock.calls[0][1]).toBe(4);
 expect(api.saveListingDraft.mock.calls[0][0]).toEqual({...draft.content,license_selection:expect.any(Object)});
 expect(api.saveListingDraft.mock.calls[0][0].license_selection.seller_acceptance).toEqual({signer_name:'Sam Seller',signer_title:'Director',authority_confirmed:true});
 await waitFor(()=>expect(screen.queryByRole('button',{name:'Save licence choice'})).toBeNull());
 expect(screen.getByText('Licence choice saved to your account.')).toBeTruthy();
 expect(screen.queryByText('Licence choice saved.')).toBeNull();
});
it.each([false,true])('keeps the saved licence visible after a listing edit with sample capability %s',async(sampleCapability)=>{
 const selection={...createStandardSelection(),identity_version:1,seller_acceptance:{signer_name:'Sam Seller',signer_title:'Director',authority_confirmed:true}};
 const draft={version:4,content:{brief:'brief',title:'Offer',description:'Description',category:'Retail',tags:'retail',price:'25',license:'Research',license_selection:selection,sample_decision:'member_files',sample_object_indices:[0]},updated_at:'2026-09-18T12:00:00Z'};
 api.readListingSource.mockResolvedValue({version:2,content,connection_current:true});
 api.readListingDraft.mockResolvedValue(draft);
 api.saveListingDraft.mockImplementation(async saved=>({version:5,content:saved,updated_at:draft.updated_at}));
 render(<SellerListingDraftProvider enabled sampleCapability={sampleCapability}><SavedWorkspaceData enabled connections={[connection]} listingLicensesEnabled/><SavedListingEditor active/></SellerListingDraftProvider>);
 fireEvent.change(await screen.findByLabelText('Title'),{target:{value:'Updated title'}});
 fireEvent.click(screen.getByRole('button',{name:'Save private draft'}));
 await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledOnce());
 expect(api.saveListingDraft).toHaveBeenCalledWith({...draft.content,title:'Updated title',description_source_version:null},4,expect.any(String));
 expect(await screen.findByText('Licence choice saved to your account.')).toBeTruthy();
});
it('blocks licence saving while legal edits are unsaved and clears the block after a revert',async()=>{
 const selection={...createStandardSelection(),identity_version:1,seller_acceptance:{signer_name:'Sam Seller',signer_title:'Director',authority_confirmed:true}};
 const draft={version:4,content:{license_selection:selection},updated_at:'2026-09-18T12:00:00Z'};
 const editable={status:'known',source:'seller_typed',legal_name:'Original Name',jurisdiction:'GB',version:1,seller_editable:true};
 legal.refreshSellerLegalIdentity.mockResolvedValue(editable);legal.getSellerLegalIdentity.mockResolvedValue(editable);
 api.readListingSource.mockResolvedValue({version:2,content,connection_current:true});api.readListingDraft.mockResolvedValue(draft);
 renderLicensedData();
 await screen.findByText('Legal name on the licence: Original Name (GB)');
 expect(screen.queryByRole('button',{name:'Save licence choice'})).toBeNull();
 fireEvent.change(screen.getByLabelText('Signer title'),{target:{value:'Owner'}});
 expect((screen.getByRole('button',{name:'Save licence choice'}) as HTMLButtonElement).disabled).toBe(false);
 fireEvent.click(screen.getByRole('button',{name:'Edit legal details'}));
 expect(screen.queryByRole('button',{name:'Save legal details'})).toBeNull();
 fireEvent.change(screen.getByLabelText('Legal name'),{target:{value:'Changed Name'}});
 expect(await screen.findByText('Save your legal name and country first')).toBeTruthy();
 expect((screen.getByRole('button',{name:'Save licence choice'}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(screen.getByRole('button',{name:'Save licence choice'}));
 expect(api.saveListingDraft).not.toHaveBeenCalled();
 fireEvent.change(screen.getByLabelText('Legal name'),{target:{value:'Original Name'}});
 await waitFor(()=>expect(screen.queryByText('Save your legal name and country first')).toBeNull());
 expect(screen.queryByRole('button',{name:'Save legal details'})).toBeNull();
 expect((screen.getByRole('button',{name:'Save licence choice'}) as HTMLButtonElement).disabled).toBe(false);
});
it('explains when listing drafts are unavailable and hides licence save',async()=>{
 api.readListingSource.mockResolvedValue({version:2,content,connection_current:true});
 render(<SellerListingDraftProvider enabled={false} sampleCapability={false}><SavedWorkspaceData enabled connections={[connection]} listingLicensesEnabled/></SellerListingDraftProvider>);
 expect(await screen.findByText("Licence choices need a saved listing draft. Open Describe and price to save your draft, then return here.")).toBeTruthy();
 expect(screen.queryByRole('button',{name:'Save licence choice'})).toBeNull();
 expect(api.readListingDraft).not.toHaveBeenCalled();
});
it('blocks licence save until the draft read finishes and offers retry after a read failure',async()=>{
 let rejectRead!:(reason:Error)=>void;
 api.readListingSource.mockResolvedValue({version:2,content,connection_current:true});
 api.readListingDraft.mockImplementationOnce(()=>new Promise((_resolve,reject)=>{rejectRead=reject;})).mockResolvedValueOnce(null);
 renderLicensedData();
 expect(await screen.findByText('Loading your saved draft…')).toBeTruthy();
 expect(screen.queryByRole('button',{name:'Save licence choice'})).toBeNull();
 expect(api.saveListingDraft).not.toHaveBeenCalled();
 await act(async()=>rejectRead(new Error('offline')));
 await screen.findByText(/Your saved draft could not be loaded/);
 expect(screen.queryByRole('button',{name:'Save licence choice'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Try loading draft again'}));
 await waitFor(()=>expect(api.readListingDraft).toHaveBeenCalledTimes(2));
});
it('reloads on a 409 without discarding the unsaved licence choice',async()=>{
 const draft={version:4,content:{brief:'brief',title:'Offer',description:'Description',category:'Retail',tags:'retail',price:'25',license:'Research'},updated_at:'2026-09-18T12:00:00Z'};
 api.readListingSource.mockResolvedValue({version:2,content,connection_current:true});
 api.readListingDraft.mockResolvedValueOnce(draft).mockResolvedValueOnce({...draft,version:5});
 api.saveListingDraft.mockRejectedValueOnce({isAxiosError:true,response:{status:409}}).mockImplementation(async saved=>({version:6,content:saved,updated_at:draft.updated_at}));
 renderLicensedData();
 await waitFor(()=>expect(api.readListingDraft).toHaveBeenCalledOnce());
 fireEvent.change(await screen.findByLabelText('Signer full name'),{target:{value:'Sam Seller'}});
 fireEvent.change(screen.getByLabelText('Signer title'),{target:{value:'Director'}});
 const details=screen.getByText('Read the summary and full terms').closest('details')!;
 Object.defineProperty(details,'open',{value:true,configurable:true});fireEvent(details,new Event('toggle'));openTerms();
 fireEvent.click(screen.getByLabelText('Confirm covenant and authority'));
 fireEvent.click(screen.getByRole('button',{name:'Save licence choice'}));
 expect((await screen.findByRole('alert')).textContent).toContain('Your draft was changed elsewhere; we reloaded it. Check your licence choice and save again.');
 await waitFor(()=>expect(api.readListingDraft).toHaveBeenCalledTimes(2));
 expect((screen.getByLabelText('Signer full name') as HTMLInputElement).value).toBe('Sam Seller');
 fireEvent.click(screen.getByRole('button',{name:'Save licence choice'}));
 await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledTimes(2));
 expect(api.saveListingDraft.mock.calls[1][1]).toBe(5);
});
it.each([{}, {base_listing_version_id:'published-version'}])('uses the editor draft lineage to bind the sample POST and PUT (%j)',async lineage=>{
  const draft={draft_id:'draft-1',version:4,content:{brief:'brief',title:'Offer',description:'Description',category:'Retail',tags:'retail',price:'25',license:'Research',sample_decision:'none',sample_object_indices:[]},updated_at:'2026-09-18T12:00:00Z',...lineage};
  const other={...draft,draft_id:'draft-2',content:{...draft.content,title:'Other listing'}};
  const rows=new Map([[draft.draft_id,draft],[other.draft_id,other]]);
  const pinned=Object.keys(lineage).length>0;
  let current=draft.draft_id;
  api.readListingSource.mockResolvedValue({version:2,content,connection_current:true});api.readListingDraft.mockResolvedValue(draft);
  api.uploadWorkspaceSample.mockImplementation(async()=>{
    if(pinned)current=other.draft_id; // The pointer moves in another tab before the PUT, at the same version.
    return {index:0,size:42,sha256:'a'.repeat(64),binding:'size_only'};
  });
  api.saveListingDraft.mockImplementation(async(saved,version,_requestId,targetId)=>{
    const id=targetId??current;
    const row=rows.get(id)!;
    expect(version).toBe(row.version);
    const result={...row,version:version+1,content:saved};
    rows.set(id,result);
    return result;
  });
  renderData([connection],true);
  fireEvent.click(await screen.findByRole('checkbox',{name:/Offer example.csv.*free sample/}));
  const file=new File([new Uint8Array(42)],'example.csv');
  fireEvent.change(screen.getByLabelText(/Upload sample example.csv/),{target:{files:[file]}});
  await screen.findByText('Uploaded and saved for review.');
  const savedContent={...draft.content,sample_decision:'member_files',sample_object_indices:[0]};
  expect(api.uploadWorkspaceSample).toHaveBeenCalledExactlyOnceWith(connection.id,2,0,file,'sample-key',expect.any(Function),pinned?draft.draft_id:undefined);
  expect(api.saveListingDraft).toHaveBeenCalledExactlyOnceWith(savedContent,4,expect.any(String),...(pinned?[draft.draft_id]:[]));
  expect(rows.get(draft.draft_id)).toMatchObject({version:5,content:savedContent});
  expect(rows.get(other.draft_id)).toEqual(other);
});

const sampleDraft: SavedListingDraft = {
  draft_id: 'sample-draft', version: 4, updated_at: '',
  content: {brief:'',title:'Offer',description:'',category:'',tags:'',price:'',license:'',
    sample_decision:'none',sample_object_indices:[]},
};
const selectedSampleDraft: SavedListingDraft = {
  ...sampleDraft, version: 5, content: {...sampleDraft.content,sample_decision:'member_files',sample_object_indices:[0]},
};
const uploadSuccess = 'Uploaded and saved for review.';
function loadSampleDraft(draft=sampleDraft) {
  api.readListingSource.mockResolvedValue({version:2,content,connection_current:true});
  api.readListingDraft.mockResolvedValue(draft);
  api.uploadWorkspaceSample.mockResolvedValue({index:0,size:42,sha256:'a'.repeat(64),binding:'size_only'});
  return render(<SellerListingDraftProvider enabled sampleCapability><SavedWorkspaceData enabled connections={[connection]}/><DraftStatus/></SellerListingDraftProvider>);
}
function uploadSampleCopy() {
  const file=new File([new Uint8Array(42)],'example.csv');
  fireEvent.change(screen.getByLabelText(/Upload sample example.csv/),{target:{files:[file]}});
}

it('waits for the selection PUT for the latest upload at the same index',async()=>{
  let resolveFirst!:(value:SavedListingDraft)=>void;
  let resolveSecond!:(value:SavedListingDraft)=>void;
  api.saveListingDraft.mockImplementationOnce(()=>new Promise(resolve=>{resolveFirst=resolve;}))
    .mockImplementationOnce(()=>new Promise(resolve=>{resolveSecond=resolve;}));
  loadSampleDraft();
  fireEvent.click(await screen.findByRole('checkbox',{name:/Offer example.csv.*free sample/}));
  expect(screen.getByText('Upload a local copy or untick this sample.')).toBeTruthy();
  expect(screen.getByTestId('draft-status').textContent).toBe('pending:');
  uploadSampleCopy();
  await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledTimes(1));
  expect(screen.queryByText(uploadSuccess)).toBeNull();

  uploadSampleCopy();
  await waitFor(()=>expect(api.uploadWorkspaceSample).toHaveBeenCalledTimes(2));
  await act(async()=>resolveFirst(selectedSampleDraft));
  await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledTimes(2));
  expect(api.saveListingDraft.mock.calls.map(call=>call[1])).toEqual([4,5]);
  expect(screen.getByTestId('draft-status').textContent).toBe('pending:0');
  expect(screen.queryByText(uploadSuccess)).toBeNull();

  await act(async()=>resolveSecond({...selectedSampleDraft,version:6}));
  expect(screen.getByText(uploadSuccess)).toBeTruthy();
  expect(screen.getByTestId('draft-status').textContent).toBe('ready');

  api.saveListingDraft.mockResolvedValueOnce({...sampleDraft,version:7});
  const tick=screen.getByRole('checkbox',{name:/Offer example.csv.*free sample/});
  fireEvent.click(tick);
  await waitFor(()=>expect(screen.getByTestId('draft-status').textContent).toBe('ready'));
  fireEvent.click(tick);
  expect(screen.queryByText(uploadSuccess)).toBeNull();
  expect(screen.getByText('Upload a local copy or untick this sample.')).toBeTruthy();
  expect(api.uploadWorkspaceSample).toHaveBeenCalledTimes(2);
  expect(api.saveListingDraft).toHaveBeenCalledTimes(3);
});

it.each([
  {order:'before', restored:true},
  {order:'after', restored:true},
  {order:'before', restored:false},
  {order:'after', restored:false},
])('keeps removal guidance $order the newer PUT until a replacement succeeds (restored: $restored)', async ({order, restored})=>{
  let rejectEarlier!:(failure:unknown)=>void;
  let resolveSave!:(value:SavedListingDraft)=>void;
  const draft=restored ? selectedSampleDraft : sampleDraft;
  const guide='Upload a local copy or untick this sample.';
  loadSampleDraft(draft);
  api.uploadWorkspaceSample.mockImplementationOnce(()=>new Promise((_resolve,reject)=>{rejectEarlier=reject;}));
  api.saveListingDraft.mockImplementationOnce(()=>new Promise(resolve=>{resolveSave=resolve;}));
  const tick=await screen.findByRole('checkbox',{name:/Offer example.csv.*free sample/});
  if (!restored) fireEvent.click(tick);

  uploadSampleCopy();
  expect(screen.queryByText(guide)).toBeNull();
  uploadSampleCopy();
  await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledOnce());
  expect(api.uploadWorkspaceSample).toHaveBeenCalledTimes(2);
  expect(api.saveListingDraft.mock.calls[0][1]).toBe(draft.version);

  const finishSave=()=>act(async()=>resolveSave({...selectedSampleDraft,version:draft.version+1}));
  if (order==='after') {
    await finishSave();
    expect(screen.getByText(uploadSuccess)).toBeTruthy();
    expect(screen.getByText('Replace uploaded copy')).toBeTruthy();
  }
  await act(async()=>rejectEarlier({isAxiosError:true,response:{status:409,data:{
    detail:'sample_upload_refused. The earlier sample file was removed.',
  }}}));
  const expectMissingCopy=()=>{
    expect(screen.getByRole('alert').textContent).toContain('Your previous draft copy was removed.');
    expect(screen.getByText(guide)).toBeTruthy();
    expect(screen.getByText('Upload local copy')).toBeTruthy();
    expect(screen.queryByText(uploadSuccess)).toBeNull();
    expect(screen.queryByText('Replace uploaded copy')).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
  };
  expectMissingCopy();
  if (order==='before') await finishSave();
  expectMissingCopy();
  expect(screen.getByText('Selected in draft')).toBeTruthy();

  let rejectReplacement!:(failure:Error)=>void;
  api.uploadWorkspaceSample.mockImplementationOnce(()=>new Promise((_resolve,reject)=>{rejectReplacement=reject;}));
  uploadSampleCopy();
  expect(screen.queryByText(guide)).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('Your previous draft copy was removed.');
  await act(async()=>rejectReplacement(new Error('offline')));
  expectMissingCopy();
  expect(api.saveListingDraft).toHaveBeenCalledOnce();

  api.saveListingDraft.mockImplementationOnce(()=>new Promise(resolve=>{resolveSave=resolve;}));
  uploadSampleCopy();
  await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText(uploadSuccess)).toBeNull();
  await act(async()=>resolveSave({...selectedSampleDraft,version:draft.version+2}));
  expect(screen.getByText(uploadSuccess)).toBeTruthy();
  expect(screen.getByText('Replace uploaded copy')).toBeTruthy();
  expect(screen.queryByText(guide)).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(api.saveListingDraft.mock.calls.map(call=>call[1])).toEqual([draft.version,draft.version+1]);
});

it('keeps removal evidence when a superseded upload finishes after the removal',async()=>{
  let rejectEarlier!:(failure:unknown)=>void;
  let finishSuperseded!:()=>void;
  let rejectReplacement!:(failure:Error)=>void;
  loadSampleDraft(selectedSampleDraft);
  api.uploadWorkspaceSample
    .mockImplementationOnce(()=>new Promise((_resolve,reject)=>{rejectEarlier=reject;}))
    .mockImplementationOnce(()=>new Promise(resolve=>{
      finishSuperseded=()=>resolve({index:0,size:42,sha256:'a'.repeat(64),binding:'size_only'});
    }))
    .mockImplementationOnce(()=>new Promise((_resolve,reject)=>{rejectReplacement=reject;}));
  api.saveListingDraft.mockResolvedValueOnce({...selectedSampleDraft,version:6});
  await screen.findByRole('checkbox',{name:/Offer example.csv.*free sample/});
  uploadSampleCopy();
  uploadSampleCopy();
  await act(async()=>rejectEarlier({isAxiosError:true,response:{status:409,data:{
    detail:'sample_upload_refused. The earlier sample file was removed.',
  }}}));
  expect(screen.queryByText('Upload a local copy or untick this sample.')).toBeNull();

  uploadSampleCopy();
  await act(async()=>{
    api.uploadWorkspaceSample.mock.calls[1][5](42,42);
    finishSuperseded();
  });
  expect(api.saveListingDraft).toHaveBeenCalledOnce();
  expect(screen.getByRole('alert').textContent).toContain('Your previous draft copy was removed.');
  expect(screen.queryByText(uploadSuccess)).toBeNull();
  expect(screen.queryByText('Sample copy')).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByText('Upload a local copy or untick this sample.')).toBeNull();

  await act(async()=>rejectReplacement(new Error('offline')));
  expect(screen.getByRole('alert').textContent).toContain('Your previous draft copy was removed.');
  expect(screen.getByText('Upload a local copy or untick this sample.')).toBeTruthy();
});

it.each([
  ['different draft', {...selectedSampleDraft,draft_id:'other-draft'}],
  ['missing draft ID', {...selectedSampleDraft,draft_id:undefined}],
  ['wrong version', {...selectedSampleDraft,version:4}],
  ['wrong decision', {...selectedSampleDraft,content:{...selectedSampleDraft.content,sample_decision:'none'}}],
  ['wrong indices', {...selectedSampleDraft,content:{...selectedSampleDraft.content,sample_object_indices:[0,1]}}],
])('withholds success when the selection PUT returns a %s',async(_name,response)=>{
  let resolveSave!:(value:unknown)=>void;
  api.saveListingDraft.mockImplementationOnce(()=>new Promise(resolve=>{resolveSave=resolve;}));
  loadSampleDraft();
  fireEvent.click(await screen.findByRole('checkbox',{name:/Offer example.csv.*free sample/}));
  uploadSampleCopy();
  await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledTimes(1));
  await act(async()=>resolveSave(response));
  expect(screen.queryByText(uploadSuccess)).toBeNull();
  expect(api.saveListingDraft).toHaveBeenCalledTimes(1);
});

it('treats a replayed selection request as unconfirmed for a replacement upload',async()=>{
  api.saveListingDraft.mockRejectedValueOnce(new Error('response lost')).mockResolvedValueOnce(selectedSampleDraft);
  loadSampleDraft();
  const tick=await screen.findByRole('checkbox',{name:/Offer example.csv.*free sample/});
  fireEvent.click(tick);
  uploadSampleCopy();
  await screen.findByText(/Choose the sample again to retry/);
  expect((tick as HTMLInputElement).checked).toBe(false);

  fireEvent.click(tick);
  uploadSampleCopy();
  await screen.findByText('Selected in draft');
  expect(api.uploadWorkspaceSample).toHaveBeenCalledTimes(2);
  expect(api.saveListingDraft).toHaveBeenCalledTimes(2);
  expect(api.saveListingDraft.mock.calls[1]).toEqual(api.saveListingDraft.mock.calls[0]);
  expect(screen.queryByText(uploadSuccess)).toBeNull();
});

it('rolls a tick back with the named alert when the draft PUT fails',async()=>{
  const draft={version:4,content:{brief:'brief',title:'Offer',description:'Description',category:'Retail',tags:'retail',price:'25',license:'Research'},updated_at:'2026-09-18T12:00:00Z'};
  api.readListingSource.mockResolvedValue({version:2,content,connection_current:true});api.readListingDraft.mockResolvedValue(draft);
  api.uploadWorkspaceSample.mockResolvedValue({index:0,size:42,sha256:'a'.repeat(64),binding:'size_only'});api.saveListingDraft.mockRejectedValue(new Error('network'));
  renderData([connection],true);
  const tick=await screen.findByRole('checkbox',{name:/Offer example.csv.*free sample/});fireEvent.click(tick);
  fireEvent.change(screen.getByLabelText(/Upload sample example.csv/),{target:{files:[new File([new Uint8Array(42)],'example.csv')]}});
  expect((await screen.findByRole('alert')).textContent).toContain('Choose the sample again to retry.');
  expect((tick as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByText(uploadSuccess)).toBeNull();
});
it('does not write the draft after a source save when no persisted sample selection exists',async()=>{
  api.readListingSource.mockResolvedValue(null);api.saveListingSource.mockResolvedValue({version:1,content,connection_current:true});
  renderData([connection],true);
  fireEvent.click(await screen.findByRole('checkbox',{name:`Select ${object.key}`}));fireEvent.click(screen.getByRole('button',{name:'Save selected files'}));fireEvent.click(screen.getByRole('button',{name:'Confirm selection'}));
  await screen.findByText(/File selection saved to your account/);
  expect(api.saveListingDraft).not.toHaveBeenCalled();
});
it('persists a rapid sample select then untick with the latest version and no retry or failure',async()=>{
  const draft={draft_id:'same-draft',version:4,content:{brief:'brief',title:'Offer',description:'Description',category:'Retail',tags:'retail',price:'25',license:'Research'},updated_at:'2026-09-18T12:00:00Z'};
  api.readListingSource.mockResolvedValue({version:2,content,connection_current:true});api.readListingDraft.mockResolvedValue(draft);
  api.uploadWorkspaceSample.mockResolvedValue({index:0,size:42,sha256:'a'.repeat(64),binding:'size_only'});
  let finishFirst!:(value:unknown)=>void;
  api.saveListingDraft.mockImplementationOnce(()=>new Promise(resolve=>{finishFirst=resolve;}))
    .mockImplementationOnce(async(saved)=>({...draft,version:6,content:saved}))
    .mockImplementationOnce(async(saved)=>({...draft,version:7,content:saved}));
  render(<SellerListingDraftProvider enabled sampleCapability><SavedWorkspaceData enabled connections={[connection]}/><DraftStatus/></SellerListingDraftProvider>);
  const tick=await screen.findByRole('checkbox',{name:/Offer example.csv.*free sample/});
  fireEvent.click(tick);
  fireEvent.change(screen.getByLabelText(/Upload sample example.csv/),{target:{files:[new File([new Uint8Array(42)],'example.csv')]}});
  await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledTimes(1));
  fireEvent.click(tick);
  expect((tick as HTMLInputElement).checked).toBe(false);
  expect(api.saveListingDraft).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('draft-status').textContent).toMatch(/^pending/);
  await act(async()=>finishFirst({...draft,version:5,content:{...draft.content,sample_decision:'member_files',sample_object_indices:[0]}}));
  expect(screen.queryByText(uploadSuccess)).toBeNull();
  await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledTimes(2));
  expect(api.saveListingDraft.mock.calls[1][0]).toEqual({...draft.content,sample_decision:'none',sample_object_indices:[]});
  expect(api.saveListingDraft.mock.calls[1][1]).toBe(5);
  await waitFor(()=>expect(screen.getByTestId('draft-status').textContent).toBe('ready'));
  expect((tick as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(tick);
  expect(screen.queryByText(uploadSuccess)).toBeNull();
  expect(screen.getByText('Upload a local copy or untick this sample.')).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Upload sample example.csv/),{target:{files:[new File([new Uint8Array(42)],'example.csv')]}});
  await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledTimes(3));
  expect(api.saveListingDraft.mock.calls[2][0]).toEqual({...draft.content,sample_decision:'member_files',sample_object_indices:[0]});
  expect(api.saveListingDraft.mock.calls[2][1]).toBe(6);
});
it('fences an upload completion when a source save advances the transaction epoch',async()=>{
  const second={...object,key:'data/second.csv',etag:'second'};
  const draft={version:4,content:{brief:'brief',title:'Offer',description:'Description',category:'Retail',tags:'retail',price:'25',license:'Research',sample_decision:'none',sample_object_indices:[]},updated_at:'2026-09-18T12:00:00Z'};
  api.readListingSource.mockResolvedValue({version:2,content,connection_current:true});api.readListingDraft.mockResolvedValue(draft);
  api.saveListingDraft.mockImplementation(async saved=>({version:5,content:saved,updated_at:draft.updated_at}));
  api.listWorkspaceObjects.mockResolvedValue({objects:[object,second],next_cursor:null});
  let finishUpload!:(value:unknown)=>void;let finishSource!:(value:unknown)=>void;
  api.uploadWorkspaceSample.mockReturnValue(new Promise(resolve=>{finishUpload=resolve;}));
  api.saveListingSource.mockReturnValue(new Promise(resolve=>{finishSource=resolve;}));
  render(<SellerListingDraftProvider enabled sampleCapability><SavedWorkspaceData enabled connections={[connection]}/><DraftStatus/></SellerListingDraftProvider>);
  const sampleTick=await screen.findByRole('checkbox',{name:/Offer example.csv.*free sample/});fireEvent.click(sampleTick);
  fireEvent.change(screen.getByLabelText(/Upload sample example.csv/),{target:{files:[new File([new Uint8Array(42)],'example.csv')]}});
  fireEvent.click(screen.getByRole('checkbox',{name:'Select data/second.csv'}));
  fireEvent.click(screen.getByRole('button',{name:'Save selected files'}));fireEvent.click(screen.getByRole('button',{name:'Confirm selection'}));
  expect(screen.getByTestId('draft-status').textContent).toMatch(/^pending/);
  await act(async()=>finishSource({version:3,content:{...content,objects:[...content.objects,{key:second.key,version_id:null,etag:second.etag,size:42}]},connection_current:true}));
  await waitFor(()=>expect((sampleTick as HTMLInputElement).checked).toBe(false));
  await act(async()=>finishUpload({index:0,size:42,sha256:'a'.repeat(64),binding:'size_only'}));
  await waitFor(()=>expect(screen.getByTestId('draft-status').textContent).toBe('ready'));
  expect(api.saveListingDraft).toHaveBeenCalledTimes(1);
  expect(api.saveListingDraft.mock.calls[0][0]).toEqual({...draft.content,sample_decision:'none',sample_object_indices:[]});
});
it('retries an unknown save with the same version and identity', async () => {
  api.readListingSource.mockResolvedValue(null);
  api.saveListingSource.mockRejectedValueOnce(new Error('network')).mockResolvedValue({version:1,content,connection_current:true});
  renderData();
  fireEvent.click(await screen.findByRole('checkbox', {name:`Select ${object.key}`}));
  fireEvent.click(screen.getByRole('button', {name:'Save selected files'}));
  fireEvent.click(screen.getByRole('button', {name:'Confirm selection'}));
  await screen.findByText(/Saving could not be confirmed/);
  fireEvent.click(screen.getByRole('button', {name:'Save selected files'}));
  fireEvent.click(screen.getByRole('button', {name:'Confirm selection'}));
  await screen.findByText(/File selection saved to your account/);
  expect(api.saveListingSource.mock.calls[0]).toEqual(api.saveListingSource.mock.calls[1]);
  expect(api.saveListingSource.mock.calls[0][0]).toEqual(content);
  expect(api.saveListingSource.mock.calls[0][1]).toBe(0);
});
it('does not open an empty file picker when the saved selection cannot be loaded', async () => {
  api.readListingSource.mockRejectedValue(new Error('network'));
  renderData();
  await screen.findByRole('alert');
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(api.listWorkspaceObjects).not.toHaveBeenCalled();
  api.readListingSource.mockResolvedValue(null);
  fireEvent.click(screen.getByRole('button', {name:'Try loading again'}));
  await waitFor(() => expect(api.listWorkspaceObjects).toHaveBeenCalledTimes(1));
});
it('keeps the connection fixed during a save and preserves newer checkbox edits', async () => {
  api.readListingSource.mockResolvedValue(null);
  let finish!: (value: unknown) => void;
  api.saveListingSource.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  renderData([connection,{...connection,id:'connection-2'}]);
  const checkbox = await screen.findByRole('checkbox', {name:`Select ${object.key}`});
  fireEvent.click(checkbox);
  fireEvent.click(screen.getByRole('button', {name:'Save selected files'}));
  fireEvent.click(screen.getByRole('button', {name:'Confirm selection'}));
  expect((screen.getByRole('combobox', {name:'Storage connection'}) as HTMLSelectElement).disabled).toBe(true);
  fireEvent.click(checkbox);
  await act(async () => finish({version:1,content,connection_current:true}));
  expect((checkbox as HTMLInputElement).checked).toBe(false);
  expect(screen.getByText(/Your saved file selection remains in your account/)).toBeTruthy();
  expect((screen.getByRole('combobox', {name:'Storage connection'}) as HTMLSelectElement).disabled).toBe(false);
});
it('keeps a local selection change when retrying a failed file read', async () => {
  api.readListingSource.mockResolvedValue({version:1,content,connection_current:true});
  api.listWorkspaceObjects.mockRejectedValueOnce(new Error('network')).mockResolvedValue({objects:[object],next_cursor:null});
  renderData();
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', {name:'Clear selection'}));
  fireEvent.click(screen.getByRole('button', {name:'Try again'}));
  const checkbox = await screen.findByRole('checkbox', {name:`Select ${object.key}`});
  expect((checkbox as HTMLInputElement).checked).toBe(false);
  expect(screen.getByText(/Your saved file selection remains in your account/)).toBeTruthy();
});

it('checks a complete folder and requires count-and-size confirmation before saving',async()=>{
 api.readListingSource.mockResolvedValue(null);
 api.listWorkspaceObjects.mockResolvedValueOnce({objects:[object],next_cursor:'browse-next'})
  .mockResolvedValueOnce({objects:[object],next_cursor:'folder-next'})
  .mockResolvedValueOnce({objects:[{...object,key:'data/sub/second.csv',size:1048576}],next_cursor:null});
 api.saveListingSource.mockResolvedValue({version:1,content,connection_current:true});
 renderData();
 await screen.findByRole('checkbox',{name:`Select ${object.key}`});
 fireEvent.click(screen.getByRole('button',{name:'Select entire connected folder'}));
 await screen.findByText(/2 files selected/);
 fireEvent.click(screen.getByRole('button',{name:'Save selected files'}));
 expect(screen.getByText(/You have chosen 2 files totaling 1 MB/)).toBeTruthy();
 expect(api.saveListingSource).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Change selection'}));
 expect(screen.queryByRole('region',{name:'Confirm file selection'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Save selected files'}));
 fireEvent.click(screen.getByRole('button',{name:'Confirm selection'}));
 await waitFor(()=>expect(api.saveListingSource).toHaveBeenCalledOnce());
 expect(api.saveListingSource.mock.calls[0][0].objects).toHaveLength(2);
});

it('confirms 22,000 files while rendering only one selected-file preview page',async()=>{
 const files=Array.from({length:22000},(_,i)=>({...object,key:`data/sub/file-${i}.csv`,size:1024}));
 api.readListingSource.mockResolvedValue(null);
 api.listWorkspaceObjects.mockImplementation(async(_id:string,_prefix:string,cursor?:string,limit?:number)=>{
  if(!limit)return {objects:files.slice(0,100),next_cursor:'browse'};
  const offset=Number(cursor??0);
  return {objects:files.slice(offset,offset+1000),next_cursor:offset+1000<files.length?String(offset+1000):null};
 });
 api.saveListingSource.mockImplementation(async(content)=>({version:1,content,connection_current:true}));
 renderData();
 await screen.findByRole('checkbox',{name:`Select ${files[0].key}`});
 fireEvent.click(screen.getByRole('button',{name:'Select entire connected folder'}));
 await screen.findByText(/22000 files selected/);
 await waitFor(()=>expect((screen.getByRole('button',{name:'Select entire connected folder'}) as HTMLButtonElement).disabled).toBe(false));
 expect(screen.getByRole('list',{name:'Selected files'}).children).toHaveLength(50);
 fireEvent.click(screen.getByRole('button',{name:'Next selected files'}));
 expect(screen.getByText('Showing 51–100 of 22,000')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Save selected files'}));
 expect(screen.getByText(/You have chosen 22,000 files totaling 21.5 MB/)).toBeTruthy();
 expect(api.saveListingSource).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Confirm selection'}));
 await waitFor(()=>expect(api.saveListingSource).toHaveBeenCalledOnce());
 expect(api.saveListingSource.mock.calls[0][0].objects).toHaveLength(22000);
});
