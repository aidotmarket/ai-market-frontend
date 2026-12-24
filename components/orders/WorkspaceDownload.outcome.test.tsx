// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {WorkspaceOutcomeReport} from '@/api/sellerWorkspaceDownload';
const stream=vi.hoisted(() => vi.fn());
const fileGrant=vi.hoisted(() => vi.fn());
const outcome=vi.hoisted(() => vi.fn());
vi.mock('@/api/sellerWorkspaceDownload',async importOriginal => ({...await importOriginal<object>(),requestWorkspaceFile:fileGrant,reportWorkspaceDownloadOutcome:outcome}));
vi.mock('./workspaceDownloadStream',async importOriginal => ({...await importOriginal<object>(),streamWorkspaceDownload:stream}));
import WorkspaceDownload,{countNote} from './WorkspaceDownload';
import {WorkspaceDownloadError} from './workspaceDownloadStream';

const SESSION='00000000-0000-4000-8000-000000000001';
const KEY=`aim.workspace-download.v1:order-1:${SESSION}`;
const bundle=(session=SESSION)=>({delivery_type:'workspace_direct' as const,session_id:session,download_number:1,downloads_remaining:2,files:[{index:0,filename:'retail.csv',size:3}]});
const returnedFile=()=>({filename:'retail.csv',size:3,url:'https://synthetic.s3.eu-west-1.amazonaws.com/file?X-Amz-SignedHeaders=host%3Bif-match',headers:{'If-Match':'"e"'},expires_at:new Date(Date.now()+60000).toISOString()});
const given:WorkspaceOutcomeReport={state:'recorded',result:{outcome:'failed',counted:false,slot_returned:true,downloads_remaining:3,code:null}};
const limit:WorkspaceOutcomeReport={state:'recorded',result:{outcome:'failed',counted:true,slot_returned:false,downloads_remaining:0,code:'FAILED_DOWNLOAD_RETURN_LIMIT_REACHED'}};
const kept:WorkspaceOutcomeReport={state:'recorded',result:{outcome:'completed',counted:true,slot_returned:false,downloads_remaining:2,code:null}};
const folder=() => Object.defineProperty(window,'showDirectoryPicker',{value:vi.fn(async () => ({})),configurable:true});
const note=() => document.querySelector('[data-download-count-note]');
const click=() => fireEvent.click(screen.getByRole('button',{name:/Choose folder and download|Download files/}));
beforeEach(() => {localStorage.clear();outcome.mockResolvedValue({state:'later'});});
afterEach(async () => {cleanup();await act(async () => {});localStorage.clear();Reflect.deleteProperty(window,'showDirectoryPicker');vi.unstubAllGlobals();vi.restoreAllMocks();vi.resetAllMocks();});

