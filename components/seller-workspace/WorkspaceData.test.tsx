// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';
import { FrozenWorkspaceSampleSelection, SAMPLE_REFUSALS, sampleUploadRefusal, WorkspaceActivity, WorkspaceData, objectFormatLabel } from './WorkspaceData';
import { SellerWorkspaceApiError, type SellerWorkspaceConnection, type WorkspaceProfileJob } from '@/api/sellerWorkspace';
import {createStandardSelection} from '@/api/listingLicenses';

const api = vi.hoisted(() => ({
  listWorkspaceObjects: vi.fn(), listWorkspaceProfileJobs: vi.fn(),
  cancelWorkspaceProfileJob: vi.fn(), getWorkspaceProfileEvidence: vi.fn(),
  createIdempotencyKey: vi.fn(() => 'synthetic-cancel-key'),
  uploadWorkspaceSample:vi.fn(),SAMPLE_MAX_FILES:10,SAMPLE_MAX_FILE_BYTES:64*1024*1024,SAMPLE_MAX_TOTAL_BYTES:256*1024*1024,
}));
vi.mock('@/api/sellerWorkspace', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/sellerWorkspace')>(), ...api,
}));

const connection = {
  id: 'connection-1', bucket: 'seller-data', prefix: 'datasets/', version: 1, status: 'verified',
} as SellerWorkspaceConnection;
const job: WorkspaceProfileJob = {
  id: 'job-1', connection_id: connection.id, runtime_id: 'runtime-1', state: 'running', version: 3,
  attempt: 1, objects_completed: 1, source_bytes_read: 1024, rows_examined: 20,
  field_records_emitted: 3, safe_failure_code: null, evidence_ref: null,
};
const object = { key: 'datasets/one.csv', version_id: null, etag: 'etag-1', size: 1024, last_modified: '2026-09-07T12:00:00Z', format_candidate: 'csv' };
beforeEach(() => { vi.resetAllMocks(); api.createIdempotencyKey.mockReturnValue('synthetic-cancel-key'); });
afterEach(cleanup);

