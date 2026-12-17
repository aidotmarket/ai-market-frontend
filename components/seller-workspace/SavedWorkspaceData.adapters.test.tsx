// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type AxiosAdapter } from 'axios';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import { afterEach, expect, it } from 'vitest';
import { api } from '@/api/client';
import type { SavedListingDraft } from '@/api/sellerListingDraft';
import type { SourceRead } from '@/api/sellerListingSource';
import { uploadWorkspaceSample } from '@/api/sellerWorkspace';
import { categoryRows, emptyGuidedDraft, guidedCapabilities, guidedConnection, guidedObjects } from '@/tests/guidedListingFixture';
import { GuidedListingFlow } from './GuidedListingFlow';
import SavedWorkspaceData from './SavedWorkspaceData';
import { resetSellerListingDraftOwnerForTests, SellerListingDraftProvider } from './SellerListingDraftStore';

const originalAdapter = api.defaults.adapter;
const draftId = '00000000-0000-4000-8000-000000000022';
const otherDraftId = '00000000-0000-4000-8000-000000000033';
const secondObject = {...guidedObjects[0],key:'weekly/returns.csv',etag:'synthetic-returns'};
const source: SourceRead = { version: 3, connection_current: true, content: {
  connection_id: guidedConnection.id, connection_version: guidedConnection.version,
  version_mode: 'current', objects: [...guidedObjects,secondObject],
} };
const sample = new File([new Uint8Array(guidedObjects[0].size)], 'sales.csv');
const mount = (view: 'data' | 'review' = 'data') => render(
  <SellerListingDraftProvider enabled sampleCapability>
    <GuidedListingFlow capabilities={guidedCapabilities} connections={[guidedConnection]} view={view} navigate={() => {}}>
      {view === 'data' && <SavedWorkspaceData connections={[guidedConnection]} enabled />}
    </GuidedListingFlow>
  </SellerListingDraftProvider>
);
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
function fixture(version: number, hasSample = false, loseWrite = false) {
  resetSellerListingDraftOwnerForTests();
  let draft: SavedListingDraft = { draft_id: draftId, version, updated_at: 'now', content: {
    ...emptyGuidedDraft, ...(hasSample && {sample_decision:'member_files',sample_object_indices:[0]}),
  } };
  const upload = deferred(), save = deferred();
  const writes: unknown[] = [];
  const uploaded = new Set<number>();
  const sourceWrites: unknown[] = [];
  let savedSource = source;
  let rejectDraftSave = false;
  let failReadBack = false;
  let draftReadFailed = false;
  let reviewReads = 0;
  let uploadCount = 0;
  let currentDraftId = draftId;
  let failSource = false;
  let reviewCode = 'synthetic private diagnostic';
  let uploadFailure: {detail: string; status: number} | null = null;
  const fail = (config: Parameters<AxiosAdapter>[0],detail:unknown,status=500) => new AxiosError(
    'Synthetic refusal', 'ERR_BAD_RESPONSE', config, undefined, {
      data:{detail},status,statusText:'Failure',headers:{},config,
    });
  const adapter: AxiosAdapter = async config => {
    let data: unknown;
    const { method, url } = config;
    if (method === 'get' && url === '/capabilities') data = {};
    else if (method === 'get' && url?.endsWith('/categories')) data = categoryRows;
    else if (method === 'get' && url?.endsWith('/listing-draft')) {
      if (draftReadFailed) { draftReadFailed = false; throw fail(config,'synthetic draft read failure'); }
      data = { draft: {...draft,draft_id:currentDraftId} };
    }
    else if (method === 'get' && url?.endsWith('/listing-source')) {
      if (failSource) throw fail(config,'synthetic source failure');
      data = {source:savedSource,current_draft_id:currentDraftId};
    }
    else if (method === 'get' && url?.endsWith('/source-objects')) data = {objects:source.content.objects,next_cursor:null};
    else if (method === 'get' && url?.endsWith('/listing-review')) {
      reviewReads++;
      throw fail(config,reviewCode);
    } else if (method === 'post' && url === `/seller-workspace/listing-source/${guidedConnection.id}/3/samples/0`) {
      expect(config.params).toEqual({size:sample.size});
      expect(config.headers.get('Idempotency-Key')).toBeTruthy();
      uploadCount++;
      config.onUploadProgress?.({loaded:sample.size/2,total:sample.size,bytes:sample.size/2,lengthComputable:true});
      await upload.promise;
      if (uploadFailure?.status === 500) uploaded.delete(0);
      if(uploadFailure)throw fail(config,uploadFailure.detail,uploadFailure.status);
      uploaded.add(0);
      data = {index:0,size:sample.size,sha256:'a'.repeat(64),binding:'size_only'};
    } else if (method === 'put' && url?.endsWith('/listing-source')) {
      const body = JSON.parse(config.data);
      sourceWrites.push(body);
      expect(body.expected_version).toBe(savedSource.version);
      expect(body.expected_current_draft_id).toBe(currentDraftId);
      savedSource = {...savedSource,version:savedSource.version+1,content:body.content};
      uploaded.clear();
      data = {source:savedSource,current_draft_id:currentDraftId};
    } else if (method === 'put' && url?.endsWith('/listing-draft')) {
      const body = JSON.parse(config.data);
      writes.push(body);
      await save.promise;
      expect(body.expected_version).toBe(draft.version);
      expect(body).not.toHaveProperty('draft_id');
      if(rejectDraftSave)throw fail(config,'synthetic draft save failure');
      const saved = {...draft,version:draft.version+1,content:body.content};
      if (!loseWrite) draft = saved;
      if (failReadBack) { failReadBack = false; draftReadFailed = true; }
      data = {draft:saved};
    } else throw new Error(`Unexpected synthetic request ${method} ${url}`);
    return {data,status:200,statusText:'OK',headers:{},config};
  };
  api.defaults.adapter = adapter;
  return {
    upload,save,writes,sourceWrites,uploaded,draft:()=>draft,source:()=>savedSource,reviewReads:()=>reviewReads,uploadCount:()=>uploadCount,
    advanceSource:()=>{savedSource={...savedSource,version:savedSource.version+1};uploaded.clear();},
    switchDraft:()=>{currentDraftId=otherDraftId;},
    sourceUnavailable:(value:boolean)=>{failSource=value;},
    setReviewCode:(code:string)=>{reviewCode=code;},
    setUploadFailure:(failure: typeof uploadFailure)=>{uploadFailure=failure;},
    rejectDraftSave:(value:boolean)=>{rejectDraftSave=value;},
    failNextReadBack:()=>{failReadBack=true;},
  };
}
function signIn() {
  useAuthStore.setState({user:{id:'synthetic-seller'} as User,token:'synthetic-token'});
}
afterEach(() => {
  cleanup();
  api.defaults.adapter = originalAdapter;
  useAuthStore.setState({user:null,token:null});
  sessionStorage.clear();
});
const checkbox = () => screen.findByRole('checkbox', {name:'Offer sales.csv (file 1) as free sample'});
const input = () => screen.getByLabelText('Upload sample sales.csv (file 1)');
const guidance = () => within(screen.getByRole('region', {name:'Workspace sample files'}));

