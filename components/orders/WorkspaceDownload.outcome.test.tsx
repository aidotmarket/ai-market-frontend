// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {locks} from 'node:worker_threads';
import * as React from 'react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {WorkspaceOutcomeReport} from '@/api/sellerWorkspaceDownload';
const stream=vi.hoisted(() => vi.fn());
const fileGrant=vi.hoisted(() => vi.fn());
const outcome=vi.hoisted(() => vi.fn());
vi.mock('@/api/sellerWorkspaceDownload',async importOriginal => ({...await importOriginal<object>(),requestWorkspaceFile:fileGrant,reportWorkspaceDownloadOutcome:outcome}));
vi.mock('./workspaceDownloadStream',async importOriginal => ({...await importOriginal<object>(),streamWorkspaceDownload:stream}));
import WorkspaceDownload,{countNote,earlierQuestion,STUCK_TEXT} from './WorkspaceDownload';
import {WorkspaceDownloadError} from './workspaceDownloadStream';

const SESSION='00000000-0000-4000-8000-000000000001';
const KEY=`aim.workspace-download.v1:order-1:${SESSION}`;
const bundle=(session=SESSION)=>({delivery_type:'workspace_direct' as const,session_id:session,download_number:1,downloads_remaining:2,files:[{index:0,filename:'retail.csv',size:3}]});
const returnedFile=()=>({filename:'retail.csv',size:3,url:'https://synthetic.s3.eu-west-1.amazonaws.com/file?X-Amz-SignedHeaders=host%3Bif-match',headers:{'If-Match':'"e"'},expires_at:new Date(Date.now()+60000).toISOString()});
const given:WorkspaceOutcomeReport={state:'recorded',result:{outcome:'failed',counted:false,slot_returned:true,downloads_remaining:3,code:null}};
const limit:WorkspaceOutcomeReport={state:'recorded',result:{outcome:'failed',counted:true,slot_returned:false,downloads_remaining:0,code:'FAILED_DOWNLOAD_RETURN_LIMIT_REACHED'}};
const kept={state:'recorded',result:{outcome:'completed',counted:true,slot_returned:false,downloads_remaining:2,code:null}} as const;
const folder=() => Object.defineProperty(window,'showDirectoryPicker',{value:vi.fn(async () => ({})),configurable:true});
const note=() => document.querySelector('[data-download-count-note]');
const click=() => fireEvent.click(screen.getByRole('button',{name:/Choose folder and download|Download files/}));
beforeEach(() => {localStorage.clear();outcome.mockResolvedValue({state:'later'});});
afterEach(async () => {cleanup();await act(async () => {});vi.restoreAllMocks();localStorage.clear();Reflect.deleteProperty(window,'showDirectoryPicker');vi.unstubAllGlobals();vi.resetAllMocks();});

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
    // The page wrote every file itself: no question.
    expect(screen.queryByRole('group',{name:'Did all files arrive?'})).toBeNull();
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
    // Only the request ID of the refused start stays, for the next press.
    expect(Object.keys(localStorage).filter(key => key.startsWith('aim.workspace-download.v1:'))).toEqual([]);
  });
});

describe('what the buyer is told',() => {
  it('names an earlier download with its seconds, so two in the same minute differ',() => {
    const at=new Date(2026,11,24,13,5,7).getTime();
    expect(earlierQuestion(at)).toContain(new Date(at).toLocaleTimeString(undefined,{timeStyle:'medium'}));
    expect(earlierQuestion(at)).not.toBe(earlierQuestion(at+1000));
  });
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
  // Once the new download has its own count, the earlier notice keeps only its text.
  const limitNoCount='An earlier download did not finish, but it still counts: this purchase has reached the limit of unfinished downloads that are given back automatically. Contact support for help getting your files. Contact support';
  it('keeps the notice that the buyer must contact support, beside the outcome of the new download, with only the newest count',async () => {
    folder();stream.mockRejectedValueOnce(new WorkspaceDownloadError('size_changed'));
    outcome.mockImplementation(async (_order:string,session:string) => session === old ? limit : given);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())}/>);
    await act(async () => {});
    storeOld();
    click();
    await waitFor(() => expect(notes()).toEqual([limitNoCount,'This download did not finish, so it did not count. You have 3 downloads remaining.']));
    expect(document.body.textContent?.match(/downloads? remaining/g)).toHaveLength(1);
    expect(outcome.mock.calls.map(call => call[1])).toEqual([old,SESSION]);
  });
  it('keeps that notice after the new download succeeds',async () => {
    folder();stream.mockResolvedValue('ai-market-z');
    outcome.mockImplementation(async (_order:string,session:string) => session === old ? limit : kept);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => bundle())}/>);
    await act(async () => {});
    storeOld();
    click();await screen.findByText('Saved 1 file in ai-market-z. 2 downloads remaining.');
    expect(notes()).toEqual([limitNoCount]);
    expect(document.body.textContent?.match(/downloads? remaining/g)).toHaveLength(1);
    expect(screen.getByRole('link',{name:'Contact support'}).getAttribute('href')).toBe('/support');
  });
  it('shows the earlier count when the new start is refused before any grant',async () => {
    folder();
    outcome.mockImplementation(async () => limit);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn().mockRejectedValue(Object.assign(new Error('403'),{isAxiosError:true,response:{status:403}}))}/>);
    await act(async () => {});
    storeOld();
    click();await screen.findByText(/does not currently include download access/);
    expect(notes()).toEqual([limitText]);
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

