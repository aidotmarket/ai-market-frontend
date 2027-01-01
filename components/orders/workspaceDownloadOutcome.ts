import {reportWorkspaceDownloadOutcome, type WorkspaceDownloadOutcome, type WorkspaceOutcomeReport} from '@/api/sellerWorkspaceDownload';

// Each granted session is remembered in localStorage until the server has its
// outcome. A session with no stored outcome is reported as failed later only
// when its tab is gone: that tab held a Web Lock for it. Without the lock only
// OSS/COS sessions are written before the page knows the outcome. A browser save the
// page cannot see (a link click) is stored as asked: it waits for the buyer's
// answer and is never reported on its own. While this page holds a session in
// memory (downloading, asked, reporting, or ended while its record may remain),
// what it knows wins over any stored record of that session, so no failed
// storage call (access, read, write or removal) matters in this visit.
const PREFIX='aim.workspace-download.v1:';
const MAX_AGE_MS=30*24*60*60*1000;
const MAX_TRIES=3;
interface StoredSession {
  order_id:string;session_id:string;outcome:WorkspaceDownloadOutcome|null;started:number;tries:number;
  asked?:true;file_index?:number;file_count?:number;
  // Only OSS/COS sessions retain the start ID. A refused report can leave the session usable.
  request_id?:string;unconfirmed?:true;needsChoice?:true;reportRefused?:true;
}
type Report=typeof reportWorkspaceDownloadOutcome;
type LockManagerLike={request(name:string,options:{ifAvailable?:boolean},callback:(lock:unknown) => Promise<unknown>):Promise<unknown>};