it.each([[1,false],[4,true]] as const)('shows upload and save confirmation in the mounted ordinary v%s draft', async (version, hasSample) => {
  signIn();
  const backend = fixture(version, hasSample);
  const mounted = mount();
  const box = await checkbox();
  const row = within(box.closest('tr')!);
  if (!hasSample) fireEvent.click(box);
  else expect(row.getByText('Sample choice saved. Upload availability unverified.')).toBeTruthy();
  expect(row.getByText('Selected')).toBeTruthy();
  fireEvent.change(input(), {target:{files:[sample]}});
  await waitFor(() => expect(backend.uploadCount()).toBe(1));
  expect(row.getByText('Uploading sample…')).toBeTruthy();
  expect(row.getByRole<HTMLProgressElement>('progressbar').value).toBe(50);
  expect(guidance().getByText(/Uploading sample/)).toBeTruthy();
  await act(async () => backend.upload.release());
  await waitFor(() => expect(backend.writes).toHaveLength(1));
  expect(row.getByText('Saving sample choice…')).toBeTruthy();
  expect(guidance().getByText(/Saving sample choice/)).toBeTruthy();
  expect(row.queryByText('Uploaded and saved for review.')).toBeNull();
  await act(async () => backend.save.release());
  await row.findByText('Uploaded and saved for review.');
  expect(guidance().getByText(/Uploaded and saved for review/)).toBeTruthy();
  expect(backend.writes[0]).toMatchObject({expected_version:version,content:{sample_decision:'member_files',sample_object_indices:[0]}});
  fireEvent.change(input(), {target:{files:[sample]}});
  await waitFor(() => expect(backend.writes).toHaveLength(2));
  expect(backend.writes[1]).toMatchObject({expected_version:version+1,content:{sample_decision:'member_files',sample_object_indices:[0]}});
  await row.findByText('Uploaded and saved for review.');
  expect(sessionStorage.length).toBe(0);
  fireEvent.click(screen.getByRole('checkbox',{name:'Offer returns.csv (file 2) as free sample'}));
  expect(guidance().getByText(/returns.csv.*Selected. Upload a local copy/)).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox'), {target:{value:'no matching rows'}});
  expect(screen.queryByRole('checkbox', {name:'Offer sales.csv (file 1) as free sample'})).toBeNull();
  expect(guidance().getByText(/Uploaded and saved for review/)).toBeTruthy();
  mounted.unmount();
  resetSellerListingDraftOwnerForTests();
  mount();
  const restored = await checkbox() as HTMLInputElement;
  expect(restored.checked).toBe(true);
  expect(within(restored.closest('tr')!).getByText('Sample choice saved. Upload availability unverified.')).toBeTruthy();
  expect(screen.queryAllByText(/Uploaded and saved for review/)).toHaveLength(0);
});