describe('a save the page cannot see (browser fallback)',() => {
  const question=() => screen.queryByRole('group',{name:'Did all files arrive?'});
  const fallback=(names:string[],onClick:(name:string) => void=() => {}) => {
    const data=bundle();data.files=names.map((filename,index) => ({index,filename,size:3}));
    fileGrant.mockImplementation(async (_order,_session,index) => ({...returnedFile(),filename:data.files[index].filename}));
    vi.stubGlobal('fetch',vi.fn(async () => new Response(new Uint8Array([1,2,3]),{status:200})));
    vi.stubGlobal('URL',Object.assign(class extends URL {},{createObjectURL:vi.fn(() => 'blob:x'),revokeObjectURL:vi.fn()}));
    vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){onClick(this.download);});
    return data;
  };
  const start=async () => { await screen.findByRole('button',{name:'Download files'});click(); };
  const given2:WorkspaceOutcomeReport={state:'recorded',result:{outcome:'failed',counted:false,slot_returned:true,downloads_remaining:3,code:null}};
  it('reports nothing on the clicks; "Yes" reports completed and shows the server count',async () => {
    const data=fallback(['retail.csv']);
    outcome.mockResolvedValue(kept);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => data)}/>);
    await start();
    await screen.findByText('Your browser was given 1 file to save in its Downloads location.');
    expect(question()).toBeTruthy();
    expect(outcome).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({outcome:null,asked:true});
    fireEvent.click(screen.getByRole('button',{name:'Yes'}));
    await waitFor(() => expect(note()?.textContent).toBe('You have 2 downloads remaining.'));
    expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'completed');
    expect(question()).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(screen.queryByRole('button',{name:'Download again'})).toBeNull();
  });
  it('a cancelled save: "No" gives the try back like a failed download and offers to download again',async () => {
    // The buyer cancels the Save As dialog: the click returns normally.
    const data=fallback(['retail.csv']);
    outcome.mockResolvedValue(given2);
    const grant=vi.fn(async () => data);
    render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
    await start();
    fireEvent.click(await screen.findByRole('button',{name:'No, something is missing'}));
    await waitFor(() => expect(note()?.textContent).toBe('This download did not finish, so it did not count. You have 3 downloads remaining.'));
    expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'failed');
    expect(question()).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Download again'}));
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(2));
  });
  it('a blocked second file: several files are one question, and "No" reports failed once',async () => {
    const saved:string[]=[];
    // The browser blocks the second automatic download without telling the page.
    const data=fallback(['a.csv','b.csv','c.csv'],name => { if (!name.startsWith('002')) saved.push(name); });
    outcome.mockResolvedValue(given2);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => data)}/>);
    await start();
    await screen.findByText('Your browser was given 3 files to save in its Downloads location.');
    expect(saved).toEqual(['001-a.csv','003-c.csv']);
    expect(screen.getAllByRole('group',{name:'Did all files arrive?'})).toHaveLength(1);
    expect(outcome).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'No, something is missing'}));
    await waitFor(() => expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'failed'));
    await screen.findByRole('button',{name:'Download again'});
  });
  it('no answer: nothing is reported, and the next visit asks again with the date and time of that download',async () => {
    const data=fallback(['retail.csv']);
    const first=render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => data)}/>);
    await start();
    await waitFor(() => expect(question()).toBeTruthy());
    first.unmount();
    const earlier=earlierQuestion(JSON.parse(localStorage.getItem(KEY)!).started);
    // Next visit, with Web Locks free: the asked session is not reported as failed.
    Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async (name:string,_options:unknown,callback:(lock:unknown) => Promise<unknown>) => callback({name})}});
    try {
      outcome.mockResolvedValue(kept);
      render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn()}/>);
      await screen.findByRole('group',{name:earlier});
      expect(question()).toBeNull();
      expect(outcome).not.toHaveBeenCalled();
      expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({outcome:null,asked:true});
      fireEvent.click(screen.getByRole('button',{name:'Yes'}));
      await waitFor(() => expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'completed'));
    } finally { Reflect.deleteProperty(navigator,'locks'); }
  });
  it('an answer the server did not receive leaves the question open: it can be sent again now, and the next visit asks again',async () => {
    const data=fallback(['retail.csv']);
    outcome.mockResolvedValue({state:'later'});
    const first=render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => data)}/>);
    await start();
    fireEvent.click(await screen.findByRole('button',{name:'No, something is missing'}));
    await screen.findByText('Your answer could not be sent. Please answer again.');
    expect(question()).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Download again'})).toBeNull();
    expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({outcome:null,asked:true});
    first.unmount();
    outcome.mockReset();outcome.mockResolvedValue(given2);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn()}/>);
    await screen.findByRole('group',{name:earlierQuestion(JSON.parse(localStorage.getItem(KEY)!).started)});
    expect(outcome).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'No, something is missing'}));
    await waitFor(() => expect(note()?.textContent).toBe('An earlier download did not finish, so it did not count. You have 3 downloads remaining.'));
    expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'failed');
    expect(screen.queryAllByRole('group')).toHaveLength(0);
  });
  it('an open question about this download keeps Download off with a short reason; at the next visit the earlier one is asked with its date and does not block',async () => {
    const second='00000000-0000-4000-8000-000000000002';
    const data=fallback(['retail.csv']);
    const grant=vi.fn().mockResolvedValueOnce(data);
    const first=render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
    await start();
    await waitFor(() => expect(question()).toBeTruthy());
    const firstStarted=JSON.parse(localStorage.getItem(KEY)!).started as number;
    // The buyer allows the blocked save and presses again without answering: nothing starts.
    expect((screen.getByRole('button',{name:'Download files'}) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Answer “Did all files arrive?” before you download again.')).toBeTruthy();
    click();await act(async () => {});
    expect(grant).toHaveBeenCalledOnce();
    first.unmount();
    // Next visit: the unanswered download is asked with its own words and Download works.
    const nextGrant=vi.fn().mockResolvedValueOnce({...data,session_id:second});
    render(<WorkspaceDownload orderId="order-1" requestGrant={nextGrant}/>);
    const earlier=earlierQuestion(firstStarted);
    expect(earlier).toMatch(/^An earlier download from .+ has no answer yet\. Did all of its files arrive\?$/);
    await screen.findByRole('group',{name:earlier});
    expect(document.querySelector('[data-download-blocked]')).toBeNull();
    click();
    await waitFor(() => expect(nextGrant).toHaveBeenCalledOnce());
    // Only one question at a time: the newest, in plain words.
    await waitFor(() => expect(question()).toBeTruthy());
    expect(screen.getAllByRole('group')).toHaveLength(1);
    outcome.mockResolvedValue(kept);
    fireEvent.click(screen.getByRole('button',{name:'Yes'}));
    await waitFor(() => expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',second,'completed'));
    await waitFor(() => expect(note()?.textContent).toBe('You have 2 downloads remaining.'));
    // The first download is still unanswered: asked with other words, below the result, never the plain question.
    const group=await screen.findByRole('group',{name:earlier});
    expect(question()).toBeNull();
    expect(note()!.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(outcome).not.toHaveBeenCalledWith('order-1',SESSION,'completed');
    expect((screen.getByRole('button',{name:'Download files'}) as HTMLButtonElement).disabled).toBe(false);
    outcome.mockResolvedValue(given2);
    fireEvent.click(screen.getByRole('button',{name:'No, something is missing'}));
    await waitFor(() => expect(outcome).toHaveBeenLastCalledWith('order-1',SESSION,'failed'));
    await waitFor(() => expect(note()?.textContent).toBe('An earlier download did not finish, so it did not count. You have 3 downloads remaining.'));
    expect(screen.queryAllByRole('group')).toHaveLength(0);
  });
  it('a delayed answer: no download starts until it arrives; then a new download shows only its own result',async () => {
    const second='00000000-0000-4000-8000-000000000002';
    const data=fallback(['retail.csv']);
    const grant=vi.fn().mockResolvedValueOnce(data).mockResolvedValueOnce({...data,session_id:second,downloads_remaining:2});
    let arrive!:(report:WorkspaceOutcomeReport) => void;
    outcome.mockImplementationOnce(() => new Promise(resolve => { arrive=resolve; }));
    render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
    await start();
    fireEvent.click(await screen.findByRole('button',{name:'No, something is missing'}));
    await waitFor(() => expect(arrive).toBeTypeOf('function'));
    await screen.findByText('Wait until your answer has been sent.');
    expect((screen.getByRole('button',{name:'Download files'}) as HTMLButtonElement).disabled).toBe(true);
    click();await act(async () => {});
    expect(grant).toHaveBeenCalledOnce();
    await act(async () => { arrive(given2); });
    await waitFor(() => expect(note()?.textContent).toBe('This download did not finish, so it did not count. You have 3 downloads remaining.'));
    expect(document.querySelector('[data-download-blocked]')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Download again'}));
    await waitFor(() => expect(grant).toHaveBeenCalledTimes(2));
    await screen.findByText('Your browser was given 1 file to save in its Downloads location.');
    await waitFor(() => expect(question()).toBeTruthy());
    // The newer download shows no count from the earlier answer.
    expect(note()).toBeNull();
    outcome.mockResolvedValue(kept);
    fireEvent.click(screen.getByRole('button',{name:'Yes'}));
    await waitFor(() => expect(note()?.textContent).toBe('You have 2 downloads remaining.'));
    expect(outcome).toHaveBeenLastCalledWith('order-1',second,'completed');
  });
  it.each([
    ['full',() => vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => { throw new DOMException('full','QuotaExceededError'); })],
    ['blocked',() => vi.spyOn(window,'localStorage','get').mockImplementation(() => { throw new DOMException('blocked','SecurityError'); })],
  ])('storage %s: the question still appears for this visit and "Yes" reports it',async (_name,refuse) => {
    const data=fallback(['retail.csv']);
    const spy=refuse();
    try {
      expect(() => window.localStorage.setItem('probe','1')).toThrow();
      outcome.mockResolvedValue(kept);
      const view=render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => data)}/>);
      await start();
      await screen.findByText('Your browser was given 1 file to save in its Downloads location.');
      await waitFor(() => expect(question()).toBeTruthy());
      expect(outcome).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button',{name:'Yes'}));
      await waitFor(() => expect(note()?.textContent).toBe('You have 2 downloads remaining.'));
      expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'completed');
      expect(question()).toBeNull();
      view.unmount();
    } finally { spy.mockRestore(); }
  });
  it('several earlier downloads are asked one at a time, oldest first',async () => {
    const at=(minutes:number) => Date.now()-minutes*60000;
    const ids=['00000000-0000-4000-8000-00000000000a','00000000-0000-4000-8000-00000000000b'];
    localStorage.setItem(`aim.workspace-download.v1:order-1:${ids[1]}`,JSON.stringify({order_id:'order-1',session_id:ids[1],outcome:null,started:at(5),tries:0,asked:true}));
    localStorage.setItem(`aim.workspace-download.v1:order-1:${ids[0]}`,JSON.stringify({order_id:'order-1',session_id:ids[0],outcome:null,started:at(90),tries:0,asked:true}));
    outcome.mockResolvedValue(kept);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn()}/>);
    const oldest=JSON.parse(localStorage.getItem(`aim.workspace-download.v1:order-1:${ids[0]}`)!).started as number;
    const newer=JSON.parse(localStorage.getItem(`aim.workspace-download.v1:order-1:${ids[1]}`)!).started as number;
    await screen.findByRole('group',{name:earlierQuestion(oldest)});
    expect(screen.getAllByRole('group')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button',{name:'Yes'}));
    await waitFor(() => expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',ids[0],'completed'));
    await screen.findByRole('group',{name:earlierQuestion(newer)});
    expect(screen.getAllByRole('group')).toHaveLength(1);
  });
  it('a finally refused answer says so in one sentence',async () => {
    const data=fallback(['retail.csv']);
    outcome.mockResolvedValue({state:'dropped',downloads_remaining:null});
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => data)}/>);
    await start();
    fireEvent.click(await screen.findByRole('button',{name:'Yes'}));
    expect(await screen.findByText('Your answer could not be recorded.')).toBeTruthy();
    expect(question()).toBeNull();
  });
  it('two tabs: an answer in one tab removes the question in the other; a late answer shows what the server holds',async () => {
    const data=fallback(['retail.csv']);
    render(<WorkspaceDownload orderId="order-1" requestGrant={vi.fn(async () => data)}/>);
    await start();
    await waitFor(() => expect(question()).toBeTruthy());
    // The other tab answered "Yes": its record is removed and this tab is told.
    const value=localStorage.getItem(KEY);
    await act(async () => { localStorage.removeItem(KEY);window.dispatchEvent(new StorageEvent('storage',{key:KEY,oldValue:value,newValue:null})); });
    expect(question()).toBeNull();
    // If this tab still answers "No" first, the server keeps the first answer.
    await act(async () => { localStorage.setItem(KEY,value!);window.dispatchEvent(new StorageEvent('storage',{key:KEY,newValue:value})); });
    outcome.mockResolvedValue(kept);
    fireEvent.click(await screen.findByRole('button',{name:'No, something is missing'}));
    await waitFor(() => expect(note()?.textContent).toBe('You have 2 downloads remaining.'));
    expect(screen.queryByRole('button',{name:'Download again'})).toBeNull();
  });
});