const keyFor=(orderId:string,sessionId:string) => `${PREFIX}${orderId}:${sessionId}`;
const lockFor=(sessionId:string) => `aim-workspace-download:${sessionId}`;
function storage():Storage|null {
  try { return window.localStorage; } catch { return null; }
}
function locks():LockManagerLike|null {
  try { return (navigator as Navigator & {locks?:LockManagerLike}).locks ?? null; } catch { return null; }
}
// The stored record, null if there is none (or it is malformed), undefined if storage could not be read.
function readSession(key:string):StoredSession|null|undefined {
  let text:string|null;
  try { text=window.localStorage.getItem(key); } catch { return undefined; }
  try {
    const value=JSON.parse(text ?? 'null') as StoredSession|null;
    if (!value || typeof value!=='object' || typeof value.order_id!=='string' || typeof value.session_id!=='string' ||
        key!==keyFor(value.order_id,value.session_id) || (value.outcome!==null && value.outcome!=='completed' && value.outcome!=='failed') ||
        (value.file_count !== undefined && (!Number.isSafeInteger(value.file_count) || value.file_count < 1 || value.file_count > 50000)) ||
        (value.file_index !== undefined && (!Number.isSafeInteger(value.file_index) || value.file_index < 0 || value.file_index >= 50000)) ||
        (value.request_id!==undefined && (typeof value.request_id!=='string' || !value.request_id)) ||
        !Number.isFinite(value.started) || !Number.isSafeInteger(value.tries) || (value.asked!==undefined && value.asked!==true)) return null;
    return value;
  } catch { return null; }
}
// A failed write leaves this page's copy authoritative. For a stored connector
// session, another tab can update its report count, answer or remove it.
// null: ended here, but the stored record could not be removed.
interface Known {value:StoredSession;stored:boolean}
const known=new Map<string,Known|null>();
function readCurrent(key:string):StoredSession|null|undefined {
  const mine=known.get(key);
  if (mine===null) return null;
  if (!mine) return readSession(key);
  if (!mine.stored && (!mine.value.request_id || mine.value.outcome==='completed')) return mine.value;
  const stored=readSession(key);
  // A failed read before a write may have hidden another tab's completion.
  if (!mine.stored) return stored?.outcome==='completed' ? stored : mine.value;
  if (stored===null) return null;
  return mine.value.request_id ? stored : mine.value;
}
// Keys of this order: stored ones (see sweep) and those this page knows.
function keysOf(orderId:string,requireReadable=false):string[] {
  const keys=new Set(sweep(orderId,requireReadable));
  for (const [key,mine] of known) if (mine?.value.order_id===orderId) keys.add(key);
  return [...keys];
}
function writeSession(value:StoredSession):boolean {
  const key=keyFor(value.order_id,value.session_id);
  // Without Web Locks another tab may have completed this session since we read it.
  if (value.request_id && value.outcome!=='completed') {
    const current=readSession(key);
    if (current===undefined) return false;
    if (current?.outcome==='completed') return true;
  }
  try { window.localStorage.setItem(key,JSON.stringify(value));return true; } catch { return false; }
}
// True only once the record is surely gone.
function removeSession(key:string):boolean {
  try { window.localStorage.removeItem(key);return true; } catch { return false; }
}
// Keep a connector's last durable request ID even if the latest update fails.
function storeKnown(value:StoredSession):void {
  const stored=writeSession(value);
  if (!stored && !value.request_id) removeSession(keyFor(value.order_id,value.session_id));
  known.set(keyFor(value.order_id,value.session_id),{value,stored});
}
// The server has the outcome (or will never take it). A record that stays is ignored for this visit.
function endSession(key:string,session?:StoredSession):void {
  if (session?.request_id) {
    const start=startKey(session.order_id,session.request_id);
    // A replacement held only in memory kept its predecessor until now.
    const previous=readStart(start)?.replaces;
    if (previous) endSession(keyFor(session.order_id,previous));
    endStart(start);
  }
  if (removeSession(key)) known.delete(key);
  else known.set(key,null);
}
export class WorkspaceStorageError extends Error {}
const retryError=(connector=false) => {
  const message='This download could not be completed. Please try again.';
  return connector ? new WorkspaceStorageError(message) : new Error(message);
};
function storedKeys(prefix:string):string[]|undefined {
  const keys:string[]=[];
  try {
    // A blocked browser uses the in-memory records. Retry a transient failure
    // to obtain the store before falling back to those records alone.
    const store=storage() ?? storage();
    if (!store) return [];
    for (let index=0;index<store.length;index++) {
      const key=store.key(index);
      if (key?.startsWith(prefix)) keys.push(key);
    }
  } catch { return undefined; }
  return keys;
}
// Only legacy sessions age out locally. The server decides when a counted session expires.
function sweep(orderId:string,requireReadable:boolean):string[] {
  const keys=storedKeys(PREFIX);
  if (!keys && requireReadable) throw retryError();
  if (!keys) return [];
  return keys.filter(key => {
    const value=readSession(key);
    // Unreadable for now: leave it; what this page knows is added by keysOf.
    if (value===undefined) {
      if (requireReadable && key.startsWith(`${PREFIX}${orderId}:`)) throw retryError(!!known.get(key)?.value.request_id);
      return false;
    }
    if (!value || (!value.request_id && Date.now()-value.started>MAX_AGE_MS)) { removeSession(key);return false; }
    return value.order_id===orderId;
  });
}

export function connectorSession(orderId:string,requireReadable=false) {
  for (const key of keysOf(orderId,requireReadable)) {
    const value=readCurrent(key);
    if (value===undefined && requireReadable) throw retryError(!!known.get(key)?.value.request_id);
    if (value?.request_id) return value;
  }
  return null;
}

// A pending replacement must be retried under its own ID, not advertised as
// continuing the previous session.
export function continuation(orderId:string) {
  const session=connectorSession(orderId);
  if (!session || session.outcome==='completed') return null;
  const pending=storedStarts(orderId);
  if (!pending || pending.some(start=>start.replaces===session.session_id)) return null;
  return {
    session_id:session.session_id,
    unconfirmed:session.unconfirmed,
    needsChoice:!!(session.needsChoice || session.reportRefused || session.tries>=MAX_TRIES),
  };
}

