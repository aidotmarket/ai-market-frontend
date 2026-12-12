// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';
import SavedListingEditor from './SavedListingEditor';
import {createStandardSelection} from '@/api/listingLicenses';
import {resetSellerListingDraftOwnerForTests,SellerListingDraftProvider} from './SellerListingDraftStore';

const api = vi.hoisted(() => ({ readListingDraft: vi.fn(), saveListingDraft: vi.fn() }));
vi.mock('@/api/sellerListingDraft', () => api);
const content = { brief: '', title: 'Saved title', description: '', category: '', tags: '', price: '100', license: 'Research' };
beforeEach(() => {
  vi.clearAllMocks();
  api.readListingDraft.mockResolvedValue({ version: 3, content, updated_at: '2026-09-07T00:00:00Z' });
});
afterEach(()=>{cleanup();resetSellerListingDraftOwnerForTests();});
const renderEditor=(sampleCapability=false)=>render(<SellerListingDraftProvider enabled sampleCapability={sampleCapability}><SavedListingEditor active /></SellerListingDraftProvider>);

it('loads an account draft before editing and preserves newer edits during a save', async () => {
  let finish!: (result: { version: number; draft_id?:string; content?:typeof content }) => void;
  api.saveListingDraft.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  renderEditor();
  expect(screen.queryByLabelText('Title')).toBeNull();
  const title = await screen.findByLabelText('Title');
  expect((title as HTMLInputElement).value).toBe('Saved title');
  fireEvent.change(title, { target: { value: 'First edit' } });
  fireEvent.click(screen.getByText('Save private draft'));
  await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledOnce());
  expect(api.saveListingDraft.mock.calls[0][1]).toBe(3);
  fireEvent.change(title, { target: { value: 'Newer edit' } });
  await act(async () => finish({ version: 4, draft_id:'first-assigned-id', content:{...content,title:'First edit'} }));
  expect((title as HTMLInputElement).value).toBe('Newer edit');
  expect(screen.getByText(/You have unsaved changes/)).toBeTruthy();
});

it('reuses a request identity after an unknown save outcome', async () => {
  api.saveListingDraft.mockRejectedValueOnce(new Error('lost response')).mockResolvedValueOnce({ version: 4 });
  renderEditor();
  fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Retry me' } });
  fireEvent.click(screen.getByText('Save private draft'));
  await screen.findByText(/Saving could not be confirmed/);
  fireEvent.click(screen.getByText('Save private draft'));
  await screen.findByText(/Draft saved to your account/);
  expect(api.saveListingDraft.mock.calls[0]).toEqual(api.saveListingDraft.mock.calls[1]);
});

it('keeps the local draft on conflict and does not silently fetch over it', async () => {
  api.saveListingDraft.mockRejectedValue(new AxiosError('conflict', undefined, undefined, undefined, { status: 409 } as never));
  renderEditor();
  const title = await screen.findByLabelText('Title');
  fireEvent.change(title, { target: { value: 'Keep this edit' } });
  fireEvent.click(screen.getByText('Save private draft'));
  await screen.findByText(/This draft was saved elsewhere/);
  expect((title as HTMLInputElement).value).toBe('Keep this edit');
  expect(api.readListingDraft).toHaveBeenCalledTimes(1);
});

it('does not open a blank editor when the saved draft cannot be read', async () => {
  api.readListingDraft.mockRejectedValue(new Error('offline'));
  renderEditor();
  await screen.findByRole('alert');
  expect(screen.queryByLabelText('Title')).toBeNull();
  expect(api.saveListingDraft).not.toHaveBeenCalled();
});

it('explains an unsupported price before saving and allows correction', async () => {
  api.saveListingDraft.mockResolvedValue({version:4});
  renderEditor();
  const price = await screen.findByLabelText('Your price (USD)');
  fireEvent.change(price, {target:{value:'1000000'}});
  expect(screen.getByRole('alert').textContent).toContain('$999,999.99');
  expect((screen.getByText('Save private draft') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText('Save private draft'));
  expect(api.saveListingDraft).not.toHaveBeenCalled();
  fireEvent.change(price, {target:{value:'999999.99'}});
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByText('Save private draft'));
  await screen.findByText(/Draft saved to your account/);
  expect(api.saveListingDraft.mock.calls[0][0].price).toBe('999999.99');
});