describe('Seller data browser', () => {
  const savedSource={version:3,connection_current:true,content:{connection_id:connection.id,connection_version:connection.version,version_mode:'current' as const,objects:[{key:object.key,version_id:object.version_id,etag:object.etag,size:object.size}]}};

  it('browses, paginates and selects the bucket root and correctly named subfolders',async()=>{
    const rootFile={...object,key:'root.csv'};
    const nestedFile={...object,key:'nested/two.csv'};
    const finalFile={...object,key:'last.csv'};
    const whole={...connection,scope:'whole_bucket' as const,prefix:''};
    const save=vi.fn();
    api.listWorkspaceObjects.mockResolvedValueOnce({objects:[rootFile,nestedFile],next_cursor:'more'})
      .mockResolvedValueOnce({objects:[finalFile],next_cursor:null})
      .mockResolvedValueOnce({objects:[rootFile,nestedFile,finalFile],next_cursor:null});
    render(<WorkspaceData enabled connections={[whole]} onSaveSelection={save}/>);
    await screen.findByText('root.csv');
    expect(api.listWorkspaceObjects).toHaveBeenCalledWith(whole.id,'');
    expect(screen.getByRole('option').textContent).toBe('seller-data / Whole bucket');
    expect(screen.getByRole('button',{name:'Select folder nested/'})).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Select folder ested/'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Load more files'}));
    await screen.findByText('last.csv');
    expect(api.listWorkspaceObjects).toHaveBeenLastCalledWith(whole.id,'','more');
    fireEvent.click(screen.getByRole('button',{name:'Select entire bucket'}));
    await screen.findByText('3 files selected · 3 KB');
    expect(api.listWorkspaceObjects).toHaveBeenLastCalledWith(whole.id,'',undefined,1000);
    fireEvent.click(screen.getByRole('button',{name:'Save selected files'}));
    fireEvent.click(screen.getByRole('button',{name:'Confirm selection'}));
    await waitFor(()=>expect(save).toHaveBeenCalledWith(whole,[rootFile,nestedFile,finalFile]));
  });

  it('resolves a subfolder from a whole-bucket connection',async()=>{
    const nested={...object,key:'nested/two.csv'};
    api.listWorkspaceObjects.mockResolvedValue({objects:[nested],next_cursor:null});
    render(<WorkspaceData enabled connections={[{...connection,scope:'whole_bucket',prefix:''}]}/>);
    await screen.findByText(nested.key);
    fireEvent.click(screen.getByRole('button',{name:'Select folder nested/'}));
    await screen.findByText('1 file selected · 1 KB');
    expect(api.listWorkspaceObjects).toHaveBeenLastCalledWith(connection.id,'nested/',undefined,1000);
  });

  it('labels unknown document extensions without changing backend format values',()=>{
    for(const extension of ['md','markdown','txt','pdf','rtf'])expect(objectFormatLabel({...object,key:`datasets/note.${extension}`,format_candidate:'unknown'})).toBe('Document');
    expect(objectFormatLabel({...object,key:'datasets/archive.zip',format_candidate:'unknown'})).toBe('Other file');
    expect(objectFormatLabel({...object,format_candidate:'csv'})).toBe('csv');
  });

  it('explains why an empty file selection cannot be saved',async()=>{
    api.listWorkspaceObjects.mockResolvedValue({objects:[object],next_cursor:null});
    render(<WorkspaceData enabled connections={[connection]} savedSource={null} onSaveSelection={vi.fn()} />);
    await screen.findByRole('checkbox',{name:`Select ${object.key}`});
    expect(screen.queryByRole('button',{name:'Save selected files'})).toBeNull();
    expect(screen.getByText(/Choose at least one file before saving a selection/)).toBeTruthy();
  });

  it('does not call profile APIs while the profile stage is unavailable', () => {
    render(<><WorkspaceData enabled={false} connections={[connection]} /><WorkspaceActivity enabled={false} connections={[connection]} /></>);
    expect(api.listWorkspaceObjects).not.toHaveBeenCalled();
    expect(api.listWorkspaceProfileJobs).not.toHaveBeenCalled();
    expect(screen.getByText("Choose another way to prepare your listing")).toBeTruthy();
  });

  it('requires a verified connection before browsing', () => {
    render(<WorkspaceData enabled connections={[{ ...connection, status: 'revoked' }]} />);
    expect(screen.getByText('Connect storage to see your data')).toBeTruthy();
    expect(api.listWorkspaceObjects).not.toHaveBeenCalled();
  });

  it('selects source files without starting analysis and clears selection on connection change', async () => {
    api.listWorkspaceObjects.mockResolvedValue({ objects: [object], next_cursor: null });
    render(<WorkspaceData enabled connections={[connection, { ...connection, id: 'connection-2' }]} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: `Select ${object.key}` }));
    expect(screen.getByText('1 file selected · 1 KB')).toBeTruthy();
    expect(api.listWorkspaceProfileJobs).not.toHaveBeenCalled();
    expect(api.getWorkspaceProfileEvidence).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'connection-2' } });
    await screen.findByRole('checkbox', { name: `Select ${object.key}` });
    expect(screen.getByText('0 files selected · 0 B')).toBeTruthy();
  });

  it('uses the pinned prefix, renders source names as text, and preserves pagination during search', async () => {
    api.listWorkspaceObjects.mockResolvedValueOnce({ objects: [object], next_cursor: 'page-2' });
    api.listWorkspaceObjects.mockResolvedValueOnce({ objects: [{ ...object, key: '<script>alert(1)</script>.csv' }], next_cursor: null });
    const { container } = render(<WorkspaceData enabled connections={[connection]} />);
    await screen.findByText('datasets/one.csv');
    expect(api.listWorkspaceObjects).toHaveBeenCalledWith(connection.id, connection.prefix);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'script' } });
    expect(screen.getByText('No loaded files match your search.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load more files' }));
    await screen.findByText('<script>alert(1)</script>.csv');
    expect(container.querySelector('script')).toBeNull();
    expect(api.listWorkspaceObjects).toHaveBeenLastCalledWith(connection.id, connection.prefix, 'page-2');
  });

  it('discards a late response after switching connections', async () => {
    let resolveOld!: (value: unknown) => void;
    api.listWorkspaceObjects.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    api.listWorkspaceObjects.mockResolvedValueOnce({ objects: [{ ...object, key: 'second/new.csv' }], next_cursor: null });
    render(<WorkspaceData enabled connections={[connection, { ...connection, id: 'connection-2', prefix: 'second/' }]} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'connection-2' } });
    await screen.findByText('second/new.csv');
    await act(async () => resolveOld({ objects: [object], next_cursor: null }));
    expect(screen.queryByText(object.key)).toBeNull();
  });

  it('recovers from a load failure without exposing raw server errors', async () => {
    api.listWorkspaceObjects.mockRejectedValueOnce(new SellerWorkspaceApiError('unknown'));
    api.listWorkspaceObjects.mockResolvedValueOnce({ objects: [object], next_cursor: null });
    render(<WorkspaceData enabled connections={[connection]} />);
    await screen.findByRole('alert');
    expect(screen.queryByText(/secret-provider-response/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText(object.key);
  });

  it.each([
    [400, 'Folder listing cursor is invalid; start again','the folder check is no longer valid; choose the folder again'],
    [400, 'Folder listing cursor has expired; start again','the folder check expired; choose the folder again'],
    [400, 'Folder listing cursor has already been used','the folder check has already been used; choose the folder again'],
    [400, 'Folder listing scope is invalid','the folder is outside the connected storage scope; choose a folder within it'],
    [400, {provider:'private-provider-text'}, 'the folder could not be opened; choose the folder again'],
    [401, undefined, 'your sign-in or access to this connection changed'],
    [403, undefined, 'your sign-in or access to this connection changed'],
    [404, undefined, 'the connection or folder was not found'],
    [429, undefined, 'too many requests to your storage; wait a minute and try again'],
    [429, 'Too many requests', 'too many requests to your storage; wait a minute and try again'],
    [503, 'File discovery is unavailable','your storage files could not be checked; try again later'],
    [500, {provider:'private-provider-text'}, 'the storage provider did not respond'],
    [undefined, undefined, 'the connection to ai.market was interrupted'],
  ])('reports folder scan progress and preserves selection after status %s (%s)',async(status,detail,reason)=>{
    const onSave=vi.fn();
    const scanned=Array.from({length:1000},(_,index)=>({...object,key:`datasets/scanned-${index}.csv`,size:index===0?178361779:1}));
    api.listWorkspaceObjects.mockResolvedValueOnce({objects:[object],next_cursor:null})
      .mockResolvedValueOnce({objects:scanned,next_cursor:'scan-next'})
      .mockRejectedValue(new SellerWorkspaceApiError('unknown',status,typeof detail==='string'?detail:undefined));
    render(<WorkspaceData enabled connections={[connection]} savedSource={savedSource} onSaveSelection={onSave}/>);
    const checkbox=await screen.findByRole('checkbox',{name:`Select ${object.key}`});
    try {
      if(status===429)vi.useFakeTimers();
      await act(async()=>{
        fireEvent.click(screen.getByRole('button',{name:'Select entire connected folder'}));
        if(status===429)await vi.advanceTimersByTimeAsync(180000);
      });
      const alert=screen.getByRole('alert');
      expect(alert.textContent).toBe(`We couldn't read your storage after checking 1,000 files (170.1 MB): ${reason}. No partial folder has been added. Try again.`);
      expect(alert.textContent).not.toContain('private-provider-text');
      expect(screen.getByText('1 file selected · 1 KB')).toBeTruthy();
      expect((checkbox as HTMLInputElement).checked).toBe(true);
      expect(within(screen.getByRole('list',{name:'Selected files'})).getAllByRole('listitem').map(item=>item.textContent)).toEqual([object.key]);
      expect(onSave).not.toHaveBeenCalled();
      expect(api.listWorkspaceObjects).toHaveBeenCalledTimes(status===429?6:3);
      for(const call of api.listWorkspaceObjects.mock.calls.slice(2))expect(call).toEqual([connection.id,'datasets/','scan-next',1000]);
    } finally { vi.useRealTimers(); }
  });

  it.each([
    {draftId:undefined,receipt:'confirmed'},
    {draftId:'draft-1',receipt:'confirmed'},
    {draftId:'draft-1',receipt:undefined},
  ])('uploads with progress for target $draftId and receipt $receipt',async ({draftId,receipt})=>{
    api.listWorkspaceObjects.mockResolvedValue({objects:[object],next_cursor:null});
    api.uploadWorkspaceSample.mockImplementation(async(_connection:string,_version:number,_index:number,_file:File,_key:string,progress:(loaded:number,total:number)=>void)=>{progress(512,1024);progress(1024,1024);return {index:0,size:1024,sha256:'a'.repeat(64),binding:'size_only'};});
    const saveSamples=vi.fn().mockResolvedValue(receipt);
    render(<WorkspaceData enabled connections={[connection]} savedSource={savedSource} draftId={draftId} sampleFilesAvailable initialSampleIndices={[]} onSaveSampleSelection={saveSamples}/>);
    expect((await screen.findByText(/Tick up to 10 saved objects/)).textContent).toContain('64 MB');
    expect(screen.getByText(/Tick up to 10 saved objects/).textContent).toContain('256 MB');
    fireEvent.click(screen.getByRole('checkbox',{name:/Offer one.csv.*free sample/}));
    const file=new File([new Uint8Array(1024)],'one.csv');
    fireEvent.change(screen.getByLabelText(/Upload sample one.csv/),{target:{files:[file]}});
    await waitFor(()=>expect(saveSamples).toHaveBeenCalledTimes(1));
    if (receipt) expect(await screen.findByText('Uploaded and saved for review.')).toBeTruthy();
    else expect(screen.queryByText('Uploaded and saved for review.')).toBeNull();
    expect(api.uploadWorkspaceSample).toHaveBeenCalledWith(connection.id,3,0,file,'synthetic-cancel-key',expect.any(Function),draftId);
    expect(saveSamples).toHaveBeenCalledExactlyOnceWith([0],...(draftId?[draftId]:[]));
    expect(screen.getByRole('progressbar').getAttribute('value')).toBe('100');
  });

  it.each(['source change','remount'])('ignores a pending confirmation after a %s',async change=>{
    api.listWorkspaceObjects.mockResolvedValue({objects:[object],next_cursor:null});
    api.uploadWorkspaceSample.mockResolvedValue({index:0,size:1024,sha256:'a'.repeat(64),binding:'size_only'});
    let resolveSave!:(receipt:'confirmed')=>void;
    const onSaveSampleSelection=vi.fn(()=>new Promise<'confirmed'>(resolve=>{resolveSave=resolve;}));
    const props={enabled:true,connections:[connection],savedSource,sampleFilesAvailable:true,onSaveSampleSelection};
    const view=render(<WorkspaceData {...props}/>);
    fireEvent.click(await screen.findByRole('checkbox',{name:/Offer one.csv.*free sample/}));
    fireEvent.change(screen.getByLabelText(/Upload sample one.csv/),{
      target:{files:[new File([new Uint8Array(1024)],'one.csv')]},
    });
    await waitFor(()=>expect(onSaveSampleSelection).toHaveBeenCalledOnce());
    if (change==='source change') {
      view.rerender(<WorkspaceData {...props} savedSource={{...savedSource,version:savedSource.version+1}}/>);
      fireEvent.click(screen.getByRole('checkbox',{name:/Offer one.csv.*free sample/}));
    } else {
      view.unmount();
      render(<WorkspaceData {...props} initialSampleIndices={[0]}/>);
      expect(await screen.findByText('Selected in draft')).toBeTruthy();
    }
    await act(async()=>resolveSave('confirmed'));
    expect(screen.queryByText('Uploaded and saved for review.')).toBeNull();
  });

  it('renders every backend sample refusal by its safe name',()=>{
    const cases=[
      ['Sample source not found','saved file selection'],['index 3: invalid sample basename','file name'],
      ['index 3: out of range','no longer in the saved selection'],['index 3: sample size mismatch','exactly the saved file size'],
      ['SAMPLE_MAX_FILE_BYTES: 67108864','per-file sample limit'],['index 3: sample is immutable','already approved or published'],
      ['index 3: upload already in progress','already in progress'],['SAMPLE_MAX_FILES: 10','maximum number'],
      ['SAMPLE_MAX_TOTAL_BYTES: 268435456','total sample size'],['SAMPLE_SELLER_QUOTA_BYTES: 2147483648','storage limit'],
      ['sample upload generation expired','replaced or expired'],['SAMPLE_UPLOAD_TIMEOUT_S: 900','took too long'],
      ['sample_store_unavailable','Upload it again'],['sample_upload_refused','previously refused'],
      ['sample upload already in progress','already in progress'],['sample_index_out_of_range','no longer in the saved selection'],
      ['sample_size_out_of_range','per-file sample limit'],['SAMPLE_UPLOAD_RATE: 30','Too many sample uploads'],
      ['sample size mismatch','exactly the saved file size'],
    ];
    for(const [detail,copy] of cases){const result=sampleUploadRefusal(detail);expect(result.copy).toContain(copy);if(detail!=='sample_upload_refused')expect(result.code).not.toBe('sample_upload_refused');}
    expect(Object.keys(SAMPLE_REFUSALS)).toEqual(['Sample source not found','invalid sample basename','out of range','sample size mismatch','SAMPLE_MAX_FILE_BYTES','sample is immutable','upload already in progress','sample upload already in progress','SAMPLE_MAX_FILES','SAMPLE_MAX_TOTAL_BYTES','SAMPLE_SELLER_QUOTA_BYTES','sample upload generation expired','SAMPLE_UPLOAD_TIMEOUT_S','sample_store_unavailable','sample_upload_refused','sample_index_out_of_range','sample_size_out_of_range','SAMPLE_UPLOAD_RATE']);
  });

  it.each([
    [400,'SAMPLE_MAX_FILE_BYTES: 67108864','per-file sample limit'],
    [404,'Sample source not found','The saved file selection could not be found. Save the current selection and try again.'],
    [404,'Connection not found','Sample uploads are not enabled here yet.'],
    [404,'Not Found','Sample uploads are not enabled here yet.'],
  ])('shows the corresponding sample upload refusal for %s %s',async(status,detail,copy)=>{
    api.listWorkspaceObjects.mockResolvedValue({objects:[object],next_cursor:null});
    api.uploadWorkspaceSample.mockRejectedValue({isAxiosError:true,response:{status,data:{detail}}});
    const saveSamples=vi.fn();
    render(<WorkspaceData enabled connections={[connection]} savedSource={savedSource} draftId="draft-1" sampleFilesAvailable onSaveSampleSelection={saveSamples}/>);
    fireEvent.click(await screen.findByRole('checkbox',{name:/Offer one.csv.*free sample/}));
    fireEvent.change(screen.getByLabelText(/Upload sample one.csv/),{target:{files:[new File([new Uint8Array(1024)],'one.csv')]}});
    const alert=await screen.findByRole('alert');expect(alert.textContent).toContain(copy);expect(alert.textContent).not.toContain(detail);
    expect(saveSamples).not.toHaveBeenCalled();
  });

  it.each([undefined, 'draft-1'])('logs only safe diagnostics for a failed authenticated sample upload (%s)', async draftId => {
    const bearer = 'synthetic-seller-credential';
    const csrf = 'synthetic-session-proof';
    const config = {
      url: `/seller-workspace/listing-source/${connection.id}/3/samples/0`,
      params: { size: 1024, draft_id: draftId },
      headers: new AxiosHeaders({ Authorization: `Bearer ${bearer}`, 'X-CSRF-Token': csrf }),
    };
    const detail = draftId ? `Unexpected response echoed ${bearer} and ${csrf}` : 'CSRF_REQUIRED';
    const failure = new AxiosError('Request failed with status code 403', 'ERR_BAD_REQUEST', config, undefined, {
      status: 403, statusText: 'Forbidden', data: { detail }, headers: {}, config,
    });
    api.listWorkspaceObjects.mockResolvedValue({ objects: [object], next_cursor: null });
    api.uploadWorkspaceSample.mockRejectedValue(failure);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(<WorkspaceData enabled connections={[connection]} savedSource={savedSource} draftId={draftId}
        sampleFilesAvailable onSaveSampleSelection={vi.fn()} />);
      fireEvent.click(await screen.findByRole('checkbox', { name: /Offer one.csv.*free sample/ }));
      fireEvent.change(screen.getByLabelText(/Upload sample one.csv/), {
        target: { files: [new File([new Uint8Array(1024)], 'one.csv')] },
      });
      await screen.findByRole('alert');

      expect(log.mock.calls).toEqual([['Sample upload failed', {
        status: 403,
        code: draftId ? 'sample_upload_refused' : 'CSRF_REQUIRED',
        route: '/seller-workspace/listing-source/{connection_id}/{source_version}/samples/{index}',
      }]]);
    } finally {
      log.mockRestore();
    }
  });

  it('keeps dark markup byte-identical and shows an explicit alert for a deployed-signal 404',async()=>{
    api.listWorkspaceObjects.mockResolvedValue({objects:[object],next_cursor:null});
    const props={enabled:true,connections:[connection],savedSource,onSaveSampleSelection:vi.fn()};
    const legacy=render(<WorkspaceData {...props}/>);
    await screen.findByText(object.key);const legacyMarkup=legacy.container.innerHTML;legacy.unmount();
    const explicitDark=render(<WorkspaceData {...props} sampleFilesAvailable={false}/>);
    await screen.findByText(object.key);expect(explicitDark.container.innerHTML).toBe(legacyMarkup);explicitDark.unmount();
    api.uploadWorkspaceSample.mockRejectedValue({isAxiosError:true,response:{status:404,data:{detail:'Not Found'}}});
    const feature=render(<WorkspaceData {...props} sampleFilesAvailable/>);
    expect(legacyMarkup).not.toContain('Free sample');
    fireEvent.click(await screen.findByRole('checkbox',{name:/Offer one.csv.*free sample/}));
    fireEvent.change(screen.getByLabelText(/Upload sample one.csv/),{target:{files:[new File([new Uint8Array(1024)],'one.csv')]}});
    expect((await screen.findByRole('alert')).textContent).toContain('Sample uploads are not enabled here yet.');
    expect(screen.getByRole('alert').textContent).not.toContain('sample_route_unavailable');
    expect(feature.container.querySelector('[aria-label="Workspace sample files"]')).toBeTruthy();
  });

  it('keeps licence UI byte-hidden when its capability is absent and shows exactly two cards when enabled',async()=>{
    api.listWorkspaceObjects.mockResolvedValue({objects:[object],next_cursor:null});
    const props={enabled:true,connections:[connection]};
    const dark=render(<WorkspaceData {...props}/>);await screen.findByText(object.key);const darkMarkup=dark.container.innerHTML;dark.unmount();
    const explicitDark=render(<WorkspaceData {...props} licenseSelection={undefined}/>);await screen.findByText(object.key);
    expect(explicitDark.container.innerHTML).toBe(darkMarkup);expect(screen.queryByText('How can buyers use this data?')).toBeNull();explicitDark.unmount();
    render(<WorkspaceData {...props} licenseSelection={createStandardSelection()} onLicenseSelectionChange={vi.fn()}/>);await screen.findByText(object.key);
    expect(screen.getByText('How can buyers use this data?')).toBeTruthy();expect(screen.getAllByRole('radio')).toHaveLength(2);
  });

  it('does not place a full object key in new sample attributes',async()=>{
    api.listWorkspaceObjects.mockResolvedValue({objects:[object],next_cursor:null});
    const {container}=render(<WorkspaceData enabled connections={[connection]} savedSource={savedSource} sampleFilesAvailable onSaveSampleSelection={vi.fn()}/>);
    await screen.findByRole('checkbox',{name:/Offer one.csv.*free sample/});
    const matching=[...container.querySelectorAll('*')].flatMap(node=>[...node.attributes].map(attribute=>attribute.value)).filter(value=>value.includes(object.key));
    expect(matching).toEqual([`Select ${object.key}`]);
  });
  it('shows restored choices neutrally and persists only uploaded ticks',async()=>{
    const second={...object,key:'datasets/two.csv',etag:'etag-2'};
    api.listWorkspaceObjects.mockResolvedValue({objects:[object,second],next_cursor:null});
    const source={...savedSource,content:{...savedSource.content,objects:[...savedSource.content.objects,{key:second.key,version_id:null,etag:second.etag,size:second.size}]}};
    const saveSamples=vi.fn().mockResolvedValue(undefined);
    render(<WorkspaceData enabled connections={[connection]} savedSource={source} sampleFilesAvailable initialSampleIndices={[0]} onSaveSampleSelection={saveSamples}/>);
    expect(await screen.findByText('Selected in draft')).toBeTruthy();
    expect(screen.queryByText('Uploaded and saved for review.')).toBeNull();
    expect(screen.queryByText('Replace uploaded copy')).toBeNull();
    expect(screen.queryByText('Upload local copy')).toBeNull();
    expect(screen.queryByText('Upload a local copy or untick this sample.')).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox',{name:/Offer two.csv.*free sample/}));
    expect(screen.getByText('Upload a local copy or untick this sample.')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox',{name:/Offer one.csv.*free sample/}));
    await waitFor(()=>expect(saveSamples).toHaveBeenCalledWith([]));
    expect(saveSamples).not.toHaveBeenCalledWith([1]);
  });
});