describe('a reload while the server books the try',() => {
  const START='aim.workspace-download-start.v1:order-1:';
  const starts=() => Object.keys(localStorage).filter(key => key.startsWith(START));
  it('stores the request ID before sending it; a reload before any grant sends the same ID at the next press',async () => {
    folder();stream.mockResolvedValue('ai-market-z');
    let storedAtSend:string[]=[];
    const lost=vi.fn((_order:string,_signal:AbortSignal,_id?:string) => { storedAtSend=starts();return new Promise<never>(() => {}); });
    const first=render(<WorkspaceDownload orderId="order-1" requestGrant={lost}/>);
    click();
    await waitFor(() => expect(lost).toHaveBeenCalled());
    const id=lost.mock.calls[0][2]!;
    expect(storedAtSend).toEqual([`${START}${id}`]);
    first.unmount();
    expect(starts()).toEqual([`${START}${id}`]);
    // The server never booked it: the same ID now books the try once.
    const grant=vi.fn(async (_order:string,_signal:AbortSignal,_id?:string) => bundle());
    outcome.mockResolvedValue(kept);
    render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
    click();await screen.findByText('Saved 1 file in ai-market-z. 2 downloads remaining.');
    expect(grant).toHaveBeenCalledOnce();
    expect(grant.mock.calls[0][2]).toBe(id);
    expect(starts()).toEqual([]);
  });
  it('a reload after the server booked the grant but before its answer: the same ID returns the same session, and no second try is used',async () => {
    folder();stream.mockResolvedValue('ai-market-z');
    const lost=vi.fn((_order:string,_signal:AbortSignal,_id?:string) => new Promise<never>(() => {}));
    const first=render(<WorkspaceDownload orderId="order-1" requestGrant={lost}/>);
    click();
    await waitFor(() => expect(lost).toHaveBeenCalled());
    first.unmount();
    // The server answers a repeated request ID with the session it booked.
    const booked=new Map([[lost.mock.calls[0][2],SESSION]]);
    const grant=vi.fn(async (_order:string,_signal:AbortSignal,id?:string) => booked.has(id) ? bundle(booked.get(id)) : bundle('00000000-0000-4000-8000-00000000ffff'));
    outcome.mockResolvedValue(kept);
    render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
    click();await screen.findByText(/Saved 1 file/);
    expect(stream.mock.calls[0][0].session_id).toBe(SESSION);
    expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'completed');
  });
  it('leaving the page while the request ID is claimed frees its lock and sends nothing',async () => {
    folder();
    const held=new Set<string>();const released:string[]=[];
    let grantLock!:() => void;
    Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async (name:string,_options:unknown,callback:(lock:unknown) => Promise<unknown>) => {
      if (name.startsWith('aim-workspace-download-start:')) await new Promise<void>(resolve => { grantLock=resolve; });
      held.add(name);
      try { return await callback({name}); } finally { held.delete(name);released.push(name); }
    }}});
    try {
      const grant=vi.fn();
      const view=render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
      click();
      await waitFor(() => expect(grantLock).toBeTypeOf('function'));
      view.unmount();
      await act(async () => { grantLock(); });
      await waitFor(() => expect(released.filter(name => name.startsWith('aim-workspace-download-start:'))).toHaveLength(1));
      expect([...held]).toEqual([]);
      expect(grant).not.toHaveBeenCalled();
      expect(starts()).toEqual([]);
    } finally { Reflect.deleteProperty(navigator,'locks'); }
  });
  it('after the grant arrived the stored ID is gone; the next start uses a new one',async () => {
    folder();stream.mockRejectedValueOnce(new WorkspaceDownloadError('size_changed')).mockResolvedValueOnce('ai-market-z');
    const grant=vi.fn(async (_order:string,_signal:AbortSignal,_id?:string) => bundle());
    render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
    click();await screen.findByRole('alert');
    expect(starts()).toEqual([]);
    click();await screen.findByText(/Saved 1 file/);
    expect(grant.mock.calls[1][2]).not.toBe(grant.mock.calls[0][2]);
  });
  it('three times 503: the stored ID stays, then a new start is offered in plain words; the buyer decides',async () => {
    folder();stream.mockResolvedValue('ai-market-z');
    const busy=Object.assign(new Error('503'),{isAxiosError:true,response:{status:503}});
    const grant=vi.fn().mockRejectedValueOnce(busy).mockRejectedValueOnce(busy).mockRejectedValueOnce(busy).mockRejectedValueOnce(busy).mockResolvedValueOnce(bundle());
    render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
    for (let press=0;press<3;press++) {
      expect(screen.queryByText(STUCK_TEXT)).toBeNull();
      click();await waitFor(() => expect(grant).toHaveBeenCalledTimes(press+1));await screen.findByRole('alert');
    }
    await screen.findByText(STUCK_TEXT);
    expect(new Set(grant.mock.calls.map(call => call[2])).size).toBe(1);
    expect(starts()).toEqual([`${START}${grant.mock.calls[0][2]}`]);
    // Trying again still sends the same ID.
    click();await waitFor(() => expect(grant).toHaveBeenCalledTimes(4));await screen.findByText(STUCK_TEXT);
    expect(grant.mock.calls[3][2]).toBe(grant.mock.calls[0][2]);
    fireEvent.click(screen.getByRole('button',{name:'Start a new download'}));
    await screen.findByText(/Saved 1 file/);
    expect(grant.mock.calls[4][2]).not.toBe(grant.mock.calls[0][2]);
    expect(starts()).toEqual([]);
    expect(screen.queryByText(STUCK_TEXT)).toBeNull();
  });
  it('a 429 or 5xx never ends the stored ID across reloads',async () => {
    folder();
    const busy=(status:number) => Object.assign(new Error(String(status)),{isAxiosError:true,response:{status}});
    for (const status of [429,500,502,503,504]) {
      const grant=vi.fn().mockRejectedValueOnce(busy(status));
      const view=render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
      click();await screen.findByRole('alert');view.unmount();
      expect(starts()).toHaveLength(1);
    }
  });
});