it('adds a nullable source stamp to the draft PUT body and round-trips an active sample selection',async()=>{
  api.saveListingDraft.mockImplementation(async(saved)=>({version:4,content:saved,updated_at:'2026-09-18T00:00:00Z'}));
  renderEditor();
  fireEvent.change(await screen.findByLabelText('Title'),{target:{value:'Legacy edit'}});
  fireEvent.click(screen.getByText('Save private draft'));
  await screen.findByText(/Draft saved to your account/);
  expect(JSON.stringify(api.saveListingDraft.mock.calls[0][0])).toBe(JSON.stringify({...content,title:'Legacy edit',description_source_version:null}));
  cleanup();vi.clearAllMocks();
  const sampled={...content,sample_decision:'member_files' as const,sample_object_indices:[2]};
  api.readListingDraft.mockResolvedValue({version:3,content:sampled,updated_at:'2026-09-18T00:00:00Z'});
  api.saveListingDraft.mockImplementation(async(saved)=>({version:4,content:saved,updated_at:'2026-09-18T00:00:00Z'}));
  renderEditor(true);
  fireEvent.change(await screen.findByLabelText('Title'),{target:{value:'Sampled edit'}});
  fireEvent.click(screen.getByText('Save private draft'));
  await screen.findByText(/Draft saved to your account/);
  expect(api.saveListingDraft.mock.calls[0][0]).toEqual({...content,title:'Sampled edit',description_source_version:null,sample_decision:'member_files',sample_object_indices:[2]});
});

it.each([false,true])('preserves saved licence and sample metadata when sample capability is %s',async(sampleCapability)=>{
  const selection={...createStandardSelection(),seller_acceptance:{signer_name:'Sam Seller',signer_title:'Director',authority_confirmed:true}};
  const savedContent={...content,license_selection:selection,sample_decision:'member_files',sample_object_indices:[2],other_metadata:{source:'unchanged'}};
  api.readListingDraft.mockResolvedValue({version:4,content:savedContent,updated_at:'2026-09-18T00:00:00Z'});
  api.saveListingDraft.mockImplementation(async(saved)=>({version:5,content:saved,updated_at:'2026-09-18T00:00:00Z'}));
  renderEditor(sampleCapability);
  fireEvent.change(await screen.findByLabelText('Title'),{target:{value:'Updated title'}});
  fireEvent.click(screen.getByText('Save private draft'));
  await waitFor(()=>expect(api.saveListingDraft).toHaveBeenCalledOnce());
  expect(api.saveListingDraft).toHaveBeenCalledWith({...savedContent,title:'Updated title',description_source_version:null},4,expect.any(String));
  await screen.findByText(/Draft saved to your account/);
  expect(api.saveListingDraft.mock.results[0].value).toBeTruthy();
});

it('#1172 omitted-draft_id save racing an import uses existing 409 conflict guidance to reload current draft',async()=>{
 api.saveListingDraft.mockRejectedValue(new AxiosError('conflict',undefined,undefined,undefined,{status:409,data:{detail:'Draft changed. Reload the saved draft before saving again.'}} as never));
 renderEditor();fireEvent.change(await screen.findByLabelText('Title'),{target:{value:'Raced edit'}});
 fireEvent.click(screen.getByText('Save private draft'));
 await screen.findByText(/reload the Workspace to open the saved version/);
 expect(api.saveListingDraft).toHaveBeenCalledOnce();
});

