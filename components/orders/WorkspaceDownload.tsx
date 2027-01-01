'use client';

import {useEffect,useRef,useState} from 'react';
import axios from 'axios';
import {deliveryNotice,deliveryPermitted} from '@/lib/order-purchase-evidence';
import {requestWorkspaceDownload,requestWorkspaceFile,validateWorkspaceDownload, type WorkspaceDownload as DownloadBundle,type WorkspaceOutcomeReport} from '@/api/sellerWorkspaceDownload';
import {saveWorkspaceFile,streamWorkspaceDownload,WorkspaceDownloadError,type DownloadDirectory} from './workspaceDownloadStream';
import {answerWorkspaceDownload,askedWorkspaceDownloads,claimWorkspaceStart,connectorSession,continuation,pendingWorkspaceStart,StaleWorkspaceSession,WorkspaceStorageError,takeEarlierDownloadNotice,trackWorkspaceDownload,type AskedDownload,type DownloadTracker,type WorkspaceStart} from './workspaceDownloadOutcome';

type PickerWindow = Window & {showDirectoryPicker?: (options:{mode:'readwrite'}) => Promise<DownloadDirectory>};
const FALLBACK_MAX_BYTES=1_000_000_000;
// uncounted: the same text without the remaining count, once a newer count is shown.
type CountNote={text:string;support:boolean;uncounted:string;unconfirmed?:true};
const remainingText=(count:number) => `You have ${count.toLocaleString()} download${count === 1 ? '' : 's'} remaining.`;
// Says whether a failed download counted, and how many are left, only from the server's answer.
export function countNote(report:WorkspaceOutcomeReport|null,which:'this'|'earlier'):CountNote|null {
  if (!report || report.state === 'later') return null;
  if (report.state === 'dropped' && report.unconfirmed) {
    const text='We could not confirm a problem with the seller’s storage. This download still counts. You can try again from the first file without using another download.';
    return {text,support:true,uncounted:text,unconfirmed:true};
  }
  const remaining=report.state === 'recorded' ? report.result.downloads_remaining : report.downloads_remaining;
  const left=remaining === null ? '' : ` ${remainingText(remaining)}`;
  const subject=which === 'this' ? 'This download' : 'An earlier download';
  if (report.state === 'recorded' && report.result.outcome === 'failed' && report.result.slot_returned === true) {
    const text=`${subject} did not finish, so it did not count.`;
    return {text:text+left,support:false,uncounted:text};
  }
  if (report.state === 'recorded' && report.result.outcome === 'failed' && report.result.code === 'FAILED_DOWNLOAD_RETURN_LIMIT_REACHED') {
    const text=`${subject} did not finish, but it still counts: this purchase has reached the limit of unfinished downloads that are given back automatically. Contact support for help getting your files.`;
    return {text:text+left,support:true,uncounted:text};
  }
  return which === 'this' && remaining !== null ? {text:remainingText(remaining),support:false,uncounted:''} : null;
}
// The question about a download other than the one this page just gave the browser names its date and time.
export const earlierQuestion=(started:number,unconfirmed=false) => {
  const date=new Date(started).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'medium'});
  return unconfirmed ? `Did all the files from your download on ${date} arrive?`
    : `An earlier download from ${date} has no answer yet. Did all of its files arrive?`;
};
// The session this page just gave the browser gets the plain question; any other gets its own words, one at a time, oldest first.
function waitingQuestion(orderId:string,handed:string|null):(AskedDownload&{earlier:boolean})|null {
  const all=askedWorkspaceDownloads(orderId);
  const own=all.find(item => item.sessionId === handed);
  return own ? {...own,earlier:false} : all[0] ? {...all[0],earlier:true} : null;
}
export const STUCK_TEXT='Your download has not started after several tries. You can keep trying, or start a new download. A new download may use one more of your downloads if one of the earlier tries already counted.';
const NEW_START_TEXT='A new download will count against your limit.';
const STALE_TEXT='This download is no longer available to continue. A new download will count against your limit.';
const withoutCount=(note:CountNote|null):CountNote|null => note && note.uncounted ? {...note,text:note.uncounted} : null;
export default function WorkspaceDownload({orderId,deliveryAccessState,requestGrant=requestWorkspaceDownload}: {
  orderId:string;deliveryAccessState?:string|null;requestGrant?: (orderId:string,signal:AbortSignal,requestId?:string) => Promise<DownloadBundle>;
}) {
  const [supported,setSupported]=useState<boolean|null>(null);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const [notes,setNotes]=useState<CountNote[]>([]);
  const [retry,setRetry]=useState<''|'Try again'|'Download again'>('');
  const [session,setSession]=useState<ReturnType<typeof continuation>>(null);
  const needsChoice=session?.needsChoice || session?.unconfirmed;
  // A session whose save the page could not see: the buyer says whether the files arrived.
  // earlier: not the session this page just gave the browser, so the question names it.
  const [asked,setAsked]=useState<(AskedDownload&{earlier:boolean})|null>(null);
  const [answering,setAnswering]=useState(false);
  const missingFile=useRef<HTMLInputElement>(null);
  // The start route answered 429 or 5xx three times for the stored request ID: the buyer may choose a new start.
  const [stuck,setStuck]=useState(false);
  const attempt=useRef(0);
  const mounted=useRef(true);
  const controller=useRef<AbortController|null>(null);
  const working=useRef(false);
  const pendingUrls=useRef(new Map<number,string>());
  // The session the latest press of this page gave the browser to save, if it waits for an answer.
  const handed=useRef<string|null>(null);
  const allowed=deliveryPermitted(deliveryAccessState);
  useEffect(() => {if (!allowed) controller.current?.abort();},[allowed]);
  const revokePendingUrls=() => {
    for (const [timer,url] of pendingUrls.current) {
      window.clearTimeout(timer);URL.revokeObjectURL(url);
    }
    pendingUrls.current.clear();
  };
  useEffect(() => {
    mounted.current=true;setSupported(typeof (window as PickerWindow).showDirectoryPicker === 'function');
    return () => {mounted.current=false;controller.current?.abort();revokePendingUrls();};
  },[]);
  // An earlier session of this order that never reported (closed tab) is reported now.
  useEffect(() => {
    void takeEarlierDownloadNotice(orderId).then(report => {
      const earlier=countNote(report,'earlier');
      if (mounted.current && attempt.current === 0) {
        const session=continuation(orderId);
        setSession(session);
        const note=earlier ?? (session?.unconfirmed ? countNote({state:'dropped',downloads_remaining:null,unconfirmed:true},'earlier') : null);
        setNotes(note && !session?.needsChoice ? [note] : []);
        setAsked(waitingQuestion(orderId,handed.current));
      }
    });
    // Another tab may have answered, replaced or finished the session.
    const changed=(event:StorageEvent) => {
      if (!mounted.current || working.current || sending.current) return;
      if (event.key && !event.key.startsWith(`aim.workspace-download.v1:${orderId}:`) &&
          !event.key.startsWith(`aim.workspace-download-start.v1:${orderId}:`)) return;
      const current=continuation(orderId);
      setSession(current);
      if (!current?.unconfirmed) setNotes(notes=>notes.filter(note=>!note.unconfirmed));
      setAsked(waitingQuestion(orderId,handed.current));
    };
    window.addEventListener('storage',changed);
    return () => window.removeEventListener('storage',changed);
  },[orderId]);
  // No new download starts while an answer is on its way or this page's own download waits for one.
  const sending=useRef(false);
  const blocked=answering ? 'Wait until your answer has been sent.'
    : asked && !asked.earlier && !asked.unconfirmed && !needsChoice ? 'Answer “Did all files arrive?” before you download again.' : '';
  const answer=async (outcome:'completed'|'failed') => {
    const session=asked;
    if (!session || sending.current || working.current) return;
    sending.current=true;setAnswering(true);
    const mine=attempt.current;
    const number=session.fileCount===1 ? 1 : missingFile.current?.valueAsNumber;
    const index=number !== undefined && Number.isInteger(number) && number>=1 && number<=(session.fileCount ?? 0) ? number-1 : undefined;
    const report=await answerWorkspaceDownload(orderId,session.sessionId,outcome,undefined,index);
    sending.current=false;
    // A late answer never overwrites a newer download's result.
    if (!mounted.current) return;
    setAnswering(false);
    if (attempt.current !== mine) return;
    setError('');
    const own=countNote(report,session.earlier ? 'earlier' : 'this');
    const continuing=continuation(orderId);
    setSession(continuing);
    if (report.state !== 'later') setNotes(own && !continuing?.needsChoice ? [own] : []);
    // Not received: the question stays, so the answer can be sent again.
    setMessage(report.state === 'later' ? 'Your answer could not be sent. Please answer again.'
      : report.state === 'dropped' && !report.unconfirmed ? 'Your answer could not be recorded.' : '');
    setRetry(report.state !== 'later' && !continuing && !(report.state==='dropped' && report.unconfirmed) && outcome === 'failed' && !(report.state === 'recorded' && report.result.outcome === 'completed') ? 'Download again' : '');
    setAsked(waitingQuestion(orderId,handed.current));
  };
  // Only an explicit choice can replace an interrupted counted session.
  const download=async (newStart=false) => {
    if (working.current || !allowed || blocked || sending.current) return;
    const picker=(window as PickerWindow).showDirectoryPicker;
    working.current=true;setBusy(true);setError('');setNotes([]);setRetry('');setStuck(false);
    const mine=++attempt.current;
    // A new press: an unanswered earlier session is asked with its own words from now on.
    handed.current=null;
    let start:WorkspaceStart|undefined;
    let tracker:DownloadTracker|null=null;
    let connector=false;
    let fileIndex:number|undefined;
    // A notice of the step before the grant that the buyer must act on (contact support).
    let earlierNote:CountNote|null=null;
    let earlierRunning=false;
    setMessage(picker ? 'Choose a folder inside Downloads, or create one in the folder picker.' : 'Checking access to your purchase…');
    const operation=new AbortController();controller.current=operation;
    operation.signal.addEventListener('abort',revokePendingUrls,{once:true});
    let choosingFolder=Boolean(picker);
    try {
      const expected=session?.session_id;
      if (expected && continuation(orderId)?.session_id!==expected) throw new StaleWorkspaceSession();
      const pending=!expected && !newStart ? pendingWorkspaceStart(orderId) : undefined;
      // The picker runs directly in the click gesture, before any network await.
      const picking=picker?.call(window,{mode:'readwrite'});
      // Authentication can outlast cancellation. Only the winner can track a grant.
      const cancelled=new Promise<never>((_,reject) => {
        operation.signal.addEventListener('abort',()=>reject(operation.signal.reason),{once:true});
      });
      const directory=picking ? await Promise.race([picking,cancelled]) : null;
      choosingFolder=false;
      operation.signal.throwIfAborted();
      setMessage('Checking access to your purchase…');
      // Unsent reports of this order go first, so a failed download is given back before this one asks.
      const step=await Promise.race([cancelled,takeEarlierDownloadNotice(orderId).then(report => ({report})),
        new Promise<null>(resolve => setTimeout(resolve,10000,null))]);
      // Not answered in time: the notice stays for the next visit to the panel.
      earlierRunning=step === null;
      const earlier=step ? countNote(step.report,'earlier') : null;
      if (earlier?.support && !connectorSession(orderId)?.request_id) { earlierNote=earlier;if (mounted.current) setNotes([earlier]); }
      operation.signal.throwIfAborted();
      // Stored before it is sent: a start left without an answer is sent again at the next press.
      start=await claimWorkspaceStart(orderId,newStart,expected,pending,operation.signal);
      operation.signal.throwIfAborted();
      const {requestId,sessionId}=start;
      const grant=await Promise.race([cancelled,requestGrant(orderId,operation.signal,requestId)]);
      operation.signal.throwIfAborted();
      const bundle=validateWorkspaceDownload(grant);
      if (sessionId && (bundle.session_id!==sessionId || !bundle.provider)) throw new Error('Invalid download response');
      connector=!!bundle.provider;
      tracker=await trackWorkspaceDownload(orderId,bundle.session_id,undefined,connector ? requestId : undefined,operation.signal);
      // Only the grant identifies the provider, and it may already have counted.
      const missingId=connector && start.unstored && !tracker.stored;
      start.done(!connector || tracker.stored);
      start=undefined;
      if (missingId) throw new WorkspaceStorageError('Your browser’s storage is full or blocked. The download stopped before any files were saved. It may have counted.');
      if (mounted.current) setSession(null);
      // The new download's count is the one shown; the support notice keeps its text.
      earlierNote=withoutCount(earlierNote);
      if (mounted.current) setNotes(earlierNote ? [earlierNote] : []);
      operation.signal.throwIfAborted();
      const progress=(file:string,bytes:number,size:number,fileNumber:number) => {
        if (mounted.current) setMessage(`File ${fileNumber.toLocaleString()} of ${bundle.files.length.toLocaleString()} — downloading ${file}: ${bytes.toLocaleString()} of ${size.toLocaleString()} bytes`);
      };
      // The API and pre-fetch expiry checks share the same three grants per file.
      let budget={remaining:3};
      const loadGrant=(entry:DownloadBundle['files'][number]) => {
        if (bundle.provider && fileIndex!==entry.index) {
          fileIndex=entry.index;
          budget={remaining:3};
        }
        return requestWorkspaceFile(orderId,bundle.session_id,entry.index,operation.signal,seconds => {
          if (mounted.current) setMessage(seconds === null
            ? `Resuming file ${(entry.index+1).toLocaleString()} of ${bundle.files.length.toLocaleString()}…`
            : `File ${(entry.index+1).toLocaleString()} of ${bundle.files.length.toLocaleString()}: delivery is busy. Retrying in ${seconds} seconds. Your completed files are saved.`);
        },bundle,bundle.provider ? budget : undefined);
      };
      if (directory) {
        const folder=await streamWorkspaceDownload(bundle,directory,operation.signal,progress,loadGrant);
        // Every file is written and closed.
        void tracker.finish('completed');
        if (mounted.current) setMessage(`Saved ${bundle.files.length} file${bundle.files.length === 1 ? '' : 's'} in ${folder}. ${bundle.downloads_remaining} download${bundle.downloads_remaining === 1 ? '' : 's'} remaining.`);
      } else {
        // Refuse before any file is fetched, so a later oversized file cannot leave a partial set.
        if (bundle.files.some(entry => entry.size>FALLBACK_MAX_BYTES)) throw new WorkspaceDownloadError('memory');
        for (const [index,entry] of bundle.files.entries()) {
          const chunks:Uint8Array[]=[];
          const filename=await saveWorkspaceFile(entry,index,operation.signal,progress,loadGrant,async () => ({
            async write(data) { chunks.push(data); },async close() {},async abort() { chunks.length=0; },
          }),fetch,bundle);
          operation.signal.throwIfAborted();
          let blob:Blob;
          try { blob=new Blob(chunks as BlobPart[],{type:'application/octet-stream'}); }
          catch (failure) {
            if (failure instanceof RangeError || (failure instanceof DOMException && failure.name === 'QuotaExceededError')) throw new WorkspaceDownloadError('memory');
            throw failure;
          }
          chunks.length=0;
          operation.signal.throwIfAborted();
          // The previous file's click started its save a whole fetch ago; keep at most one live Blob URL.
          revokePendingUrls();
          const url=URL.createObjectURL(blob);
          try {
            const anchor=document.createElement('a');anchor.href=url;anchor.download=filename;
            anchor.style.display='none';document.body.append(anchor);
            try {anchor.click();} finally {anchor.remove();}
          } finally {
            if (mounted.current && !operation.signal.aborted) {
              const timer=window.setTimeout(() => {pendingUrls.current.delete(timer);URL.revokeObjectURL(url);},30000);
              pendingUrls.current.set(timer,url);
            } else URL.revokeObjectURL(url);
          }
        }
        // The browser took every file, but a cancelled or blocked save is not
        // visible here: only the buyer's answer reports this download.
        tracker.ask(bundle.provider ? bundle.files.length : undefined);handed.current=bundle.session_id;
        if (mounted.current) setMessage(`Your browser was given ${bundle.files.length} file${bundle.files.length === 1 ? '' : 's'} to save in its Downloads location.`);
      }
    } catch (failure) {
      // Any end after the grant other than every file saved, cancel included, is a failure.
      const status=axios.isAxiosError(failure) ? failure.response?.status : undefined;
      const exhausted=status===409 && axios.isAxiosError(failure) && failure.response?.data?.detail?.code==='DOWNLOAD_FILE_ATTEMPTS_EXHAUSTED';
      const refused=(connector || !!start?.sessionId) && (status===409 || status===403 || status===404 || status===503);
      if (tracker) void tracker.finish('failed',fileIndex,refused).then(result => {
        const own=countNote(result,'this');
        if (mounted.current && attempt.current === mine) {
          const session=continuation(orderId);
          setSession(session);
          setNotes([earlierNote,session?.needsChoice ? null : own].filter((item):item is CountNote => item !== null));
        }
      });
      // A refused replacement leaves the original session usable. An unknown
      // booking outcome keeps the pending ID for the next press.
      const refusedStart=!tracker && status===409;
      const startStatus=!tracker ? status ?? 0 : 0;
      const replacing=start?.replaces;
      const refusedReplacement=replacing && (status===403 || status===404);
      if (refused) start?.offerNewStart?.();
      const abandon=refusedReplacement || (refusedStart && !start?.sessionId);
      const preflightTimeout=startStatus===504 && axios.isAxiosError(failure) && failure.response?.data?.detail?.code==='DOWNLOAD_PREFLIGHT_TIMEOUT';
      if (!replacing && !preflightTimeout && (startStatus === 429 || startStatus >= 500) && start?.busy() && mounted.current) setStuck(true);
      if (abandon) start?.abandon();
      else start?.release();
      const startCode=refusedStart && axios.isAxiosError(failure) ? failure.response?.data?.detail?.code : undefined;
      if (mounted.current) {
        setMessage('');
        if (failure instanceof StaleWorkspaceSession) setError(STALE_TEXT);
        else if (failure instanceof WorkspaceStorageError) setError(failure.message);
        else if (failure instanceof Error && failure.message==='Download already in progress') setError(failure.message);
        else if (refusedReplacement) setError('A new download could not start. You can continue your previous download.');
        else if (operation.signal.aborted || (choosingFolder && failure instanceof DOMException && failure.name === 'AbortError')) setMessage(`Download cancelled. Any completed files remain in ${picker ? 'your selected folder' : 'your Downloads location'}.`);
        else if (exhausted) setError(connector ? 'This file has reached its download link limit.' : 'This file has reached its download link limit. Contact support for help with this purchase.');
        else if (refused) setError('This download could not be completed. Please try again.');
        else if (preflightTimeout) {
          setError('Checking your files took too long. Try again to continue this download.');setRetry('Try again');
        }
        else if (failure instanceof WorkspaceDownloadError && failure.code === 'file_changed') setError('The seller’s file has changed since approval. Contact the seller before downloading it again.');
        else if (failure instanceof WorkspaceDownloadError && failure.code === 'memory') setError('This file is too large for your browser to hold in memory. Use Chrome, Edge, or another browser that can save to a folder to download large files.');
        // The server closed that session after its failed report; the next press starts a new one.
        else if (startCode === 'DOWNLOAD_SESSION_RETURNED') setError('That download was closed because it did not finish. Start a new download.');
        // The grant was asked while an earlier download's report was still on its way; once it lands, the next press may work.
        else if (earlierRunning && axios.isAxiosError(failure) && failure.response?.status === 403) {
          setError('An earlier download of this purchase is still being checked, so a new one could not start yet. Try again in a moment.');setRetry('Try again');
        }
        else if (axios.isAxiosError(failure) && [403,404].includes(failure.response?.status ?? 0)) setError('This purchase does not currently include download access. Check your order details, or contact support for help.');
        else setError(`The download could not be completed. Any completed files remain in ${picker ? 'your selected folder' : 'your Downloads location'}. Check your purchase before trying again.`);
      }
    } finally { working.current=false;if (mounted.current) { setBusy(false);setSession(continuation(orderId));setAsked(waitingQuestion(orderId,handed.current)); } }
  };
  const downloadLabel=busy ? 'Downloading…'
    : needsChoice ? 'Continue download'
    : error===STALE_TEXT ? 'Start a new download'
    : supported===false ? 'Download files' : 'Choose folder and download';
  const missingNumber=asked?.fileCount && asked.fileCount>1 && <label className="block text-sm">
    If a file is missing, enter its number (1–{asked.fileCount}) so we can check the seller’s storage.
    <input key={asked.sessionId} type="number" min={1} max={asked.fileCount} ref={missingFile} className="ml-2 w-24 rounded border p-1"/>
  </label>;
  const answerButtons=<div className="flex gap-3"><button type="button" disabled={answering} onClick={() => void answer('completed')} className="rounded-lg border border-gray-300 px-4 py-2 text-sm disabled:opacity-50">Yes</button>
    <button type="button" disabled={answering} onClick={() => void answer('failed')} className="rounded-lg border border-gray-300 px-4 py-2 text-sm disabled:opacity-50">No, something is missing</button></div>;
  if (!allowed) return <section aria-label="Download purchased files" className="space-y-4 rounded-xl border border-gray-200 bg-white p-6">
    <h2 className="text-lg font-semibold">Delivery unavailable</h2>
    <p role="alert">{deliveryNotice(deliveryAccessState)}</p>
  </section>;
  return <section aria-label="Download purchased files" className="space-y-4 rounded-xl border border-gray-200 bg-white p-6">
    <h2 className="text-lg font-semibold text-gray-900">Download your files</h2>
    <p className="text-sm text-gray-600">Your files download directly from the seller’s storage to your browser. One download allowance covers all files in this purchase.</p>
    {supported === true && <div className="rounded-lg border-2 border-amber-500 bg-amber-50 p-4 text-amber-950">
      <h3 className="text-base font-bold">Create a folder inside Downloads. Do not select Downloads itself.</h3>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">
        <li>Click <strong>Choose folder and download</strong> below.</li>
        <li>Inside Downloads, create a folder named <strong>ai-market</strong>, or open an existing subfolder.</li>
        <li>Select that subfolder and allow your browser to save your files.</li>
      </ol>
      <p className="mt-3 text-sm">If your browser says “Can’t open this folder”, click <strong>Choose a different folder</strong> and select the subfolder.</p>
    </div>}
    {supported === false && <p className="text-sm text-gray-700">Your browser will save each file to its usual Downloads location. Some browsers ask you to allow multiple downloads.</p>}
    <div className="flex gap-3"><button key={session?.session_id} type="button" onClick={() => void download()} disabled={busy || supported === null || Boolean(blocked)} className="rounded-lg bg-indigo-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{downloadLabel}</button>
    {busy && <button type="button" onClick={() => controller.current?.abort()} className="rounded-lg border border-gray-300 px-4 py-2 text-sm">Cancel download</button>}</div>
    {blocked && !busy && <p data-download-blocked className="text-sm text-gray-700">{blocked}</p>}
    {message && <p role="status" className="break-all text-sm text-gray-700">{message}</p>}
    {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    {asked && !asked.earlier && !busy && <div role="group" aria-label="Did all files arrive?" className="space-y-2">
      <p className="text-sm font-semibold text-gray-900">Did all files arrive?</p>
      {missingNumber}
      {answerButtons}
    </div>}
    {retry && !busy && <button type="button" onClick={() => void download()} disabled={Boolean(blocked)} className="rounded-lg border border-gray-300 px-4 py-2 text-sm disabled:opacity-50">{retry}</button>}
    {(stuck || needsChoice) && !busy && <div className="space-y-2">
      <p className="text-sm text-gray-900">{needsChoice ? <>{NEW_START_TEXT}{!notes.some(note=>note.support) && <> <a href="/support" className="text-indigo-700 underline">Contact support</a></>}</> : STUCK_TEXT}</p>
      <button type="button" onClick={() => void download(true)} disabled={Boolean(blocked)} className="rounded-lg border border-gray-300 px-4 py-2 text-sm disabled:opacity-50">Start a new download</button>
    </div>}
    {notes.map(note => <p key={note.text} role="status" data-download-count-note className="text-sm text-gray-900">{note.text}{note.support && <> <a href="/support" className="text-indigo-700 underline">Contact support</a></>}</p>)}
    {asked?.earlier && !busy && <div role="group" aria-label={earlierQuestion(asked.started,asked.unconfirmed)} className="space-y-2">
      <p className="text-sm font-semibold text-gray-900">{earlierQuestion(asked.started,asked.unconfirmed)}</p>
      {missingNumber}
      {answerButtons}
    </div>}
  </section>;
}