// Sends the stored (or else failed) outcome. A legacy report is dropped after a few
// tries the outcome route itself answered as busy (429 or 5xx), at most one
// per page load. No answer, a lapsed sign-in or another route's answer never
// counts: the server did not see it.
const busyThisLoad=new Set<string>();
async function post(value:StoredSession,outcome:WorkspaceDownloadOutcome,report:Report,automatic=false):Promise<WorkspaceOutcomeReport> {
  let result:WorkspaceOutcomeReport;
  try {
    const index=outcome==='failed' ? value.file_index : undefined;
    result = automatic && value.request_id
      ? await report(value.order_id,value.session_id,outcome,undefined,index,1)
      : index!==undefined ? await report(value.order_id,value.session_id,outcome,undefined,index)
      : await report(value.order_id,value.session_id,outcome);
  } catch { result={state:'later'}; }
  return result && ['recorded','dropped','later'].includes(result.state) ? result : {state:'later'};
}
function keepRefusedReport(value:StoredSession,result:Extract<WorkspaceOutcomeReport,{state:'dropped'}>) {
  if (readCurrent(keyFor(value.order_id,value.session_id))?.outcome==='completed') return;
  // Only an unconfirmed loss leaves the question open for another answer.
  value.outcome=null;
  if (result.unconfirmed) value.unconfirmed=true;
  else {
    delete value.asked;
    delete value.unconfirmed;
    value.reportRefused=true;
  }
  storeKnown(value);
}
async function send(value:StoredSession,report:Report):Promise<WorkspaceOutcomeReport> {
  const key=keyFor(value.order_id,value.session_id);
  // Reserve one HTTP attempt before sending, including across reloads and
  // continuations of this session. Explicit answers can be retried.
  if (value.request_id) {
    value.outcome ??= 'failed';
    // Without Web Locks a second tab may have finished during this transfer.
    if (value.outcome==='failed' && readCurrent(key)?.outcome==='completed') return {state:'later'};
    // Cleanup after three unanswered reports needs storage that accepts writes.
    if (value.tries>=MAX_TRIES) {
      if (value.outcome==='completed') endSession(key,value);
      else storeKnown(value);
      return {state:'later'};
    }
    value.tries++;
    storeKnown(value);
  }
  const result=await post(value,value.outcome ?? 'failed',report,true);
  if (!value.request_id && result.state==='later' && result.busy===true && !busyThisLoad.has(value.session_id)) { busyThisLoad.add(value.session_id);value.tries++; }
  if (value.request_id && value.outcome!=='completed' && result.state!=='recorded') {
    if (result.state==='dropped') keepRefusedReport(value,result);
  } else if (result.state!=='later' || value.tries>=MAX_TRIES) endSession(key,value);
  // The attempt was saved before sending. Another tab may already have advanced or ended it.
  else if (value.request_id && known.get(key)?.stored) return result;
  else if (known.has(key)) storeKnown(value);
  // A record from an earlier visit or another tab: if it cannot be updated, this visit sends it again from memory.
  else if (!writeSession(value)) { removeSession(key);known.set(key,{value,stored:false}); }
  return result;
}