// A known request always returns its original session, even with no allowance left.
const providers=['AWS','R2','alibaba_oss','tencent_cos'] as const;
type Provider=typeof providers[number];
function countedServer(provider:Provider,allowances=1) {
  const sessions=new Map<string,string>();
  const allowed_grant_host=provider==='alibaba_oss' ? 'sales.oss-cn-hongkong.aliyuncs.com'
    : provider==='tencent_cos' ? 'sales-123.cos.ap-singapore.myqcloud.com' : undefined;
  const grant=vi.fn(async (_order:string,_signal:AbortSignal,id?:string) => {
    if (!id) throw new Error('Missing request ID');
    let session=sessions.get(id);
    if (!session) {
      if (sessions.size>=allowances) throw {isAxiosError:true,response:{status:403}};
      session=crypto.randomUUID();
      sessions.set(id,session);
    }
    const manifest={...bundle(session),download_number:sessions.size,downloads_remaining:allowances-sessions.size};
    return provider==='AWS' || provider==='R2' ? manifest : {...manifest,provider,allowed_grant_host};
  });
  const host=allowed_grant_host ?? (provider==='R2' ? 'd'.repeat(32)+'.r2.cloudflarestorage.com' : 'synthetic.s3.eu-west-1.amazonaws.com');
  fileGrant.mockResolvedValue({...returnedFile(),url:'https://'+host+'/file?X-Amz-SignedHeaders=host%3Bif-match'});
  outcome.mockImplementation(async (_order,_session,result) => result==='failed'
    ? {state:'dropped',downloads_remaining:null,unconfirmed:true}
    : {...kept,result:{...kept.result,downloads_remaining:allowances-sessions.size}});
  const open=(Panel=WorkspaceDownload,orderId='order-1')=>render(<Panel orderId={orderId} requestGrant={grant}/>);
  return {grant,sessions,open};
}

describe.each(providers)('%s pending start recovery',provider=>{
  const prefix='aim.workspace-download-start.v1:order-1:';
  const failNextPendingRead=()=>{
    const read=Storage.prototype.getItem;
    let failed=false;
    vi.spyOn(Storage.prototype,'getItem').mockImplementation(function(this:Storage,key){
      if (!failed && key.startsWith(prefix)) {
        failed=true;
        throw new DOMException('refused','SecurityError');
      }
      return read.call(this,key);
    });
    return ()=>failed;
  };
  it('keeps the booked ID through the error refresh and stops an unreadable retry',async()=>{
    const {open,grant,sessions}=countedServer(provider,2);
    folder();stream.mockResolvedValue('ai-market-x');
    const book=grant.getMockImplementation()!;
    const failed=failNextPendingRead();
    grant.mockImplementationOnce(async (...args)=>{
      await book(...args);
      throw new TypeError('Lost response');
    });
    open();click();
    await screen.findByRole('alert');
    expect(screen.getByRole('alert').textContent).not.toContain('Lost response');
    const id=grant.mock.calls[0][2]!;
    expect(failed()).toBe(false);
    expect(Object.keys(localStorage)).toEqual([prefix+id]);
    click();
    await screen.findByRole('alert');
    expect(failed()).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe('The download could not be completed. Any completed files remain in your selected folder. Check your purchase before trying again.');
    expect(grant).toHaveBeenCalledOnce();
    expect(Object.keys(localStorage)).toEqual([prefix+id]);
    click();
    await screen.findByText('Saved 1 file in ai-market-x. 1 download remaining.');
    expect(grant.mock.calls[1][2]).toBe(id);
    expect(sessions.size).toBe(1);
  });
  it('cancels a replacement while waiting for the order lock and retries the original ID',async()=>{
    const {open,grant,sessions}=countedServer(provider,2);
    folder();stream.mockResolvedValue('ai-market-x');
    const book=grant.getMockImplementation()!;
    for (let press=0;press<3;press++) {
      grant.mockImplementationOnce(async (...args)=>{
        await book(...args);
        throw {isAxiosError:true,response:{status:503}};
      });
    }
    open();
    for (let press=0;press<3;press++) {
      click();
      await screen.findByRole('alert');
    }
    const id=grant.mock.calls[0][2]!;
    const original=localStorage.getItem(prefix+id);
    let deliver!:()=>Promise<unknown>;
    Object.defineProperty(navigator,'locks',{configurable:true,value:{
      request:(_name:string,_options:unknown,callback:(lock:unknown)=>Promise<unknown>)=>new Promise(resolve=>{
        deliver=async()=>{await callback({});resolve(undefined);};
      }),
    }});
    try {
      fireEvent.click(screen.getByText('Start a new download'));
      await waitFor(()=>expect(deliver).toBeTypeOf('function'));
      fireEvent.click(screen.getByText('Cancel download'));
      await screen.findByText(/Download cancelled/);
      await deliver();
      expect(grant).toHaveBeenCalledTimes(3);
      expect(Object.keys(localStorage)).toEqual([prefix+id]);
      expect(localStorage.getItem(prefix+id)).toBe(original);
    } finally {Reflect.deleteProperty(navigator,'locks');}
    click();
    await screen.findByText('Saved 1 file in ai-market-x. 1 download remaining.');
    expect(grant.mock.calls[3][2]).toBe(id);
    expect(sessions.size).toBe(1);
  });
});

async function streamingFolder() {
  const {streamWorkspaceDownload}=await vi.importActual<typeof import('./workspaceDownloadStream')>('./workspaceDownloadStream');
  stream.mockImplementation(streamWorkspaceDownload);
  const writer={write:vi.fn(),close:vi.fn(),abort:vi.fn()};
  const directory={getDirectoryHandle:vi.fn(),getFileHandle:async()=>({createWritable:async()=>writer})};
  directory.getDirectoryHandle.mockResolvedValue(directory);
  Object.defineProperty(window,'showDirectoryPicker',{value:async()=>directory,configurable:true});
  return writer;
}

