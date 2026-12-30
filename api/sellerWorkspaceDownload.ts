import { api } from './client';
import axios from 'axios';
import {validGrantHost, type StorageConnector} from '@/lib/workspaceStorage';

export async function prepareWorkspacePurchase(orderId:string, signal:AbortSignal):Promise<void> {
  const response=await api.post(`/seller-workspace/orders/${encodeURIComponent(orderId)}/prepare`,undefined,{signal});
  signal.throwIfAborted();
  if (response.data?.delivery_type!=='workspace_direct' || response.data?.ready!==true) throw new Error('Invalid readiness response');
}

export interface WorkspaceFileGrant {
  filename: string; size: number; url: string; headers: { 'If-Match': string }; expires_at: string;
}
export interface WorkspaceFileEntry {index:number;filename:string;size:number}
export interface WorkspaceDownload {
  provider?: StorageConnector; allowed_grant_host?: string;
  delivery_type:'workspace_direct';session_id:string;files:WorkspaceFileEntry[];
  download_number:number;downloads_remaining:number;
}
export function validateWorkspaceDownload(value:unknown):WorkspaceDownload {
  const data=value as WorkspaceDownload;
  if (!data || data.delivery_type!=='workspace_direct' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(data.session_id) ||
      !Array.isArray(data.files) || !data.files.length || data.files.length>50000 ||
      !Number.isSafeInteger(data.download_number) || data.download_number<1 ||
      !Number.isSafeInteger(data.downloads_remaining) || data.downloads_remaining<0) throw new Error('Invalid download response');
  if (data.provider !== undefined || data.allowed_grant_host !== undefined) {
    if ((data.provider !== 'alibaba_oss' && data.provider !== 'tencent_cos') ||
        typeof data.allowed_grant_host !== 'string' || !validGrantHost(data.provider, data.allowed_grant_host))
      throw new Error('Invalid download response');
  }
  data.files.forEach((file,index) => {
    if (file.index!==index || typeof file.filename!=='string' || !file.filename || file.filename.length>1024 ||
        !Number.isSafeInteger(file.size) || file.size<0) throw new Error('Invalid download response');
  });
  return data;
}
export function validateWorkspaceFileGrant(value:unknown, manifest?:WorkspaceDownload, allowExpired=false):WorkspaceFileGrant {
  const file=value as WorkspaceFileGrant;
    if (!file || typeof file.filename !== 'string' || !file.filename || file.filename.length > 1024 || !Number.isSafeInteger(file.size) || file.size < 0 ||
        typeof file.url !== 'string' || file.url.length > 20000 || typeof file.headers?.['If-Match'] !== 'string' ||
        !/^"[\x21\x23-\x7e]+"$/.test(file.headers['If-Match']) || Object.keys(file.headers).length !== 1 ||
        !Number.isFinite(Date.parse(file.expires_at)) || (!allowExpired && Date.parse(file.expires_at) <= Date.now())) throw new Error('Invalid download response');
    if (manifest?.provider !== undefined || manifest?.allowed_grant_host !== undefined) {
      const {provider, allowed_grant_host: host} = manifest;
      if ((provider !== 'alibaba_oss' && provider !== 'tencent_cos') || !host || !validGrantHost(provider, host) ||
          !file.url.startsWith('https://' + host + '/') || /[#\\\s\x00-\x1f\x7f]/.test(file.url))
        throw new Error('Invalid download response');
      const url = new URL(file.url);
      const signed = [...url.searchParams.keys()].filter(name => name.toLowerCase() === 'x-amz-signedheaders');
      if (url.host !== host || signed.length !== 1 || url.searchParams.get('X-Amz-SignedHeaders') !== 'host;if-match')
        throw new Error('Invalid download response');
      return file;
    }
    const url = new URL(file.url);
    const supportedHost = /^(?:[a-z0-9.-]+\.)?s3\.[a-z]{2}-[a-z]+-[0-9]\.amazonaws\.com$/.test(url.hostname)
      || /^[0-9a-f]{32}\.(?:(?:eu|us|fedramp)\.)?r2\.cloudflarestorage\.com$/.test(url.hostname);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
        !supportedHost ||
        url.searchParams.get('X-Amz-SignedHeaders') !== 'host;if-match') throw new Error('Invalid download response');
  return file;
}
export async function requestWorkspaceDownload(orderId:string,signal:AbortSignal,requestId=crypto.randomUUID()):Promise<WorkspaceDownload> {
  for (let attempt=0;;attempt++) {
    signal.throwIfAborted();
    try {
      const response=await api.post(`/seller-workspace/orders/${encodeURIComponent(orderId)}/download`,{request_id:requestId},{signal});
      signal.throwIfAborted();
      return validateWorkspaceDownload(response.data);
    } catch (failure) {
      if (attempt || !axios.isAxiosError(failure) || failure.response?.status !== 504 ||
          failure.response.data?.detail?.code !== 'DOWNLOAD_PREFLIGHT_TIMEOUT') throw failure;
    }
  }
}
function waitForDelivery(milliseconds:number, signal:AbortSignal):Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve,reject) => {
    const cancel=() => {clearTimeout(timer);reject(signal.reason);};
    const timer=setTimeout(() => {signal.removeEventListener('abort',cancel);resolve();},milliseconds);
    signal.addEventListener('abort',cancel,{once:true});
  });
}
function deliveryRetryDelay(value:unknown):number | null {
  if (value === undefined || value === null) return 60000;
  const text=String(value).trim();
  const seconds=/^\d+$/.test(text) ? Number(text) : (Date.parse(text)-Date.now())/1000;
  // Never retry earlier than a valid server delay. Long or malformed delays
  // require manual recovery instead of an unbounded background wait.
  return Number.isFinite(seconds) && seconds>=0 && seconds<=60 ? Math.max(1000,Math.ceil(seconds*1000)) : null;
}
// JSON.parse would silently discard a repeated key. Inspect the wire keys before Axios parses the grant.
function parseConnectorGrant(raw: string, _headers: unknown, status?: number) {
  if (status === undefined || status < 200 || status >= 300) return raw;
  const keys = new Set<string>();
  for (const token of raw.matchAll(/"(?:[^"\\]|\\.)*"(?=\s*:)/g)) {
    const name = JSON.parse(token[0]).toLowerCase();
    if (keys.has(name)) throw new Error('Invalid download response');
    keys.add(name);
  }
  return JSON.parse(raw);
}