describe('Seller profiling activity', () => {
  it('requires a seller confirmation and keeps cancellation requested distinct from cancelled', async () => {
    api.listWorkspaceProfileJobs.mockResolvedValue({ jobs: [job], next_cursor: null });
    api.cancelWorkspaceProfileJob.mockResolvedValue({ ...job, state: 'cancel_requested', version: 4 });
    render(<WorkspaceActivity enabled connections={[connection]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel profile' }));
    expect(api.cancelWorkspaceProfileJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm cancellation' }));
    await screen.findByText('Cancellation requested');
    expect(api.cancelWorkspaceProfileJob).toHaveBeenCalledWith(job, 'synthetic-cancel-key');
    expect(screen.queryByRole('button', { name: 'Cancel profile' })).toBeNull();
  });

  it('shows partial evidence and sensitive-data findings without raw field names or rows', async () => {
    api.listWorkspaceProfileJobs.mockResolvedValue({ jobs: [{ ...job, state: 'succeeded', evidence_ref: 'evidence-1' }], next_cursor: null });
    api.getWorkspaceProfileEvidence.mockResolvedValue({ id: 'evidence-1', result: { semantic_evidence: {
      observed: { rows_examined: 20, objects_completed: 1, source_bytes_read: 1024, truncated: true, truncation_reasons: ['field_record_count'] },
      objects: [{ object_ref: 'o0001', format: 'csv', size: 1024, warning_codes: [], fields: [{ position: 'f0001', physical_type: 'string', non_null_count: 18, null_count: 2, pii_classes: ['email'], quality_flags: [] }] }],
    } } });
    render(<WorkspaceActivity enabled connections={[connection]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'View result' }));
    const result = await screen.findByRole('region', { name: 'Profile result' });
    expect(within(result).getByText(/This result is partial/)).toBeTruthy();
    expect(within(result).getByText('Possible email')).toBeTruthy();
    expect(within(result).getByText('f0001')).toBeTruthy();
    fireEvent.click(within(result).getByRole('button', { name: 'Close result' }));
    expect(screen.queryByRole('region', { name: 'Profile result' })).toBeNull();
  });
});

it('does not ask to save an equivalent licence with reordered object keys',async()=>{
 api.listWorkspaceObjects.mockResolvedValue({objects:[],next_cursor:null});
 const selection={...createStandardSelection(),seller_acceptance:{signer_name:'Sam',signer_title:'Owner',authority_confirmed:true}};
 const reordered=Object.fromEntries(Object.entries(selection).reverse()) as typeof selection;
 render(<WorkspaceData enabled connections={[connection]} licenseSelection={selection} licenseSelectionSaved={reordered} onLicenseSelectionChange={vi.fn()} onSaveLicenseSelection={vi.fn()}/>);
 expect(await screen.findByText('Licence choice saved to your account.')).toBeTruthy();
 expect(screen.queryByRole('button',{name:'Save licence choice'})).toBeNull();
});

it('amends only the free sample against the frozen paid order and explicit draft', async () => {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onUploaded = vi.fn().mockResolvedValue(undefined);
  api.uploadWorkspaceSample.mockResolvedValue({index: 1});
  render(<FrozenWorkspaceSampleSelection connection={connection} source={{
    version: 3, connection_current: true, content: {
      connection_id: connection.id, connection_version: connection.version, version_mode: 'current',
      objects: [object, {...object, key: 'datasets/two.csv'}],
    },
  }} indices={[0]} uploadedIndices={[0]} onSave={onSave} onVisibleChange={vi.fn()} controls={{
    draftId: 'amendment-draft', onBusyChange: vi.fn(), onSelectExisting: vi.fn(), onUploaded, onUploadNeedsReload: vi.fn(), onSourceChanged: vi.fn(), onDisabled: vi.fn(),
  }} />);
  expect(screen.getByRole('columnheader', {name: 'Free sample'})).toBeTruthy();
  expect(api.listWorkspaceObjects).not.toHaveBeenCalled();
  expect(screen.queryByRole('checkbox', {name: 'Select datasets/one.csv'})).toBeNull();
  const first = screen.getByRole<HTMLInputElement>('checkbox', {name: 'Offer one.csv (file 1) as free sample'});
  expect(first.checked).toBe(true);
  fireEvent.click(screen.getByRole('checkbox', {name: 'Offer two.csv (file 2) as free sample'}));
  const file = new File([new Uint8Array(1024)], 'two.csv');
  fireEvent.change(screen.getByLabelText('Upload sample two.csv (file 2)'), {target: {files: [file]}});
  await waitFor(() => expect(onSave).toHaveBeenLastCalledWith([0, 1]));
  expect(onUploaded).toHaveBeenCalledTimes(1);
  expect(api.uploadWorkspaceSample).toHaveBeenCalledWith(
    connection.id, 3, 1, file, 'synthetic-cancel-key', expect.any(Function), 'amendment-draft');
  fireEvent.click(first);
  await waitFor(() => expect(onSave).toHaveBeenLastCalledWith([1]));
  fireEvent.click(screen.getByRole('checkbox', {name: 'Offer two.csv (file 2) as free sample'}));
  await waitFor(() => expect(onSave).toHaveBeenLastCalledWith([]));
});
