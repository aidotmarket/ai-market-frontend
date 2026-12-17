'use client';
import {DescribeListingAction} from './GuidedListingFlow';
import {listingDraftError,sampleAmendmentError,sampleAmendmentErrorCode,LIVE_SAMPLE_UNCHANGED_MESSAGE,SAMPLE_DRAFT_COPY_REMOVED_MESSAGE} from '@/lib/listing-action-error';
import {authorityCode} from '@/lib/vectoraizHandoff';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import {StartAnotherListingAction,useListingFlow} from './GuidedListingFlow';
import {MAX_SELECTION_FILES,FolderRequestError,FolderSelectionError,mergeSelection,resolveFolder} from './folderSelection';
import type { SourceRead } from '@/api/sellerListingSource';
import { authSessionOwner, isAuthSessionOwner } from '@/lib/auth-session-owner';
import {assertCurrentSampleSource,readSampleAttempt,writeSampleAttempt,SampleSelectionUnverified,SampleSourceChanged,type SampleSelectionBinding} from './sampleSelectionBinding';
import {isSignableLicenseSelection,type LicenseSelection} from '@/api/listingLicenses';
import {sameLicenseSelection} from '@/api/sellerListingReview';
import SellerLicenseSelection,{type IdentityState} from './SellerLicenseSelection';
import {
  cancelWorkspaceProfileJob, createIdempotencyKey, getWorkspaceProfileEvidence,
  listWorkspaceObjects, listWorkspaceProfileJobs,
  SAMPLE_MAX_FILE_BYTES,SAMPLE_MAX_FILES,SAMPLE_MAX_TOTAL_BYTES,uploadWorkspaceSample,
  type SellerWorkspaceConnection, type WorkspaceObject,
  type SampleLimits,type WorkspaceProfileEvidence, type WorkspaceProfileJob,
} from '@/api/sellerWorkspace';

const buttonClass = 'rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3F51B5] disabled:cursor-not-allowed disabled:opacity-50';
const objectIdentity = (object: WorkspaceObject) => JSON.stringify([object.key, object.version_id, object.etag, object.size]);
export const objectFormatLabel=(object:WorkspaceObject)=>object.format_candidate==='unknown'
  ? /\.(md|markdown|txt|pdf|rtf)$/i.test(object.key)?'Document':'Other file'
  : object.format_candidate;
const DEFAULT_LIMITS:SampleLimits={max_files:SAMPLE_MAX_FILES,max_file_bytes:SAMPLE_MAX_FILE_BYTES,max_total_bytes:SAMPLE_MAX_TOTAL_BYTES};

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return 'Unknown';
  if (bytes < 1024) return `${bytes} B`;
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 4);
  return `${(bytes / 1024 ** exponent).toLocaleString('en', { maximumFractionDigits: 1 })} ${['B', 'KB', 'MB', 'GB', 'TB'][exponent]}`;
}