it.each([false,true])('shows a saved choice after an independent replacement retires the copy (legacy cache: %s)', async legacyCache => {
  signIn();
  const backend = fixture(4,true);
  const files = mount();
  await checkbox();
  fireEvent.change(input(), {target:{files:[sample]}});
  await act(async () => { backend.upload.release(); backend.save.release(); });
  await guidance().findByText(/sales.csv.*Uploaded and saved for review/);
  expect([...backend.uploaded]).toEqual([0]);
  const savedDraft = backend.draft();

  // The replacement came from another tab, bypassing this editor's attempt tracking.
  backend.setUploadFailure({detail:'sample_store_unavailable',status:500});
  await expect(uploadWorkspaceSample(guidedConnection.id,source.version,0,sample,'independent-replacement',()=>{}))
    .rejects.toMatchObject({response:{status:500}});
  expect(backend.uploaded.size).toBe(0);
  expect(backend.source()).toEqual(source);
  expect(backend.draft()).toEqual(savedDraft);
  if (legacyCache) {
    const key = JSON.stringify(['seller-sample-attempt','synthetic-seller',draftId,
      source.content.connection_id,source.content.connection_version,source.version]);
    sessionStorage.setItem(key,JSON.stringify({attempt:null,verified:[0]}));
  }
  files.unmount();
  resetSellerListingDraftOwnerForTests();

  mount();
  const restored = await checkbox() as HTMLInputElement;
  expect(restored.checked).toBe(true);
  expect(within(restored.closest('tr')!).getByText('Sample choice saved. Upload availability unverified.')).toBeTruthy();
  expect(guidance().getByText(/sales.csv.*Upload availability unverified/)).toBeTruthy();
  expect(screen.queryAllByText(/Uploaded and saved for review/)).toHaveLength(0);
  const nextButtons = screen.getAllByRole<HTMLButtonElement>('button',{name:'Next: Choose a licence →'});
  expect(nextButtons.every(button => !button.disabled)).toBe(true);
  expect(backend.uploadCount()).toBe(2);
  expect(backend.writes).toHaveLength(1);
  expect(backend.sourceWrites).toHaveLength(0);
  expect(sessionStorage.length).toBe(legacyCache?1:0);
});