export async function requestWorkspaceFile(orderId:string,sessionId:string,index:number,signal:AbortSignal,
  waiting:(seconds:number | null) => void=() => undefined, manifest?:WorkspaceDownload, budget={remaining:3}):Promise<WorkspaceFileGrant> {
  if (manifest && manifest.session_id !== sessionId) throw new Error('Invalid download response');
  const options = manifest?.provider
    ? {signal, transformResponse: [parseConnectorGrant, ...[axios.defaults.transformResponse ?? []].flat()]}
    : {signal};
  let expired: WorkspaceFileGrant | undefined;
  for (let attempt=0;;) {
    signal.throwIfAborted();
    if (budget.remaining<=0) throw new Error('Download link expired');
    try {
      const response=await api.post(`/seller-workspace/orders/${encodeURIComponent(orderId)}/download/${encodeURIComponent(sessionId)}/files/${index}`,undefined,options);
      signal.throwIfAborted();
      const grant = validateWorkspaceFileGrant(response.data, manifest, !!manifest?.provider);
      budget.remaining--;
      if (expired && (grant.headers['If-Match'] !== expired.headers['If-Match'] ||
          grant.filename !== expired.filename || grant.size !== expired.size)) throw new Error('Invalid download response');
      if (Date.parse(grant.expires_at) > Date.now()) return grant;
      expired = grant;
    } catch (failure) {
      signal.throwIfAborted();
      if (!axios.isAxiosError(failure) || failure.response?.status!==429 || attempt>=3) throw failure;
      attempt++;
      const delay=deliveryRetryDelay(failure.response.headers?.['retry-after']);
      if (delay===null) throw failure;
      waiting(Math.ceil(delay/1000));
      await waitForDelivery(delay,signal);
      signal.throwIfAborted();waiting(null);
    }
  }
}

