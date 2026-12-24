import {reportWorkspaceDownloadOutcome, type WorkspaceDownloadOutcome, type WorkspaceOutcomeReport} from '@/api/sellerWorkspaceDownload';

// Each granted session is remembered in localStorage until the server has its
// outcome. A session with no stored outcome is reported as failed later only
// when its tab is gone: that tab held a Web Lock for it. Without the lock the
// record is written only once the page knows the outcome.
const PREFIX='aim.workspace-download.v1:';
const MAX_AGE_MS=30*24*60*60*1000;
const MAX_TRIES=3;
interface StoredSession {order_id:string;session_id:string;outcome:WorkspaceDownloadOutcome|null;started:number;tries:number}
type Report=(orderId:string,sessionId:string,outcome:WorkspaceDownloadOutcome) => Promise<WorkspaceOutcomeReport>;
type LockManagerLike={request(name:string,options:{ifAvailable?:boolean},callback:(lock:unknown) => Promise<unknown>):Promise<unknown>};

const keyFor=(orderId:string,sessionId:string) => `${PREFIX}${orderId}:${sessionId}`;
const lockFor=(sessionId:string) => `aim-workspace-download:${sessionId}`;
function storage():Storage|null {
  try { return window.localStorage; } catch { return null; }
}
function locks():LockManagerLike|null {
  try { return (navigator as Navigator & {locks?:LockManagerLike}).locks ?? null; } catch { return null; }
}
function readSession(key:string):StoredSession|null {
  try {
    const value=JSON.parse(storage()?.getItem(key) ?? 'null') as StoredSession|null;
    if (!value || typeof value!=='object' || typeof value.order_id!=='string' || typeof value.session_id!=='string' ||
        key!==keyFor(value.order_id,value.session_id) || (value.outcome!==null && value.outcome!=='completed' && value.outcome!=='failed') ||
        !Number.isFinite(value.started) || !Number.isSafeInteger(value.tries)) return null;
    return value;
  } catch { return null; }
}
function writeSession(value:StoredSession):boolean {
  try { storage()!.setItem(keyFor(value.order_id,value.session_id),JSON.stringify(value));return true; } catch { return false; }
}
function removeSession(key:string):void {
  try { storage()?.removeItem(key); } catch { /* storage blocked */ }
}
// Removes every record of this feature that is unreadable or past the limit; returns this order's keys.
function sweep(orderId:string):string[] {
  const keys:string[]=[];
  try {
    const store=storage();if (!store) return [];
    for (let index=0;index<store.length;index++) {
      const key=store.key(index);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
  } catch { return []; }
  return keys.filter(key => {
    const value=readSession(key);
    if (!value || Date.now()-value.started>MAX_AGE_MS) { removeSession(key);return false; }
    return value.order_id===orderId;
  });
}

// Sends the stored (or else failed) outcome. A report is dropped after a few
// tries the outcome route itself answered as busy (429 or 5xx). No answer, a
// lapsed sign-in or another route's answer never counts: the server did not see it.
async function send(value:StoredSession,report:Report):Promise<WorkspaceOutcomeReport> {
  let result:WorkspaceOutcomeReport;
  try { result=await report(value.order_id,value.session_id,value.outcome ?? 'failed'); } catch { result={state:'later'}; }
  if (!result || !['recorded','dropped','later'].includes(result.state)) result={state:'later'};
  if (result.state==='later' && result.busy===true) value.tries++;
  if (result.state!=='later' || value.tries>=MAX_TRIES || !writeSession(value)) removeSession(keyFor(value.order_id,value.session_id));
  return result;
}

// Sessions this tab is downloading (no promise yet) or reporting (its finish).
const here=new Map<string,Promise<WorkspaceOutcomeReport>|null>();
export interface DownloadTracker {
  // Records the outcome, then reports it. Never rejects.
  finish(outcome:WorkspaceDownloadOutcome):Promise<WorkspaceOutcomeReport>;
}
// Call right after the server granted a session, before anything can abort.
export async function trackWorkspaceDownload(orderId:string,sessionId:string,report:Report=reportWorkspaceDownloadOutcome):Promise<DownloadTracker> {
  here.set(sessionId,null);
  let release=() => {};
  let locked=false;
  const manager=locks();
  if (manager) {
    const held=new Promise<void>(resolve => { release=resolve; });
    const granted=new Promise<boolean>((resolve,refuse) => {
      try { manager.request(lockFor(sessionId),{},async () => { resolve(true);await held; }).catch(refuse); } catch (error) { refuse(error); }
    });
    // A new session's lock is free at once; never hold the download for it.
    locked=await Promise.race([granted,new Promise<boolean>(resolve => setTimeout(resolve,2000,false))]).catch(() => false);
  }
  const value:StoredSession={order_id:orderId,session_id:sessionId,outcome:null,started:Date.now(),tries:0};
  if (locked) writeSession(value);
  let finished:Promise<WorkspaceOutcomeReport>|null=null;
  return {finish:outcome => finished ??= (() => {
    // A tab closed while reporting re-sends this same outcome next time. If
    // the outcome cannot be stored, no record may stay that would read as failed.
    value.outcome=outcome;
    if (!writeSession(value)) removeSession(keyFor(orderId,sessionId));
    const done=send(value,report).finally(() => { release();here.delete(sessionId); });
    here.set(sessionId,done);
    return done;
  })()};
}

// A notice for the download panel about an earlier session of this order.
const notices=new Map<string,WorkspaceOutcomeReport>();
const reconciling=new Map<string,Promise<boolean>>();
async function reconcileOne(key:string,report:Report):Promise<WorkspaceOutcomeReport|null> {
  const sessionId=readSession(key)?.session_id;
  if (!sessionId) return null;
  // This tab's own report goes first; a session still downloading here is left alone.
  if (here.has(sessionId)) {
    const reporting=here.get(sessionId);
    if (!reporting) return null;
    await reporting;
  }
  const value=readSession(key);
  if (!value) return null;
  if (value.outcome) return send(value,report);
  // No stored outcome and the lock is free: the tab closed mid-download, and an
  // issued file link cannot be renewed, so that session failed.
  const manager=locks();
  if (!manager) return null;
  return await manager.request(lockFor(value.session_id),{ifAvailable:true},async lock => {
    const current=lock ? readSession(key) : null;
    return current ? send(current,report) : null;
  }) as WorkspaceOutcomeReport|null;
}
// Reports earlier sessions of this order that never reported. Resolves true
// when the server gave a download back, so access is worth reading again. Never rejects.
export function reportUnfinishedWorkspaceDownloads(orderId:string,report:Report=reportWorkspaceDownloadOutcome):Promise<boolean> {
  const running=reconciling.get(orderId);
  if (running) return running;
  const work=(async () => {
    let gaveBack=false;
    for (const key of sweep(orderId)) {
      const result=await reconcileOne(key,report).catch(() => null);
      if (result && result.state!=='later') notices.set(orderId,result);
      if (result?.state==='recorded' && result.result.slot_returned===true) gaveBack=true;
    }
    return gaveBack;
  })().catch(() => false).finally(() => { reconciling.delete(orderId); });
  reconciling.set(orderId,work);
  return work;
}
export async function takeEarlierDownloadNotice(orderId:string):Promise<WorkspaceOutcomeReport|null> {
  await reportUnfinishedWorkspaceDownloads(orderId);
  const notice=notices.get(orderId) ?? null;
  notices.delete(orderId);
  return notice;
}