export function WorkspaceNotice({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="rounded-xl border border-gray-200 bg-white p-6 sm:p-8"><h2 className="text-lg font-semibold text-gray-900">{title}</h2><div className="mt-2 max-w-2xl text-sm leading-6 text-gray-600">{children}</div></div>;
}

type SaveSelection = (connection: SellerWorkspaceConnection, objects: WorkspaceObject[]) => Promise<void|boolean>;
type SaveSampleSelection=(indices:number[],targetId?:string,binding?:SampleSelectionBinding)=>Promise<void>;
export function WorkspaceData({ connections, enabled, savedSource, onSaveSelection, saving = false,
  draftId,sampleBinding,onReloadSampleDraft,sampleFilesAvailable=false,initialSampleIndices=[],onSaveSampleSelection,onVisibleSampleSelectionChange,sampleLimits=DEFAULT_LIMITS,
  licenseSelection,onLicenseSelectionChange,onSaveLicenseSelection,licenseSaving=false,licenseSaveMessage='',licenseDraftAvailable=true,licenseDraftLoaded=true,licenseDraftError=false,onRetryLicenseDraft,licenseSelectionSaved }: { connections: SellerWorkspaceConnection[]; enabled: boolean; savedSource?: SourceRead | null; onSaveSelection?: SaveSelection; saving?: boolean;
  draftId?:string;sampleBinding?:SampleSelectionBinding;onReloadSampleDraft?:()=>Promise<void>;sampleFilesAvailable?:boolean;initialSampleIndices?:number[];onSaveSampleSelection?:SaveSampleSelection;onVisibleSampleSelectionChange?:(indices:number[]|null,unresolved?:boolean)=>void;sampleLimits?:SampleLimits;
  licenseSelection?:LicenseSelection;onLicenseSelectionChange?:(value:LicenseSelection)=>void;onSaveLicenseSelection?:()=>Promise<void>;licenseSaving?:boolean;licenseSaveMessage?:string;licenseDraftAvailable?:boolean;licenseDraftLoaded?:boolean;licenseDraftError?:boolean;onRetryLicenseDraft?:()=>void;licenseSelectionSaved?:LicenseSelection }) {
  const flow = useListingFlow();
  const describeAction = flow ? <button type="button" className={buttonClass} onClick={()=>flow.navigate('listing')}>Describe and price</button> : <DescribeListingAction/>;
  const verified = connections.filter((connection) => connection.status === 'verified');
  const [sampleOperationBusy,setSampleOperationBusy]=useState(false);
  const [selectedId, setSelectedId] = useState(savedSource?.content.connection_id ?? '');
  const [legalIdentityState,setLegalIdentityState]=useState<IdentityState>({kind:'checking'});
  const [legalIdentityDirty,setLegalIdentityDirty]=useState(false);
  const identityKnown=legalIdentityState.kind==='known';
  const selected = verified.find((connection) => connection.id === selectedId) ?? verified[0];
  if (!enabled) return <WorkspaceNotice title="Choose another way to prepare your listing">Your storage connections are saved, but browsing is not enabled for this account yet. Use Describe and price to prepare your listing. {describeAction}</WorkspaceNotice>;
  if (!selected) return <WorkspaceNotice title="Connect storage to see your data">Add and verify an AWS connection in Connect your storage. Only files inside the folder or bucket you authorize will be available here.</WorkspaceNotice>;
  return (
    <section className="space-y-5" aria-label="Choose your files">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div><h2 className="text-xl font-semibold text-gray-900">Choose your files</h2><p className="mt-1 text-sm text-gray-600">Browse file names, formats, and sizes in your connected folder or bucket. File contents stay in your cloud account.</p></div>
        <label className="text-sm font-medium text-gray-700">Storage connection
          <select disabled={saving||sampleOperationBusy} value={selected.id} onChange={(event) => setSelectedId(event.target.value)} className="mt-1 block w-full max-w-sm rounded-lg border border-gray-300 bg-white px-3 py-2 disabled:opacity-50">
            {verified.map((connection) => <option key={connection.id} value={connection.id}>{connection.bucket} / {connection.scope === 'whole_bucket' ? 'Whole bucket' : connection.prefix}</option>)}
          </select>
        </label>
      </div>
      {savedSource && (!savedSource.connection_current || !verified.some(item => item.id === savedSource.content.connection_id && item.version === savedSource.content.connection_version)) && <p role="alert" className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">The connection for your saved selection has changed. Choose files from a current connection and save them again.</p>}
      <ObjectBrowser key={`${selected.id}:${selected.version}`} connection={selected} onSaveSelection={onSaveSelection} initialSelection={savedSource?.connection_current && savedSource.content.connection_id === selected.id && savedSource.content.connection_version === selected.version ? savedSource.content.objects.map(item => ({...item, last_modified: '', format_candidate: 'unknown'})) : undefined}
        sourceVersion={savedSource?.version} draftId={draftId}
        sampleBinding={selected.id===sampleBinding?.source.content.connection_id?sampleBinding:undefined}
        onReloadSampleDraft={onReloadSampleDraft} onSampleBusyChange={setSampleOperationBusy} sampleFilesAvailable={sampleFilesAvailable} initialSampleIndices={initialSampleIndices}
        onSaveSampleSelection={onSaveSampleSelection} onVisibleSampleSelectionChange={onVisibleSampleSelectionChange} sampleLimits={sampleLimits} />
      {licenseSelection && onLicenseSelectionChange && <div className="space-y-3">{!licenseDraftAvailable?<p role="status" className="text-sm text-amber-900">Licence choices need a saved listing draft. Open Describe and price to save your draft, then return here. {describeAction}</p>:<>{licenseDraftLoaded&&<SellerLicenseSelection value={licenseSelection} onChange={onLicenseSelectionChange} disabled={licenseSaving} onIdentityStateChange={setLegalIdentityState} onLegalDirtyChange={setLegalIdentityDirty} legalIdentityEnabled />}
        {licenseDraftLoaded&&!identityKnown&&<p role="status" className="text-sm text-amber-900">Licence choice is not saved because your legal identity is not confirmed. Save your legal name and country or retry the check before saving or publishing.</p>}
        {licenseDraftLoaded&&identityKnown&&legalIdentityDirty&&<p role="status" className="text-sm text-amber-900">Save your legal name and country first</p>}
        {!isSignableLicenseSelection(licenseSelection)&&<p role="status" className="text-sm text-amber-900">Licence choice incomplete. Add the signer and tick the confirmation box before saving the choice.</p>}
        {!licenseDraftLoaded && (licenseDraftError?<p role="alert" className="text-sm text-red-800">Your saved draft could not be loaded. <button type="button" className="underline" onClick={onRetryLicenseDraft}>Try loading draft again</button></p>:<p role="status" className="text-sm text-gray-600">Loading your saved draft…</p>)}
        {licenseSaveMessage&&!(licenseSaveMessage==='Licence choice saved.'&&licenseDraftLoaded&&isSignableLicenseSelection(licenseSelection)&&sameLicenseSelection(licenseSelection,licenseSelectionSaved))&&<p role={licenseSaveMessage==='Licence choice saved.'?'status':'alert'} className="text-sm text-gray-700">{licenseSaveMessage}</p>}
        {licenseDraftLoaded&&isSignableLicenseSelection(licenseSelection)&&sameLicenseSelection(licenseSelection,licenseSelectionSaved)&&<p role="status" className="text-sm text-green-800">Licence choice saved to your account.</p>}
        {onSaveLicenseSelection && !sameLicenseSelection(licenseSelection,licenseSelectionSaved) && <button type="button" disabled={licenseSaving||!identityKnown||legalIdentityDirty||!licenseDraftLoaded||!isSignableLicenseSelection(licenseSelection)} onClick={()=>void onSaveLicenseSelection()} className={buttonClass}>{licenseSaving?'Saving licence choice…':'Save licence choice'}</button>}</>}</div>}
    </section>
  );
}

type SampleRow={progress:number;uploaded:boolean;error:string|null;uncertain?:boolean};
// Pinned to backend app/services/seller_sample_upload.py and seller_workspace.py at ba3889064106cd2c4c815a69a25ba7b9bbb3b3d4.
export const SAMPLE_REFUSALS:Record<string,string>={
  'Sample source not found':'The saved file selection could not be found. Save the current selection and try again.',
  'invalid sample basename':'This file name cannot be used for a public sample. Choose a file with a simple name and upload it again.',
  'out of range':'This file is no longer in the saved selection. Choose and save your current files, then upload the sample again.',
  'sample size mismatch':'The uploaded file must have exactly the saved file size. Choose the same file you saved in your selection.',
  SAMPLE_MAX_FILE_BYTES:'This file is larger than the per-file sample limit. Choose a smaller file, or continue without a sample.',
  'sample is immutable':'This sample is already approved or published and cannot be replaced. Start another listing to offer different files.',
  'upload already in progress':'An upload for this sample is already in progress. Wait for it to finish before uploading again.',
  'sample upload already in progress':'An upload for this sample is already in progress. Wait for it to finish before uploading again.',
  SAMPLE_MAX_FILES:'The listing already has the maximum number of sample files. Remove a sample choice before adding another.',
  SAMPLE_MAX_TOTAL_BYTES:'The selected samples exceed the total sample size limit. Choose fewer or smaller sample files.',
  SAMPLE_SELLER_QUOTA_BYTES:'Your sample storage limit has been reached. Continue without a sample, or contact support for help.',
  'sample upload generation expired':'This upload was replaced or expired before it completed. Choose the file again to restart the upload.',
  SAMPLE_UPLOAD_TIMEOUT_S:'The sample upload took too long. Check your connection and upload the file again.',
  sample_store_unavailable:'We could not save your sample right now. Upload it again, or continue without a sample.',
  sample_upload_refused:'This repeated upload was previously refused. Start the upload again.',
  sample_index_out_of_range:'This file is no longer in the saved selection. Choose and save your current files, then upload the sample again.',
  sample_size_out_of_range:'This file is larger than the per-file sample limit. Choose a smaller file, or continue without a sample.',
  SAMPLE_UPLOAD_RATE:'Too many sample uploads were started. Please wait and try again.',
};
const EARLIER_SAMPLE_REMOVED_SUFFIX = '. The earlier sample file was removed.';

export function sampleUploadRefusal(detail:unknown) {
  const raw=typeof detail==='string'?detail:'';
  const removed = raw.endsWith(EARLIER_SAMPLE_REMOVED_SUFFIX);
  const reason = removed ? raw.slice(0, -EARLIER_SAMPLE_REMOVED_SUFFIX.length) : raw;
  const bound = reason.match(/^(SAMPLE_[A-Z_]+)/)?.[1];
  const indexed = reason.match(/^index \d+: (.+)$/)?.[1];
  const key = bound ?? indexed ?? reason;
  const recognized = Object.hasOwn(SAMPLE_REFUSALS, key);
  const code = recognized ? key : 'sample_upload_refused';
  const copy = removed && key === 'sample_upload_refused' ? 'This repeated upload was previously refused.'
    : recognized ? SAMPLE_REFUSALS[key] : 'The sample upload was refused. Check the saved file and try again.';
  const disabled = reason === 'Not Found' || reason.toLowerCase() === 'sample_amendment_disabled';
  return {code, copy, removed, disabled};
}

type AmendmentSampleControls = {
  draftId: string;
  onBusyChange: (busy: boolean) => void;
  onSelectExisting: (indices: number[]) => Promise<void>;
  onUploaded: (index: number) => Promise<void>;
  onUploadNeedsReload: (index: number) => void;
  onSourceChanged: () => void;
  onDisabled: (draftCopyRemoved?: boolean) => void;
};

export function FrozenWorkspaceSampleSelection({connection, source, indices, uploadedIndices, onSave, onVisibleChange, controls}: {
  connection: SellerWorkspaceConnection;
  source: SourceRead;
  indices: number[];
  uploadedIndices: number[];
  onSave: SaveSampleSelection;
  onVisibleChange: (indices: number[] | null) => void;
  controls: AmendmentSampleControls;
}) {
  const objects = useMemo<WorkspaceObject[]>(() =>
    source.content.objects.map(item => ({...item, last_modified: '', format_candidate: 'unknown'})), [source]);
  const initialIndices = useRef(indices);
  return <ObjectBrowser connection={connection} initialSelection={objects} sourceVersion={source.version}
    sampleFilesAvailable initialSampleIndices={initialIndices.current} initialUploadedIndices={uploadedIndices} onSaveSampleSelection={onSave}
    onVisibleSampleSelectionChange={onVisibleChange} sampleLimits={DEFAULT_LIMITS} amendment={controls} />;
}

function ObjectBrowser({ connection, initialSelection, onSaveSelection,sourceVersion,draftId,sampleBinding,onReloadSampleDraft,onSampleBusyChange,sampleFilesAvailable,initialSampleIndices,
  onSaveSampleSelection,onVisibleSampleSelectionChange,sampleLimits,amendment,initialUploadedIndices }: { connection: SellerWorkspaceConnection; initialSelection?: WorkspaceObject[]; onSaveSelection?: SaveSelection;
  sourceVersion?:number;draftId?:string;sampleBinding?:SampleSelectionBinding;onReloadSampleDraft?:()=>Promise<void>;onSampleBusyChange?:(busy:boolean)=>void;sampleFilesAvailable:boolean;initialSampleIndices:number[];initialUploadedIndices?:number[];onSaveSampleSelection?:SaveSampleSelection;onVisibleSampleSelectionChange?:(indices:number[]|null,unresolved?:boolean)=>void;sampleLimits:SampleLimits;amendment?:AmendmentSampleControls }) {
  const flow=useListingFlow();
  const initial = useRef(initialSelection ?? []);
  const [savedSelection, setSavedSelection] = useState(JSON.stringify((initialSelection ?? []).map(objectIdentity)));
  const [savingSelection, setSavingSelection] = useState(false);
  const saving = useRef(false);
  const [confirmation,setConfirmation]=useState<string|null>(null);
  const [selectedFolders,setSelectedFolders]=useState<string[]>([]);
  const [resolving,setResolving]=useState(false);
  const resolvingRef=useRef(false);
  const [scanWaiting,setScanWaiting]=useState(false);
  const [scanProgress,setScanProgress]=useState({files:0,bytes:0});
  const [selectionPage,setSelectionPage]=useState(0);
  const [alreadyPublished,setAlreadyPublished]=useState(false);
  const [reloadRequired,setReloadRequired]=useState(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [objects, setObjects] = useState<WorkspaceObject[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<WorkspaceObject[]>(initial.current);
  const [retry, setRetry] = useState(0);
  const mounted = useRef(true);
  const pending = useRef(false);
  const sampleEnabled=sampleFilesAvailable && sourceVersion!==undefined && !!initialSelection && !!onSaveSampleSelection;
  const sampleIndexByIdentity=useMemo(()=>new Map((initialSelection??[]).map((item,index)=>[objectIdentity(item),index])),[initialSelection]);
  const [restoredAttempt] = useState(() => readSampleAttempt(sampleBinding));
  const [sampleIndices,setSampleIndices]=useState<number[]>(()=>[...new Set([
    ...initialSampleIndices, ...(restoredAttempt===null?[]:[restoredAttempt]),
  ])].filter(index=>index>=0&&index<(initialSelection?.length??0)).sort((a,b)=>a-b));
  const sampleIndicesRef=useRef(sampleIndices);
  const initialSampleSignature=JSON.stringify(initialSampleIndices);
  const initialSelectionLength=initialSelection?.length??0;
  const [sampleRows,setSampleRows]=useState<Record<number,SampleRow>>(()=>Object.fromEntries(
    (initialUploadedIndices??[])
      .map(index=>[index,{progress:100,uploaded:true,error:null}])));
  const sampleRowsRef=useRef(sampleRows);
  const confirmedSampleIndices=useRef(initialSampleIndices);
  const unconfirmedSampleIndex=useRef<number|null>(restoredAttempt);
  const [sampleOperation,setSampleOperation]=useState<{index:number;phase:'uploading'|'saving'}|null>(null);
  const sourceVersionRef=useRef(sourceVersion);
  const saveSampleSelectionRef=useRef(onSaveSampleSelection);
  const [sampleBusy,setSampleBusy]=useState(false);
  const sampleBusyRef=useRef(false);
  const frozen=!!amendment;
  const [sampleAlreadyPublished,setSampleAlreadyPublished]=useState(false);
  const [sampleError,setSampleError]=useState<string|null>(null);
  const [sampleSaveDeferred, setSampleSaveDeferred] = useState(false);
  // Synchronize the sample choices and their event-facing refs before the controls can receive input.
  useLayoutEffect(()=>{sampleIndicesRef.current=sampleIndices;},[sampleIndices]);
  useLayoutEffect(()=>{sampleRowsRef.current=sampleRows;},[sampleRows]);
  useLayoutEffect(()=>{saveSampleSelectionRef.current=onSaveSampleSelection;},[onSaveSampleSelection]);
  useLayoutEffect(() => {
    if (!frozen) return;
    setSampleRows(rows => {
      const verified = initialUploadedIndices?.filter(index => !rows[index]?.uploaded) ?? [];
      if (!verified.length) return rows;
      return {...rows, ...Object.fromEntries(verified.map(index => [index, {progress: 100, uploaded: true, error: null}]))};
    });
  }, [frozen, initialUploadedIndices]);
  useLayoutEffect(()=>{
    const next=(JSON.parse(initialSampleSignature) as number[]).filter(index=>index>=0&&index<initialSelectionLength);
    const staged=frozen?[]:sampleIndicesRef.current.filter(index=>
      index===unconfirmedSampleIndex.current||!confirmedSampleIndices.current.includes(index));
    confirmedSampleIndices.current=next;
    const visible=[...new Set([...next,...staged])].sort((a,b)=>a-b);
    sampleIndicesRef.current=visible;
    setSampleIndices(visible);
  },[initialSampleSignature,initialSelectionLength,frozen]);
  useLayoutEffect(()=>{
    const previous=sourceVersionRef.current;sourceVersionRef.current=sourceVersion;
    if(previous===undefined||sourceVersion===undefined||previous===sourceVersion)return;
    unconfirmedSampleIndex.current=null;
    const saved=sampleBinding?(JSON.parse(initialSampleSignature) as number[]).filter(index=>index>=0&&index<initialSelectionLength):[];
    confirmedSampleIndices.current=saved;sampleIndicesRef.current=saved;sampleRowsRef.current={};setSampleIndices(saved);setSampleRows({});setSampleError(null);setSampleOperation(null);
  },[sourceVersion,initialSampleSignature,initialSelectionLength,sampleBinding]);
  const selectionReady = !amendment || sampleIndices.every(index => sampleRows[index]?.uploaded);
  const sampleUnresolved=!!sampleBinding&&(sampleBusy||unconfirmedSampleIndex.current!==null);
  useLayoutEffect(() => {
    onVisibleSampleSelectionChange?.(selectionReady ? sampleIndices : null, sampleUnresolved);
    return () => onVisibleSampleSelectionChange?.(null);
  }, [sampleIndices, selectionReady, sampleUnresolved, onVisibleSampleSelectionChange]);

  useEffect(()=>()=>onSampleBusyChange?.(false),[onSampleBusyChange]);

  useEffect(() => {
    let cancelled = false;
    mounted.current = true;
    if (frozen) {
      setLoading(false);
      return () => { mounted.current = false; };
    }
    setLoading(true);
    setError(false);
    setObjects([]);
    setCursor(null);
    listWorkspaceObjects(connection.id, connection.prefix ?? '')
      .then((result) => { if (!cancelled) { setObjects(result.objects); setCursor(result.next_cursor); } })
      .catch(() => { if (!cancelled) setError(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; mounted.current = false; };
  }, [connection.id, connection.prefix, retry, frozen]);

  const loadMore = async () => {
    if (!cursor || pending.current) return;
    pending.current = true;
    setLoading(true);
    setError(false);
    try {
      const result = await listWorkspaceObjects(connection.id, connection.prefix ?? '', cursor);
      if (mounted.current) {
        setObjects((current) => {
          const unique = new Map(current.map((object) => [JSON.stringify([object.key, object.version_id]), object]));
          result.objects.forEach((object) => unique.set(JSON.stringify([object.key, object.version_id]), object));
          return [...unique.values()];
        });
        setCursor(result.next_cursor);
      }
    } catch { if (mounted.current) setError(true); }
    finally { pending.current = false; if (mounted.current) setLoading(false); }
  };
  const selectionSnapshot = useMemo(()=>JSON.stringify(selected.map(objectIdentity)),[selected]);
  const selectedIdentities=useMemo(()=>new Set(selected.map(objectIdentity)),[selected]);
  const selectionBytes=useMemo(()=>selected.reduce((sum,item)=>sum+item.size,0),[selected]);
  useEffect(()=>setSelectionPage(0),[selected]);
  const flowRef=useRef(flow);flowRef.current=flow;
  useEffect(()=>{if(!frozen)flowRef.current?.setFilesDirty(selectionSnapshot!==savedSelection);},[selectionSnapshot,savedSelection,frozen]);
  const saveSelection = async (movingOn = false) => {
    if (!onSaveSelection || saving.current || (!!sampleBinding && sampleBusyRef.current) || resolvingRef.current || selected.length === 0 || (!movingOn && confirmation !== selectionSnapshot)) return false;
    saving.current = true; setSavingSelection(true); setSelectionError(null);
    const submitted = selectionSnapshot;
    try {
      const complete=await onSaveSelection(connection, [...selected]);
      if (mounted.current) {setSavedSelection(submitted);setConfirmation(null);}
      if(complete===false){setSelectionError('Your files were saved, but your sample choice could not be saved. Finish or clear the sample choice before continuing.');return false;}
      return true;
    } catch (error) {
      setReloadRequired(authorityCode(error)==='CURRENT_DRAFT_CHANGED');
      const draftFailure=listingDraftError(error);setAlreadyPublished(draftFailure?.alreadyPublished??false);
      if (mounted.current) setSelectionError(draftFailure?.message??(axios.isAxiosError(error) && error.response?.status === 409
        ? 'The files, connection or saved selection changed. Your choices are still here. Reload the Workspace and choose the current files before saving again.'
        : 'Saving could not be confirmed. Your choices are still here. Try saving again.'));
    } finally { saving.current = false; if (mounted.current) setSavingSelection(false); }
  };
  const folderChoices=[...new Set(objects.flatMap(object=>{
    const root=connection.scope === 'whole_bucket' ? '' : (connection.prefix??'').replace(/\/+$/,'')+'/';
    const relative=object.key.slice(root.length).split('/');
    return relative.slice(0,-1).map((_,index)=>root+relative.slice(0,index+1).join('/')+'/');
  }))].sort();
  const selectFolder=async (prefix:string)=>{
    if(resolvingRef.current || saving.current)return;
    resolvingRef.current=true;setResolving(true);setScanProgress({files:0,bytes:0});setSelectionError(null);setConfirmation(null);
    try{
      const contents=await resolveFolder(connection.id,prefix,(id,folder,cursor)=>listWorkspaceObjects(id,folder,cursor,1000),{onRateLimit:waiting=>{if(mounted.current)setScanWaiting(waiting);},onProgress:progress=>{if(mounted.current)setScanProgress(progress);},cancelled:()=>!mounted.current});
      if(!mounted.current)return;
      if(!contents.length)throw new FolderSelectionError('No files were found in this folder.');
      const combined=mergeSelection(selected,contents);
      setSelected(combined);setSelectedFolders(current=>[...new Set([...current,prefix === '' ? 'Whole bucket' : prefix])]);
    }catch(failure){if(mounted.current)setSelectionError(failure instanceof FolderRequestError?`We couldn't read your storage after checking ${failure.progress.files.toLocaleString('en')} files (${formatBytes(failure.progress.bytes)}): ${failure.message}. No partial folder has been added. Try again.`:failure instanceof FolderSelectionError?failure.message:'The entire folder could not be checked. No partial folder has been added. Try again.');}
    finally{resolvingRef.current=false;if(mounted.current)setResolving(false);}
  };
  const matching = (frozen ? initialSelection ?? [] : objects).filter(object => object.key.toLowerCase().includes(query.toLowerCase()));
  const filtered = frozen ? matching.slice(selectionPage * 50, (selectionPage + 1) * 50) : matching;
  const toggleSelection = (object: WorkspaceObject) => {
    setConfirmation(null);setSelectedFolders([]);
    setSelected((current) => current.some((item) => objectIdentity(item) === objectIdentity(object))
      ? current.filter((item) => objectIdentity(item) !== objectIdentity(object))
      : current.length < MAX_SELECTION_FILES ? [...current, object] : current);
  };
  const rollbackSampleIndices=()=>{const confirmed=[...confirmedSampleIndices.current];sampleIndicesRef.current=confirmed;setSampleIndices(confirmed);if (!frozen) setSampleRows(rows=>Object.fromEntries(Object.entries(rows).filter(([index])=>confirmed.includes(Number(index)))));};
  const invalidateSampleUploads = () => {
    sampleRowsRef.current = {};
    setSampleRows(sampleRowsRef.current);
  };
  const saveSampleIndices=async(indices:number[],afterUpload=false,removedIndex?:number)=>{
    const epoch=sourceVersionRef.current;
    const owner=authSessionOwner();
    const isCurrent=()=>mounted.current&&isAuthSessionOwner(owner)&&sourceVersionRef.current===epoch;
    const save=saveSampleSelectionRef.current;if(!save)return;
    setSampleError(null);
    try {
      if(sampleBinding)await save(indices,undefined,sampleBinding);
      else if(draftId&&!amendment)await save(indices,draftId);
      else await save(indices);
      if(!isCurrent())return false;
      if(amendment||sampleBinding)confirmedSampleIndices.current=indices;
      setSampleSaveDeferred(false);
      return true;
    }
    catch (failure) {
      if (isCurrent()) {
        if (failure instanceof SampleSourceChanged) invalidateSampleUploads();
        const code = sampleAmendmentErrorCode(failure);
        // The draft endpoint uses the same conflict response for an unresolved
        // set and a concurrent edit. Keep the local choices, with review
        // blocked until the server accepts the complete set.
        if (amendment && axios.isAxiosError(failure) && failure.response?.status === 409 &&
            (code === 'draft changed. reload the saved draft before saving again.' ||
              code === 'draft_conflict' || code === 'sample_selection_changed') &&
            indices.some(index => !sampleRowsRef.current[index]?.uploaded)) {
          setSampleSaveDeferred(true);
          return;
        }
        const draftFailure = listingDraftError(failure);
        const fallback = amendment
          ? 'Your sample choice could not be saved. Your last saved choice was restored and the uploaded copy remains private. Choose the sample again to retry.'
          : afterUpload
            ? 'Your sample choice could not be saved. Select the sample if needed, then upload the local copy again to retry.'
            : 'Your sample choice could not be saved. Your last saved choice was restored. Clear the checkbox again to retry.';
        setSampleAlreadyPublished(!amendment && (draftFailure?.alreadyPublished ?? false));
        const restoreIndex=frozen?undefined:removedIndex??(sampleBinding?unconfirmedSampleIndex.current:undefined);
        if(restoreIndex!=null){
          const visible=[...new Set([...sampleIndicesRef.current,restoreIndex])].sort((a,b)=>a-b);
          sampleIndicesRef.current=visible;
          setSampleIndices(visible);
        }else if(!sampleBinding)rollbackSampleIndices();
        setSampleError(amendment ? sampleAmendmentError(failure, fallback) :
          draftFailure?.message ?? (sampleBinding
            ? 'We could not verify the saved sample choice. Reload the current draft or try the sample choice again.'
            : fallback));
        if (sampleAmendmentErrorCode(failure) === 'sample_amendment_disabled') amendment?.onDisabled();
      }
      throw new Error('sample_selection_save_failed');
    }
  };
  const setSampleOperationBusy=(busy:boolean)=>{
    sampleBusyRef.current=busy;
    if (mounted.current) {
      setSampleBusy(busy);
      onSampleBusyChange?.(busy);
      amendment?.onBusyChange(busy);
    }
  };
  const selectExistingSample = async (index: number) => {
    if (!amendment || sampleBusyRef.current || confirmedSampleIndices.current.includes(index) ||
        !sampleIndicesRef.current.includes(index)) return;
    // Validate this file alongside the saved members. Other local choices
    // stay in the editor until the seller explicitly saves them.
    const next = [...confirmedSampleIndices.current, index].sort((a, b) => a - b);
    setSampleOperationBusy(true);
    setSampleError(null);
    try {
      await amendment.onSelectExisting(next);
      if (!mounted.current) return;
      confirmedSampleIndices.current = next;
    } catch (failure) {
      if (!mounted.current) return;
      const code = sampleAmendmentErrorCode(failure);
      const fallback = 'We could not confirm an existing file for this choice. You can upload a local copy. If the draft changed, reload it before saving again.';
      setSampleError(code === 'sample_selection_changed' ? fallback : sampleAmendmentError(failure, fallback));
      if (code === 'sample_amendment_disabled') amendment.onDisabled();
    } finally {
      if (mounted.current) setSampleOperationBusy(false);
    }
  };
  // Keep selected draft indices until the seller explicitly removes them.
  // The backend can verify retained assets even when the owner review cannot
  // resolve a connector proposal as a whole.
  const persistableSampleIndices = (indices: number[], uploadedIndex?: number) => indices.filter(index =>
    index === uploadedIndex || sampleRowsRef.current[index]?.uploaded ||
    confirmedSampleIndices.current.includes(index));
  const saveToggledSampleSelection = (indices: number[], removedIndex?: number) => {
    setSampleOperationBusy(true);
    if(sampleBinding&&removedIndex!==undefined){
      unconfirmedSampleIndex.current=removedIndex;
      writeSampleAttempt(sampleBinding,removedIndex);
      setSampleOperation({index:removedIndex,phase:'saving'});
    }
    void saveSampleIndices(persistableSampleIndices(indices),false,removedIndex)
      .then(saved => {
        if(saved&&removedIndex!==undefined){
          if(!frozen)setSampleRows(({[removedIndex]:_,...rows})=>rows);
          if(unconfirmedSampleIndex.current===removedIndex)unconfirmedSampleIndex.current=null;
          if(sampleBinding)writeSampleAttempt(sampleBinding,null);
        }
      }, () => undefined).finally(() => {
        if(mounted.current)setSampleOperation(null);
        setSampleOperationBusy(false);
      });
  };
  const toggleSample=(index:number)=>{
    if (sampleBusyRef.current || (sampleBinding && saving.current)) return;
    const active=sampleIndicesRef.current.includes(index);
    if(active){
      if (unconfirmedSampleIndex.current !== null && unconfirmedSampleIndex.current !== index) return;
      const next=sampleIndicesRef.current.filter(value=>value!==index);
      sampleIndicesRef.current=next;setSampleIndices(next);
      if(sampleBinding&&unconfirmedSampleIndex.current!==index&&!confirmedSampleIndices.current.includes(index)){
        setSampleError(null);
        return;
      }
      saveToggledSampleSelection(next, index);
      return;
    }
    const item=initialSelection![index];
    let refusal:string|null=null;
    if(sampleIndicesRef.current.length>=sampleLimits.max_files)refusal='SAMPLE_MAX_FILES';
    else if(item.size>sampleLimits.max_file_bytes)refusal='SAMPLE_MAX_FILE_BYTES';
    else if(sampleIndicesRef.current.reduce((sum,value)=>sum+initialSelection![value].size,0)+item.size>sampleLimits.max_total_bytes)refusal='SAMPLE_MAX_TOTAL_BYTES';
    if(refusal){const message=sampleUploadRefusal(refusal);setSampleError(message.copy);return;}
    const next=[...sampleIndicesRef.current,index].sort((a,b)=>a-b);sampleIndicesRef.current=next;
    setSampleError(null);setSampleIndices(next);
    if (amendment && (sampleRowsRef.current[index]?.uploaded || confirmedSampleIndices.current.includes(index))) {
      saveToggledSampleSelection(next);
    } else {
      setSampleRows(rows=>({...rows,[index]:{progress:0,uploaded:false,error:null}}));
    }
  };
  const uploadSample=async(index:number,file:File)=>{
    const uploadEpoch=sourceVersionRef.current;
    if(uploadEpoch===undefined || sampleBusyRef.current || (sampleBinding && saving.current) || !sampleIndicesRef.current.includes(index))return;
    if (unconfirmedSampleIndex.current !== null && unconfirmedSampleIndex.current !== index) return;
    const previouslySaved = !!sampleRowsRef.current[index]?.uploaded;
    const hadUnconfirmedAttempt=unconfirmedSampleIndex.current!==null;
    // Either request can leave a confirmed sample's stored copy uncertain.
    // Only saving this replacement or explicitly removing it can resolve that.
    const owner=authSessionOwner();
    const isCurrent=()=>mounted.current&&isAuthSessionOwner(owner)&&sourceVersionRef.current===uploadEpoch;
    if(!sampleBinding&&!amendment&&confirmedSampleIndices.current.includes(index)){
      unconfirmedSampleIndex.current=index;
    }
    setSampleOperationBusy(true);
    if(!frozen)setSampleOperation({index,phase:'uploading'});
    if (!amendment) setSampleError(null);
    let uploadDispatched = false;
    let uploadConfirmed = false;
    try{
      if(sampleBinding)await assertCurrentSampleSource(sampleBinding);
      if(!isCurrent())return;
      if(sampleBinding){
        unconfirmedSampleIndex.current=index;
        writeSampleAttempt(sampleBinding,index);
      }
      setSampleRows(rows=>({...rows,[index]:{progress:0,uploaded:false,error:null}}));
      uploadDispatched = true;
      const receipt=await uploadWorkspaceSample(connection.id,uploadEpoch,index,file,createIdempotencyKey('sample-upload'),(loaded,total)=>{
        if(isCurrent())setSampleRows(rows=>({...rows,[index]:{...rows[index],progress:total?Math.min(100,Math.round(loaded/total*100)):0}}));
      }, amendment?.draftId ?? draftId);
      if(sampleBinding&&(receipt?.index!==index||receipt.size!==file.size||
        receipt.size!==sampleBinding.source.content.objects[index]?.size||
        !/^[a-f0-9]{64}$/.test(receipt.sha256)||(receipt.binding!=='etag_md5'&&receipt.binding!=='size_only')))
        throw new SampleSelectionUnverified();
      uploadConfirmed = true;
      if(!isCurrent())return;
      await amendment?.onUploaded(index);
      if(!isCurrent())return;
      const markUploaded = () => {
        sampleRowsRef.current={...sampleRowsRef.current,[index]:{progress:100,uploaded:true,error:null}};
        setSampleRows(sampleRowsRef.current);
      };
      if (amendment) markUploaded();
      const persisted=persistableSampleIndices(sampleIndicesRef.current,index).sort((a,b)=>a-b);
      if(!frozen)setSampleOperation({index,phase:'saving'});
      const saved=await saveSampleIndices(persisted,true);
      if (!amendment && saved && isCurrent()) {
        unconfirmedSampleIndex.current = null;
        if(sampleBinding)writeSampleAttempt(sampleBinding,null);
        markUploaded();
      }
    }catch(failure){
      if(!isCurrent())return;
      if(sampleBinding&&!uploadDispatched){
        if (failure instanceof SampleSourceChanged) invalidateSampleUploads();
        setSampleError('Reload the current draft to check your saved files before uploading a sample.');
        return;
      }
      if (failure instanceof Error && failure.message === 'sample_selection_save_failed') {
        if (!amendment) setSampleRows(rows=>rows[index] ? {...rows,[index]:{...rows[index],progress:0}} : rows);
        return;
      }
      const response = axios.isAxiosError(failure) ? failure.response : undefined;
      const detail = response?.data?.detail;
      const refusal = sampleUploadRefusal(detail);
      const removed = !uploadConfirmed && refusal.removed;
      const uploadNotFound = !uploadConfirmed && response?.status === 404;
      if (amendment && uploadNotFound && detail === 'Sample source not found') {
        setSampleOperationBusy(false);
        amendment.onSourceChanged();
        return;
      }
      if (amendment && (sampleAmendmentErrorCode(failure) === 'sample_amendment_disabled' ||
        (uploadNotFound && refusal.disabled))) {
        amendment.onDisabled(removed);
        return;
      }
      if (!amendment && !hadUnconfirmedAttempt && !confirmedSampleIndices.current.includes(index) && !removed && uploadNotFound && detail !== 'Sample source not found') {
        unconfirmedSampleIndex.current=null;
        if(sampleBinding)writeSampleAttempt(sampleBinding,null);
        setSampleError(sampleBinding
          ? 'Sample uploads are not enabled here yet. Clear this sample choice to continue without a sample.'
          : 'Sample uploads are not enabled here yet. Your selected files are saved privately. Continue preparing your listing without a sample.');
        return;
      }
      if (!amendment) {
        const code = typeof detail === 'string' && ['FIRST_PARTY_SESSION_REQUIRED', 'BAD_ORIGIN', 'CSRF_REQUIRED'].includes(detail)
          ? detail : refusal.code;
        console.error('Sample upload failed', {
          status: response?.status,
          code,
          route: '/seller-workspace/listing-source/{connection_id}/{source_version}/samples/{index}',
        });
      }
      const uncertain = (!!sampleBinding||!!amendment&&axios.isAxiosError(failure)) && !uploadConfirmed &&
        (!response || response.status === 408 || response.status >= 500);
      if(sampleBinding&&!hadUnconfirmedAttempt&&!confirmedSampleIndices.current.includes(index)&&
        !removed&&response&&response.status>=400&&response.status<500&&response.status!==408&&response.status!==409){
        unconfirmedSampleIndex.current=null;
        writeSampleAttempt(sampleBinding,null);
      }
      const refreshFailed = !!amendment && uploadConfirmed;
      const needsReload = removed || uncertain || refreshFailed;
      let copy = sampleAmendmentError(failure, refusal.copy);
      if (removed) {
        copy += ` ${SAMPLE_DRAFT_COPY_REMOVED_MESSAGE}${amendment ? ` ${LIVE_SAMPLE_UNCHANGED_MESSAGE}` : ''}`;
      } else if (uncertain) {
        copy = sampleBinding
          ? 'We could not confirm the sample upload. Reload the current draft, retry the upload, or clear this sample choice.'
          : 'We could not confirm the sample upload outcome.';
      } else if (refreshFailed) {
        copy = 'The upload completed, but we could not verify the saved sample draft.';
      }
      if (needsReload && amendment) {
        copy += ' Reload sample draft before continuing.';
        amendment.onUploadNeedsReload(index);
      }
      if(sampleBinding)setSampleError(copy);
      setSampleRows(rows=>({...rows,[index]:{progress:0,uploaded:frozen && previouslySaved && !needsReload,error:copy,uncertain}}));
    } finally {
      if(isCurrent())setSampleOperation(null);
      if(isAuthSessionOwner(owner))setSampleOperationBusy(false);
    }
  };
  const sampleStatus=(index:number)=>{
    if(sampleOperation?.index===index)
      return sampleOperation.phase==='uploading'?'Uploading sample…':'Saving sample choice…';
    if(sampleRows[index]?.error&&!sampleRows[index].uncertain)return 'Sample upload failed. Try again.';
    if(unconfirmedSampleIndex.current===index)return 'Sample outcome unconfirmed. Retry or clear this choice.';
    if(sampleRows[index]?.uploaded)return 'Uploaded and saved for review.';
    if(confirmedSampleIndices.current.includes(index))return 'Sample choice saved. Upload availability unverified.';
    return 'Selected. Upload a local copy to save this sample.';
  };
  const sampleStatusIndices=sampleOperation
    ? [...new Set([...sampleIndices,sampleOperation.index])]
    : sampleIndices;
  const renderSampleControls=(object:WorkspaceObject)=>{
    const index=sampleIndexByIdentity.get(objectIdentity(object));
    if(index===undefined)return <span className="text-xs text-gray-500">Save this object first</span>;
    const row=sampleRows[index];
    const label=`${object.key.split('/').filter(Boolean).at(-1)??`File ${index+1}`} (file ${index+1})`;
    const checked=sampleIndices.includes(index);
    const disabled=sampleBusy||savingSelection||
      (!!sampleBinding&&unconfirmedSampleIndex.current!==null&&unconfirmedSampleIndex.current!==index);
    const uploading=sampleOperation?.index===index&&sampleOperation.phase==='uploading';
    const uploadLabel=unconfirmedSampleIndex.current===index&&!sampleBusy ? 'Retry local upload'
      : row?.uploaded ? (frozen?'Replace sample copy':'Replace uploaded copy') : 'Upload local copy';
    return <div className="space-y-2">
      <label className="flex gap-2">
        <input type="checkbox" aria-label={`Offer ${label} as free sample`} checked={checked}
          disabled={disabled} onChange={()=>toggleSample(index)}/>
        <span>{!frozen&&checked?'Selected':'Select'}</span>
      </label>
      {checked&&<>
        <label className="block text-xs text-indigo-700">{uploadLabel}
          <input type="file" disabled={disabled} aria-label={`Upload sample ${label}`} className="block max-w-56 text-xs"
            onChange={event=>{
              const file=event.target.files?.[0];
              event.target.value='';
              if(file)void uploadSample(index,file);
            }}/>
        </label>
        {amendment&&!row?.uploaded&&!confirmedSampleIndices.current.includes(index)&&
          <button type="button" className={buttonClass} disabled={sampleBusy} aria-label={`Use existing file for ${label}`}
            onClick={()=>void selectExistingSample(index)}>Use existing file</button>}
        {(uploading||(!sampleBinding&&!!row?.progress))&&
          <progress aria-label={`Upload progress ${label}`} value={row?.progress||undefined} max={100}/>}
        {frozen&&row?.uploaded&&<p role="status" className="text-xs text-green-800">Selected for review.</p>}
        {!sampleBinding&&row?.error&&<p role="alert" className="text-xs text-red-800">{row.error}</p>}
      </>}
      {!frozen&&(checked||sampleOperation?.index===index)&&<p className="text-xs text-gray-800">{sampleStatus(index)}</p>}
    </div>;
  };
  return (
    <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-gray-200 p-5">
        <div className="min-w-0"><p className="break-all text-sm font-semibold text-gray-900">{connection.bucket} / {connection.scope === 'whole_bucket' ? 'Whole bucket' : connection.prefix}</p><p className="mt-1 text-xs text-gray-500">{frozen ? `${initialSelection?.length ?? 0} paid files · Saved selection` : `${objects.length} files loaded · Files stay in your cloud account`}</p></div>
        <label className="text-sm text-gray-600"><span className="sr-only">Search loaded files</span><input type="search" value={query} onChange={(event) => {setQuery(event.target.value);if(frozen)setSelectionPage(0);}} placeholder={frozen ? "Search paid files" : "Search loaded files"} className="w-full rounded-lg border border-gray-300 px-3 py-2 sm:w-60" /></label>
      </div>
      {!frozen&&<div className="border-b border-gray-200 p-5 space-y-3">
        <p className="text-sm text-gray-600">Choose individual files below, or include a whole folder and its subfolders.</p>
        <button type="button" disabled={resolving || savingSelection} onClick={()=>void selectFolder(connection.prefix??'')} className={buttonClass}>{connection.scope === 'whole_bucket' ? 'Select entire bucket' : 'Select entire connected folder'}</button>
        {folderChoices.length>0 && <details><summary className="cursor-pointer text-sm font-medium text-indigo-700">Choose a subfolder</summary><ul className="mt-3 space-y-2">{folderChoices.map(prefix=><li key={prefix}><button type="button" disabled={resolving || savingSelection} onClick={()=>void selectFolder(prefix)} className={buttonClass}>Select folder {prefix}</button></li>)}</ul></details>}
        {resolving && <p role="status" className="text-sm text-gray-600">Checking the entire folder… {scanProgress.files.toLocaleString('en')} files found · {formatBytes(scanProgress.bytes)} so far. {scanWaiting?'Pausing briefly for the storage request limit; counting will continue automatically.':'Please wait for the complete count.'}</p>}
      </div>}
      {sampleEnabled && <section aria-label="Workspace sample files" className="border-b border-gray-200 bg-indigo-50/40 p-5 space-y-2"><h3 className="font-semibold text-gray-900">Workspace sample files</h3><p className="text-sm text-gray-700">Tick up to {sampleLimits.max_files} saved objects, then {frozen ? 'use an existing file if available or upload a local copy.' : 'upload a local copy of each one.'} Each file can be up to {formatBytes(sampleLimits.max_file_bytes)} and all sample files together can be up to {formatBytes(sampleLimits.max_total_bytes)}.</p><p className="text-xs text-gray-600">These are the documented sample limits. Only the basename, size and sample status become public.</p>{sampleSaveDeferred && <p role="status" className="text-sm text-gray-700">Your sample choices are unsaved. Remove or upload any unavailable copies, or reload the draft to check for saved changes.</p>}{sampleError&&<p role="alert" className="text-sm text-red-800">{sampleError}{sampleAlreadyPublished&&<> <StartAnotherListingAction/></>}</p>}
        {!frozen&&<div role="status" aria-live="polite" className="text-sm text-gray-800">
          {sampleStatusIndices.map(index=>{
            const name=initialSelection?.[index]?.key.split('/').filter(Boolean).at(-1);
            return name&&<p key={index} className="break-all">{`${name} (file ${index+1}) · ${sampleStatus(index)}`}</p>;
          })}
        </div>}
        {!sampleBusy&&sampleError&&unconfirmedSampleIndex.current===null&&sampleBinding&&onReloadSampleDraft&&<button type="button" className="underline" onClick={()=>void onReloadSampleDraft()}>Reload current draft</button>}
        {!sampleBusy && unconfirmedSampleIndex.current !== null && <p role="status" className="text-sm text-red-800">Retry uploading {initialSelection?.[unconfirmedSampleIndex.current]?.key} or clear its sample checkbox before saving other sample changes.{sampleBinding&&onReloadSampleDraft&&<> <button type="button" className="underline" onClick={()=>void onReloadSampleDraft()}>Reload current draft</button></>}
          {sampleBinding&&!filtered.some(object=>sampleIndexByIdentity.get(objectIdentity(object))===unconfirmedSampleIndex.current)&&<> <button type="button" disabled={savingSelection} className="underline" onClick={()=>{const index=unconfirmedSampleIndex.current;if(index!==null)toggleSample(index);}}>Clear pending sample choice</button></>}
        </p>}
      </section>}
      {error && <div role="alert" className="m-5 rounded-lg bg-red-50 p-4 text-sm text-red-800">Files could not be loaded. Check that the connection is still available.<button type="button" disabled={loading} onClick={() => cursor ? void loadMore() : setRetry((value) => value + 1)} className={`${buttonClass} ml-3`}>Try again</button></div>}
      {filtered.length > 0 && <div className="overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">Files in the selected storage connection</caption><thead className="bg-gray-50 text-xs text-gray-500"><tr><th scope="col" className="px-5 py-3">File</th><th scope="col" className="px-5 py-3">Format</th><th scope="col" className="px-5 py-3 text-right">Size</th>{sampleEnabled&&<th scope="col" className="px-5 py-3">Free sample</th>}</tr></thead><tbody className="divide-y divide-gray-100">{filtered.map((object) => <tr key={objectIdentity(object)}><th scope="row" className="max-w-md break-all px-5 py-4 font-medium text-gray-900">{frozen ? object.key : <label className="flex items-start gap-3"><input type="checkbox" aria-label={`Select ${object.key}`} disabled={resolving || (selected.length >= MAX_SELECTION_FILES && !selectedIdentities.has(objectIdentity(object)))} checked={selectedIdentities.has(objectIdentity(object))} onChange={() => toggleSelection(object)} className="mt-0.5 h-4 w-4 shrink-0 accent-[#3F51B5]" /><span>{object.key}</span></label>}</th><td className="px-5 py-4 text-xs uppercase text-gray-600">{objectFormatLabel(object)}</td><td className="whitespace-nowrap px-5 py-4 text-right text-gray-600">{formatBytes(object.size)}</td>{sampleEnabled&&<td className="px-5 py-4">{renderSampleControls(object)}</td>}</tr>)}</tbody></table></div>}
      {!loading && !error && filtered.length === 0 && <p className="p-8 text-center text-sm text-gray-500">{query ? 'No loaded files match your search.' : 'No files found in this connected folder.'}</p>}
      {loading && <p role="status" className="p-5 text-sm text-gray-600">Loading files…</p>}
      {cursor && !error && <div className="border-t border-gray-200 p-4 text-center"><button type="button" disabled={loading} onClick={loadMore} className={buttonClass}>Load more files</button></div>}
      {frozen && matching.length > 50 && <nav aria-label="Paid file pages" className="flex items-center gap-3 p-5 text-sm">
        <button type="button" className={buttonClass} disabled={selectionPage === 0} onClick={() => setSelectionPage(page => page - 1)}>Previous files</button>
        <span>Showing {selectionPage * 50 + 1}–{Math.min((selectionPage + 1) * 50, matching.length)} of {matching.length}</span>
        <button type="button" className={buttonClass} disabled={(selectionPage + 1) * 50 >= matching.length} onClick={() => setSelectionPage(page => page + 1)}>Next files</button>
      </nav>}
      {confirmation===selectionSnapshot && selected.length>0 && <section aria-label="Confirm file selection" className="m-5 rounded-xl border border-indigo-200 bg-indigo-50 p-5 space-y-3">
        <h3 className="font-semibold text-gray-900">Is this the data you want to sell?</h3>
        {selectedFolders.length>0 && <p className="break-all text-sm text-gray-700">Folders: {selectedFolders.join(', ')} (including subfolders)</p>}
        <p className="text-sm text-gray-900">You have chosen {selected.length.toLocaleString('en')} {selected.length===1?'file':'files'} totaling {formatBytes(selectionBytes)} from {connection.bucket}. Is this correct?</p>
        <p className="text-sm text-gray-600">This confirms all selected files, including those on other preview pages. We checked file names and sizes; we did not read or analyze their contents.</p>
        <div className="flex gap-3"><button type="button" disabled={savingSelection} onClick={()=>void saveSelection()} className={buttonClass}>{savingSelection?'Saving selection…':'Confirm selection'}</button><button type="button" disabled={savingSelection} onClick={()=>setConfirmation(null)} className={buttonClass}>Change selection</button></div>
      </section>}
      {!frozen&&<div className="border-t border-gray-200 bg-gray-50 px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3"><p role="status" className="text-sm font-medium text-gray-900">{selected.length} {selected.length === 1 ? 'file' : 'files'} selected · {formatBytes(selectionBytes)}</p>{selected.length > 0 && <button type="button" disabled={resolving} onClick={() => {setSelected([]);setSelectedFolders([]);setConfirmation(null);}} className={buttonClass}>Clear selection</button>}</div>
        {onSaveSelection ? <div className="mt-3 space-y-3">{selectionSnapshot !== savedSelection && <button type="button" disabled={resolving || savingSelection || (!!sampleBinding&&sampleBusy) || selected.length === 0 || selectionSnapshot === savedSelection} onClick={() => setConfirmation(selectionSnapshot)} className={buttonClass}>{savingSelection ? 'Saving selection…' : 'Save selected files'}</button>}<p role="status" className="text-sm text-gray-600">{selectionSnapshot === savedSelection && selected.length > 0 ? 'File selection saved to your account.' : selected.length===0 ? savedSelection!=='[]' ? 'Your saved file selection remains in your account. Choose files to replace it.' : 'Choose at least one file before saving a selection.' : 'Your file choices have not been saved.'} Saving does not publish or analyze your data.</p>{selected.length > 0 && <ul aria-label="Selected files" className="space-y-1 text-xs text-gray-600">{selected.slice(selectionPage*50,(selectionPage+1)*50).map(item => <li key={objectIdentity(item)} className="break-all">{item.key}</li>)}</ul>}{selected.length>50 && <div className="flex items-center gap-3 text-xs text-gray-600" aria-label="Selected file preview pages"><button type="button" className={buttonClass} disabled={selectionPage===0} onClick={()=>setSelectionPage(page=>page-1)}>Previous selected files</button><span>Showing {selectionPage*50+1}–{Math.min((selectionPage+1)*50,selected.length)} of {selected.length.toLocaleString('en')}</span><button type="button" className={buttonClass} disabled={(selectionPage+1)*50>=selected.length} onClick={()=>setSelectionPage(page=>page+1)}>Next selected files</button></div>}{selectionError && <p role="alert" className="text-sm text-red-800">{selectionError}{reloadRequired&&<> <button type="button" className="underline" onClick={()=>window.location.reload()}>Reload current draft</button></>}{alreadyPublished&&<> <StartAnotherListingAction/></>}</p>}<p className="text-xs text-gray-600">Choose files, folders, or both, up to 50,000 files per selection. Folder choices include subfolders. Files added later require a new selection and confirmation. Your file choices are saved privately; the files stay in your cloud account.</p></div> : <p className="mt-2 text-xs leading-5 text-gray-600">Choosing files does not read or analyze their contents. Your selection stays when you switch Workspace sections. Changing the storage connection, reloading, or leaving the Workspace clears it. To save files to a listing, open Describe and price.</p>}
      </div>}
      {flow&&onSaveSelection&&<div className="p-5"><button type="button" disabled={resolving||savingSelection||selected.length===0||(!!sampleBinding&&sampleBusy)||(selectionSnapshot===savedSelection&&flow.samplesBlocked)} onClick={async()=>{
        if(selectionSnapshot!==savedSelection){if(!await saveSelection(true))return;}
        flow.navigate(flow.licensesEnabled?'license':'listing');
      }} className="rounded-lg bg-indigo-700 px-4 py-2 text-sm font-semibold text-white">Next: {flow.licensesEnabled?'Choose a licence':'Describe and price'} →</button>
      {(resolving||savingSelection||selected.length===0||(!!sampleBinding&&sampleBusy)||(selectionSnapshot===savedSelection&&flow.samplesBlocked))&&<p className="mt-2 text-sm text-amber-900">{resolving||savingSelection?'Wait for your file selection to finish saving.':selected.length===0?'Choose at least one file before continuing.':'Finish saving your sample choice or clear it before continuing.'}</p>}</div>}
    </div>
  );
}

const JOB_LABELS: Record<WorkspaceProfileJob['state'], string> = {
  queued: 'Queued', starting: 'Starting', running: 'Profiling', validating_result: 'Checking results',
  cancel_requested: 'Cancellation requested', succeeded: 'Completed', failed: 'Failed', cancelled: 'Cancelled', expired: 'Expired',
};
const CANCELLABLE = new Set(['queued', 'starting', 'running', 'validating_result']);

export function WorkspaceActivity({ enabled, connections }: { enabled: boolean; connections: SellerWorkspaceConnection[] }) {
  if (!enabled) return <WorkspaceNotice title="Data analysis is not enabled yet">You can prepare your listing without a data analysis. Open Describe and price to continue. <DescribeListingAction/></WorkspaceNotice>;
  return <ProfileActivity connections={connections} />;
}

function ProfileActivity({ connections }: { connections: SellerWorkspaceConnection[] }) {
  const [jobs, setJobs] = useState<WorkspaceProfileJob[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [evidence, setEvidence] = useState<WorkspaceProfileEvidence | null>(null);
  const mounted = useRef(true);
  const actionPending = useRef(false);
  const cancelKeys = useRef(new Map<string, string>());
  useEffect(() => {
    let cancelled = false;
    mounted.current = true;
    setLoading(true); setError(null); setJobs([]); setCursor(null); setEvidence(null); setConfirmId(null);
    listWorkspaceProfileJobs().then((result) => {
      if (!cancelled) { setJobs(result.jobs); setCursor(result.next_cursor); }
    }).catch(() => { if (!cancelled) setError('Profiling activity could not be loaded. Try refreshing.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; mounted.current = false; };
  }, [retry]);

  const act = async (job: WorkspaceProfileJob, cancel: boolean) => {
    if (actionPending.current) return;
    actionPending.current = true;
    setBusy(job.id); setError(null); setEvidence(null);
    try {
      if (cancel) {
        const fingerprint = `${job.id}:${job.version}`;
        const key = cancelKeys.current.get(fingerprint) ?? createIdempotencyKey('cancel-profile');
        cancelKeys.current.set(fingerprint, key);
        const result = await cancelWorkspaceProfileJob(job, key);
        if (mounted.current) { setJobs((current) => current.map((item) => item.id === result.id ? result : item)); setConfirmId(null); }
        cancelKeys.current.delete(fingerprint);
      } else if (job.evidence_ref) {
        const result = await getWorkspaceProfileEvidence(job.evidence_ref);
        if (mounted.current) setEvidence(result);
      }
    } catch { if (mounted.current) setError(cancel ? 'Cancellation could not be confirmed. Refresh the activity before trying again.' : 'This result could not be loaded. Try again.'); }
    finally { actionPending.current = false; if (mounted.current) setBusy(null); }
  };
  const more = async () => {
    if (!cursor || actionPending.current) return;
    actionPending.current = true; setLoading(true); setError(null);
    try {
      const result = await listWorkspaceProfileJobs(cursor);
      if (mounted.current) {
        setJobs((current) => [...new Map([...current, ...result.jobs].map((job) => [job.id, job])).values()]);
        setCursor(result.next_cursor);
      }
    } catch { if (mounted.current) setError('More activity could not be loaded. Try again.'); }
    finally { actionPending.current = false; if (mounted.current) setLoading(false); }
  };
  return (
    <section className="space-y-5" aria-label="Profiling activity">
      <div className="flex items-start justify-between gap-4"><div><h2 className="text-xl font-semibold text-gray-900">Profiling activity</h2><p className="mt-1 text-sm text-gray-600">Review progress and results. Refresh to see the latest status.</p></div><button type="button" disabled={loading || busy !== null} onClick={() => setRetry((value) => value + 1)} className={buttonClass}>Refresh</button></div>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-4 text-sm text-red-800">{error}</p>}
      {jobs.map((job, index) => <article key={job.id} className="rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4"><div><h3 className="break-all font-semibold text-gray-900">{connections.find((connection) => connection.id === job.connection_id)?.bucket ?? `Data profile ${index + 1}`}</h3><p className="mt-1 text-xs text-gray-500">Attempt {job.attempt}</p></div><span className={`rounded-full px-3 py-1 text-xs font-medium ${job.state === 'succeeded' ? 'bg-green-100 text-green-800' : job.state === 'failed' ? 'bg-red-100 text-red-800' : 'bg-indigo-50 text-indigo-800'}`}>{JOB_LABELS[job.state]}</span></div>
        <dl className="my-5 grid grid-cols-2 gap-4 sm:grid-cols-4">{[['Files examined', job.objects_completed], ['Rows examined', job.rows_examined.toLocaleString('en')], ['Data read', formatBytes(job.source_bytes_read)], ['Fields reported', job.field_records_emitted]].map(([label, value]) => <div key={label}><dt className="text-xs text-gray-500">{label}</dt><dd className="mt-1 text-lg font-semibold text-gray-900">{value}</dd></div>)}</dl>
        {job.state === 'failed' && <p className="mb-4 text-sm text-red-800">This profile did not complete. No listing was published.</p>}
        {job.state === 'succeeded' && job.evidence_ref && <button type="button" disabled={busy !== null || loading} onClick={() => act(job, false)} className={buttonClass}>{busy === job.id ? 'Loading result…' : 'View result'}</button>}
        {CANCELLABLE.has(job.state) && (confirmId === job.id ? <div className="rounded-lg bg-amber-50 p-4"><p className="text-sm text-amber-900">Request cancellation of this profile? Work already performed may still incur AWS charges.</p><div className="mt-3 flex flex-wrap gap-2"><button type="button" disabled={busy !== null || loading} onClick={() => act(job, true)} className={buttonClass}>{busy === job.id ? 'Requesting…' : 'Confirm cancellation'}</button><button type="button" disabled={busy !== null} onClick={() => setConfirmId(null)} className={buttonClass}>Keep running</button></div></div> : <button type="button" disabled={busy !== null || loading} onClick={() => setConfirmId(job.id)} className={buttonClass}>Cancel profile</button>)}
      </article>)}
      {loading && <p role="status" className="p-5 text-sm text-gray-600">Loading activity…</p>}
      {!loading && !error && jobs.length === 0 && <WorkspaceNotice title="No profiles yet">Your profiling jobs will appear here once started. Your data remains private until you explicitly approve a public sample and listing.</WorkspaceNotice>}
      {cursor && <button type="button" disabled={loading || busy !== null} onClick={more} className={buttonClass}>Load more activity</button>}
      {evidence && <ProfileResult evidence={evidence} onClose={() => setEvidence(null)} />}
    </section>
  );
}

function ProfileResult({ evidence, onClose }: { evidence: WorkspaceProfileEvidence; onClose: () => void }) {
  const semantics = evidence.result.semantic_evidence;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [evidence.id]);
  return (
    <section aria-label="Profile result" className="rounded-xl border border-indigo-200 bg-white p-5 sm:p-6">
      <div className="flex items-center justify-between gap-4"><h2 ref={heading} tabIndex={-1} className="text-xl font-semibold text-gray-900">Profile result</h2><button type="button" className={buttonClass} onClick={onClose}>Close result</button></div>
      <p className="mt-2 text-sm leading-6 text-gray-600">{semantics.observed.rows_examined.toLocaleString('en')} rows examined across {semantics.observed.objects_completed} files. These observations describe the data examined, not necessarily every row in the source.</p>
      <p className="mt-2 text-sm text-gray-600">Original field names and cell values stay in your cloud account. Fields are identified by position here.</p>
      {semantics.observed.truncated && <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">This result is partial because a profiling limit was reached.</p>}
      {semantics.objects.map((object, index) => <div key={object.object_ref} className="mt-6"><h3 className="font-semibold text-gray-900">File {index + 1} <span className="ml-2 text-xs font-normal uppercase text-gray-500">{object.format} · {formatBytes(object.size)}</span></h3>{object.warning_codes.length > 0 && <p className="mt-2 text-sm text-amber-800">This file has {object.warning_codes.length} profiling warnings.</p>}<div className="mt-3 overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">Observed fields for file {index + 1}</caption><thead className="bg-gray-50 text-xs text-gray-500"><tr>{['Field position', 'Type', 'Present', 'Missing', 'Findings'].map((label) => <th key={label} scope="col" className="px-3 py-3">{label}</th>)}</tr></thead><tbody className="divide-y divide-gray-100">{object.fields.map((field) => <tr key={field.position}><th scope="row" className="px-3 py-3 font-medium text-gray-900">{field.position}</th><td className="px-3 py-3 text-gray-700">{field.physical_type}</td><td className="px-3 py-3 text-gray-700">{field.non_null_count.toLocaleString('en')}</td><td className="px-3 py-3 text-gray-700">{field.null_count.toLocaleString('en')}</td><td className="px-3 py-3 text-gray-700">{[...field.pii_classes.map((value) => `Possible ${value.replaceAll('_', ' ')}`), ...field.quality_flags.map((value) => value.replaceAll('_', ' '))].join(', ') || 'None reported'}</td></tr>)}</tbody></table></div></div>)}
    </section>
  );
}
