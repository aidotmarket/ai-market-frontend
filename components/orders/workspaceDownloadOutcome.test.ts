// @vitest-environment jsdom
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {WorkspaceOutcomeReport} from '@/api/sellerWorkspaceDownload';
import {api} from '@/api/client';
vi.mock('@/api/client',()=>({api:{post:vi.fn()}}));

const KEY='aim.workspace-download.v1:';
const failedBack:WorkspaceOutcomeReport={state:'recorded',result:{outcome:'failed',counted:false,slot_returned:true,downloads_remaining:3,code:null}};
const completed:WorkspaceOutcomeReport={state:'recorded',result:{outcome:'completed',counted:true,slot_returned:false,downloads_remaining:2,code:null}};
const later=async ():Promise<WorkspaceOutcomeReport> => ({state:'later'});
const stored=(orderId:string,sessionId:string,overrides:Record<string,unknown>={}) => {
  const value={order_id:orderId,session_id:sessionId,outcome:null,started:Date.now()-60000,tries:0,...overrides};
  localStorage.setItem(`${KEY}${orderId}:${sessionId}`,JSON.stringify(value));
};
const read=(orderId:string,sessionId:string) => JSON.parse(localStorage.getItem(`${KEY}${orderId}:${sessionId}`) ?? 'null');

// A minimal Web Locks manager shared by "tabs" in this test.
function withLocks() {
  const held=new Set<string>();
  const manager={held,request:vi.fn(async (name:string,options:{ifAvailable?:boolean},callback:(lock:unknown) => Promise<unknown>) => {
    if (held.has(name)) { if (options.ifAvailable) return callback(null);throw new Error('test manager does not queue'); }
    held.add(name);
    try { return await callback({name}); } finally { held.delete(name); }
  })};
  Object.defineProperty(navigator,'locks',{value:manager,configurable:true});
  return manager;
}
let outcome:typeof import('./workspaceDownloadOutcome');
beforeEach(async () => {vi.resetModules();localStorage.clear();outcome=await import('./workspaceDownloadOutcome');});
afterEach(() => {vi.useRealTimers();vi.unstubAllGlobals();vi.restoreAllMocks();Reflect.deleteProperty(navigator,'locks');localStorage.clear();});