describe.each(['alibaba_oss','tencent_cos'] as const)('%s counted sessions',provider=>{
  it('reuses the session on a broken second transfer and books again after three unanswered completions',async()=>{
    const {open,grant,sessions}=countedServer(provider,2);
    folder();
    stream.mockResolvedValueOnce('ai-market-x').mockRejectedValueOnce(new TypeError('Broken')).mockResolvedValue('ai-market-x');
    outcome.mockResolvedValue({state:'later'});
    open();click();
    await screen.findByText('Saved 1 file in ai-market-x. 1 download remaining.');
    const id=grant.mock.calls[0][2];
    click();
    await screen.findByText('The download could not be completed. Any completed files remain in your selected folder. Check your purchase before trying again.');
    expect(grant.mock.calls[1][2]).toBe(id);
    expect(sessions.size).toBe(1);
    expect(outcome.mock.calls.map(call=>call[2])).toEqual(['completed','completed','completed']);
    expect(localStorage.length).toBe(0);
    click();
    await screen.findByText('Saved 1 file in ai-market-x. 0 downloads remaining.');
    expect(sessions.size).toBe(2);
    expect(grant.mock.calls[2][2]).not.toBe(id);
  });

  it('reuses the counted ID without offering a restart after completion writes fail and the page reloads',async()=>{
    const {open,grant,sessions}=countedServer(provider,2);
    const orderId=crypto.randomUUID();
    folder();
    outcome.mockResolvedValue({state:'later'});
    stream.mockImplementationOnce(async()=>{
      vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new DOMException('full','QuotaExceededError');});
      return 'ai-market-x';
    }).mockResolvedValue('ai-market-x');
    const view=open(WorkspaceDownload,orderId);
    click();
    await screen.findByText('Saved 1 file in ai-market-x. 1 download remaining.');
    const id=grant.mock.calls[0][2]!;
    const key=`aim.workspace-download.v1:${orderId}:${sessions.get(id)}`;
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({request_id:id,outcome:null,tries:0});
    view.unmount();
    vi.doMock('react',()=>React);
    try {
      vi.resetModules();
      open((await import('./WorkspaceDownload')).default,orderId);
      await screen.findByRole('button',{name:'Choose folder and download'});
      expect(screen.queryByText('Start a new download')).toBeNull();
      click();
      await screen.findByText('Saved 1 file in ai-market-x. 1 download remaining.');
      expect(grant.mock.calls[1][2]).toBe(id);
      expect(sessions.size).toBe(1);
      expect(screen.queryByText('Start a new download')).toBeNull();
    } finally {vi.doUnmock('react');}
  });

  it.each(['recorded','unanswered'])('reports a saved download after three unanswered failures (%s)',async reply=>{
    const {open,grant,sessions}=countedServer(provider);
    folder();
    stream.mockRejectedValueOnce(new TypeError('Broken')).mockRejectedValueOnce(new TypeError('Broken')).mockResolvedValue('ai-market-x');
    outcome.mockResolvedValue({state:'later'});
    const view=open();
    click();
    await screen.findByRole('alert');
    expect(outcome).toHaveBeenCalledTimes(1);
    click();
    await screen.findByText('Continue download');
    expect(outcome).toHaveBeenCalledTimes(3);
    if (reply==='recorded') outcome.mockResolvedValueOnce(kept);
    fireEvent.click(screen.getByText('Continue download'));
    await screen.findByText('Saved 1 file in ai-market-x. 0 downloads remaining.');
    const id=grant.mock.calls[0][2]!;
    const session=sessions.get(id)!;
    expect(grant.mock.calls.map(call=>call[2])).toEqual([id,id,id]);
    expect(outcome.mock.calls.map(call=>call[2])).toEqual(['failed','failed','failed','completed']);
    expect(screen.queryByText('Continue download')).toBeNull();
    expect(screen.queryByText('Start a new download')).toBeNull();
    expect(screen.getByRole('button',{name:'Choose folder and download'})).toBeTruthy();
    if (reply==='unanswered') {
      expect(JSON.parse(localStorage.getItem('aim.workspace-download.v1:order-1:'+session)!)).toMatchObject({outcome:'completed'});
      view.unmount();
      outcome.mockResolvedValueOnce(kept);
      open();
      await waitFor(()=>expect(localStorage.length).toBe(0));
      expect(outcome).toHaveBeenCalledTimes(5);
      expect(outcome).toHaveBeenLastCalledWith('order-1',session,'completed',undefined,undefined,1);
    }
    expect(localStorage.length).toBe(0);
    expect(screen.getByRole('button',{name:'Choose folder and download'})).toBeTruthy();
  });

  it('does not book a replacement when both writes of its ID fail',async()=>{
    const {open,grant,sessions}=countedServer(provider,2);
    folder();
    stream.mockRejectedValueOnce(new TypeError('Broken'));
    open();click();
    const replace=await screen.findByText('Start a new download');
    const previous=Object.keys(localStorage)[0];
    const write=vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new DOMException('full','QuotaExceededError');});
    fireEvent.click(replace);
    await screen.findByText(/storage is full or blocked.*nothing was counted/i);
    expect(write).toHaveBeenCalledTimes(2);
    expect(grant).toHaveBeenCalledOnce();
    expect(sessions.size).toBe(1);
    expect(Object.keys(localStorage)).toEqual([previous]);
    expect(screen.getByText('Continue download')).toBeTruthy();
  });

  it.each(['full','blocked'])('delivers on the first press and retries the same ID with storage %s',async fault=>{
    const {open,grant,sessions}=countedServer(provider);
    const writer=await streamingFolder();
    let deliver!:()=>void;
    vi.stubGlobal('fetch',vi.fn(()=>new Promise<Response>(resolve=>{
      deliver=()=>resolve(new Response(new Uint8Array([1,2,3])));
    })));
    outcome.mockResolvedValue({state:'later'});
    if (fault==='blocked') vi.spyOn(window,'localStorage','get').mockImplementation(()=>{throw new DOMException('blocked','SecurityError');});
    else vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new DOMException('full','QuotaExceededError');});
    const orderId=crypto.randomUUID();
    open(WorkspaceDownload,orderId);
    click();
    const warning='Keep this page open until the download finishes. Your browser could not save its progress.';
    await screen.findByText(warning);
    await waitFor(()=>expect(deliver).toBeTypeOf('function'));
    await act(async()=>deliver());
    await screen.findByText(/Saved 1 file/);
    expect(screen.queryByText(warning)).toBeNull();
    expect(grant).toHaveBeenCalledOnce();
    const id=grant.mock.calls[0][2]!;
    expect(sessions.size).toBe(1);
    expect(Array.from(writer.write.mock.calls[0][0])).toEqual([1,2,3]);
    expect(writer.close).toHaveBeenCalledOnce();
    expect(outcome).toHaveBeenCalledExactlyOnceWith(orderId,sessions.get(id),'completed',undefined,undefined,1);
    click();
    await waitFor(()=>expect(grant).toHaveBeenCalledTimes(2));
    expect(grant.mock.calls[1][2]).toBe(id);
    expect(sessions.size).toBe(1);
    await waitFor(()=>expect(fileGrant).toHaveBeenCalledTimes(2));
    await act(async()=>deliver());
    await screen.findByText(/Saved 1 file/);
  });

  it.each(['blocked','quota'])('continues and replaces a session held in memory when storage is %s',async failure=>{
    const {open,grant,sessions}=countedServer(provider,2);
    if (failure==='blocked') vi.spyOn(window,'localStorage','get').mockImplementation(()=>{throw new DOMException('blocked','SecurityError');});
    else {
      const write=Storage.prototype.setItem;
      vi.spyOn(Storage.prototype,'setItem').mockImplementation(function(this:Storage,key,value){
        if (key.startsWith('aim.workspace-download.v1:')) throw new DOMException('full','QuotaExceededError');
        write.call(this,key,value);
      });
    }
    folder();
    stream.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(new TypeError('Failed again')).mockResolvedValue('ai-market-x');
    open(WorkspaceDownload,crypto.randomUUID());
    click();
    fireEvent.click(await screen.findByText('Continue download'));
    await waitFor(()=>expect(outcome).toHaveBeenCalledTimes(2));
    expect(grant.mock.calls[1][2]).toBe(grant.mock.calls[0][2]);
    if (failure==='blocked') {
      fireEvent.click(await screen.findByText('Start a new download'));
      await screen.findByText(/storage is full or blocked.*nothing was counted/i);
      expect(sessions.size).toBe(1);
      vi.restoreAllMocks();
    }
    fireEvent.click(await screen.findByText('Start a new download'));
    await screen.findByText('Saved 1 file in ai-market-x. 0 downloads remaining.');
    expect(sessions.size).toBe(2);
    await waitFor(()=>expect(screen.queryByText('Continue download')).toBeNull());
  });

  it.each(['mid-transfer','reporting failure'])('continues a session from a tab closed while %s',async phase=>{
    const {open,grant,sessions}=countedServer(provider);
    const requestId=crypto.randomUUID();
    const manifest=await grant('order-1',new AbortController().signal,requestId);
    localStorage.setItem(`aim.workspace-download.v1:order-1:${manifest.session_id}`,JSON.stringify({order_id:'order-1',session_id:manifest.session_id,
      request_id:requestId,started:Date.now(),tries:0,outcome:phase==='mid-transfer' ? null : 'failed'}));
    Object.defineProperty(navigator,'locks',{configurable:true,value:{
      request:async (name:string,_options:unknown,callback:(lock:unknown)=>Promise<unknown>)=>callback({name}),
    }});
    try {
      folder();
      stream.mockResolvedValue('ai-market-x');
      open();
      fireEvent.click(await screen.findByText('Continue download'));
      await screen.findByText('Saved 1 file in ai-market-x. 0 downloads remaining.');
      expect(grant.mock.calls[1][2]).toBe(requestId);
      expect(sessions.size).toBe(1);
      expect(outcome.mock.calls).toEqual([['order-1',manifest.session_id,'failed',undefined,undefined,1],['order-1',manifest.session_id,'completed',undefined,undefined,1]]);
      await waitFor(()=>expect(localStorage.length).toBe(0));
    } finally {Reflect.deleteProperty(navigator,'locks');}
  });

  it('continues a broken transfer after reload with the last allowance already used',async()=>{
    const {open,grant,sessions}=countedServer(provider);
    const writer=await streamingFolder();
    const broken=new ReadableStream<Uint8Array>({
      start(controller) {controller.enqueue(new Uint8Array([1]));},
      pull(controller) {controller.error(new TypeError('Failed to fetch'));},
    });
    vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(new Response(broken)).mockResolvedValueOnce(new Response(new Uint8Array([1,2,3]))));
    const view=open();
    click();
    await screen.findByText(/without using another download/);
    const session=sessions.get(grant.mock.calls[0][2]!)!;
    expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',session,'failed',undefined,0,1);
    expect(JSON.parse(localStorage.getItem(`aim.workspace-download.v1:order-1:${session}`)!)).toMatchObject({request_id:grant.mock.calls[0][2],unconfirmed:true});
    expect(localStorage.length).toBe(1);
    view.unmount();
    open();
    fireEvent.click(await screen.findByText('Continue download'));
    await screen.findByText(/Saved 1 file in ai-market-.* 0 downloads remaining/);
    expect(writer.abort).toHaveBeenCalledOnce();
    expect(writer.close).toHaveBeenCalledOnce();
    expect(grant.mock.calls[1][2]).toBe(grant.mock.calls[0][2]);
    expect(fileGrant.mock.calls.map(call=>call[1])).toEqual([session,session]);
    expect(sessions.size).toBe(1);
    expect(outcome.mock.calls).toEqual([['order-1',session,'failed',undefined,0,1],['order-1',session,'completed',undefined,undefined,1]]);
    await waitFor(()=>expect(localStorage.length).toBe(0));
  });

  it.each(['Yes','Continue download'])('keeps the browser question after No and accepts %s',async action=>{
    const {open,grant,sessions}=countedServer(provider);
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(new Uint8Array([1,2,3]))));
    vi.stubGlobal('URL',class extends URL {
      static createObjectURL(){ return 'blob:synthetic'; }
      static revokeObjectURL(){}
    });
    vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
    const view=open();
    click();
    fireEvent.click(await screen.findByText('No, something is missing'));
    await screen.findByText(/without using another download/);
    expect(screen.getByText('Did all files arrive?')).toBeTruthy();
    const session=sessions.get(grant.mock.calls[0][2]!)!;
    expect(screen.getByRole('link',{name:'Contact support'})).toBeTruthy();
    if (action==='Yes') {view.unmount();open();}
    fireEvent.click(await screen.findByText(action));
    if (action==='Continue download') {
      fireEvent.click(await screen.findByText('Yes'));
      expect(grant.mock.calls[1][2]).toBe(grant.mock.calls[0][2]);
      expect(fileGrant.mock.calls.map(call=>call[1])).toEqual([session,session]);
    }
    await waitFor(()=>expect(localStorage.length).toBe(0));
    expect(outcome.mock.calls).toEqual([['order-1',session,'failed',undefined,0],['order-1',session,'completed']]);
    expect(sessions.size).toBe(1);
  });

  it.each([409,503])('offers an explicit new start after a refused or expired session (%s)',async status=>{
    const {open,grant,sessions}=countedServer(provider,2);
    folder();
    stream.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue('ai-market-x');
    const view=open();
    click();
    const resume=await screen.findByText('Continue download');
    grant.mockRejectedValueOnce({isAxiosError:true,response:{status}});
    fireEvent.click(resume);
    await screen.findByText(/A new download will count against your limit/);
    expect(screen.getByRole<HTMLButtonElement>('button',{name:'Continue download'}).disabled).toBe(false);
    expect(grant.mock.calls[1][2]).toBe(grant.mock.calls[0][2]);
    expect(sessions.size).toBe(1);
    view.unmount();
    open();
    fireEvent.click(await screen.findByText('Start a new download'));
    await screen.findByText('Saved 1 file in ai-market-x. 0 downloads remaining.');
    expect(grant.mock.calls[2][2]).not.toBe(grant.mock.calls[0][2]);
    expect(sessions.size).toBe(2);
    expect(outcome).toHaveBeenLastCalledWith('order-1',sessions.get(grant.mock.calls[2][2]!),'completed',undefined,undefined,1);
  });

  it('keeps the previous session and retries the chosen new ID if the new response is lost',async()=>{
    const {open,grant,sessions}=countedServer(provider,2);
    folder();
    stream.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue('ai-market-x');
    const view=open();
    click();
    const resume=await screen.findByText('Continue download');
    grant.mockRejectedValueOnce({isAxiosError:true,response:{status:503}});
    fireEvent.click(resume);
    await screen.findByRole('alert');
    const newStart=await screen.findByText('Start a new download');
    const book=grant.getMockImplementation()!;
    grant.mockImplementationOnce(async (...args)=>{await book(...args);throw new TypeError('Lost response');});
    fireEvent.click(newStart);
    await screen.findByRole('alert');
    expect(localStorage.getItem(`aim.workspace-download.v1:order-1:${sessions.get(grant.mock.calls[0][2]!)}`)).not.toBeNull();
    view.unmount();
    open();
    click();
    await screen.findByText('Saved 1 file in ai-market-x. 0 downloads remaining.');
    expect(grant.mock.calls[3][2]).toBe(grant.mock.calls[2][2]);
    expect(sessions.size).toBe(2);
    await waitFor(()=>expect(localStorage.length).toBe(0));
  });

  it.each(['immediately','after reload'])('continues the last allowance %s after a file 503 and a refused replacement',async when=>{
    const {open,grant,sessions}=countedServer(provider);
    folder();
    fileGrant.mockRejectedValueOnce({isAxiosError:true,response:{status:503}});
    stream.mockImplementationOnce(async (manifest,_folder,_signal,_progress,load)=>{
      await load(manifest.files[0]);
      return 'ai-market-x';
    }).mockResolvedValue('ai-market-x');
    const view=open();
    click();
    await screen.findByText('Continue download');
    expect(screen.getByText(/A new download will count against your limit/)).toBeTruthy();
    fireEvent.click(screen.getByText('Start a new download'));
    await screen.findByText(/A new download could not start/);
    const original=grant.mock.calls[0][2]!;
    expect(grant.mock.calls[1][2]).not.toBe(original);
    expect(Object.keys(localStorage)).toEqual([`aim.workspace-download.v1:order-1:${sessions.get(original)}`]);
    if (when==='after reload') {view.unmount();open();}
    fireEvent.click(await screen.findByText('Continue download'));
    await screen.findByText('Saved 1 file in ai-market-x. 0 downloads remaining.');
    expect(grant.mock.calls[2][2]).toBe(original);
    expect(sessions.size).toBe(1);
    await waitFor(()=>expect(localStorage.length).toBe(0));
  });

  it.each([404,429,503])('handles a replacement start answered with %s',async status=>{
    const {open,grant,sessions}=countedServer(provider,2);
    folder();
    stream.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue('ai-market-x');
    const view=open();
    click();
    await screen.findByText('Continue download');
    grant.mockRejectedValueOnce({isAxiosError:true,response:{status}});
    fireEvent.click(screen.getByText('Start a new download'));
    await screen.findByRole('alert');
    view.unmount();
    open();
    if (status===404) fireEvent.click(await screen.findByText('Continue download'));
    else {
      expect(screen.queryByText('Continue download')).toBeNull();
      click();
    }
    await screen.findByText(/Saved 1 file/);
    expect(grant.mock.calls[2][2]).toBe(grant.mock.calls[status===404 ? 0 : 1][2]);
    expect(sessions.size).toBe(status===404 ? 1 : 2);
  });

  it.each(['Continue download','Start a new download'])('allows %s after a finally refused answer',async action=>{
    const {open,grant,sessions}=countedServer(provider,2);
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(new Uint8Array([1,2,3]))));
    vi.stubGlobal('URL',class extends URL {
      static createObjectURL(){ return 'blob:synthetic'; }
      static revokeObjectURL(){}
    });
    vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
    outcome.mockResolvedValueOnce({state:'dropped',downloads_remaining:null});
    open();
    click();
    fireEvent.click(await screen.findByText('Yes'));
    await screen.findByText('Your answer could not be recorded.');
    expect(screen.queryByText('Did all files arrive?')).toBeNull();
    expect(document.querySelector('[data-download-blocked]')).toBeNull();
    folder();
    stream.mockResolvedValue('ai-market-x');
    fireEvent.click(screen.getByText(action));
    await screen.findByText(/Saved 1 file/);
    expect(sessions.size).toBe(action==='Continue download' ? 1 : 2);
    expect(outcome).toHaveBeenCalledTimes(2);
  });
});