it.each(['source','pointer'])('invalidates mounted confirmation when replacement preflight detects a changed %s', async changed => {
  signIn();
  const backend = fixture(4,true);
  mount();
  const box = await checkbox() as HTMLInputElement;
  const row = within(box.closest('tr')!);
  fireEvent.change(input(), {target:{files:[sample]}});
  await act(async () => { backend.upload.release(); backend.save.release(); });
  await row.findByText('Uploaded and saved for review.');
  if (changed === 'source') backend.advanceSource();
  else backend.switchDraft();

  fireEvent.change(input(), {target:{files:[sample]}});
  await guidance().findByText(/check your saved files before uploading/);
  expect(box.checked).toBe(true);
  expect(row.getByText('Sample choice saved. Upload availability unverified.')).toBeTruthy();
  expect(guidance().getByText(/sales.csv.*Upload availability unverified/)).toBeTruthy();
  expect(screen.queryAllByText(/Uploaded and saved for review/)).toHaveLength(0);
  expect(backend.uploadCount()).toBe(1);
  expect(backend.writes).toHaveLength(1);
  expect(sessionStorage.length).toBe(0);
});

it.each([[1,false],[4,true]] as const)('keeps upload verification bound to the source after a failed clear and full v%s draft remount', async (version, hasSample) => {
  signIn();
  const backend = fixture(version, hasSample);
  const files = mount();
  const original = await checkbox() as HTMLInputElement;
  if (!original.checked) fireEvent.click(original);
  fireEvent.change(input(), {target:{files:[sample]}});
  await act(async () => { backend.upload.release(); backend.save.release(); });
  await guidance().findByText(/sales.csv.*Uploaded and saved for review/);
  expect([...backend.uploaded]).toEqual([0]);

  backend.rejectDraftSave(true);
  fireEvent.click(screen.getByRole('checkbox', {name:`Select ${guidedObjects[0].key}`}));
  fireEvent.click(screen.getByRole('button', {name:'Save selected files'}));
  fireEvent.click(screen.getByRole('button', {name:'Confirm selection'}));
  await screen.findByText(/Your files were saved, but your sample choice could not be saved/);
  expect(backend.sourceWrites).toHaveLength(1);
  expect(backend.writes).toHaveLength(2);
  expect(backend.draft().content.sample_object_indices).toEqual([0]);
  expect(backend.uploaded.size).toBe(0);
  files.unmount();
  resetSellerListingDraftOwnerForTests();

  mount();
  const replacement = await screen.findByRole<HTMLInputElement>('checkbox',{name:'Offer returns.csv (file 1) as free sample'});
  expect(replacement.checked).toBe(true);
  expect(within(replacement.closest('tr')!).getByText('Sample choice saved. Upload availability unverified.')).toBeTruthy();
  expect(guidance().getByText(/returns.csv.*Upload availability unverified/)).toBeTruthy();
  expect(screen.queryAllByText(/Uploaded and saved for review/)).toHaveLength(0);
  expect(backend.writes).toHaveLength(2);
});