describe('trackWorkspaceDownload',() => {
  it('ends a completed record after three unanswered reports of its own across visits',async()=>{
    const requestId=crypto.randomUUID();
    stored('order-1','s-1',{request_id:requestId,outcome:'failed',tries:3});
    const report=vi.fn(later);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',report,requestId);
    await tracker.finish('completed');
    for (let visit=0;visit<3;visit++) {
      vi.resetModules();
      outcome=await import('./workspaceDownloadOutcome');
      await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    }
    expect(report.mock.calls).toEqual(Array(3).fill(['order-1','s-1','completed',undefined,undefined,1]));
    expect(read('order-1','s-1')).toBeNull();
  });
  it.each([
    ['ask',false],['offerNewStart',false],
    ['ask',true],['offerNewStart',true],
  ])('preserves another tab’s completion before a stale %s without Web Locks (read fails: %s)',async (action,failRead)=>{
    const requestId=crypto.randomUUID();
    stored('order-1','s-1',{request_id:requestId});
    const start=await outcome.claimWorkspaceStart('order-1');
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',later,requestId);
    start.done();
    stored('order-1','s-1',{request_id:requestId,outcome:'completed',tries:1});
    const completedRecord=read('order-1','s-1');
    if (failRead) vi.spyOn(Storage.prototype,'getItem').mockImplementationOnce(()=>{throw new Error('unreadable');});
    if (action==='ask') tracker.ask(1);
    else start.offerNewStart!();
    expect(read('order-1','s-1')).toEqual(completedRecord);
    expect(outcome.continuation('order-1')).toBeNull();
    expect(outcome.askedWorkspaceDownloads('order-1')).toEqual([]);
    const report=vi.fn(later);
    await outcome.answerWorkspaceDownload('order-1','s-1','failed',report);
    expect(report).not.toHaveBeenCalled();
  });
  it.each([
    {tries:0,reply:{state:'later'} as const,remaining:2},
    {tries:1,reply:{state:'later'} as const,remaining:null},
    {tries:0,reply:completed,remaining:null},
  ])('keeps the newer completion result ($reply.state, starting at $tries tries) after a late response',async ({tries,reply,remaining})=>{
    stored('order-1','s-1',{request_id:crypto.randomUUID(),outcome:'completed',tries});
    let resolveFirst!:(value:WorkspaceOutcomeReport) => void;
    let resolveSecond!:(value:WorkspaceOutcomeReport) => void;
    const pending=outcome.reportUnfinishedWorkspaceDownloads('order-1',()=>new Promise(resolve=>{resolveFirst=resolve;}));
    expect(read('order-1','s-1').tries).toBe(tries+1);
    vi.resetModules();
    const other=await import('./workspaceDownloadOutcome');
    const newer=other.reportUnfinishedWorkspaceDownloads('order-1',()=>new Promise(resolve=>{resolveSecond=resolve;}));
    expect(read('order-1','s-1').tries).toBe(tries+2);
    resolveSecond(reply);
    await newer;
    const record=read('order-1','s-1');
    expect(record?.tries ?? null).toBe(remaining);
    resolveFirst({state:'later'});
    await pending;
    expect(read('order-1','s-1')).toEqual(record);
    expect(outcome.connectorSession('order-1')).toEqual(record);
  });
  it('retries a failed completion reservation after an unanswered report',async()=>{
    stored('order-1','s-1',{request_id:crypto.randomUUID(),outcome:'completed',tries:1});
    vi.spyOn(Storage.prototype,'setItem').mockImplementationOnce(()=>{throw new Error('full');});
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',later);
    expect(read('order-1','s-1')).toMatchObject({outcome:'completed',tries:2});
  });
  it('keeps completion when a later tracker tries to report failure',async()=>{
    const requestId=crypto.randomUUID();
    stored('order-1','s-1',{request_id:requestId,outcome:'completed',tries:1});
    const report=vi.fn(later);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',report,requestId);
    await tracker.finish('failed');
    expect(read('order-1','s-1')).toMatchObject({outcome:'completed'});
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','completed',undefined,undefined,1);
  });
  it('ignores a stale missing-file answer after completion',async()=>{
    stored('order-1','s-1',{request_id:'original',outcome:'completed',tries:1});
    const report=vi.fn(async ():Promise<WorkspaceOutcomeReport> => ({state:'dropped',downloads_remaining:null,unconfirmed:true}));
    await outcome.answerWorkspaceDownload('order-1','s-1','failed',report);
    expect(report).not.toHaveBeenCalled();
    expect(read('order-1','s-1')).toMatchObject({outcome:'completed'});
  });
  it('does not replace another tab’s completion with a late failure',async()=>{
    const requestId=crypto.randomUUID();
    const report=vi.fn(later);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',report,requestId);
    stored('order-1','s-1',{request_id:requestId,outcome:'completed',tries:1});
    await tracker.finish('failed');
    expect(report).not.toHaveBeenCalled();
    expect(read('order-1','s-1')).toMatchObject({outcome:'completed',tries:1});
  });
  it.each(['mid-transfer','failed report'])('recovers the counted ID after a tab closed with a %s',async phase=>{
    const requestId=crypto.randomUUID();
    const report=vi.fn(async ():Promise<WorkspaceOutcomeReport> => ({state:'dropped',downloads_remaining:null,unconfirmed:true}));
    if (phase==='mid-transfer') {
      await outcome.trackWorkspaceDownload('order-1','s-1',report,requestId);
      expect(read('order-1','s-1')).toMatchObject({request_id:requestId,outcome:null});
    } else {
      stored('order-1','s-1',{request_id:requestId,outcome:'failed',file_index:0});
    }
    withLocks();
    vi.resetModules();
    outcome=await import('./workspaceDownloadOutcome');
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(read('order-1','s-1')).toMatchObject({request_id:requestId,outcome:null,unconfirmed:true});
    vi.resetModules();
    outcome=await import('./workspaceDownloadOutcome');
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).toHaveBeenCalledOnce();
    const start=await outcome.claimWorkspaceStart('order-1');
    expect(start.requestId).toBe(requestId);
    expect(start.sessionId).toBe('s-1');
    start.release();
  });
  it('keeps the original start when writing a connector session fails',async()=>{
    const start=await outcome.claimWorkspaceStart('order-1');
    const fail=vi.spyOn(Storage.prototype,'setItem').mockImplementationOnce(()=>{throw new Error('full');});
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',later,start.requestId);
    expect(tracker.stored).toBe(false);
    start.release();
    fail.mockRestore();
    vi.resetModules();
    outcome=await import('./workspaceDownloadOutcome');
    expect((await outcome.claimWorkspaceStart('order-1')).requestId).toBe(start.requestId);
  });
  it('keeps a connector session through busy reports and the legacy age limit',async()=>{
    stored('order-1','s-1',{request_id:crypto.randomUUID(),started:Date.now()-31*86400000,outcome:'failed',tries:2});
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',async()=>({state:'later',busy:true}));
    expect(read('order-1','s-1')).toMatchObject({tries:3,outcome:'failed'});
    const report=vi.fn(async()=>failedBack);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).not.toHaveBeenCalled();
    expect((await outcome.claimWorkspaceStart('order-1')).requestId).toBe(read('order-1','s-1').request_id);
  });
  it('sends at most three automatic HTTP reports across visits and keeps the counted ID',async()=>{
    const requestId=crypto.randomUUID();
    stored('order-1','s-1',{request_id:requestId,outcome:'failed'});
    const post=vi.mocked(api.post).mockRejectedValue({isAxiosError:true,
      config:{url:'/seller-workspace/orders/order-1/download/s-1/outcome'},response:{status:503}});
    for (let visit=0;visit<5;visit++) {
      await outcome.reportUnfinishedWorkspaceDownloads('order-1');
      vi.resetModules();
      outcome=await import('./workspaceDownloadOutcome');
    }
    expect(post).toHaveBeenCalledTimes(3);
    expect(read('order-1','s-1')).toMatchObject({request_id:requestId,tries:3});
    expect((await outcome.claimWorkspaceStart('order-1',false,'s-1')).requestId).toBe(requestId);
  });
  it('shares the three automatic reports across continuations of a session and still accepts an explicit answer',async()=>{
    const requestId=crypto.randomUUID();
    const report=vi.fn(later);
    for (let attempt=0;attempt<4;attempt++) {
      const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',report,requestId);
      await tracker.finish('failed');
    }
    expect(report).toHaveBeenCalledTimes(3);
    expect(read('order-1','s-1')).toMatchObject({request_id:requestId,tries:3,outcome:'failed'});
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',report,requestId);
    tracker.ask(1);
    await outcome.answerWorkspaceDownload('order-1','s-1','completed',report);
    expect(report).toHaveBeenCalledTimes(4);
    expect(report).toHaveBeenLastCalledWith('order-1','s-1','completed');
  });
  it('with Web Locks, remembers the session from the grant and holds its lock until the server has the outcome',async () => {
    const locks=withLocks();
    const report=vi.fn(async () => completed);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',report);
    expect(read('order-1','s-1')).toEqual({order_id:'order-1',session_id:'s-1',outcome:null,started:expect.any(Number),tries:0});
    expect(locks.held.has('aim-workspace-download:s-1')).toBe(true);
    expect(await tracker.finish('completed')).toBe(completed);
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','completed');
    expect(read('order-1','s-1')).toBeNull();
    await vi.waitFor(() => expect(locks.held.has('aim-workspace-download:s-1')).toBe(false));
  });
  it.each([
    ['without Web Locks',() => undefined],
    ['when the lock is never granted',() => Object.defineProperty(navigator,'locks',{value:{request:vi.fn(() => new Promise(() => {}))},configurable:true})],
    ['when the lock request fails',() => Object.defineProperty(navigator,'locks',{value:{request:vi.fn(async () => { throw new Error('no'); })},configurable:true})],
  ])('%s, stores nothing until the page knows the outcome, and still reports it',async (_name,setup) => {
    vi.useFakeTimers();setup();
    const report=vi.fn(later);
    const tracking=outcome.trackWorkspaceDownload('order-1','s-1',report);
    await vi.advanceTimersByTimeAsync(2000);
    const tracker=await tracking;
    expect(read('order-1','s-1')).toBeNull();
    await tracker.finish('failed');
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','failed');
    expect(read('order-1','s-1')).toMatchObject({outcome:'failed'});
  });
  it('reports once even if finish is called again with another outcome',async () => {
    const report=vi.fn(async () => completed);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',report);
    await tracker.finish('completed');await tracker.finish('failed');
    expect(report).toHaveBeenCalledOnce();
  });
  it('keeps an unanswered report with its outcome, so the next visit sends that same outcome',async () => {
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',vi.fn(later));
    expect(await tracker.finish('completed')).toEqual({state:'later'});
    expect(read('order-1','s-1')).toMatchObject({outcome:'completed',tries:0});
    const report=vi.fn(async () => completed);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','completed');
    expect(read('order-1','s-1')).toBeNull();
  });
  it('removes the record when the outcome cannot be stored, so a finished download never reads as failed',async () => {
    withLocks();
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',vi.fn(later));
    expect(read('order-1','s-1')).toMatchObject({outcome:null});
    vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => { throw new DOMException('full','QuotaExceededError'); });
    await tracker.finish('completed');
    expect(read('order-1','s-1')).toBeNull();
  });
  it('never rejects when the report call throws',async () => {
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',vi.fn(async () => { throw new Error('offline'); }));
    await expect(tracker.finish('failed')).resolves.toEqual({state:'later'});
    expect(read('order-1','s-1')).toMatchObject({outcome:'failed'});
  });
  it('still reports when browser storage is blocked',async () => {
    vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => { throw new DOMException('full','QuotaExceededError'); });
    vi.spyOn(Storage.prototype,'getItem').mockImplementation(() => { throw new DOMException('blocked','SecurityError'); });
    vi.spyOn(Storage.prototype,'removeItem').mockImplementation(() => { throw new DOMException('blocked','SecurityError'); });
    const report=vi.fn(async () => failedBack);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',report);
    expect(await tracker.finish('failed')).toBe(failedBack);
    await expect(outcome.reportUnfinishedWorkspaceDownloads('order-1',report)).resolves.toBe(false);
    expect(report).toHaveBeenCalledOnce();
  });
  it('still reports when localStorage itself cannot be read',async () => {
    vi.spyOn(window,'localStorage','get').mockImplementation(() => { throw new DOMException('denied','SecurityError'); });
    const report=vi.fn(async () => failedBack);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',report);
    expect(await tracker.finish('failed')).toBe(failedBack);
    await expect(outcome.reportUnfinishedWorkspaceDownloads('order-1',report)).resolves.toBe(false);
  });
});