describe('two tabs with shared storage and Web Locks',()=>{
  async function tabs(provider:Provider='alibaba_oss') {
    Object.defineProperty(navigator,'locks',{configurable:true,value:locks});
    folder();
    const server=countedServer(provider,2);
    // Each tab loads a separate tracker and component, sharing only the
    // browser services, server and React renderer.
    vi.doMock('react',()=>React);
    vi.resetModules();
    const first=server.open((await import('./WorkspaceDownload')).default);
    vi.resetModules();
    const second=server.open((await import('./WorkspaceDownload')).default);
    return {...server,a:within(first.container),b:within(second.container),leave:first.unmount};
  }
  afterEach(()=>{
    Reflect.deleteProperty(navigator,'locks');
    vi.doUnmock('react');
  });

  const button={name:'Choose folder and download'};
  it.each(providers)('%s keeps a retry bound to the ID that another tab finishes during the picker',async provider=>{
    const {a,b,grant,sessions}=await tabs(provider);
    const book=grant.getMockImplementation()!;
    grant.mockImplementationOnce(async (...args)=>{await book(...args);throw new TypeError('Lost response');});
    stream.mockResolvedValue('ai-market-x');
    fireEvent.click(a.getByRole('button',button));
    await a.findByRole('alert');
    let choose!:()=>void;
    Object.defineProperty(window,'showDirectoryPicker',{configurable:true,value:vi.fn()
      .mockImplementationOnce(()=>new Promise<void>(resolve=>{choose=resolve;})).mockResolvedValue({})});
    fireEvent.click(a.getByRole('button',button));
    expect(choose).toBeTypeOf('function');
    fireEvent.click(b.getByRole('button',button));
    await b.findByText('Saved 1 file in ai-market-x. 1 download remaining.');
    await waitFor(()=>expect(localStorage.length).toBe(0));
    await act(async()=>choose());
    await a.findByText(/no longer available to continue/);
    expect(a.getByText('Start a new download')).toBeTruthy();
    expect(grant).toHaveBeenCalledTimes(2);
    expect(grant.mock.calls[1][2]).toBe(grant.mock.calls[0][2]);
    expect(sessions.size).toBe(1);
    expect(stream).toHaveBeenCalledOnce();
  });

  it.each(providers)('%s releases a start on Cancel while authentication waits and ignores its late grant',async provider=>{
    const {a,b,grant,sessions}=await tabs(provider);
    const book=grant.getMockImplementation()!;
    let refresh!:()=>void;
    grant.mockImplementationOnce(async (...args)=>{
      const manifest=await book(...args);
      await new Promise<void>(resolve=>{refresh=resolve;});
      return manifest;
    });
    stream.mockResolvedValue('ai-market-x');
    fireEvent.click(a.getByRole('button',button));
    await waitFor(()=>expect(refresh).toBeTypeOf('function'));
    fireEvent.click(a.getByText('Cancel download'));
    await a.findByText(/Download cancelled/);
    expect(grant.mock.calls[0][1].aborted).toBe(true);
    fireEvent.click(b.getByRole('button',button));
    await b.findByText('Saved 1 file in ai-market-x. 1 download remaining.');
    expect(grant).toHaveBeenCalledTimes(2);
    expect(grant.mock.calls[1][2]).toBe(grant.mock.calls[0][2]);
    expect(sessions.size).toBe(1);
    await waitFor(()=>expect(localStorage.length).toBe(0));
    // A later press in A is already waiting on a different ID when refresh ends.
    grant.mockImplementationOnce(()=>new Promise<never>(()=>{}));
    fireEvent.click(a.getByRole('button',button));
    await waitFor(()=>expect(grant).toHaveBeenCalledTimes(3));
    const pending=Object.keys(localStorage);
    expect(pending).toEqual([`aim.workspace-download-start.v1:order-1:${grant.mock.calls[2][2]}`]);
    await act(async()=>refresh());
    expect(stream).toHaveBeenCalledOnce();
    expect(outcome).toHaveBeenCalledOnce();
    expect(Object.keys(localStorage)).toEqual(pending);
    expect(a.getByText('Cancel download')).toBeTruthy();
    expect((await locks.query()).held).toContainEqual(expect.objectContaining({name:'aim-workspace-download-start:order-1'}));
    fireEvent.click(a.getByText('Cancel download'));
    await a.findByText(/Download cancelled/);
  });

  it('leaving during a hanging start frees the lock before the old response arrives',async()=>{
    const {a,b,leave,grant,sessions}=await tabs();
    const book=grant.getMockImplementation()!;
    let respond!:()=>void;
    grant.mockImplementationOnce(async (...args)=>{
      const manifest=await book(...args);
      await new Promise<void>(resolve=>{respond=resolve;});
      return manifest;
    });
    stream.mockResolvedValue('ai-market-x');
    fireEvent.click(a.getByRole('button',button));
    await waitFor(()=>expect(respond).toBeTypeOf('function'));
    leave();
    fireEvent.click(b.getByRole('button',button));
    await b.findByText('Saved 1 file in ai-market-x. 1 download remaining.');
    await act(async()=>respond());
    expect(grant.mock.calls[1][2]).toBe(grant.mock.calls[0][2]);
    expect(sessions.size).toBe(1);
    expect(outcome).toHaveBeenCalledOnce();
    expect(localStorage.length).toBe(0);
  });

  it('sends one start while the first tab is waiting for its manifest',async()=>{
    const {a,b,grant,sessions}=await tabs();
    const book=grant.getMockImplementation()!;
    let respond!:()=>void;
    grant.mockImplementationOnce(async (...args)=>{
      const manifest=await book(...args);
      await new Promise<void>(resolve=>{respond=resolve;});
      return manifest;
    });
    stream.mockResolvedValue('ai-market-x');
    fireEvent.click(a.getByRole('button',{name:'Choose folder and download'}));
    await waitFor(()=>expect(respond).toBeTypeOf('function'));
    fireEvent.click(b.getByRole('button',{name:'Choose folder and download'}));
    await b.findByText('Download already in progress');
    expect(grant).toHaveBeenCalledOnce();
    expect(sessions.size).toBe(1);
    expect(outcome).not.toHaveBeenCalled();
    respond();
    await a.findByText('Saved 1 file in ai-market-x. 1 download remaining.');
    await waitFor(()=>expect(localStorage.length).toBe(0));
  });

  it('refreshes a stale Continue action and waits for an explicit new start',async()=>{
    const {a,b,grant,sessions}=await tabs();
    stream.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue('ai-market-x');
    fireEvent.click(a.getByRole('button',{name:'Choose folder and download'}));
    await a.findByText('Continue download');
    const key=Object.keys(localStorage)[0];
    act(()=>{window.dispatchEvent(new StorageEvent('storage',{key,newValue:localStorage.getItem(key)}));});
    const stale=await b.findByText('Continue download');
    fireEvent.click(a.getByText('Continue download'));
    await a.findByText('Saved 1 file in ai-market-x. 1 download remaining.');
    await waitFor(()=>expect(localStorage.length).toBe(0));
    // The click wins the race against delivery of the removal event.
    fireEvent.click(stale);
    await b.findByText(/no longer available to continue/);
    expect(grant).toHaveBeenCalledTimes(2);
    expect(grant.mock.calls[1][2]).toBe(grant.mock.calls[0][2]);
    expect(sessions.size).toBe(1);
    expect(outcome).toHaveBeenCalledTimes(2);
    fireEvent.click(b.getByText('Start a new download'));
    await b.findByText('Saved 1 file in ai-market-x. 0 downloads remaining.');
    expect(sessions.size).toBe(2);
  });
});