describe('reporting the outcome of a download',() => {
  it("sends 'completed' only after every file is written, and keeps today's success text",async () => {
    folder();
    let written!:(folder:string) => void;
    stream.mockImplementation(() => new Promise(done => {written=done;}));
    outcome.mockResolvedValue(kept);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())}/>);
    click();
    await waitFor(() => expect(stream).toHaveBeenCalled());
    expect(outcome).not.toHaveBeenCalled();
    // Without Web Locks nothing is stored before the page knows the outcome.
    expect(localStorage.getItem(KEY)).toBeNull();
    await act(async () => written('ai-market-x'));
    expect(await screen.findByText('Saved 1 file in ai-market-x. 2 downloads remaining.')).toBeTruthy();
    expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'completed');
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
    expect(note()).toBeNull();
  });
  it("sends 'completed' for the browser fallback after the last file's save",async () => {
    const data=bundle();data.files.push({index:1,filename:'second.csv',size:3});
    fileGrant.mockImplementation(async (_order,_session,index) => ({...returnedFile(),filename:data.files[index].filename}));
    vi.stubGlobal('fetch',vi.fn(async () => new Response(new Uint8Array([1,2,3]),{status:200})));
    vi.stubGlobal('URL',Object.assign(class extends URL {},{createObjectURL:vi.fn(() => 'blob:x'),revokeObjectURL:vi.fn()}));
    const clicks:string[]=[];
    vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){clicks.push(this.download);expect(outcome).not.toHaveBeenCalled();});
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => data)}/>);
    await screen.findByRole('button',{name:'Download files'});
    click();
    await screen.findByText(/Saved 2 files/);
    expect(clicks).toHaveLength(2);
    expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'completed');
  });
  it.each([
    ['a changed file',new WorkspaceDownloadError('file_changed')],
    ['a size mismatch',new WorkspaceDownloadError('size_changed')],
    ['a network error',new TypeError('Failed to fetch')],
    ['a refused file link',Object.assign(new Error('409'),{isAxiosError:true,response:{status:409,data:{detail:'This file link expired.'}}})],
    ['a write error',new DOMException('write failed','AbortError')],
  ])("sends 'failed' after %s and says it did not count when the server gave it back",async (_name,error) => {
    folder();stream.mockRejectedValue(error);outcome.mockResolvedValue(given);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())}/>);
    click();
    await waitFor(() => expect(note()?.textContent).toBe('This download did not finish, so it did not count. You have 3 downloads remaining.'));
    expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'failed');
    expect(screen.getByRole('alert')).toBeTruthy();
  });
  it("sends 'failed' when the buyer cancels",async () => {
    folder();
    stream.mockImplementation((_bundle,_directory,signal:AbortSignal) => new Promise((_done,fail) => signal.addEventListener('abort',() => fail(signal.reason),{once:true})));
    outcome.mockResolvedValue(given);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())}/>);
    click();
    fireEvent.click(await screen.findByRole('button',{name:'Cancel download'}));
    await screen.findByText(/Download cancelled/);
    expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'failed');
    await waitFor(() => expect(note()?.textContent).toContain('did not count'));
  });
  it("sends 'failed' when an oversized fallback file stops the download after the grant",async () => {
    const data=bundle();data.files[0].size=1_000_000_001;
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => data)}/>);
    await screen.findByRole('button',{name:'Download files'});
    click();
    await screen.findByText(/too large for your browser/);
    expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'failed');
  });
  it("sends 'failed' when the page is left mid-download",async () => {
    folder();
    stream.mockImplementation((_bundle,_directory,signal:AbortSignal) => new Promise((_done,fail) => signal.addEventListener('abort',() => fail(signal.reason),{once:true})));
    const view=render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())}/>);
    click();
    await waitFor(() => expect(stream).toHaveBeenCalled());
    view.unmount();
    await waitFor(() => expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'failed'));
  });
  it('gives an unreported failed download back before the next grant',async () => {
    folder();stream.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce('ai-market-z');
    const steps:string[]=[];
    outcome.mockImplementation(async (_order:string,session:string,result:string) => {
      steps.push(`report ${session} ${result}`);return steps.length === 2 ? {state:'later'} : given;
    });
    const second='00000000-0000-4000-8000-000000000002';
    const grant=vi.fn(async () => { steps.push('grant');return bundle(grant.mock.calls.length === 1 ? SESSION : second); });
    render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
    click();await screen.findByRole('alert');
    await waitFor(() => expect(steps).toHaveLength(2));
    click();await screen.findByText(/Saved 1 file/);
    expect(steps).toEqual(['grant',`report ${SESSION} failed`,`report ${SESSION} failed`,'grant',`report ${second} completed`]);
  });
  it('reports nothing when no session was granted',async () => {
    Object.defineProperty(window,'showDirectoryPicker',{value:vi.fn(async () => {throw new DOMException('cancel','AbortError');}),configurable:true});
    const grant=vi.fn(async () => bundle());
    const view=render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
    click();await screen.findByText(/Download cancelled/);
    view.unmount();folder();
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn().mockRejectedValue(Object.assign(new Error('403'),{isAxiosError:true,response:{status:403}}))}/>);
    click();await screen.findByText(/does not currently include download access/);
    expect(outcome).not.toHaveBeenCalled();
    expect(Object.keys(localStorage)).toEqual([]);
  });
});

