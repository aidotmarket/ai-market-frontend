import {reportWorkspaceDownloadOutcome, type WorkspaceDownloadOutcome, type WorkspaceOutcomeReport} from '@/api/sellerWorkspaceDownload';

// Each granted session is remembered in localStorage until the server has its
// outcome, so a tab closed mid-download is reported as failed at the next
// visit to that order. A session another tab is still downloading is never
// reported: that tab holds a Web Lock for it (or, without Web Locks, keeps a
// fresh heartbeat in the record).
const PREFIX='aim.workspace-download.v1:';
const HEARTBEAT_MS=5000;
const STALE_MS=20000;
const MAX_AGE_MS=30*24*60*60*1000;
interface StoredSession {
  order_id:string;session_id:string;request_id:string;outcome:WorkspaceDownloadOutcome|null;started:number;heartbeat:number;
}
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
        typeof value.request_id!=='string' || key!==keyFor(value.order_id,value.session_id) ||
        (value.outcome!==null && value.outcome!=='completed' && value.outcome!=='failed') ||
        !Number.isFinite(value.started) || !Number.isFinite(value.heartbeat)) return null;
    return value;
  } catch { return null; }
}
function writeSession(value:StoredSession):void {
  try { storage()?.setItem(keyFor(value.order_id,value.session_id),JSON.stringify(value)); } catch { /* storage full or blocked */ }
}
function removeSession(key:string):void {
  try { storage()?.removeItem(key); } catch { /* storage blocked */ }
}
function storedKeys(orderId:string):string[] {
  try {
    const store=storage();if (!store) return [];
    const keys:string[]=[];
    for (let index=0;index<store.length;index++) {
      const key=store.key(index);
      if (key?.startsWith(`${PREFIX}${orderId}:`)) keys.push(key);
    }
    return keys;
  } catch { return []; }
}

// Sessions this tab is downloading or reporting right now.
const activeHere=new Set<string>();
async function send(value:StoredSession,outcome:WorkspaceDownloadOutcome,report:Report):Promise<WorkspaceOutcomeReport> {
  let result:WorkspaceOutcomeReport;
  try { result=await report(value.order_id,value.session_id,outcome); } catch { result={state:'later'}; }
  if (!result || !['recorded','dropped','later'].includes(result.state)) result={state:'later'};
  if (result.state!=='later') removeSession(keyFor(value.order_id,value.session_id));
  return result;
}

export interface DownloadTracker {
  // Records the outcome, then reports it. Never rejects.
  finish(outcome:WorkspaceDownloadOutcome):Promise<WorkspaceOutcomeReport>;
}
// Call right after the server granted a session, before anything can abort.
export async function trackWorkspaceDownload(orderId:string,sessionId:string,requestId:string,report:Report=reportWorkspaceDownloadOutcome):Promise<DownloadTracker> {
  activeHere.add(sessionId);
  let release=() => {};
  const manager=locks();
  if (manager) {
    const held=new Promise<void>(resolve => { release=resolve; });
    const granted=new Promise<void>((resolve,refuse) => {
      try { manager.request(lockFor(sessionId),{},async () => { resolve();await held; }).catch(refuse); } catch (error) { refuse(error); }
    });
    // A new session's lock is free at once; never hold the download for it.
    await Promise.race([granted,new Promise(resolve => setTimeout(resolve,2000))]).catch(() => undefined);
  }
  const now=Date.now();
  const value:StoredSession={order_id:orderId,session_id:sessionId,request_id:requestId,outcome:null,started:now,heartbeat:now};
  writeSession(value);
  const beat=setInterval(() => { value.heartbeat=Date.now();writeSession(value); },HEARTBEAT_MS);
  let finished:Promise<WorkspaceOutcomeReport>|null=null;
  return {finish:outcome => finished ??= (async () => {
    clearInterval(beat);
    // A tab closed while reporting re-sends this same outcome next time.
    value.outcome=outcome;value.heartbeat=Date.now();writeSession(value);
    try { return await send(value,outcome,report); }
    finally { release();activeHere.delete(sessionId); }
  })()};
}

// A notice for the download panel about an earlier session of this order.
const notices=new Map<string,WorkspaceOutcomeReport>();
const reconciling=new Map<string,Promise<void>>();
async function reconcileOne(key:string,report:Report):Promise<WorkspaceOutcomeReport|null> {
  const value=readSession(key);
  if (!value) { removeSession(key);return null; }
  if (Date.now()-value.started>MAX_AGE_MS) { removeSession(key);return null; }
  if (activeHere.has(value.session_id)) return null;
  // No recorded outcome means the tab closed mid-download: an issued file link
  // cannot be renewed, so that session failed.
  const outcome=value.outcome ?? 'failed';
  const manager=locks();
  if (manager) {
    try {
      return await manager.request(lockFor(value.session_id),{ifAvailable:true},async lock => {
        if (!lock) return null;
        const current=readSession(key);
        return current ? send(current,current.outcome ?? 'failed',report) : null;
      }) as WorkspaceOutcomeReport|null;
    } catch { return null; }
  }
  if (Date.now()-value.heartbeat<STALE_MS) return null;
  return send(value,outcome,report);
}
// Reports earlier sessions of this order that never reported. Never rejects.
export function reportUnfinishedWorkspaceDownloads(orderId:string,report:Report=reportWorkspaceDownloadOutcome):Promise<void> {
  const running=reconciling.get(orderId);
  if (running) return running;
  const work=(async () => {
    for (const key of storedKeys(orderId)) {
      const result=await reconcileOne(key,report).catch(() => null);
      if (result && result.state!=='later') notices.set(orderId,result);
    }
  })().catch(() => undefined).finally(() => { reconciling.delete(orderId); });
  reconciling.set(orderId,work);
  return work;
}
export async function takeEarlierDownloadNotice(orderId:string):Promise<WorkspaceOutcomeReport|null> {
  await reportUnfinishedWorkspaceDownloads(orderId);
  const notice=notices.get(orderId) ?? null;
  notices.delete(orderId);
  return notice;
}