it.each(['AWS','R2'])('keeps the legacy %s record shape and uses a new ID after a returned download',async provider=>{
  folder();
  const grant=vi.fn(async (_order:string,_signal:AbortSignal,_id?:string)=>bundle());
  const url=provider==='AWS' ? returnedFile().url :
    'https://'+'d'.repeat(32)+'.r2.cloudflarestorage.com/bucket/file?X-Amz-SignedHeaders=host%3Bif-match';
  fileGrant.mockResolvedValue({...returnedFile(),url});
  stream.mockImplementationOnce(async (manifest,_folder,_signal,_progress,load) => {
    await load(manifest.files[0]);
    throw new TypeError('Failed to fetch');
  }).mockResolvedValue('ai-market-x');
  outcome.mockResolvedValueOnce({state:'later'}).mockResolvedValueOnce(given).mockResolvedValueOnce(kept);
  render(<WorkspaceDownload orderId="order-1" requestGrant={grant}/>);
  click();
  await screen.findByRole('alert');
  expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({order_id:'order-1',session_id:SESSION,started:expect.any(Number),tries:0,outcome:'failed'});
  click();
  await screen.findByText('Saved 1 file in ai-market-x. 2 downloads remaining.');
  expect(grant.mock.calls[1][2]).not.toBe(grant.mock.calls[0][2]);
  expect(outcome.mock.calls).toEqual([['order-1',SESSION,'failed'],['order-1',SESSION,'failed'],['order-1',SESSION,'completed']]);
});