describe('what the buyer is told',() => {
  it('says nothing about counting when the report fails, and the download works as today',async () => {
    folder();stream.mockRejectedValueOnce(new WorkspaceDownloadError('size_changed')).mockResolvedValueOnce('ai-market-y');
    outcome.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({state:'dropped',downloads_remaining:null});
    const grant=vi.fn(async () => bundle(grant.mock.calls.length === 1 ? SESSION : '00000000-0000-4000-8000-000000000002'));
    render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
    click();
    expect((await screen.findByRole('alert')).textContent).toContain('The download could not be completed');
    await waitFor(() => expect(outcome).toHaveBeenCalledTimes(1));
    expect(note()).toBeNull();
    expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({outcome:'failed'});
    click();
    expect(await screen.findByText('Saved 1 file in ai-market-y. 2 downloads remaining.')).toBeTruthy();
    expect(note()).toBeNull();
  });
  it('says nothing about counting when the backend does not know the route',async () => {
    folder();stream.mockRejectedValue(new WorkspaceDownloadError('size_changed'));
    outcome.mockResolvedValue({state:'dropped',downloads_remaining:null});
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())}/>);
    click();
    await screen.findByRole('alert');
    await waitFor(() => expect(outcome).toHaveBeenCalled());
    await act(async () => {});
    expect(note()).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });
  it('points to support when the give-back limit is reached',async () => {
    folder();stream.mockRejectedValue(new WorkspaceDownloadError('size_changed'));outcome.mockResolvedValue(limit);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())}/>);
    click();
    await waitFor(() => expect(note()?.textContent).toBe('This download did not finish, but it still counts: this purchase has reached the limit of unfinished downloads that are given back automatically. Contact support for help getting your files. You have 0 downloads remaining. Contact support'));
    expect(screen.getByRole('link',{name:'Contact support'}).getAttribute('href')).toBe('/support');
  });
  it('shows only the remaining count when the failure was recorded as counted',async () => {
    folder();stream.mockRejectedValue(new WorkspaceDownloadError('size_changed'));outcome.mockResolvedValue(kept);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())}/>);
    click();
    await waitFor(() => expect(note()?.textContent).toBe('You have 2 downloads remaining.'));
  });
  it('drops a late note from an earlier attempt once a new download started',async () => {
    folder();
    let answer!:(value:WorkspaceOutcomeReport) => void;
    outcome.mockImplementationOnce(() => new Promise(done => {answer=done;}));
    stream.mockRejectedValueOnce(new WorkspaceDownloadError('size_changed')).mockImplementationOnce(() => new Promise(() => {}));
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())}/>);
    click();await screen.findByRole('alert');
    // The second start waits for the first report (up to 10 seconds); answer it after the click.
    click();
    await act(async () => answer(given));
    await waitFor(() => expect(stream).toHaveBeenCalledTimes(2));
    expect(note()).toBeNull();
  });
  it.each([
    [{state:'later'} as WorkspaceOutcomeReport,'this',null],
    [{state:'dropped',downloads_remaining:4} as WorkspaceOutcomeReport,'this','You have 4 downloads remaining.'],
    [{state:'dropped',downloads_remaining:null} as WorkspaceOutcomeReport,'this',null],
    [given,'earlier','An earlier download did not finish, so it did not count. You have 3 downloads remaining.'],
    [kept,'earlier',null],
    [{state:'recorded',result:{outcome:'failed',counted:false,slot_returned:true,downloads_remaining:1,code:null}} as WorkspaceOutcomeReport,'this','This download did not finish, so it did not count. You have 1 download remaining.'],
    [{state:'recorded',result:{outcome:'failed',counted:false,slot_returned:true,downloads_remaining:null,code:null}} as WorkspaceOutcomeReport,'this','This download did not finish, so it did not count.'],
  ] as const)('countNote(%j, %s)',(report,which,text) => {
    expect(countNote(report,which)?.text ?? null).toBe(text);
  });
});

