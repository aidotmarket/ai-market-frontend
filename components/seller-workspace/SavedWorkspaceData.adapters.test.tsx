// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type AxiosAdapter } from 'axios';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import { afterEach, expect, it } from 'vitest';
import { api } from '@/api/client';
import type { SavedListingDraft } from '@/api/sellerListingDraft';
import { categoryRows, emptyGuidedDraft, guidedCapabilities, guidedConnection, guidedObjects } from '@/tests/guidedListingFixture';
import { GuidedListingFlow } from './GuidedListingFlow';
import SavedWorkspaceData from './SavedWorkspaceData';
import { resetSellerListingDraftOwnerForTests, SellerListingDraftProvider } from './SellerListingDraftStore';

const originalAdapter = api.defaults.adapter;
const draftId = '00000000-0000-4000-8000-000000000022';
const otherDraftId = '00000000-0000-4000-8000-000000000033';
const secondObject = {...guidedObjects[0],key:'weekly/returns.csv',etag:'synthetic-returns'};
const source = { version: 3, connection_current: true, content: {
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
  let reviewReads = 0;
  let uploadCount = 0;
  let currentDraftId = draftId;
  let failSource = false;
  let reviewCode = 'synthetic private diagnostic';
  let rejectUpload = false;
  const fail = (config: Parameters<AxiosAdapter>[0],detail:unknown,status=500) => new AxiosError(
    'Synthetic refusal', 'ERR_BAD_RESPONSE', config, undefined, {
      data:{detail},status,statusText:'Failure',headers:{},config,
    });
  const adapter: AxiosAdapter = async config => {
    let data: unknown;
    const { method, url } = config;
    if (method === 'get' && url === '/capabilities') data = {};
    else if (method === 'get' && url?.endsWith('/categories')) data = categoryRows;
    else if (method === 'get' && url?.endsWith('/listing-draft')) data = { draft: {...draft,draft_id:currentDraftId} };
    else if (method === 'get' && url?.endsWith('/listing-source')) {
      if (failSource) throw fail(config,'synthetic source failure');
      data = {source,current_draft_id:currentDraftId};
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
      if(rejectUpload)throw fail(config,'synthetic upload diagnostic');
      data = {index:0,size:sample.size,sha256:'a'.repeat(64),binding:'size_only'};
    } else if (method === 'put' && url?.endsWith('/listing-draft')) {
      const body = JSON.parse(config.data);
      writes.push(body);
      await save.promise;
      expect(body.expected_version).toBe(draft.version);
      expect(body).not.toHaveProperty('draft_id');
      const saved = {...draft,version:draft.version+1,content:body.content};
      if (!loseWrite) draft = saved;
      data = {draft:saved};
    } else throw new Error(`Unexpected synthetic request ${method} ${url}`);
    return {data,status:200,statusText:'OK',headers:{},config};
  };
  api.defaults.adapter = adapter;
  return {
    upload,save,writes,reviewReads:()=>reviewReads,uploadCount:()=>uploadCount,
    switchDraft:()=>{currentDraftId=otherDraftId;},
    sourceUnavailable:(value:boolean)=>{failSource=value;},
    setReviewCode:(code:string)=>{reviewCode=code;},
    rejectUpload:(value:boolean)=>{rejectUpload=value;},
  };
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

it.each([[1,false],[4,true]] as const)('shows upload, save, and durable confirmation for an ordinary v%s draft', async (version, hasSample) => {
  const backend = fixture(version, hasSample);
  const mounted = mount();
  const box = await checkbox();
  const row = within(box.closest('tr')!);
  if (!hasSample) fireEvent.click(box);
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
  mounted.unmount();
  resetSellerListingDraftOwnerForTests();
  mount();
  expect((await checkbox() as HTMLInputElement).checked).toBe(true);
  await guidance().findByText(/Uploaded and saved for review/);
  fireEvent.change(screen.getByRole('searchbox'), {target:{value:'no matching rows'}});
  expect(screen.queryByRole('checkbox', {name:'Offer sales.csv (file 1) as free sample'})).toBeNull();
  expect(guidance().getByText(/Uploaded and saved for review/)).toBeTruthy();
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
  useAuthStore.setState({user:{id:'synthetic-seller'} as User,token:'synthetic-token'});
  const backend = fixture(4,true);
  backend.rejectUpload(true);
  const mounted = mount();
  await checkbox();
  fireEvent.change(input(),{target:{files:[sample]}});
  await act(async () => backend.upload.release());
  await guidance().findByText(/We could not confirm the sample upload/);
  expect(screen.queryAllByText(/Uploaded and saved for review/)).toHaveLength(0);
  expect(backend.writes).toHaveLength(0);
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
  backend.rejectUpload(false);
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