// Sessions this tab is downloading (no promise yet) or reporting (its finish).
const here=new Map<string,Promise<WorkspaceOutcomeReport>|null>();
export interface DownloadTracker {
  stored:boolean;
  // Records the outcome, then reports it. Never rejects.
  finish(outcome:WorkspaceDownloadOutcome,fileIndex?:number,needsChoice?:boolean):Promise<WorkspaceOutcomeReport>;
  // The browser took the files but the page cannot see whether they arrived:
  // keep the session for the buyer's answer and report nothing.
  ask(fileCount?:number):void;
}
// An unavailable lock is distinct from a callback reporting contention.
async function waitForLock(granted:Promise<boolean>,signal?:AbortSignal):Promise<boolean|undefined> {
  let unavailable!:()=>void;
  const fallback=new Promise<undefined>(resolve => { unavailable=()=>resolve(undefined); });
  const timer=setTimeout(unavailable,2000);
  signal?.addEventListener('abort',unavailable,{once:true});
  if (signal?.aborted) unavailable();
  try {
    return await Promise.race([granted,fallback]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',unavailable);
  }
}
// Call right after the server granted a session, before anything can abort.
export async function trackWorkspaceDownload(orderId:string,sessionId:string,report:Report=reportWorkspaceDownloadOutcome,requestId?:string,signal?:AbortSignal):Promise<DownloadTracker> {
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
    locked=!!await waitForLock(granted,signal);
  }
  const key=keyFor(orderId,sessionId);
  const previous=requestId ? readCurrent(key) : null;
  const value:StoredSession={order_id:orderId,session_id:sessionId,outcome:previous?.outcome==='completed' ? 'completed' : null,started:previous?.started ?? Date.now(),tries:previous?.tries ?? 0,
    ...(requestId && {request_id:requestId}),
    ...(previous?.asked && {asked:previous.asked,file_count:previous.file_count})};
  // Persist the start ID even without Web Locks, before forgetting the pending start.
  const stored=(locked || !!requestId) && writeSession(value);
  known.set(key,{value,stored});
  let finished:Promise<WorkspaceOutcomeReport>|null=null;
  return {stored,ask:(fileCount) => {
    if (finished) return;
    finished=Promise.resolve({state:'later'});
    value.asked=true;
    if (fileCount!==undefined) value.file_count=fileCount;
    storeKnown(value);
    release();here.delete(sessionId);
  },finish:(outcome,fileIndex,needsChoice) => finished ??= (() => {
    // A tab closed while reporting re-sends this same outcome next time.
    // Completion gets its own three attempts, even after three failed reports.
    if (requestId && outcome==='completed' && value.outcome!=='completed') value.tries=0;
    if (value.outcome!=='completed') value.outcome=outcome;
    if (requestId && needsChoice) value.needsChoice=true;
    if (fileIndex!==undefined) value.file_index=fileIndex;
    if (!requestId) storeKnown(value);
    const done=send(value,report).finally(() => { release();here.delete(sessionId); });
    here.set(sessionId,done);
    return done;
  })()};
}