describe('the step before a grant',() => {
  const old='00000000-0000-4000-8000-0000000000bb';
  const storeOld=() => localStorage.setItem(`aim.workspace-download.v1:order-1:${old}`,JSON.stringify({order_id:'order-1',session_id:old,outcome:'failed',started:Date.now()-120000,tries:0}));
  const notes=() => [...document.querySelectorAll('[data-download-count-note]')].map(item => item.textContent);
  const limitText='An earlier download did not finish, but it still counts: this purchase has reached the limit of unfinished downloads that are given back automatically. Contact support for help getting your files. You have 0 downloads remaining. Contact support';
  it('keeps the notice that the buyer must contact support, beside the outcome of the new download',async () => {
    folder();stream.mockRejectedValueOnce(new WorkspaceDownloadError('size_changed'));
    outcome.mockImplementation(async (_order:string,session:string) => session === old ? limit : given);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())}/>);
    await act(async () => {});
    storeOld();
    click();
    await waitFor(() => expect(notes()).toEqual([limitText,'This download did not finish, so it did not count. You have 3 downloads remaining.']));
    expect(outcome.mock.calls.map(call => call[1])).toEqual([old,SESSION]);
  });
  it('keeps that notice after the new download succeeds',async () => {
    folder();stream.mockResolvedValue('ai-market-z');
    outcome.mockImplementation(async (_order:string,session:string) => session === old ? limit : kept);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())}/>);
    await act(async () => {});
    storeOld();
    click();await screen.findByText(/Saved 1 file/);
    expect(notes()).toEqual([limitText]);
    expect(screen.getByRole('link',{name:'Contact support'}).getAttribute('href')).toBe('/support');
  });
  it('shows no notice of a give-back it was not asked to act on',async () => {
    folder();stream.mockResolvedValue('ai-market-z');
    outcome.mockImplementation(async (_order:string,session:string) => session === old ? given : kept);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())}/>);
    await act(async () => {});
    storeOld();
    click();await screen.findByText(/Saved 1 file/);
    expect(notes()).toEqual([]);
  });
  it('says an earlier download is still being checked when the grant is refused while its report runs, and offers to try again',async () => {
    vi.useFakeTimers({shouldAdvanceTime:true});
    try {
      folder();stream.mockResolvedValue('ai-market-z');
      let land!:(value:WorkspaceOutcomeReport) => void;
      outcome.mockImplementation((_order:string,session:string) => session === old ? new Promise<WorkspaceOutcomeReport>(done => { land=done; }) : Promise.resolve(kept));
      const grant=vi.fn().mockRejectedValueOnce(Object.assign(new Error('403'),{isAxiosError:true,response:{status:403}})).mockResolvedValueOnce(bundle());
      render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
      await act(async () => {});
      storeOld();
      click();
      await waitFor(() => expect(outcome).toHaveBeenCalledWith('order-1',old,'failed'));
      expect(grant).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
      expect((await screen.findByRole('alert')).textContent).toBe('An earlier download of this purchase is still being checked, so a new one could not start yet. Try again in a moment.');
      expect(screen.queryByText(/does not currently include download access/)).toBeNull();
      await act(async () => land(given));
      fireEvent.click(screen.getByRole('button',{name:'Try again'}));
      await screen.findByText(/Saved 1 file/);
      expect(grant).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('button',{name:'Try again'})).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});