// Outcome of one granted download session (backend #1683). The server never
// sees the bytes, so the browser says whether every file was written.
export type WorkspaceDownloadOutcome='completed'|'failed';
export interface WorkspaceOutcomeResult {
  outcome:WorkspaceDownloadOutcome;counted:boolean|null;slot_returned:boolean|null;downloads_remaining:number|null;code:string|null;
}
// recorded: the server holds an outcome for this session (ours or an earlier one).
// dropped: a final refusal; do not send this report again.
// later: no answer; keep the report and send it at the next visit. busy: the
// outcome route itself answered 429 or 5xx (only such a try counts toward the limit).
export type WorkspaceOutcomeReport=
  |{state:'recorded';result:WorkspaceOutcomeResult}
  |{state:'dropped';downloads_remaining:number|null;unconfirmed?:true}
  |{state:'later';busy?:true};
const remainingCount=(value:unknown) => Number.isSafeInteger(value) && (value as number)>=0 ? value as number : null;
export function workspaceOutcomeResult(value:unknown):WorkspaceOutcomeResult|null {
  const data=value as Record<string,unknown>|null;
  if (!data || typeof data!=='object' || (data.outcome!=='completed' && data.outcome!=='failed')) return null;
  return {outcome:data.outcome,counted:typeof data.counted==='boolean' ? data.counted : null,
    slot_returned:typeof data.slot_returned==='boolean' ? data.slot_returned : null,
    downloads_remaining:remainingCount(data.downloads_remaining),code:typeof data.code==='string' ? data.code : null};
}
function outcomeRetryDelay(value:unknown):number|null {
  if (value===undefined || value===null) return 2000;
  const text=String(value).trim();
  const seconds=/^\d+$/.test(text) ? Number(text) : (Date.parse(text)-Date.now())/1000;
  return Number.isFinite(seconds) && seconds>=0 && seconds<=10 ? Math.max(1000,Math.ceil(seconds*1000)) : null;
}
export async function reportWorkspaceDownloadOutcome(orderId:string,sessionId:string,outcome:WorkspaceDownloadOutcome,
  wait:(milliseconds:number) => Promise<void>=milliseconds => new Promise(resolve => setTimeout(resolve,milliseconds)),fileIndex?:number,maxAttempts=3):Promise<WorkspaceOutcomeReport> {
  const url=`/seller-workspace/orders/${encodeURIComponent(orderId)}/download/${encodeURIComponent(sessionId)}/outcome`;
  for (let attempt=0;;attempt++) {
    try {
      const response=await api.post(url,{outcome,...(outcome==='failed' && fileIndex!==undefined ? {file_index:fileIndex} : {})},{timeout:20000});
      const result=workspaceOutcomeResult(response.data);
      return result ? {state:'recorded',result} : {state:'dropped',downloads_remaining:null};
    } catch (failure) {
      // No answer, or an answer from another request (a failed token refresh): keep the report.
      if (!axios.isAxiosError(failure) || !failure.response || failure.config?.url !== url) return {state:'later'};
      const {status,data,headers}=failure.response;
      const detail=(data as {detail?:unknown}|undefined)?.detail as Record<string,unknown>|undefined;
      if (status===409 && detail && typeof detail==='object') {
        if (detail.code==='DOWNLOAD_STORAGE_LOSS_UNCONFIRMED') return {state:'dropped',downloads_remaining:null,unconfirmed:true};
        const recorded=detail.code==='DOWNLOAD_OUTCOME_ALREADY_RECORDED' ? workspaceOutcomeResult(detail) : null;
        return recorded ? {state:'recorded',result:recorded} : {state:'dropped',downloads_remaining:remainingCount(detail.downloads_remaining)};
      }
      // 429 and 503 are safe to repeat: the report is idempotent.
      if (status===429 || status>=500) {
        const delay=outcomeRetryDelay(headers?.['retry-after']);
        if (attempt+1>=maxAttempts || delay===null) return {state:'later',busy:true};
        await wait(delay);continue;
      }
      // 401 may be a lapsed session: keep the report for a signed-in visit.
      if (status===401) return {state:'later'};
      // 403, 404 (also a backend without this route), 405, 409, 422: final.
      return {state:'dropped',downloads_remaining:null};
    }
  }
}