describe('reportUnfinishedWorkspaceDownloads',() => {
  it('with Web Locks, reports a session whose tab closed mid-download as failed, then forgets it and keeps a notice',async () => {
    withLocks();stored('order-1','s-1');
    const report=vi.fn(async () => failedBack);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','failed');
    expect(read('order-1','s-1')).toBeNull();
    expect(await outcome.takeEarlierDownloadNotice('order-1')).toBe(failedBack);
    expect(await outcome.takeEarlierDownloadNotice('order-1')).toBeNull();
  });
  it('without Web Locks, never reports a session with no stored outcome; it stays counted',async () => {
    stored('order-1','s-1');
    const report=vi.fn(async () => failedBack);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).not.toHaveBeenCalled();
    expect(read('order-1','s-1')).not.toBeNull();
  });
  it('never reports a session another tab holds, nor one this tab is downloading',async () => {
    const locks=withLocks();
    stored('order-1','s-other');locks.held.add('aim-workspace-download:s-other');
    const report=vi.fn(async () => failedBack);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-here',report);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).not.toHaveBeenCalled();
    locks.held.delete('aim-workspace-download:s-other');
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-other','failed');
    await tracker.finish('completed');
    expect(report).toHaveBeenLastCalledWith('order-1','s-here','completed');
  });
  it("waits for this tab's report in flight, and sends it again if it went unanswered",async () => {
    let answer!:(value:WorkspaceOutcomeReport) => void;
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',vi.fn(() => new Promise<WorkspaceOutcomeReport>(done => { answer=done; })));
    void tracker.finish('failed');
    const report=vi.fn(async () => failedBack);
    const reconciled=outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    await Promise.resolve();
    expect(report).not.toHaveBeenCalled();
    answer({state:'later'});await reconciled;
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','failed');
    expect(read('order-1','s-1')).toBeNull();
  });
  it('keeps a report through any number of tries with no answer, and removes it only once one is answered',async () => {
    stored('order-1','s-1',{outcome:'failed'});
    const report=vi.fn(later);
    for (let visit=0;visit<5;visit++) await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).toHaveBeenCalledTimes(5);
    expect(read('order-1','s-1')).toMatchObject({outcome:'failed',tries:0});
    report.mockImplementation(async () => failedBack);
    await expect(outcome.reportUnfinishedWorkspaceDownloads('order-1',report)).resolves.toBe(true);
    expect(report).toHaveBeenLastCalledWith('order-1','s-1','failed');
    expect(read('order-1','s-1')).toBeNull();
  });
  it('drops a report after three busy answers from the outcome route, and one after a final refusal at once',async () => {
    stored('order-1','s-1',{outcome:'failed'});stored('order-1','s-2',{outcome:'failed'});
    const report=vi.fn(async (_order:string,session:string):Promise<WorkspaceOutcomeReport> => session === 's-1' ? {state:'later',busy:true} : {state:'dropped',downloads_remaining:null});
    await expect(outcome.reportUnfinishedWorkspaceDownloads('order-1',report)).resolves.toBe(false);
    expect(report).toHaveBeenCalledTimes(2);
    expect(read('order-1','s-1')).toMatchObject({tries:1});expect(read('order-1','s-2')).toBeNull();
    // One page load counts at most one busy try per session, however often it reports.
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(read('order-1','s-1')).toMatchObject({tries:1});
    vi.resetModules();outcome=await import('./workspaceDownloadOutcome');
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(read('order-1','s-1')).toMatchObject({tries:2});
    vi.resetModules();outcome=await import('./workspaceDownloadOutcome');
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(read('order-1','s-1')).toBeNull();
    expect(report).toHaveBeenCalledTimes(6);
  });
  it('says whether a download was given back',async () => {
    stored('order-1','s-1',{outcome:'completed'});
    await expect(outcome.reportUnfinishedWorkspaceDownloads('order-1',vi.fn(async () => completed))).resolves.toBe(false);
    await expect(outcome.reportUnfinishedWorkspaceDownloads('order-1',vi.fn(async () => failedBack))).resolves.toBe(false);
    stored('order-1','s-2',{outcome:'failed'});
    await expect(outcome.reportUnfinishedWorkspaceDownloads('order-1',vi.fn(async () => failedBack))).resolves.toBe(true);
  });
  it('leaves current records of other orders alone, and removes unreadable and month-old records of every order',async () => {
    stored('order-2','s-2',{outcome:'failed'});stored('order-10','s-3',{outcome:'failed'});
    localStorage.setItem(`${KEY}order-1:broken`,'{not json');
    stored('order-1','s-wrong-key');localStorage.setItem(`${KEY}order-1:moved`,localStorage.getItem(`${KEY}order-1:s-wrong-key`)!);localStorage.removeItem(`${KEY}order-1:s-wrong-key`);
    stored('order-1','s-old',{outcome:'failed',started:Date.now()-31*24*60*60*1000});
    stored('order-9','s-old',{outcome:'failed',started:Date.now()-31*24*60*60*1000});
    localStorage.setItem('unrelated','kept');
    const report=vi.fn(async () => failedBack);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).not.toHaveBeenCalled();
    expect(Object.keys(localStorage).sort()).toEqual([`${KEY}order-10:s-3`,`${KEY}order-2:s-2`,'unrelated']);
  });
  it('reports each session once when asked twice at the same time',async () => {
    stored('order-1','s-1',{outcome:'failed'});
    let finish!:(value:WorkspaceOutcomeReport) => void;
    const report=vi.fn(() => new Promise<WorkspaceOutcomeReport>(done => { finish=done; }));
    const first=outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    const second=outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    await vi.waitFor(() => expect(report).toHaveBeenCalledOnce());
    finish(failedBack);await Promise.all([first,second]);
    expect(report).toHaveBeenCalledOnce();
  });
});