describe('request IDs',() => {
  it('uses a new request ID for the start after a failed session',async () => {
    folder();stream.mockRejectedValueOnce(new WorkspaceDownloadError('size_changed')).mockResolvedValueOnce('ai-market-z');
    const grant=vi.fn(async (_order:string,_signal:AbortSignal,_requestId?:string) => bundle());
    render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
    click();await screen.findByRole('alert');
    click();await screen.findByText(/Saved 1 file/);
    expect(grant).toHaveBeenCalledTimes(2);
    expect(grant.mock.calls[1][2]).not.toBe(grant.mock.calls[0][2]);
    expect(JSON.stringify(outcome.mock.calls)).not.toContain(String(grant.mock.calls[1][2]));
  });
  it('says a returned session was closed, drops its request ID and starts a new download',async () => {
    folder();stream.mockResolvedValue('ai-market-z');
    const grant=vi.fn().mockRejectedValueOnce(Object.assign(new Error('409'),{isAxiosError:true,response:{status:409,data:{detail:{code:'DOWNLOAD_SESSION_RETURNED',
      message:'That download was closed because it did not finish. Start a new download.'}}}}))
      .mockResolvedValueOnce(bundle());
    render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
    click();expect((await screen.findByRole('alert')).textContent).toBe('That download was closed because it did not finish. Start a new download.');
    click();await screen.findByText(/Saved 1 file/);
    expect(grant.mock.calls[1][2]).not.toBe(grant.mock.calls[0][2]);
  });
  it('drops a request ID refused with another 409 at the start, with the usual text',async () => {
    folder();stream.mockResolvedValue('ai-market-z');
    const grant=vi.fn().mockRejectedValueOnce(Object.assign(new Error('409'),{isAxiosError:true,response:{status:409,data:{detail:'Conflict'}}}))
      .mockResolvedValueOnce(bundle());
    render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
    click();expect((await screen.findByRole('alert')).textContent).toMatch(/^The download could not be completed\./);
    click();await screen.findByText(/Saved 1 file/);
    expect(grant.mock.calls[1][2]).not.toBe(grant.mock.calls[0][2]);
  });
  it('still reuses the request ID after a start with no answer',async () => {
    folder();stream.mockResolvedValue('ai-market-z');
    const grant=vi.fn().mockRejectedValueOnce(new Error('lost response')).mockResolvedValueOnce(bundle());
    render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
    click();await screen.findByRole('alert');
    click();await screen.findByText(/Saved 1 file/);
    expect(grant.mock.calls[1][2]).toBe(grant.mock.calls[0][2]);
    expect(JSON.parse(JSON.stringify(outcome.mock.calls))).toEqual([['order-1',SESSION,'completed']]);
  });
});

describe('a tab closed mid-download',() => {
  const old='00000000-0000-4000-8000-0000000000aa';
  const held=new Set<string>();
  beforeEach(() => {
    held.clear();
    localStorage.setItem(`aim.workspace-download.v1:order-1:${old}`,JSON.stringify({order_id:'order-1',session_id:old,outcome:null,started:Date.now()-120000,tries:0}));
    Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async (name:string,_options:unknown,callback:(lock:unknown) => Promise<unknown>) => callback(held.has(name) ? null : {name})}});
  });
  afterEach(() => {Reflect.deleteProperty(navigator,'locks');});
  it('is reported as failed at the next visit and the buyer is told it did not count',async () => {
    outcome.mockResolvedValue(given);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn()}/>);
    await waitFor(() => expect(note()?.textContent).toBe('An earlier download did not finish, so it did not count. You have 3 downloads remaining.'));
    expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',old,'failed');
    expect(localStorage.getItem(`aim.workspace-download.v1:order-1:${old}`)).toBeNull();
  });
  it('is not reported while another tab still holds it',async () => {
    held.add(`aim-workspace-download:${old}`);outcome.mockResolvedValue(given);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn()}/>);
    await act(async () => {});await act(async () => {});
    expect(outcome).not.toHaveBeenCalled();
    expect(note()).toBeNull();
    expect(localStorage.getItem(`aim.workspace-download.v1:order-1:${old}`)).not.toBeNull();
  });
});
