import {reportWorkspaceDownloadOutcome, type WorkspaceDownloadOutcome, type WorkspaceOutcomeReport} from '@/api/sellerWorkspaceDownload';

// Each granted session is remembered in localStorage until the server has its
// outcome. A session with no stored outcome is reported as failed later only
// when its tab is gone: that tab held a Web Lock for it. Without the lock the
// record is written only once the page knows the outcome. A browser save the
// page cannot see (a link click) is stored as asked: it waits for the buyer's
// answer and is never reported on its own. If storage refuses it, the question
// is kept in memory for this visit. A write that fails removes the older record
// it was replacing; if even that fails, this visit ignores the older record.
const PREFIX='aim.workspace-download.v1:';
const MAX_AGE_MS=30*24*60*60*1000;
const MAX_TRIES=3;
interface StoredSession {order_id:string;session_id:string;outcome:WorkspaceDownloadOutcome|null;started:number;tries:number;asked?:true}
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
        !Number.isFinite(value.started) || !Number.isSafeInteger(value.tries) || (value.asked!==undefined && value.asked!==true)) return null;
    return value;
  } catch { return null; }
}
// Stored records that no longer say what this tab knows, because neither the
// newer record nor removing the old one was possible. Ignored for this visit.
const outdated=new Set<string>();
function readCurrent(key:string):StoredSession|null {
  return outdated.has(key) ? null : readSession(key);
}
function writeSession(value:StoredSession):boolean {
  const key=keyFor(value.order_id,value.session_id);
  try { storage()!.setItem(key,JSON.stringify(value));outdated.delete(key);return true; } catch { return false; }
}
function removeSession(key:string):void {
  try { storage()?.removeItem(key); } catch { /* storage blocked */ }
}
// Removes a record that no longer holds; if storage refuses, this visit ignores it.
function forgetSession(key:string):void {
  try { storage()?.removeItem(key); } catch { outdated.add(key); }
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
// tries the outcome route itself answered as busy (429 or 5xx), at most one
// per page load. No answer, a lapsed sign-in or another route's answer never
// counts: the server did not see it.
const busyThisLoad=new Set<string>();
async function post(value:StoredSession,outcome:WorkspaceDownloadOutcome,report:Report):Promise<WorkspaceOutcomeReport> {
  let result:WorkspaceOutcomeReport;
  try { result=await report(value.order_id,value.session_id,outcome); } catch { result={state:'later'}; }
  return result && ['recorded','dropped','later'].includes(result.state) ? result : {state:'later'};
}
async function send(value:StoredSession,report:Report):Promise<WorkspaceOutcomeReport> {
  const result=await post(value,value.outcome ?? 'failed',report);
  if (result.state==='later' && result.busy===true && !busyThisLoad.has(value.session_id)) { busyThisLoad.add(value.session_id);value.tries++; }
  if (result.state!=='later' || value.tries>=MAX_TRIES || !writeSession(value)) forgetSession(keyFor(value.order_id,value.session_id));
  return result;
}

// Sessions this tab is downloading (no promise yet) or reporting (its finish).
const here=new Map<string,Promise<WorkspaceOutcomeReport>|null>();
// Questions storage refused (blocked or full): kept for this visit only.
const asking=new Map<string,StoredSession>();
export interface DownloadTracker {
  // Records the outcome, then reports it. Never rejects.
  finish(outcome:WorkspaceDownloadOutcome):Promise<WorkspaceOutcomeReport>;
  // The browser took the files but the page cannot see whether they arrived:
  // keep the session for the buyer's answer and report nothing.
  ask():void;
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
  return {ask:() => {
    if (finished) return;
    finished=Promise.resolve({state:'later'});
    value.asked=true;
    // The older record would read as a download to report as failed.
    if (!writeSession(value)) { asking.set(keyFor(orderId,sessionId),value);forgetSession(keyFor(orderId,sessionId)); }
    release();here.delete(sessionId);
  },finish:outcome => finished ??= (() => {
    // A tab closed while reporting re-sends this same outcome next time. If
    // the outcome cannot be stored, no record may stay that would read as failed.
    value.outcome=outcome;
    if (!writeSession(value)) forgetSession(keyFor(orderId,sessionId));
    const done=send(value,report).finally(() => { release();here.delete(sessionId); });
    here.set(sessionId,done);
    return done;
  })()};
}

// A notice for the download panel about an earlier session of this order.
const notices=new Map<string,WorkspaceOutcomeReport>();
const reconciling=new Map<string,Promise<boolean>>();
async function reconcileOne(key:string,report:Report):Promise<WorkspaceOutcomeReport|null> {
  const sessionId=readCurrent(key)?.session_id;
  if (!sessionId) return null;
  // This tab's own report goes first; a session still downloading here is left alone.
  if (here.has(sessionId)) {
    const reporting=here.get(sessionId);
    if (!reporting) return null;
    await reporting;
  }
  const value=readCurrent(key);
  // A session waiting for the buyer's answer is never reported on its own.
  if (!value || value.asked) return null;
  if (value.outcome) return send(value,report);
  // No stored outcome and the lock is free: the tab closed mid-download, and an
  // issued file link cannot be renewed, so that session failed.
  const manager=locks();
  if (!manager) return null;
  return await manager.request(lockFor(value.session_id),{ifAvailable:true},async lock => {
    const current=lock ? readCurrent(key) : null;
    return current && !current.asked ? send(current,report) : null;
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

// Sessions of this order whose save the page could not see, oldest first.
export interface AskedDownload {sessionId:string;started:number}
export function askedWorkspaceDownloads(orderId:string):AskedDownload[] {
  const waiting:AskedDownload[]=[];
  const add=(value:StoredSession|null|undefined) => {
    if (value?.asked && !value.outcome && !here.has(value.session_id) && !waiting.some(item => item.sessionId === value.session_id)) waiting.push({sessionId:value.session_id,started:value.started});
  };
  for (const key of sweep(orderId)) add(readCurrent(key));
  for (const value of asking.values()) if (value.order_id === orderId) add(value);
  return waiting.sort((a,b) => a.started-b.started);
}
// The buyer's answer to "Did all files arrive?". The question stays until the
// server has recorded or refused the answer, so an unanswered one can be sent
// again. Never rejects.
export async function answerWorkspaceDownload(orderId:string,sessionId:string,outcome:WorkspaceDownloadOutcome,
  report:Report=reportWorkspaceDownloadOutcome):Promise<WorkspaceOutcomeReport> {
  const key=keyFor(orderId,sessionId);
  const value=readCurrent(key) ?? asking.get(key) ?? {order_id:orderId,session_id:sessionId,outcome:null,started:Date.now(),tries:0};
  const result=await post(value,outcome,report);
  if (result.state!=='later') { forgetSession(key);asking.delete(key); }
  return result;
}

// The request ID of a start is stored before it is sent. If the page is gone
// before the answer, the next Download press sends that same ID: the server
// answers a booked ID with the same session, and books an unknown one. Asking
// without a press could book a try nobody asked for, so nothing is sent then.
// A tab sending an ID holds its lock, so another tab never sends it too.
const START_PREFIX='aim.workspace-download-start.v1:';
interface StoredStart {order_id:string;request_id:string;started:number;tries:number}
const startKey=(orderId:string,requestId:string) => `${START_PREFIX}${orderId}:${requestId}`;
const startLock=(requestId:string) => `aim-workspace-download-start:${requestId}`;
// What this tab knows of an ID whose stored record could not be updated or
// removed (null: ended). The ID is never removed for a failed update: a booked
// ID sent again returns its own session, while a new one books another.
const startsHere=new Map<string,StoredStart|null>();
function readStart(key:string):StoredStart|null {
  if (startsHere.has(key)) return startsHere.get(key)!;
  try {
    const value=JSON.parse(storage()?.getItem(key) ?? 'null') as StoredStart|null;
    if (!value || typeof value!=='object' || typeof value.order_id!=='string' || typeof value.request_id!=='string' ||
        key!==startKey(value.order_id,value.request_id) || !Number.isFinite(value.started) || !Number.isSafeInteger(value.tries)) return null;
    return value;
  } catch { return null; }
}
function storedStarts(orderId:string):StoredStart[] {
  const keys:string[]=[];
  try {
    const store=storage();if (!store) return [];
    for (let index=0;index<store.length;index++) {
      const key=store.key(index);
      if (key?.startsWith(START_PREFIX)) keys.push(key);
    }
  } catch { return []; }
  return keys.map(key => {
    const value=readStart(key);
    if (!value || Date.now()-value.started>MAX_AGE_MS) { removeSession(key);return null; }
    return value.order_id===orderId ? value : null;
  }).filter((value):value is StoredStart => value!==null).sort((a,b) => a.started-b.started);
}
// Holds the lock of one request ID; resolves whether it was held.
function holdStart(requestId:string,ifAvailable:boolean):{held:Promise<boolean>;release:() => void} {
  const manager=locks();
  if (!manager) return {held:Promise.resolve(true),release:() => {}};
  let release=() => {};
  const done=new Promise<void>(resolve => { release=resolve; });
  const held=new Promise<boolean>(resolve => {
    try {
      manager.request(startLock(requestId),{ifAvailable},async lock => { resolve(lock!==null);if (lock!==null) await done; }).catch(() => resolve(false));
    } catch { resolve(false); }
  });
  // A new ID's lock is free at once; never hold the download for it.
  return {held:Promise.race([held,new Promise<boolean>(resolve => setTimeout(resolve,2000,!ifAvailable))]),release};
}
export interface WorkspaceStart {
  requestId:string;
  // The grant arrived (and its session is tracked) or the ID was refused (409): forget it.
  done():void;
  // The start route answered 429 or 5xx: the ID stays. Returns true once it has
  // had three such answers, so the buyer may choose a new start.
  busy():boolean;
  // The buyer chose a new start: forget the ID.
  abandon():void;
  // This page is gone; the ID stays for the next press.
  release():void;
}
function endStart(key:string):void {
  try { storage()?.removeItem(key);startsHere.delete(key); } catch { startsHere.set(key,null); }
}
export async function claimWorkspaceStart(orderId:string):Promise<WorkspaceStart> {
  let value:StoredStart|null=null;
  let lock={held:Promise.resolve(false),release:() => {}};
  for (const stored of storedStarts(orderId)) {
    const attempt=holdStart(stored.request_id,true);
    if (await attempt.held && readStart(startKey(orderId,stored.request_id))) { value=stored;lock=attempt;break; }
    attempt.release();
  }
  if (!value) {
    value={order_id:orderId,request_id:crypto.randomUUID(),started:Date.now(),tries:0};
    lock=holdStart(value.request_id,false);await lock.held;
  }
  const current=value;
  const key=startKey(orderId,current.request_id);
  try { storage()?.setItem(key,JSON.stringify(current)); } catch { /* storage blocked: the ID lives in memory only */ }
  return {requestId:current.request_id,release:lock.release,
    done:() => { endStart(key);lock.release(); },
    abandon:() => { endStart(key);lock.release(); },
    busy:() => {
      current.tries++;
      try { storage()?.setItem(key,JSON.stringify(current));startsHere.delete(key); } catch { startsHere.set(key,{...current}); }
      return current.tries>=MAX_TRIES;
    }};
}