describe('a session waiting for the buyer',() => {
  it('ask() stores it, frees its lock and reports nothing; a later visit never reports it on its own',async () => {
    const locks=withLocks();
    const report=vi.fn(async () => failedBack);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',report);
    tracker.ask();
    expect(read('order-1','s-1')).toMatchObject({outcome:null,asked:true});
    await vi.waitFor(() => expect(locks.held.has('aim-workspace-download:s-1')).toBe(false));
    await tracker.finish('completed');
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).not.toHaveBeenCalled();
    expect(outcome.askedWorkspaceDownloads('order-1').map(item => item.sessionId)).toEqual(['s-1']);
    expect(outcome.askedWorkspaceDownloads('order-2')).toEqual([]);
  });
  it('the question stays until the server has the answer; an answer with no reply, also a busy one, can be sent again',async () => {
    stored('order-1','s-1',{asked:true});
    for (const reply of [{state:'later'},{state:'later',busy:true},{state:'later',busy:true},{state:'later',busy:true}] as WorkspaceOutcomeReport[]) {
      expect(await outcome.answerWorkspaceDownload('order-1','s-1','failed',async () => reply)).toEqual(reply);
      expect(read('order-1','s-1')).toMatchObject({outcome:null,asked:true});
      expect(outcome.askedWorkspaceDownloads('order-1').map(item => item.sessionId)).toEqual(['s-1']);
    }
    const report=vi.fn(async () => completed);
    expect(await outcome.answerWorkspaceDownload('order-1','s-1','completed',report)).toBe(completed);
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','completed');
    expect(read('order-1','s-1')).toBeNull();
    expect(outcome.askedWorkspaceDownloads('order-1')).toEqual([]);
    // A final refusal also ends the question.
    stored('order-1','s-2',{asked:true});
    await outcome.answerWorkspaceDownload('order-1','s-2','completed',async () => ({state:'dropped',downloads_remaining:null}));
    expect(outcome.askedWorkspaceDownloads('order-1')).toEqual([]);
  });
  it.each([
    ['full',() => vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => { throw new DOMException('full','QuotaExceededError'); })],
    ['blocked',() => vi.spyOn(window,'localStorage','get').mockImplementation(() => { throw new DOMException('blocked','SecurityError'); })],
  ])('storage %s: the question is kept in memory for this visit and ends once answered',async (_name,refuse) => {
    refuse();
    expect(() => window.localStorage.setItem('probe','1')).toThrow();
    const report=vi.fn(async () => completed);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',report);
    tracker.ask();
    expect(outcome.askedWorkspaceDownloads('order-1').map(item => item.sessionId)).toEqual(['s-1']);
    expect(outcome.askedWorkspaceDownloads('order-2')).toEqual([]);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).not.toHaveBeenCalled();
    await outcome.answerWorkspaceDownload('order-1','s-1','completed',later);
    expect(outcome.askedWorkspaceDownloads('order-1').map(item => item.sessionId)).toEqual(['s-1']);
    expect(await outcome.answerWorkspaceDownload('order-1','s-1','completed',report)).toBe(completed);
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','completed');
    expect(outcome.askedWorkspaceDownloads('order-1')).toEqual([]);
  });
  it.each([
    ['the older record is removed',false],
    ['even removing it fails',true],
  ])('storage fills after the first write and %s: the question is never reported on its own, in this tab or after a reload',async (_name,removeFails) => {
    withLocks();
    const report=vi.fn(async () => failedBack);
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',report);
    expect(read('order-1','s-1')).toMatchObject({outcome:null});
    vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => { throw new DOMException('full','QuotaExceededError'); });
    if (removeFails) vi.spyOn(Storage.prototype,'removeItem').mockImplementation(() => { throw new DOMException('blocked','SecurityError'); });
    tracker.ask();
    if (removeFails) expect(read('order-1','s-1')).toMatchObject({outcome:null});
    else expect(read('order-1','s-1')).toBeNull();
    await expect(outcome.reportUnfinishedWorkspaceDownloads('order-1',report)).resolves.toBe(false);
    expect(await outcome.takeEarlierDownloadNotice('order-1')).toBeNull();
    expect(report).not.toHaveBeenCalled();
    expect(outcome.askedWorkspaceDownloads('order-1').map(item => item.sessionId)).toEqual(['s-1']);
    if (!removeFails) {
      // A reload: nothing stored is left to report.
      vi.resetModules();outcome=await import('./workspaceDownloadOutcome');
      await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
      expect(report).not.toHaveBeenCalled();
      return;
    }
    // The buyer's answer is sent, and the older record is still never reported in this visit.
    expect(await outcome.answerWorkspaceDownload('order-1','s-1','completed',report)).toBe(failedBack);
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','completed');
    expect(outcome.askedWorkspaceDownloads('order-1')).toEqual([]);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).toHaveBeenCalledOnce();
  });
  it('an outcome that can be neither stored nor have its older record removed is sent again from memory in this visit, never as failed',async () => {
    withLocks();
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',vi.fn(later));
    vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => { throw new DOMException('full','QuotaExceededError'); });
    vi.spyOn(Storage.prototype,'removeItem').mockImplementation(() => { throw new DOMException('blocked','SecurityError'); });
    await tracker.finish('completed');
    expect(read('order-1','s-1')).toMatchObject({outcome:null});
    const report=vi.fn(async () => completed);
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).toHaveBeenCalledExactlyOnceWith('order-1','s-1','completed');
    await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
    expect(report).toHaveBeenCalledOnce();
  });
  it('an answered question whose record cannot be removed is not asked again in this visit',async () => {
    stored('order-1','s-1',{asked:true});
    vi.spyOn(Storage.prototype,'removeItem').mockImplementation(() => { throw new DOMException('blocked','SecurityError'); });
    await outcome.answerWorkspaceDownload('order-1','s-1','completed',async () => completed);
    expect(read('order-1','s-1')).toMatchObject({asked:true});
    expect(outcome.askedWorkspaceDownloads('order-1')).toEqual([]);
  });
  it('lists the waiting sessions oldest first, with the time each started',async () => {
    const old=Date.now()-90000;
    stored('order-1','s-new',{asked:true});stored('order-1','s-old',{asked:true,started:old});
    const waiting=outcome.askedWorkspaceDownloads('order-1');
    expect(waiting.map(item => item.sessionId)).toEqual(['s-old','s-new']);
    expect(waiting[0].started).toBe(old);
  });
});