it('reports the failed file and offers support when loss cannot be confirmed',async()=>{
  const manifest={...bundle(),provider:'alibaba_oss' as const,allowed_grant_host:'sales.oss-cn-hongkong.aliyuncs.com'};
  outcome.mockResolvedValue({state:'dropped',downloads_remaining:null,unconfirmed:true});
  fileGrant.mockRejectedValue({isAxiosError:true,response:{status:409,data:{detail:{code:'DOWNLOAD_FILE_ATTEMPTS_EXHAUSTED'}}}});
  render(<WorkspaceDownload orderId="order-1" requestGrant={async()=>manifest}/>);
  click();
  expect((await screen.findByRole('link',{name:'Contact support'})).getAttribute('href')).toBe('/support');
  expect(screen.getByRole('alert').textContent).toContain('download link limit');
  expect(screen.getByText(/A new download will count against your limit/)).toBeTruthy();
  expect(screen.getByRole('button',{name:'Start a new download'})).toBeTruthy();
  expect(note()).toBeNull();
  expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'failed',undefined,0,1);
  expect(fileGrant).toHaveBeenCalledOnce();
});

it('checks the file the buyer identifies after a browser save',async()=>{
  const manifest={...bundle(),provider:'tencent_cos' as const,allowed_grant_host:'sales-123.cos.ap-singapore.myqcloud.com'};
  manifest.files.push({index:1,filename:'another.csv',size:3});
  fileGrant.mockImplementation(async (_order,_session,index)=>({...returnedFile(),url:'https://'+manifest.allowed_grant_host+'/file?X-Amz-SignedHeaders=host%3Bif-match',filename:manifest.files[index].filename}));
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(new Uint8Array([1,2,3]))));
  vi.stubGlobal('URL',class extends URL {
    static createObjectURL(){ return 'blob:synthetic'; }
    static revokeObjectURL(){}
  });
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  outcome.mockResolvedValue(given);
  render(<WorkspaceDownload orderId="order-1" requestGrant={async()=>manifest}/>);
  click();
  fireEvent.change(await screen.findByRole('spinbutton'),{target:{value:'2'}});
  fireEvent.click(screen.getByText('No, something is missing'));
  await waitFor(()=>expect(note()?.textContent).toContain('did not count'));
  expect(outcome).toHaveBeenCalledExactlyOnceWith('order-1',SESSION,'failed',undefined,1);
});
