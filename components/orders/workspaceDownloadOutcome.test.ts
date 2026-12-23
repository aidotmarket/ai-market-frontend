// @vitest-environment jsdom
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {WorkspaceOutcomeReport} from '@/api/sellerWorkspaceDownload';

const KEY='aim.workspace-download.v1:';
const failedBack:WorkspaceOutcomeReport={state:'recorded',result:{outcome:'failed',counted:false,slot_returned:true,downloads_remaining:3,code:null}};
const completed:WorkspaceOutcomeReport={state:'recorded',result:{outcome:'completed',counted:true,slot_returned:false,downloads_remaining:2,code:null}};
const stored=(orderId:string,sessionId:string,overrides:Record<string,unknown>={}) => {
  const value={order_id:orderId,session_id:sessionId,request_id:'r-'+sessionId,outcome:null,started:Date.now()-60000,heartbeat:Date.now()-60000,...overrides};
  localStorage.setItem(`${KEY}${orderId}:${sessionId}`,JSON.stringify(value));
};
const read=(orderId:string,sessionId:string) => JSON.parse(localStorage.getItem(`${KEY}${orderId}:${sessionId}`) ?? 'null');

// A minimal Web Locks manager shared by "tabs" in this test.
function lockManager() {
  const held=new Set<string>();
  return {held,request:vi.fn(async (name:string,options:{ifAvailable?:boolean},callback:(lock:unknown) => Promise<unknown>) => {
    if (held.has(name)) { if (options.ifAvailable) return callback(null);throw new Error('test manager does not queue'); }
    held.add(name);
    try { return await callback({name}); } finally { held.delete(name); }
  })};
}
let outcome:typeof import('./workspaceDownloadOutcome');
beforeEach(async () => {vi.resetModules();localStorage.clear();outcome=await import('./workspaceDownloadOutcome');});
afterEach(() => {vi.useRealTimers();vi.unstubAllGlobals();vi.restoreAllMocks();Reflect.deleteProperty(navigator,'locks');localStorage.clear();});

describe('trackWorkspaceDownload',() => {
  it('remembers the session from the grant until the server has its outcome',async () => {
    const report=vi.fn(async () => completed);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1','r-1',report);
    expect(read('order-1','s-1')).toMatchObject({order_id:'order-1',session_id:'s-1',request_id:'r-1',outcome:null});
    expect(await tracker.finish('completed')).toBe(completed);
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','completed');
    expect(read('order-1','s-1')).toBeNull();
  });
  it('reports once even if finish is called again with another outcome',async () => {
    const report=vi.fn(async () => completed);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1','r-1',report);
    await tracker.finish('completed');await tracker.finish('failed');
    expect(report).toHaveBeenCalledOnce();
  });
  it('keeps an unanswered report with its outcome, so the next visit sends that same outcome',async () => {
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1','r-1',vi.fn(async () => ({state:'later' as const})));
    expect(await tracker.finish('completed')).toEqual({state:'later'});
    expect(read('order-1','s-1')).toMatchObject({outcome:'completed'});
    vi.spyOn(Date,'now').mockReturnValue(Date.now()+60000);
    const report=vi.fn(async () => completed);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','completed');
    expect(read('order-1','s-1')).toBeNull();
  });
  it('never rejects when the report call throws',async () => {
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1','r-1',vi.fn(async () => { throw new Error('offline'); }));
    await expect(tracker.finish('failed')).resolves.toEqual({state:'later'});
    expect(read('order-1','s-1')).toMatchObject({outcome:'failed'});
  });
  it('keeps a heartbeat while the download runs',async () => {
    vi.useFakeTimers();
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1','r-1',vi.fn(async () => completed));
    const first=read('order-1','s-1').heartbeat;
    vi.advanceTimersByTime(5000);
    expect(read('order-1','s-1').heartbeat).toBeGreaterThan(first);
    await tracker.finish('completed');
  });
  it('still reports when browser storage is blocked',async () => {
    vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => { throw new DOMException('full','QuotaExceededError'); });
    vi.spyOn(Storage.prototype,'getItem').mockImplementation(() => { throw new DOMException('blocked','SecurityError'); });
    vi.spyOn(Storage.prototype,'removeItem').mockImplementation(() => { throw new DOMException('blocked','SecurityError'); });
    const report=vi.fn(async () => failedBack);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1','r-1',report);
    expect(await tracker.finish('failed')).toBe(failedBack);
    await expect(outcome.reportUnfinishedWorkspaceDownloads('order-1',report)).resolves.toBeUndefined();
    expect(report).toHaveBeenCalledOnce();
  });
  it('still reports when localStorage itself cannot be read',async () => {
    vi.spyOn(window,'localStorage','get').mockImplementation(() => { throw new DOMException('denied','SecurityError'); });
    const report=vi.fn(async () => failedBack);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1','r-1',report);
    expect(await tracker.finish('failed')).toBe(failedBack);
    await expect(outcome.reportUnfinishedWorkspaceDownloads('order-1',report)).resolves.toBeUndefined();
  });
});