// The life of a download the page could not see: granted, asked, reconciled,
// answered. Each storage call of it fails once in turn, then storage comes back.
type StorageCall='access'|'get'|'set'|'remove';
function failOnce(fault:{call:StorageCall;at:number}|null) {
  const calls:Record<StorageCall,number>={access:0,get:0,set:0,remove:0};
  const count=(call:StorageCall) => {
    calls[call]++;
    if (fault?.call===call && fault.at===calls[call]) throw new DOMException('refused','SecurityError');
  };
  const real=window.localStorage;
  const {getItem,setItem,removeItem}=Storage.prototype;
  vi.spyOn(window,'localStorage','get').mockImplementation(() => { count('access');return real; });
  vi.spyOn(Storage.prototype,'getItem').mockImplementation(function (this:Storage,key) { count('get');return getItem.call(this,key); });
  vi.spyOn(Storage.prototype,'setItem').mockImplementation(function (this:Storage,key,value) { count('set');setItem.call(this,key,value); });
  vi.spyOn(Storage.prototype,'removeItem').mockImplementation(function (this:Storage,key) { count('remove');removeItem.call(this,key); });
  return calls;
}
async function lifeOfAnAskedDownload(fault:{call:StorageCall;at:number}|null) {
  const locks=withLocks();
  const calls=failOnce(fault);
  const report=vi.fn(async (_order:string,_session:string,said:string):Promise<WorkspaceOutcomeReport> => said==='completed' ? completed : failedBack);
  const tracker=await outcome.trackWorkspaceDownload('order-1','s-1',report);
  tracker.ask();
  await vi.waitFor(() => expect(locks.held.has('aim-workspace-download:s-1')).toBe(false));
  for (let check=0;check<2;check++) {
    await expect(outcome.reportUnfinishedWorkspaceDownloads('order-1',report)).resolves.toBe(false);
    expect(await outcome.takeEarlierDownloadNotice('order-1')).toBeNull();
    expect(outcome.askedWorkspaceDownloads('order-1').map(item => item.sessionId)).toEqual(['s-1']);
  }
  expect(report).not.toHaveBeenCalled();
  expect(await outcome.answerWorkspaceDownload('order-1','s-1','completed',report)).toBe(completed);
  for (let check=0;check<2;check++) await outcome.reportUnfinishedWorkspaceDownloads('order-1',report);
  expect(outcome.askedWorkspaceDownloads('order-1')).toEqual([]);
  expect(report.mock.calls).toEqual([['order-1','s-1','completed']]);
  return calls;
}
const LIFE_CALLS:Record<StorageCall,number>={access:29,get:17,set:2,remove:1};
describe('every storage call of an asked download failing once',() => {
  it('the table below covers each call of the life',async () => {
    expect(await lifeOfAnAskedDownload(null)).toEqual(LIFE_CALLS);
  });
  it.each((Object.keys(LIFE_CALLS) as StorageCall[]).flatMap(call => Array.from({length:LIFE_CALLS[call]},(_,index) => ({call,at:index+1}))))(
    '$call call $at fails: never a report before the answer, only the answer after it',async fault => {
      await lifeOfAnAskedDownload(fault);
    });
});

