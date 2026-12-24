'use client';

import {useEffect,useRef,useState} from 'react';
import axios from 'axios';
import {deliveryNotice,deliveryPermitted} from '@/lib/order-purchase-evidence';
import {requestWorkspaceDownload,requestWorkspaceFile,validateWorkspaceDownload, type WorkspaceDownload as DownloadBundle,type WorkspaceOutcomeReport} from '@/api/sellerWorkspaceDownload';
import {saveWorkspaceFile,streamWorkspaceDownload,WorkspaceDownloadError,type DownloadDirectory} from './workspaceDownloadStream';
import {takeEarlierDownloadNotice,trackWorkspaceDownload,type DownloadTracker} from './workspaceDownloadOutcome';

type PickerWindow = Window & {showDirectoryPicker?: (options:{mode:'readwrite'}) => Promise<DownloadDirectory>};
const FALLBACK_MAX_BYTES=1_000_000_000;
type CountNote={text:string;support:boolean};
const remainingText=(count:number) => `You have ${count.toLocaleString()} download${count === 1 ? '' : 's'} remaining.`;
// Says whether a failed download counted, and how many are left, only from the server's answer.
export function countNote(report:WorkspaceOutcomeReport|null,which:'this'|'earlier'):CountNote|null {
  if (!report || report.state === 'later') return null;
  const remaining=report.state === 'recorded' ? report.result.downloads_remaining : report.downloads_remaining;
  const left=remaining === null ? '' : ` ${remainingText(remaining)}`;
  const subject=which === 'this' ? 'This download' : 'An earlier download';
  if (report.state === 'recorded' && report.result.outcome === 'failed' && report.result.slot_returned === true)
    return {text:`${subject} did not finish, so it did not count.${left}`,support:false};
  if (report.state === 'recorded' && report.result.outcome === 'failed' && report.result.code === 'FAILED_DOWNLOAD_RETURN_LIMIT_REACHED')
    return {text:`${subject} did not finish, but it still counts: this purchase has reached the limit of unfinished downloads that are given back automatically. Contact support for help getting your files.${left}`,support:true};
  return which === 'this' && remaining !== null ? {text:remainingText(remaining),support:false} : null;
}
export default function WorkspaceDownload({orderId,deliveryAccessState,requestGrant=requestWorkspaceDownload}: {
  orderId:string;deliveryAccessState?:string|null;requestGrant?: (orderId:string,signal:AbortSignal,requestId?:string) => Promise<DownloadBundle>;
}) {
  const [supported,setSupported]=useState<boolean|null>(null);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const [notes,setNotes]=useState<CountNote[]>([]);
  const [retry,setRetry]=useState(false);
  const attempt=useRef(0);
  const mounted=useRef(true);
  const controller=useRef<AbortController|null>(null);
  const working=useRef(false);
  const pendingStart=useRef<string|null>(null);
  const pendingUrls=useRef(new Map<number,string>());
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
      if (mounted.current && attempt.current === 0) setNotes(earlier ? [earlier] : []);
    });
  },[orderId]);
  const download=async () => {
    if (working.current || !allowed) return;
    const picker=(window as PickerWindow).showDirectoryPicker;
    working.current=true;setBusy(true);setError('');setNotes([]);setRetry(false);
    const mine=++attempt.current;
    let tracker:DownloadTracker|null=null;
    // A notice of the step before the grant that the buyer must act on (contact support).
    let earlierNote:CountNote|null=null;
    let earlierRunning=false;
    setMessage(picker ? 'Choose a folder inside Downloads, or create one in the folder picker.' : 'Checking access to your purchase…');
    const operation=new AbortController();controller.current=operation;
    operation.signal.addEventListener('abort',revokePendingUrls,{once:true});
    let choosingFolder=Boolean(picker);
    try {
      // The picker runs directly in the click gesture, before any network await.
      const directory=picker ? await picker.call(window,{mode:'readwrite'}) : null;
      choosingFolder=false;
      operation.signal.throwIfAborted();
      setMessage('Checking access to your purchase…');
      // Unsent reports of this order go first, so a failed download is given back before this one asks.
      const step=await Promise.race([takeEarlierDownloadNotice(orderId).then(report => ({report})),
        new Promise<null>(resolve => setTimeout(resolve,10000,null))]);
      // Not answered in time: the notice stays for the next visit to the panel.
      earlierRunning=step === null;
      const earlier=step ? countNote(step.report,'earlier') : null;
      if (earlier?.support) { earlierNote=earlier;if (mounted.current) setNotes([earlier]); }
      operation.signal.throwIfAborted();
      pendingStart.current ??= crypto.randomUUID();
      const bundle=validateWorkspaceDownload(await requestGrant(orderId,operation.signal,pendingStart.current));
      // The next start, also after this session fails, uses a new request ID.
      pendingStart.current=null;
      tracker=await trackWorkspaceDownload(orderId,bundle.session_id);
      operation.signal.throwIfAborted();
      const progress=(file:string,bytes:number,size:number,fileNumber:number) => {
        if (mounted.current) setMessage(`File ${fileNumber.toLocaleString()} of ${bundle.files.length.toLocaleString()} — downloading ${file}: ${bytes.toLocaleString()} of ${size.toLocaleString()} bytes`);
      };
      const loadGrant=(entry:DownloadBundle['files'][number]) => requestWorkspaceFile(orderId,bundle.session_id,entry.index,operation.signal,seconds => {
        if (mounted.current) setMessage(seconds === null
          ? `Resuming file ${(entry.index+1).toLocaleString()} of ${bundle.files.length.toLocaleString()}…`
          : `File ${(entry.index+1).toLocaleString()} of ${bundle.files.length.toLocaleString()}: delivery is busy. Retrying in ${seconds} seconds. Your completed files are saved.`);
      });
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
          }));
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
        // The last file's save was handed to the browser.
        void tracker.finish('completed');
        if (mounted.current) setMessage(`Saved ${bundle.files.length} file${bundle.files.length === 1 ? '' : 's'} to your browser’s Downloads location. ${bundle.downloads_remaining} download${bundle.downloads_remaining === 1 ? '' : 's'} remaining.`);
      }
    } catch (failure) {
      // Any end after the grant other than every file saved, cancel included, is a failure.
      if (tracker) void tracker.finish('failed').then(result => {
        const own=countNote(result,'this');
        if (mounted.current && attempt.current === mine) setNotes([earlierNote,own].filter((item):item is CountNote => item !== null));
      });
      // A refused start (for example a returned session's request ID) never retries that ID.
      const refusedStart=!tracker && axios.isAxiosError(failure) && failure.response?.status === 409;
      if (refusedStart) pendingStart.current=null;
      const startCode=refusedStart ? ((failure.response?.data as {detail?:{code?:unknown}}|undefined)?.detail?.code) : undefined;
      if (mounted.current) {
        setMessage('');
        if (operation.signal.aborted || (choosingFolder && failure instanceof DOMException && failure.name === 'AbortError')) setMessage(`Download cancelled. Any completed files remain in ${picker ? 'your selected folder' : 'your Downloads location'}.`);
        else if (failure instanceof WorkspaceDownloadError && failure.code === 'file_changed') setError('The seller’s file has changed since approval. Contact the seller before downloading it again.');
        else if (failure instanceof WorkspaceDownloadError && failure.code === 'memory') setError('This file is too large for your browser to hold in memory. Use Chrome, Edge, or another browser that can save to a folder to download large files.');
        // The server closed that session after its failed report; the next press starts a new one.
        else if (startCode === 'DOWNLOAD_SESSION_RETURNED') setError('That download was closed because it did not finish. Start a new download.');
        // The grant was asked while an earlier download's report was still on its way; once it lands, the next press may work.
        else if (earlierRunning && axios.isAxiosError(failure) && failure.response?.status === 403) {
          setError('An earlier download of this purchase is still being checked, so a new one could not start yet. Try again in a moment.');setRetry(true);
        }
        else if (axios.isAxiosError(failure) && [403,404].includes(failure.response?.status ?? 0)) setError('This purchase does not currently include download access. Check your order details, or contact support for help.');
        else setError(`The download could not be completed. Any completed files remain in ${picker ? 'your selected folder' : 'your Downloads location'}. Check your purchase before trying again.`);
      }
    } finally { working.current=false;if (mounted.current) setBusy(false); }
  };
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
    <div className="flex gap-3"><button type="button" onClick={download} disabled={busy || supported === null} className="rounded-lg bg-indigo-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Downloading…' : supported === false ? 'Download files' : 'Choose folder and download'}</button>
    {busy && <button type="button" onClick={() => controller.current?.abort()} className="rounded-lg border border-gray-300 px-4 py-2 text-sm">Cancel download</button>}</div>
    {message && <p role="status" className="break-all text-sm text-gray-700">{message}</p>}
    {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    {retry && !busy && <button type="button" onClick={download} className="rounded-lg border border-gray-300 px-4 py-2 text-sm">Try again</button>}
    {notes.map(note => <p key={note.text} role="status" data-download-count-note className="text-sm text-gray-900">{note.text}{note.support && <> <a href="/support" className="text-indigo-700 underline">Contact support</a></>}</p>)}
  </section>;
}