it.each([1,4])('preserves staged choices through failed removal and retry in an ordinary v%s draft', async version => {
  const backend = fixture(version, version===4);
  mount();
  const first = await checkbox() as HTMLInputElement;
  const second = screen.getByRole<HTMLInputElement>('checkbox',{name:'Offer returns.csv (file 2) as free sample'});
  if (!first.checked) fireEvent.click(first);
  fireEvent.change(input(), {target:{files:[sample]}});
  await act(async () => { backend.upload.release(); backend.save.release(); });
  await guidance().findByText(/sales.csv.*Uploaded and saved for review/);
  fireEvent.click(second);
  const expectStaged = () => {
    expect(second.checked).toBe(true);
    expect(guidance().getByText(/returns.csv.*Selected. Upload a local copy/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button',{name:'Next: Choose a licence →'}).disabled).toBe(true);
  };
  backend.rejectDraftSave(true);
  fireEvent.click(first);
  await guidance().findByText(/could not verify the saved sample/);
  expect(first.checked).toBe(true);
  expectStaged();

  backend.rejectDraftSave(false);
  fireEvent.click(first);
  await waitFor(() => expect(second.disabled).toBe(false));
  expect(first.checked).toBe(false);
  expectStaged();
  expect(backend.writes).toHaveLength(3);
  expect(backend.writes[2]).toEqual(backend.writes[1]);
  expect(backend.draft().content).toMatchObject({sample_decision:'none',sample_object_indices:[]});
});

it('keeps the background review failure off files and offers retry on Review', async () => {
  const backend = fixture(1);
  const files = mount();
  await checkbox();
  await waitFor(() => expect(backend.reviewReads()).toBeGreaterThan(0));
  expect(screen.queryByText("We couldn't load your saved review. Try again.")).toBeNull();
  files.unmount();
  mount('review');
  await screen.findByText("We couldn't load your saved review. Try again.");
  const reads = backend.reviewReads();
  fireEvent.click(screen.getByRole('button',{name:'Retry review'}));
  await waitFor(() => expect(backend.reviewReads()).toBeGreaterThan(reads));
});

it('withholds success if a successful PUT cannot be read back from the draft', async () => {
  const backend = fixture(1, false, true);
  mount();
  fireEvent.click(await checkbox());
  fireEvent.change(input(), {target:{files:[sample]}});
  await act(async () => { backend.upload.release(); backend.save.release(); });
  await waitFor(() => expect(backend.writes).toHaveLength(1));
  await guidance().findByText(/could not verify the saved sample/i);
  expect(screen.queryAllByText(/Uploaded and saved for review/)).toHaveLength(0);
});

it('clears an uncertain committed choice at the receipt version even when its row is filtered out', async () => {
  signIn();
  const backend = fixture(1);
  backend.failNextReadBack();
  mount();
  fireEvent.click(await checkbox());
  fireEvent.change(input(), {target:{files:[sample]}});
  await act(async () => { backend.upload.release(); backend.save.release(); });
  await guidance().findByText(/could not verify the saved sample/);
  expect(screen.queryAllByText(/Uploaded and saved for review/)).toHaveLength(0);
  expect(backend.draft().version).toBe(2);
  fireEvent.change(screen.getByRole('searchbox'), {target:{value:'no matching rows'}});
  fireEvent.click(guidance().getByRole('button',{name:'Clear pending sample choice'}));
  await waitFor(() => expect(backend.draft().version).toBe(3));
  await waitFor(() => expect(guidance().queryByRole('button',{name:'Clear pending sample choice'})).toBeNull());
  expect(backend.writes[1]).toMatchObject({expected_version:2,content:{sample_decision:'none',sample_object_indices:[]}});
});

it.each(['source check','upload refusal'])('keeps a staged choice editable after a definite %s failure', async failure => {
  signIn();
  const backend = fixture(1);
  mount();
  const box = await checkbox() as HTMLInputElement;
  fireEvent.click(box);
  if (failure === 'source check') backend.sourceUnavailable(true);
  else backend.setUploadFailure({detail:'sample size mismatch',status:422});
  fireEvent.change(input(), {target:{files:[sample]}});
  await act(async () => backend.upload.release());
  await guidance().findByText(failure === 'source check'
    ? /check your saved files before uploading/
    : /uploaded file must have exactly the saved file size/);
  expect(backend.uploadCount()).toBe(failure === 'source check' ? 0 : 1);
  expect(guidance().queryByText(/Sample outcome unconfirmed/)).toBeNull();
  expect(sessionStorage.length).toBe(0);
  expect(box.checked).toBe(true);
  fireEvent.click(box);
  expect(box.checked).toBe(false);
  expect(backend.writes).toHaveLength(0);
});

it('preserves a second staged choice while saving the first sample', async () => {
  const backend = fixture(1);
  mount();
  fireEvent.click(await checkbox());
  const second = screen.getByRole<HTMLInputElement>('checkbox',{name:'Offer returns.csv (file 2) as free sample'});
  fireEvent.click(second);
  fireEvent.change(input(),{target:{files:[sample]}});
  await act(async () => { backend.upload.release(); backend.save.release(); });
  await guidance().findByText(/sales.csv.*Uploaded and saved for review/);
  expect(second.checked).toBe(true);
  expect(guidance().getByText(/returns.csv.*Selected. Upload a local copy/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button',{name:'Next: Choose a licence →'}).disabled).toBe(true);
});

it('carries a failed replacement across reload and accepts an explicit retry', async () => {
  signIn();
  const backend = fixture(4,true);
  backend.setUploadFailure({detail:'synthetic upload diagnostic',status:500});
  const mounted = mount();
  await checkbox();
  fireEvent.change(input(),{target:{files:[sample]}});
  await act(async () => backend.upload.release());
  await guidance().findByText(/We could not confirm the sample upload/);
  expect(screen.queryAllByText(/Uploaded and saved for review/)).toHaveLength(0);
  expect(backend.writes).toHaveLength(0);
  expect(sessionStorage.length).toBe(1);
  mounted.unmount();

  resetSellerListingDraftOwnerForTests();
  const review = mount('review');
  await screen.findByText(/Confirm or clear the pending sample choice/);
  expect(screen.queryByRole('button',{name:'Retry review'})).toBeNull();
  review.unmount();

  mount();
  expect((await checkbox() as HTMLInputElement).checked).toBe(true);
  await guidance().findByText(/Sample outcome unconfirmed/);
  expect(screen.queryAllByText(/Uploaded and saved for review/)).toHaveLength(0);
  backend.setUploadFailure(null);
  fireEvent.change(input(),{target:{files:[sample]}});
  await act(async () => backend.save.release());
  await guidance().findByText(/Uploaded and saved for review/);
  expect(backend.uploadCount()).toBe(2);
  expect(backend.writes).toHaveLength(1);
  expect(sessionStorage.length).toBe(0);
});

it('holds the draft write if the current pointer moves during the upload', async () => {
  const backend = fixture(4,true);
  mount();
  await checkbox();
  fireEvent.change(input(),{target:{files:[sample]}});
  await waitFor(() => expect(backend.uploadCount()).toBe(1));
  backend.switchDraft();
  await act(async () => backend.upload.release());
  await guidance().findByText(/could not verify the saved sample/i);
  expect(backend.writes).toHaveLength(0);
  expect(screen.queryAllByText(/Uploaded and saved for review/)).toHaveLength(0);
});

it('retries source load failures on the files step and retains a genuine source refusal from review', async () => {
  const backend = fixture(1);
  backend.sourceUnavailable(true);
  backend.setReviewCode('source_connection_changed');
  mount();
  const retry = await screen.findByRole('button',{name:'Retry loading files'});
  backend.sourceUnavailable(false);
  fireEvent.click(retry);
  await checkbox();
  await screen.findByText('Your storage changed since you last saved. Choose your files again, then review.');
  expect(guidance().queryByRole('alert')).toBeNull();
});