// A notice for the download panel about an earlier session of this order.
const notices=new Map<string,WorkspaceOutcomeReport>();
const reconciling=new Map<string,Promise<boolean>>();
function reportable(value:StoredSession|null|undefined):value is StoredSession {
  if (value?.request_id && value.outcome==='completed') return true;
  if (!value || value.unconfirmed || value.reportRefused || (value.request_id && value.tries>=MAX_TRIES)) return false;
  return !!value.outcome || (!value.asked && !value.needsChoice);
}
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
  if (!reportable(value)) return null;
  if (value.outcome && !value.request_id) return send(value,report);
  // Recheck under the session lock. A free lock with no outcome means the tab
  // closed mid-download. For connectors the lock also serializes retries.
  const manager=locks();
  if (!manager) return value.outcome ? send(value,report) : null;
  return await manager.request(lockFor(value.session_id),{ifAvailable:true},async lock => {
    const current=lock ? readCurrent(key) : null;
    return reportable(current) ? send(current,report) : null;
  }) as WorkspaceOutcomeReport|null;
}
// Reports earlier sessions of this order that never reported. Resolves true
// when the server gave a download back, so access is worth reading again. Never rejects.
export function reportUnfinishedWorkspaceDownloads(orderId:string,report:Report=reportWorkspaceDownloadOutcome):Promise<boolean> {
  const running=reconciling.get(orderId);
  if (running) return running;
  const work=(async () => {
    let gaveBack=false;
    for (const key of keysOf(orderId)) {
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
export interface AskedDownload {sessionId:string;started:number;fileCount?:number;unconfirmed?:true}
export function askedWorkspaceDownloads(orderId:string):AskedDownload[] {
  const waiting:AskedDownload[]=[];
  const add=(value:StoredSession|null|undefined) => {
    if (value?.asked && !value.reportRefused && !value.outcome && !here.has(value.session_id) && !waiting.some(item => item.sessionId === value.session_id)) {
      waiting.push({sessionId:value.session_id,started:value.started,...(value.file_count && {fileCount:value.file_count}),
        ...(value.unconfirmed && {unconfirmed:true as const})});
    }
  };
  for (const key of keysOf(orderId)) add(readCurrent(key));
  return waiting.sort((a,b) => a.started-b.started);
}
// The buyer's answer to "Did all files arrive?". The question stays until the
// server has recorded or refused the answer, so an unanswered one can be sent
// again. Never rejects.
export async function answerWorkspaceDownload(orderId:string,sessionId:string,outcome:WorkspaceDownloadOutcome,
  report:Report=reportWorkspaceDownloadOutcome,fileIndex?:number):Promise<WorkspaceOutcomeReport> {
  const key=keyFor(orderId,sessionId);
  const current=readCurrent(key);
  if (current===undefined || (current?.request_id && current.outcome==='completed')) return {state:'later'};
  const value=current ?? {order_id:orderId,session_id:sessionId,outcome:null,started:Date.now(),tries:0};
  const result=await post({...value,file_index:fileIndex},outcome,report);
  if (value.request_id && result.state==='dropped') keepRefusedReport(value,result);
  else if (result.state!=='later') endSession(key,value);
  return result;
}

// The request ID of a start is stored before it is sent. If the page is gone
// before the answer, the next Download press sends that same ID: the server
// answers a booked ID with the same session, and books an unknown one. Asking
// without a press could book a try nobody asked for, so nothing is sent then.
// The order lock covers ID selection through recording the grant.
const START_PREFIX='aim.workspace-download-start.v1:';
interface StoredStart {order_id:string;request_id:string;started:number;tries:number;replaces?:string}
const startKey=(orderId:string,requestId:string) => `${START_PREFIX}${orderId}:${requestId}`;
const startLock=(orderId:string) => `aim-workspace-download-start:${orderId}`;
// What this tab knows of an ID whose stored record could not be updated or
// removed (null: ended). The ID is never removed for a failed update: a booked
// ID sent again returns its own session, while a new one books another.
const startsHere=new Map<string,StoredStart|null>();
function readStart(key:string):StoredStart|null|undefined {
  if (startsHere.has(key)) return startsHere.get(key)!;
  let text:string|null;
  try { text=window.localStorage.getItem(key); } catch { return undefined; }
  try {
    const value=JSON.parse(text ?? 'null') as StoredStart|null;
    if (!value || typeof value!=='object' || typeof value.order_id!=='string' || typeof value.request_id!=='string' ||
        key!==startKey(value.order_id,value.request_id) || !Number.isFinite(value.started) || !Number.isSafeInteger(value.tries)) return null;
    return value;
  } catch { return null; }
}
function storedStarts(orderId:string):StoredStart[]|undefined {
  const prefix=`${START_PREFIX}${orderId}:`;
  const stored=storedKeys(prefix);
  if (!stored) return undefined;
  const keys=new Set(stored);
  for (const key of startsHere.keys()) if (key.startsWith(prefix)) keys.add(key);
  const pending:StoredStart[]=[];
  for (const key of keys) {
    const value=readStart(key);
    if (value===undefined) return undefined;
    if (!value || (!value.replaces && Date.now()-value.started>MAX_AGE_MS)) removeSession(key);
    else if (value.order_id===orderId) pending.push(value);
  }
  return pending.sort((a,b) => a.started-b.started);
}
function startChoices(orderId:string,newStart=false) {
  const session=connectorSession(orderId,true);
  const pending=storedStarts(orderId);
  if (!pending) throw retryError(!!session);
  const replacement=session && pending.find(start=>start.replaces===session.session_id);
  const retry=replacement ?? (session || newStart ? undefined : pending[0]);
  return {session,pending,replacement,retry};
}
export function pendingWorkspaceStart(orderId:string) {
  return startChoices(orderId).retry?.request_id;
}
async function holdStart(orderId:string,signal?:AbortSignal):Promise<() => void> {
  const manager=locks();
  if (!manager) return () => {};
  let release=() => {};
  const done=new Promise<void>(resolve => { release=resolve; });
  const held=new Promise<boolean>((resolve,reject) => {
    try {
      manager.request(startLock(orderId),{ifAvailable:true},async lock => { resolve(lock!==null);if (lock!==null) await done; }).catch(reject);
    } catch (error) { reject(error); }
  });
  const acquired=await waitForLock(held,signal);
  if (acquired) return release;
  // Settle even a late callback so it cannot hold the order after a timeout.
  release();
  if (acquired===false) throw new Error('Download already in progress');
  return release;
}
export class StaleWorkspaceSession extends Error {}
export interface WorkspaceStart {
  requestId:string;
  sessionId?:string;
  replaces?:string;
  offerNewStart?():void;
  // Keep the start ID if the session is only in memory. Return false for a fresh ID with no durable copy.
  done(stored?:boolean):boolean;
  // The start route answered 429 or 5xx: the ID stays. Returns true once it has
  // had three such answers, so the buyer may choose a new start.
  busy():boolean;
  // The buyer chose a new start: forget the ID.
  abandon():void;
  // This page is gone; the ID stays for the next press.
  release():void;
}
function endStart(key:string):void {
  if (removeSession(key)) startsHere.delete(key);
  else startsHere.set(key,null);
}
export async function claimWorkspaceStart(orderId:string,newStart=false,expectedSessionId?:string,expectedRequestId?:string,signal?:AbortSignal):Promise<WorkspaceStart> {
  const release=await holdStart(orderId,signal);
  try {
    signal?.throwIfAborted();
    return selectStart(orderId,newStart,expectedSessionId,expectedRequestId,release);
  } catch (error) {
    release();
    throw error;
  }
}
function selectStart(orderId:string,newStart:boolean,expectedSessionId:string|undefined,expectedRequestId:string|undefined,release:() => void):WorkspaceStart {
  // An explicit new start may itself lose its response. Retry that ID until the
  // new grant is stored, keeping the previous record in the meantime.
  const {session,pending,replacement,retry}=startChoices(orderId,newStart);
  // connectorSession already checks storage and accepts a failed write held here.
  if ((expectedSessionId && (session?.session_id!==expectedSessionId || replacement)) ||
      (expectedRequestId && retry?.request_id!==expectedRequestId)) throw new StaleWorkspaceSession();
  if (session?.request_id && !newStart && !replacement) {
    const requestId=session.request_id;
    if (here.has(session.session_id)) throw new Error('Download already in progress');
    return {requestId,sessionId:session.session_id,release,
      done:(stored=true) => {if (stored) endStart(startKey(orderId,requestId));release();return true;},
      offerNewStart:() => {session.needsChoice=true;storeKnown(session);},
      abandon:release,
      busy:() => false};
  }
  // The offer after busy answers is stale if another tab has since started a different download.
  const previous=newStart && !session ? pending[0] : undefined;
  if (previous && previous.tries<MAX_TRIES) throw new StaleWorkspaceSession();
  const current=retry ?? {
    order_id:orderId,request_id:crypto.randomUUID(),started:Date.now(),tries:0,
    ...(session && {replaces:session.session_id}),
  };
  const key=startKey(orderId,current.request_id);
  const save=() => {
    try { window.localStorage.setItem(key,JSON.stringify(current));startsHere.delete(key);return true; }
    catch { startsHere.set(key,{...current});return false; }
  };
  // A fresh ID has no durable copy yet. Retry a failed first write before sending it.
  const saved=save() || (!retry && save());
  if (!saved && !retry && session) {
    startsHere.delete(key);
    throw new WorkspaceStorageError("Your browser’s storage is full or blocked. Nothing was counted for this new download.");
  }
  if (previous) {
    if (!saved) { startsHere.delete(key);throw retryError(); }
    endStart(startKey(orderId,previous.request_id));
  }
  return {requestId:current.request_id,replaces:current.replaces,release,
    done:(stored=true) => {
      if (stored) {
        if (current.replaces) endSession(keyFor(orderId,current.replaces),session ?? undefined);
        endStart(key);
      }
      release();
      return stored || saved || !!retry;
    },
    abandon:() => { endStart(key);release(); },
    busy:() => {
      current.tries++;
      save();
      return current.tries>=MAX_TRIES;
    }};
}