it('DRAFT_SUPERSEDED save shows replacement guidance and reloads the current draft',async()=>{
 api.readListingDraft.mockResolvedValueOnce({draft_id:'original',version:3,authority_version_id:'original-version',content,updated_at:'2026-11-19T00:00:00Z'});
 renderEditor();fireEvent.change(await screen.findByLabelText('Title'),{target:{value:'Replaced edit'}});
 api.saveListingDraft.mockRejectedValueOnce(new AxiosError('replaced',undefined,undefined,undefined,{status:409,data:{detail:{code:'DRAFT_SUPERSEDED',message:'This draft was replaced by a newer listing draft'}}} as never));
 api.readListingDraft.mockResolvedValueOnce({draft_id:'new',version:4,authority_version_id:null,content:{...content,title:'Current draft'},updated_at:'2026-11-19T00:00:00Z'});
 fireEvent.click(screen.getByText('Save private draft'));
 expect(await screen.findByText(/This import was replaced by a newer import or a new listing/)).toBeTruthy();
 expect(api.readListingDraft).toHaveBeenCalledTimes(2);
 expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Current draft');
 api.saveListingDraft.mockImplementationOnce(async content=>({draft_id:'new',version:5,authority_version_id:null,content,updated_at:''}));
 fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Current edit'}});
 fireEvent.click(screen.getByText('Save private draft'));
 await screen.findByText(/Draft saved to your account/);
 expect(screen.queryByText(/This import was replaced by a newer import or a new listing/)).toBeNull();
});

it.each(['unchanged copy', 'edited copy', 'explicitly reconfirmed copy'] as const)(
  'saves the original language for %s through the normal editor', async mode => {
    const saved = { ...content, description:'Descripción original', listing_language:'es' };
    api.readListingDraft.mockResolvedValue({version:3,content:saved,updated_at:'2026-09-07T00:00:00Z'});
    api.saveListingDraft.mockImplementation(async (submitted, version) =>
      ({version:version+1,content:submitted,updated_at:'2026-09-07T00:00:00Z'}));
    renderEditor();
    const language = await screen.findByLabelText<HTMLSelectElement>('Original listing language');
    expect(language.value).toBe('es');
    if (mode === 'unchanged copy') {
      fireEvent.change(screen.getByLabelText('Your price (USD)'),{target:{value:'125'}});
    } else {
      fireEvent.change(screen.getByLabelText('Description'),{target:{value:'Descripción revisada'}});
      expect(language.value).toBe('');
      if (mode === 'explicitly reconfirmed copy') fireEvent.change(language,{target:{value:'es'}});
    }
    fireEvent.click(screen.getByRole('button',{name:'Save private draft'}));
    await waitFor(() => expect(api.saveListingDraft).toHaveBeenCalledOnce());
    const [submitted, version] = api.saveListingDraft.mock.calls[0];
    expect(version).toBe(3);
    if (mode === 'edited copy') expect(submitted).not.toHaveProperty('listing_language');
    else expect(submitted.listing_language).toBe('es');
  },
);

it('saves an explicit original language with a staged draft ID and version', async () => {
  const successor = {
    draft_id:'successor',base_listing_version_id:'base',version:7,updated_at:'2026-09-07T00:00:00Z',
    content:{...content,description:'原始描述',listing_language:'zh-Hans',sample_decision:'none',sample_object_indices:[]},
  };
  api.readListingDraft.mockResolvedValue(successor);
  api.saveListingDraft.mockImplementation(async saved => ({...successor,content:saved,version:8}));
  renderEditor();
  expect((await screen.findByLabelText<HTMLInputElement>('Title')).readOnly).toBe(true);
  fireEvent.change(screen.getByLabelText('Description'),{target:{value:'新描述'}});
  fireEvent.change(screen.getByLabelText('Original listing language'),{target:{value:'zh-Hans'}});
  fireEvent.click(screen.getByRole('button',{name:'Save private draft'}));
  await waitFor(() => expect(api.saveListingDraft).toHaveBeenCalledOnce());
  expect(api.saveListingDraft).toHaveBeenCalledWith(
    {...successor.content,description:'新描述'},7,expect.any(String),'successor',
  );
});