describe('claimWorkspaceStart',() => {
  const START='aim.workspace-download-start.v1:';
  it('keeps the previous durable session until the replacement is stored or ended',async()=>{
    stored('order-1','s-1',{request_id:'original',outcome:'failed'});
    const start=await outcome.claimWorkspaceStart('order-1',true);
    const write=vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new Error('full');});
    const tracker=await outcome.trackWorkspaceDownload('order-1','s-2',async()=>completed,start.requestId);
    start.done(tracker.stored);
    expect(read('order-1','s-1')).toMatchObject({request_id:'original'});
    expect(localStorage.getItem(START+'order-1:'+start.requestId)).not.toBeNull();
    write.mockRestore();
    await tracker.finish('completed');
    expect(localStorage.length).toBe(0);
  });
  it('skips pending reads without a connector and preserves an unreadable replacement during refresh',async()=>{
    const key=`${START}order-1:replacement`;
    localStorage.setItem(key,JSON.stringify({order_id:'order-1',request_id:'replacement',replaces:'s-1',started:Date.now(),tries:0}));
    const real=Storage.prototype.getItem;
    const get=vi.spyOn(Storage.prototype,'getItem').mockImplementation(function(this:Storage,name){
      if (name===key) throw new Error('unavailable');
      return real.call(this,name);
    });
    expect(outcome.continuation('order-1')).toBeNull();
    expect(get).not.toHaveBeenCalled();
    stored('order-1','s-1',{request_id:'original',unconfirmed:true});
    expect(outcome.continuation('order-1')).toBeNull();
    expect(get).toHaveBeenCalledWith(key);
    get.mockRestore();
    expect(localStorage.getItem(key)).not.toBeNull();
    const retry=await outcome.claimWorkspaceStart('order-1');
    expect(retry.requestId).toBe('replacement');
    retry.release();
  });
  it('stops under the order lock when a pending read fails, including on an explicit replacement',async()=>{
    const locks=withLocks();
    const first=await outcome.claimWorkspaceStart('order-1');
    first.busy();first.busy();first.busy();first.release();
    await vi.waitFor(()=>expect(locks.held.size).toBe(0));
    const key=`${START}order-1:${first.requestId}`;
    const before=localStorage.getItem(key);
    for (const replace of [false,true]) {
      vi.spyOn(Storage.prototype,'getItem').mockImplementationOnce(()=>{throw new Error('unavailable');});
      await expect(outcome.claimWorkspaceStart('order-1',replace)).rejects.toThrow('Please try again');
      expect(locks.held.size).toBe(0);
      expect(Object.keys(localStorage)).toEqual([key]);
      expect(localStorage.getItem(key)).toBe(before);
    }
    const retry=await outcome.claimWorkspaceStart('order-1');
    expect(retry.requestId).toBe(first.requestId);
    retry.release();
  });
  it('does not silently start a new download when a connector session cannot be read',async()=>{
    stored('order-1','s-1',{request_id:'original'});
    vi.spyOn(Storage.prototype,'getItem').mockImplementationOnce(()=>{throw new Error('unavailable');});
    await expect(outcome.claimWorkspaceStart('order-1')).rejects.toThrow('Please try again');
    expect(Object.keys(localStorage)).toEqual([`${KEY}order-1:s-1`]);
    const retry=await outcome.claimWorkspaceStart('order-1');
    expect(retry.requestId).toBe('original');
    retry.release();
  });
  it('uses the connector storage error when the session was already identified on this page',async()=>{
    await outcome.trackWorkspaceDownload('order-1','s-1',later,'original');
    vi.spyOn(Storage.prototype,'getItem').mockImplementationOnce(()=>{throw new Error('unavailable');});
    await expect(outcome.claimWorkspaceStart('order-1')).rejects.toBeInstanceOf(outcome.WorkspaceStorageError);
  });
  it('does not discard a connector ID when reading the session for an answer fails',async()=>{
    stored('order-1','s-1',{request_id:'original',asked:true});
    const report=vi.fn(async ():Promise<WorkspaceOutcomeReport> => ({state:'dropped',downloads_remaining:null,unconfirmed:true}));
    vi.spyOn(Storage.prototype,'getItem').mockImplementationOnce(()=>{throw new Error('unavailable');});
    expect(await outcome.answerWorkspaceDownload('order-1','s-1','failed',report)).toEqual({state:'later'});
    expect(report).not.toHaveBeenCalled();
    expect(read('order-1','s-1')).toMatchObject({request_id:'original',asked:true});
  });
  it('recovers the ID after a single failed initial write and a reload',async()=>{
    vi.spyOn(Storage.prototype,'setItem').mockImplementationOnce(()=>{throw new Error('unavailable');});
    const first=await outcome.claimWorkspaceStart('order-1');
    first.release();
    vi.resetModules();outcome=await import('./workspaceDownloadOutcome');
    const retry=await outcome.claimWorkspaceStart('order-1');
    expect(retry.requestId).toBe(first.requestId);
    retry.release();
  });
  it('does not replace a different pending ID that appeared during the picker',async()=>{
    const first=await outcome.claimWorkspaceStart('order-1');
    first.busy();first.busy();first.busy();first.abandon();
    const other=await outcome.claimWorkspaceStart('order-1');
    other.release();
    await expect(outcome.claimWorkspaceStart('order-1',true)).rejects.toBeInstanceOf(outcome.StaleWorkspaceSession);
    expect(outcome.pendingWorkspaceStart('order-1')).toBe(other.requestId);
  });
  it.each(['throws','rejects','times out'])('starts without an order lock when the request %s',async failure=>{
    vi.useFakeTimers();
    let late!:()=>Promise<void>;
    const request=(_name:string,_options:unknown,callback:(lock:unknown)=>Promise<void>)=>{
      if (failure==='throws') throw new Error('blocked');
      if (failure==='rejects') return Promise.reject(new Error('blocked'));
      late=()=>callback({});
      return new Promise<void>(()=>{});
    };
    Object.defineProperty(navigator,'locks',{value:{request},configurable:true});
    const claim=outcome.claimWorkspaceStart('order-1');
    await vi.advanceTimersByTimeAsync(2000);
    const start=await claim;
    expect(localStorage.getItem(`${START}order-1:${start.requestId}`)).not.toBeNull();
    if (failure==='times out') await late();
    start.done();
  });
  it('rejects a pending retry when another ID has taken its place',async()=>{
    const first=await outcome.claimWorkspaceStart('order-1');
    first.abandon();
    const next=await outcome.claimWorkspaceStart('order-1');
    next.release();
    await expect(outcome.claimWorkspaceStart('order-1',false,undefined,first.requestId)).rejects.toBeInstanceOf(outcome.StaleWorkspaceSession);
    expect(outcome.pendingWorkspaceStart('order-1')).toBe(next.requestId);
  });
  it('stores a new ID before it is used, and forgets it when done',async () => {
    const start=await outcome.claimWorkspaceStart('order-1');
    expect(JSON.parse(localStorage.getItem(`${START}order-1:${start.requestId}`)!)).toMatchObject({request_id:start.requestId,tries:0});
    start.done();
    expect(localStorage.getItem(`${START}order-1:${start.requestId}`)).toBeNull();
  });
  it('a reloaded page takes over a stored ID; one released is taken again',async () => {
    const first=await outcome.claimWorkspaceStart('order-1');first.release();
    vi.resetModules();outcome=await import('./workspaceDownloadOutcome');
    expect((await outcome.claimWorkspaceStart('order-1')).requestId).toBe(first.requestId);
    expect((await outcome.claimWorkspaceStart('order-2')).requestId).not.toBe(first.requestId);
  });
  it('holds the order lock until the start finishes or is released',async () => {
    const locks=withLocks();
    const tabA=await outcome.claimWorkspaceStart('order-1');
    expect(locks.held.has('aim-workspace-download-start:order-1')).toBe(true);
    await expect(outcome.claimWorkspaceStart('order-1')).rejects.toThrow('Download already in progress');
    const other=await outcome.claimWorkspaceStart('order-2');
    other.done();
    // Tab A reloads before its answer: its ID is free for the next press.
    tabA.release();
    await vi.waitFor(() => expect(locks.held.has('aim-workspace-download-start:order-1')).toBe(false));
    expect((await outcome.claimWorkspaceStart('order-1')).requestId).toBe(tabA.requestId);
  });
  it('keeps an ID through any number of busy answers, says from the third that a new start may be offered, and forgets it only when abandoned',async () => {
    const start=await outcome.claimWorkspaceStart('order-1');
    expect(start.busy()).toBe(false);expect(start.busy()).toBe(false);expect(start.busy()).toBe(true);expect(start.busy()).toBe(true);
    expect(JSON.parse(localStorage.getItem(`${START}order-1:${start.requestId}`)!)).toMatchObject({tries:4});
    // A reload keeps the count.
    start.release();vi.resetModules();outcome=await import('./workspaceDownloadOutcome');
    const again=await outcome.claimWorkspaceStart('order-1');
    expect(again.requestId).toBe(start.requestId);
    expect(again.busy()).toBe(true);
    again.abandon();
    expect(localStorage.getItem(`${START}order-1:${start.requestId}`)).toBeNull();
    expect((await outcome.claimWorkspaceStart('order-1')).requestId).not.toBe(start.requestId);
  });
  it('an ended ID whose record cannot be removed is not sent again in this visit',async () => {
    const start=await outcome.claimWorkspaceStart('order-1');
    vi.spyOn(Storage.prototype,'removeItem').mockImplementation(() => { throw new DOMException('blocked','SecurityError'); });
    start.done();
    expect(localStorage.getItem(`${START}order-1:${start.requestId}`)).not.toBeNull();
    expect((await outcome.claimWorkspaceStart('order-1')).requestId).not.toBe(start.requestId);
  });
  it('a busy count that cannot be stored keeps the stored ID and the count of this visit',async () => {
    const start=await outcome.claimWorkspaceStart('order-1');
    vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => { throw new DOMException('full','QuotaExceededError'); });
    expect(start.busy()).toBe(false);expect(start.busy()).toBe(false);
    expect(JSON.parse(localStorage.getItem(`${START}order-1:${start.requestId}`)!)).toMatchObject({tries:0});
    start.release();
    const again=await outcome.claimWorkspaceStart('order-1');
    expect(again.requestId).toBe(start.requestId);
    expect(again.busy()).toBe(true);
  });
  it('forgets month-old IDs',async () => {
    localStorage.setItem(`${START}order-1:old`,JSON.stringify({order_id:'order-1',request_id:'old',started:Date.now()-31*24*60*60*1000,tries:0}));
    expect((await outcome.claimWorkspaceStart('order-1')).requestId).not.toBe('old');
    expect(localStorage.getItem(`${START}order-1:old`)).toBeNull();
  });
});