describe('reportUnfinishedWorkspaceDownloads',() => {
  it('reports a session whose tab closed mid-download as failed, then forgets it and keeps a notice',async () => {
    stored('order-1','s-1');
    const report=vi.fn(async () => failedBack);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','failed');
    expect(read('order-1','s-1')).toBeNull();
    expect(await outcome.takeEarlierDownloadNotice('order-1')).toBe(failedBack);
    expect(await outcome.takeEarlierDownloadNotice('order-1')).toBeNull();
  });
  it('leaves other orders alone',async () => {
    stored('order-2','s-2');stored('order-10','s-3');
    const report=vi.fn(async () => failedBack);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).not.toHaveBeenCalled();
    expect(read('order-2','s-2')).not.toBeNull();expect(read('order-10','s-3')).not.toBeNull();
  });
  it('does not report while another tab still downloads it (fresh heartbeat, no Web Locks)',async () => {
    stored('order-1','s-1',{heartbeat:Date.now()-1000});
    const report=vi.fn(async () => failedBack);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).not.toHaveBeenCalled();
    expect(read('order-1','s-1')).not.toBeNull();
  });
  it('does not report a session this tab is downloading',async () => {
    const report=vi.fn(async () => failedBack);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1','r-1',report);
    vi.spyOn(Date,'now').mockReturnValue(Date.now()+60000);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    await tracker.finish('completed');
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','completed');
  });
  it('with Web Locks, never reports a session another tab holds, even with an old heartbeat',async () => {
    const locks=lockManager();Object.defineProperty(navigator,'locks',{value:locks,configurable:true});
    stored('order-1','s-1');
    locks.held.add('aim-workspace-download:s-1');
    const report=vi.fn(async () => failedBack);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).not.toHaveBeenCalled();
    locks.held.delete('aim-workspace-download:s-1');
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','failed');
  });
  it('with Web Locks, reports a closed tab at once and a tracked download holds its lock until reported',async () => {
    const locks=lockManager();Object.defineProperty(navigator,'locks',{value:locks,configurable:true});
    stored('order-1','s-old',{heartbeat:Date.now()});
    const report=vi.fn(async () => failedBack);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-old','failed');
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-new','r-new',report);
    expect(locks.held.has('aim-workspace-download:s-new')).toBe(true);
    await tracker.finish('failed');
    await vi.waitFor(() => expect(locks.held.has('aim-workspace-download:s-new')).toBe(false));
  });
  it('does not wait for a lock that is never granted',async () => {
    vi.useFakeTimers();
    Object.defineProperty(navigator,'locks',{value:{request:vi.fn(() => new Promise(() => {}))},configurable:true});
    const report=vi.fn(async () => completed);
    const tracking=outcome.trackWorkspaceDownload('order-1','s-1','r-1',report);
    await vi.advanceTimersByTimeAsync(2000);
    const tracker=await tracking;
    expect(read('order-1','s-1')).not.toBeNull();
    expect(await tracker.finish('completed')).toBe(completed);
  });
  it('keeps the record when the server gives no answer, and forgets it after a final refusal',async () => {
    stored('order-1','s-1');stored('order-1','s-2');
    const report=vi.fn(async (_order:string,session:string) => session === 's-1' ? {state:'later' as const} : {state:'dropped' as const,downloads_remaining:null});
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).toHaveBeenCalledTimes(2);
    expect(read('order-1','s-1')).not.toBeNull();expect(read('order-1','s-2')).toBeNull();
  });
  it('removes unreadable and month-old records without reporting them',async () => {
    localStorage.setItem(`${KEY}order-1:broken`,'{not json');
    stored('order-1','s-wrong-key');localStorage.setItem(`${KEY}order-1:moved`,localStorage.getItem(`${KEY}order-1:s-wrong-key`)!);localStorage.removeItem(`${KEY}order-1:s-wrong-key`);
    stored('order-1','s-old',{started:Date.now()-31*24*60*60*1000});
    const report=vi.fn(async () => failedBack);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).not.toHaveBeenCalled();
    expect(Object.keys(localStorage)).toEqual([]);
  });
  it('reports each session once when the page and the download panel both ask',async () => {
    stored('order-1','s-1');
    let finish!:(value:WorkspaceOutcomeReport) => void;
    const report=vi.fn(() => new Promise<WorkspaceOutcomeReport>(done => { finish=done; }));
    const first=outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    const second=outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    await vi.waitFor(() => expect(report).toHaveBeenCalledOnce());
    finish(failedBack);await Promise.all([first,second]);
    expect(report).toHaveBeenCalledOnce();
  });
});
