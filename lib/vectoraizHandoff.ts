'use client';

import {DRAFT_SUPERSEDED_MESSAGE} from './listing-action-error';

import {useEffect} from 'react';
import {useAuthStore} from '@/store/auth';
import {customerRefusal} from '@/lib/customerMessages';
import type {SourceContent} from '@/api/sellerListingSource';
import type {AuthorityImportReceipt,SellerWorkspaceConnection, WorkspaceObject} from '@/api/sellerWorkspace';
import {ESTATE_FINDINGS, ESTATE_FORMATS, ESTATE_ROLES, type EstateArtifact, type EstateCard, type EstateSample} from '@/api/listingAuthority';
import type {GatewayFile} from '@/types/sellerGateway';

export const MAX_ENCODED = 48 * 1024;
export const MAX_EXPANDED = 64 * 1024;
export const HANDOFF_TTL = 30 * 60 * 1000;
export const VECTOR_ATTESTATION = 'The seller attests: chunks, embeddings and metadata; no source files are delivered.';
export const DRAFT_IN_PROGRESS = 'You already have a listing in progress. Open Seller Workspace and finish it before importing again.';
const STASH = 'aim.vectoraiz.handoff.v1';
const RECEIPT = 'aim.vectoraiz.receipt.v1';
const ESTATE_SAMPLE_STASH = 'aim.vectoraiz.estate-sample.v1';
let captureFailure: {account: string | null; route: string; expires: number} | null = null;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;
export class HandoffError extends Error { constructor(){super('Export the listing again from vectorAIz, then open the new link.');} }
const fail = (): never => {throw new HandoffError();};
type DraftText = {title:string; brief:string; description:string; category:string; tags:string};
type Base = {version:1; pack_id:string; draft:DraftText};
type BucketSource = {provider:'aws'|'r2'; bucket:string; region?:string|null; account_id?:string|null; connection_folder:'vz'; pack_prefix:string; file_count:number; selection_sha256:string};
type VectorBucketHandoff = Base & BucketSource;
type VectorGatewayHandoff = Base & {files:EstateArtifact[]};
type EstateBase = {
  version: 2;
  kind: 'estate';
  pack_id: string;
  draft: DraftText & {seller_label?: string | null; display_text?: string | null};
  card: EstateCard;
  mandate: {valid_from: string; valid_until: string | null; scope_review_sha256: string};
  zip: EstateArtifact & {name: 'estate.zip'};
  sample: EstateSample;
  successor?: {listing_id: string; expected_current_version: string} | null;
};
type EstateBucketHandoff = EstateBase & {route: 'bucket'; source: BucketSource};
type EstateGatewayHandoff = EstateBase & {route: 'gateway'; source: {files: [EstateArtifact]}};
export type EstateHandoff = EstateBucketHandoff | EstateGatewayHandoff;
export type BucketHandoff = VectorBucketHandoff | EstateBucketHandoff;
export type GatewayHandoff = VectorGatewayHandoff | EstateGatewayHandoff;
export type Handoff = BucketHandoff | GatewayHandoff;
export const isEstate = (handoff: Handoff): handoff is EstateHandoff => handoff.version === 2;
export const isBucket = (handoff:Handoff):handoff is BucketHandoff => isEstate(handoff) ? handoff.route === 'bucket' : 'provider' in handoff;
export const bucketSource = (handoff: BucketHandoff): BucketSource => isEstate(handoff) ? handoff.source : handoff;
export const gatewayPairs = (handoff: GatewayHandoff): EstateArtifact[] => isEstate(handoff) ? handoff.source.files : handoff.files;
const record = (v:unknown):Record<string,unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string,unknown> : fail();
const exact = (v:Record<string,unknown>, required:string[], optional:string[]=[]) => {
  if(required.some(k=>!Object.hasOwn(v,k)) || Object.keys(v).some(k=>!required.includes(k)&&!optional.includes(k)))fail();
};
const text = (v:unknown,max:number,min=0):v is string => typeof v==='string' && [...v].length>=min && [...v].length<=max;
const integer = (v:unknown):v is number => Number.isSafeInteger(v) && Number(v)>=0;
export function validateHandoff(value:unknown):Handoff {
  const v=record(value), d=record(v.draft);
  if(v.version===2)return validateEstate(v,d);
  exact(d,['title','brief','description','category','tags']);
  for(const [key,limit] of Object.entries({title:255,brief:4000,description:10000,category:200,tags:1000}))if(!text(d[key],limit))fail();
  if(v.version!==1 || typeof v.pack_id!=='string' || !UUID.test(v.pack_id))fail();
  const base=['version','pack_id','draft'];
  if('provider' in v){
    exact(v,[...base,'provider','bucket','connection_folder','pack_prefix','file_count','selection_sha256'],['region','account_id']);
    if((v.provider!=='aws'&&v.provider!=='r2') || !text(v.bucket,255,1) || v.connection_folder!=='vz' || v.pack_prefix!=='vz/'+v.pack_id+'/' ||
       !integer(v.file_count) || v.file_count<1 || (typeof v.selection_sha256!=="string"||!SHA.test(v.selection_sha256)))fail();
    if(v.provider==='aws' ? !text(v.region,80,1)||v.account_id!=null : !text(v.account_id,128,1)||v.region!=null)fail();
  }else{
    exact(v,[...base,'files']);
    if(!Array.isArray(v.files)||v.files.length<1||v.files.length>64)fail();
    const files=v.files as unknown[];
    for(const item of files){const f=record(item);exact(f,['size','sha256']);if(!integer(f.size)||(typeof f.sha256!=="string"||!SHA.test(f.sha256)))fail();}
    if(new Set(files.map(item=>{const f=record(item);return `${f.size}:${f.sha256}`;})).size!==files.length)fail();
  }
  return v as VectorBucketHandoff | VectorGatewayHandoff;
}

const byteLength = (value: string) => new TextEncoder().encode(value).length;
const digest = (v: unknown): v is string => typeof v === 'string' && SHA.test(v);
const uuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const bytes = (v: unknown, max: number, min = 0): v is string =>
  typeof v === 'string' && !/[\u0000\uD800-\uDFFF]/u.test(v) && byteLength(v) >= min && byteLength(v) <= max;
const calendarDate = (v: unknown): v is string =>
  typeof v === 'string' && /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
const midnight = (v: unknown): v is string =>
  typeof v === 'string' && v.length === 20 && v.endsWith('T00:00:00Z') && calendarDate(v.slice(0, 10));
const oneOf = (v: unknown, values: readonly string[]): v is string => typeof v === 'string' && values.includes(v);
const uniqueValues = (v: unknown, values: readonly string[]) =>
  Array.isArray(v) && v.length <= 16 && v.every(item => oneOf(item, values)) && new Set(v).size === v.length;
const artifact = (v: Record<string, unknown>) => integer(v.size) && v.size > 0 && digest(v.sha256);

function validateEstate(v: Record<string, unknown>, draft: Record<string, unknown>): EstateHandoff {
  exact(v, ['version', 'kind', 'route', 'pack_id', 'source', 'draft', 'card', 'mandate', 'zip', 'sample'], ['successor']);
  if (v.kind !== 'estate' || !uuid(v.pack_id)) fail();
  const {source: sourceValue, card, mandate, zip, sample, draft: draftValue, ...head} = v;
  const groups: [unknown, number][] = [
    [head, 512], [sourceValue, 1024], [draftValue, 12 * 1024], [card, 10 * 1024], [{mandate, zip, sample}, 1024],
  ];
  if (groups.some(([value, max]) => byteLength(JSON.stringify(value)) > max)) fail();
  if (head.successor != null) {
    const successor = record(head.successor);
    exact(successor, ['listing_id', 'expected_current_version']);
    if (!uuid(successor.listing_id) || !uuid(successor.expected_current_version)) fail();
  }

  exact(draft, ['title', 'brief', 'description', 'category', 'tags'], ['seller_label', 'display_text']);
  for (const [field, max] of Object.entries({title: 255, brief: 1024, description: 6144, tags: 768})) {
    if (!bytes(draft[field], max)) fail();
  }
  if (!bytes(draft.category, 200, 1) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(draft.category) ||
      draft.seller_label != null && !bytes(draft.seller_label, 160) ||
      draft.display_text != null && !bytes(draft.display_text, 512)) fail();
  validateEstateCard(card);

  const dates = record(mandate);
  exact(dates, ['valid_from', 'valid_until', 'scope_review_sha256']);
  if (!midnight(dates.valid_from) ||
      dates.valid_until !== null && (!midnight(dates.valid_until) || dates.valid_until <= dates.valid_from) ||
      !digest(dates.scope_review_sha256)) fail();

  const archive = record(zip);
  exact(archive, ['name', 'size', 'sha256']);
  if (archive.name !== 'estate.zip' || !artifact(archive)) fail();
  const publicSample = record(sample);
  if (publicSample.mode === 'none') {
    exact(publicSample, ['mode']);
  } else {
    exact(publicSample, ['mode', 'name', 'size', 'sha256']);
    if (publicSample.mode !== 'standalone' || !oneOf(publicSample.name, ['sample.txt', 'sample.csv']) || !artifact(publicSample)) fail();
  }

  const source = record(sourceValue);
  if (v.route === 'bucket') {
    exact(source, ['provider', 'bucket', 'connection_folder', 'pack_prefix', 'file_count', 'selection_sha256'], ['region', 'account_id']);
    if (!bytes(source.bucket, 255, 1) || source.connection_folder !== 'vz' || source.pack_prefix !== `vz/${v.pack_id}/` ||
        source.file_count !== 1 || !digest(source.selection_sha256)) fail();
    if (source.provider === 'aws') {
      if (!bytes(source.region, 80, 1) || source.account_id != null) fail();
    } else if (source.provider !== 'r2' || !bytes(source.account_id, 128, 1) || source.region != null) fail();
  } else if (v.route === 'gateway') {
    exact(source, ['files']);
    if (!Array.isArray(source.files) || source.files.length !== 1) return fail();
    const file = record(source.files[0]);
    exact(file, ['size', 'sha256']);
    if (file.size !== archive.size || file.sha256 !== archive.sha256) fail();
  } else fail();
  return v as EstateHandoff;
}

export function validateEstateCard(value: unknown): EstateCard {
  const card = record(value);
  const counts = ['document_count', 'table_count', 'derived_bytes', 'findings', 'redactions', 'exclusions', 'retentions', 'csv_transform_count'];
  exact(card, ['version', 'description', 'source_description', 'formats', 'scan_outcome', 'finding_categories',
    'csv_transform_rule', 'role', 'authority_statement', 'authority_document_sha256', ...counts], ['date_from', 'date_until']);
  const {date_from: from, date_until: until} = card;
  if (card.version !== 1 || !bytes(card.description, 3072) || !bytes(card.source_description, 1024) ||
      !uniqueValues(card.formats, ESTATE_FORMATS) || !uniqueValues(card.finding_categories, ESTATE_FINDINGS) ||
      !oneOf(card.scan_outcome, ['no_findings', 'findings_reviewed']) || counts.some(field => !integer(card[field])) ||
      card.csv_transform_rule !== 'formula-apostrophe-v1' || !oneOf(card.role, ESTATE_ROLES) ||
      !bytes(card.authority_statement, 1536, 1) || !digest(card.authority_document_sha256) ||
      from != null && !calendarDate(from) || until != null && !calendarDate(until) ||
      typeof from === 'string' && typeof until === 'string' && until < from) fail();
  if (card.scan_outcome === 'no_findings' &&
      (card.findings || card.redactions || card.exclusions || card.retentions || (card.finding_categories as unknown[]).length)) fail();
  return card as unknown as EstateCard;
}

// JSON.parse checks grammar; the lexical pass rejects duplicate keys (including
// escaped spellings) and excessive nesting before the object is materialized.
export function strictJSON(raw:string):unknown {
  const stack:Array<Set<string>|null>=[];
  const tokens=raw.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]|[^\s{}\[\]:,]+/g)??[];
  for(let i=0;i<tokens.length;i++){
    const t=tokens[i];
    if(t==='{'||t==='['){stack.push(t==='{'?new Set():null);if(stack.length>24)fail();}
    else if(t==='}'||t===']')stack.pop();
    else if(t.startsWith('"') && tokens[i+1]===':'){
      const keys=stack.at(-1);const key=JSON.parse(t);if(!keys||keys.has(key))return fail();keys.add(key);
    }
  }
  const parsed = JSON.parse(raw);
  if (parsed?.version === 2 && tokens.some(token => /^-?\d/.test(token) && /[.eE]/.test(token))) fail();
  return parsed;
}
async function inflate(bytes:Uint8Array):Promise<Uint8Array> {
  const reader=new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks:Uint8Array[]=[];let length=0;
  try{while(true){const next=await reader.read();if(next.done)break;length+=next.value.length;if(length>MAX_EXPANDED){await reader.cancel();fail();}chunks.push(next.value);}}
  finally{reader.releaseLock();}
  const out=new Uint8Array(length);let offset=0;for(const chunk of chunks){out.set(chunk,offset);offset+=chunk.length;}return out;
}
export async function decodeHandoff(encoded:string):Promise<Handoff>{
  try{
    if(encoded.length>MAX_ENCODED||! /^[A-Za-z0-9_-]+$/.test(encoded))fail();
    const binary=atob(encoded.replace(/-/g,'+').replace(/_/g,'/'));
    if (btoa(binary).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_') !== encoded) fail();
    const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
    const raw=await inflate(bytes);
    return validateHandoff(strictJSON(new TextDecoder('utf-8',{fatal:true}).decode(raw)));
  }catch{throw new HandoffError();}
}
export type PendingHandoff={handoff:Handoff;encoded:string;expires:number;account:string|null;route:string;key:string};
let capturing:Promise<void>=Promise.resolve();
let captureGeneration=0;
export const HANDOFF_CAPTURED='vectoraiz-handoff-captured';
declare global { interface Window { __vectoraizEntry?: {fragment:string;route:string}; } }
export function clearHandoff() {
  ++captureGeneration;
  captureFailure = null;
  try {
    sessionStorage.removeItem(STASH);
    sessionStorage.removeItem(ESTATE_SAMPLE_STASH);
  } catch {/* Storage may be unavailable. */}
}
export function takeHandoffFailure(account: string, route: string) {
  const prior = captureFailure;
  if (!prior || prior.route !== route) return false;
  captureFailure = null;
  return (prior.account === null || prior.account === account) && prior.expires > Date.now();
}
export function captureHandoff():Promise<void>{
  if(typeof window==='undefined')return capturing;
  const entry=window.__vectoraizEntry;delete window.__vectoraizEntry;
  const fragment=entry?.fragment??window.location.hash;
  if(!/(?:^#|&)vz(?:=|&|$)/.test(fragment))return capturing;
  // Clear before parsing, storage, asynchronous decoding or any auth redirect.
  window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search);
  clearHandoff();const generation=captureGeneration;
  const account=useAuthStore.getState().user?.id??null;
  const route=entry?.route??window.location.pathname;
  capturing=(async()=>{try{
    if(!['/dashboard/seller-workspace','/dashboard/gateways'].includes(route))return;
    if(fragment.length>MAX_ENCODED+4||!fragment.startsWith('#vz='))fail();
    const encoded=fragment.slice(4), handoff=await decodeHandoff(encoded);
    if(generation!==captureGeneration)return;
    if((isBucket(handoff)?'/dashboard/seller-workspace':'/dashboard/gateways')!==route)fail();
    sessionStorage.setItem(STASH,JSON.stringify({encoded,expires:Date.now()+HANDOFF_TTL,account,route,key:crypto.randomUUID()}));
  }catch{
    if (generation === captureGeneration) captureFailure = {account, route, expires: Date.now() + HANDOFF_TTL};
  }})();
  window.dispatchEvent(new Event(HANDOFF_CAPTURED));
  return capturing;
}
export async function consumeHandoff(account:string,route:string,isCurrent:()=>boolean=()=>true):Promise<PendingHandoff|null>{
  await capturing;
  if(!isCurrent())return null;
  try{
    const raw=sessionStorage.getItem(STASH);sessionStorage.removeItem(STASH);if(!raw||raw.length>MAX_EXPANDED*2)return null;
    const item=JSON.parse(raw) as PendingHandoff;
    if(!integer(item.expires)||item.expires<=Date.now()||item.expires>Date.now()+HANDOFF_TTL||item.route!==route||item.account!==null&&item.account!==account||!UUID.test(item.key))return null;
    const handoff=await decodeHandoff(item.encoded);
    return {...item,handoff,account};
  }catch{return null;}
}
// Only opaque server receipt IDs survive a reload. The consumed payload and
// browser identity terms never do. A bucket locator must match current draft.
export function saveAuthorityReceipt(account:string,receipt:AuthorityImportReceipt){
  try{sessionStorage.setItem(RECEIPT,JSON.stringify({account,receipt}));}catch{/* Review remains available in memory. */}
}
export function readAuthorityReceipt(account:string):AuthorityImportReceipt|null{
  try{
    const value=JSON.parse(sessionStorage.getItem(RECEIPT)??'null');
    if(value?.account!==account)return null;
    const receipt=value.receipt as AuthorityImportReceipt;
    return [receipt.import_id,receipt.draft_id,receipt.authority_version_id].every(id=>UUID.test(id))&&
      (receipt.listing_id===null||UUID.test(receipt.listing_id))?receipt:null;
  }catch{return null;}
}
type StandaloneSample = Extract<EstateSample, {mode: 'standalone'}>;
export type EstateSampleLocator = {importId: string; commitment: StandaloneSample};

// Keep only the reviewed sample commitment, never its bytes, the ZIP, a name
// typed by the seller, or the full handoff after import.
export function saveEstateSampleLocator(pending: PendingHandoff, receipt: AuthorityImportReceipt) {
  if (!isEstate(pending.handoff) || pending.handoff.sample.mode !== 'standalone' || pending.expires <= Date.now()) return;
  try {
    sessionStorage.setItem(ESTATE_SAMPLE_STASH, JSON.stringify({
      account: pending.account, expires: pending.expires, route: pending.route,
      importId: receipt.import_id, draftId: receipt.draft_id, sample: pending.handoff.sample,
    }));
  } catch {/* The current review still has the commitment. */}
}

export function readEstateSampleLocator(account: string, route: string, draftId?: string | null): EstateSampleLocator | null {
  if (!draftId) return null;
  try {
    const raw = sessionStorage.getItem(ESTATE_SAMPLE_STASH);
    if (!raw || raw.length > 1024) return null;
    const value = JSON.parse(raw);
    if (value.account !== account || value.route !== route || !integer(value.expires) || value.expires <= Date.now() ||
        value.expires > Date.now() + HANDOFF_TTL || value.draftId !== draftId || !uuid(value.importId)) return null;
    const sample = record(value.sample);
    exact(sample, ['mode', 'name', 'size', 'sha256']);
    if (sample.mode !== 'standalone' || !oneOf(sample.name, ['sample.txt', 'sample.csv']) || !artifact(sample)) return null;
    return {importId: value.importId, commitment: sample as StandaloneSample};
  } catch {return null;}
}

export function forgetEstateSampleLocator() {
  try {sessionStorage.removeItem(ESTATE_SAMPLE_STASH);} catch {/* There is no retained locator. */}
}

export function useHandoffBoundary(){
  // This security boundary intentionally sanitizes the external URL during
  // render, before the layout can render an error or schedule a redirect.
  // Capture is idempotent after replaceState; decoding never updates React.
  if(typeof window!=='undefined')void captureHandoff();
  useEffect(()=>{
    void captureHandoff();
    const change=()=>{void captureHandoff();};window.addEventListener('hashchange',change);
    // An unauthenticated stash survives first login. Later identity changes
    // clear the stash and fence in-flight decoding.
    let owner=useAuthStore.getState().user?.id??null;
    const unsubscribe=useAuthStore.subscribe(state=>{const next=state.user?.id??null;if(owner!==null&&owner!==next){clearHandoff();try{sessionStorage.removeItem(RECEIPT);}catch{/* No retained receipt. */}}owner=next;});
    return()=>{unsubscribe();window.removeEventListener('hashchange',change);};
  },[]);
}

export const VECTOR_NAMES=['manifest.json','chunks.parquet','documents.parquet','README.md','examples/query.py','examples/query.json'];
export function requireVectorNames(names:string[]){if(names.length!==6||new Set(names).size!==6||names.some(n=>!VECTOR_NAMES.includes(n)))fail();}
export function matchingConnections(handoff:BucketHandoff,connections:SellerWorkspaceConnection[]){
  const h = bucketSource(handoff);
  return connections.filter(c=>c.status==='verified'&&c.provider===h.provider&&c.bucket===h.bucket && (c.provider==='aws'?c.region===h.region:c.provider_account_id===h.account_id)&&
    (c.scope==='whole_bucket'||!c.prefix||h.pack_prefix.startsWith((c.prefix??'').replace(/\/$/,'')+'/')));
}
export async function bucketTarget(handoff:BucketHandoff,c:SellerWorkspaceConnection,objects:WorkspaceObject[]):Promise<SourceContent>{
  const h = bucketSource(handoff);
  if (isEstate(handoff)) {
    if (objects.length !== 1 || objects[0].key !== h.pack_prefix + handoff.zip.name || objects[0].size !== handoff.zip.size) fail();
  } else requireVectorNames(objects.map(o=>o.key.startsWith(h.pack_prefix)?o.key.slice(h.pack_prefix.length):''));
  const tuples=objects.map(o=>[o.key,'"'+o.etag.replace(/^"|"$/g,'')+'"',o.size] as [string,string,number]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(tuples)));
  if(objects.length!==h.file_count||Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')!==h.selection_sha256)fail();
  return {connection_id:c.id,connection_version:c.version,version_mode:'current',objects:objects.map(({key,version_id,etag,size})=>({key,version_id,etag,size}))};
}
export function matchGateway(h:GatewayHandoff,files:GatewayFile[]):GatewayFile[]{
  const selected=gatewayPairs(h).map(pair=>{
    const matches=files.filter(f=>f.present&&f.description.state==='described'&&f.description.described_at!==null&&Date.parse(f.changed_at)<=Date.parse(f.description.described_at)&&f.size_bytes===pair.size&&f.description.sha256===pair.sha256);
    return matches.length===1?matches[0]:fail();
  });
  if (!isEstate(h)) requireVectorNames(selected.map(f=>f.display_name==='query.py'?'examples/query.py':f.display_name==='query.json'?'examples/query.json':f.display_name));return selected;
}
export function identityMatches(terms:string[],values:string[]):string[]{
  const normalize=(s:string)=>s.normalize('NFKC').toLocaleLowerCase('en-US');
  return values.filter(v=>terms.some(t=>t.trim()&&normalize(v).includes(normalize(t.trim()))));
}
export function authorityCode(error:unknown):string|undefined{
  const root=error as {message?:string;response?:{data?:{detail?:string|{code?:string}}}};
  const detail=root?.response?.data?.detail;
  return typeof detail==='string'?detail:detail?.code??root?.message;
}
export function authorityMessage(error:unknown):string{
  const again='Export the listing again from vectorAIz, then open the new link.';
  const refresh='The files or names changed. Refresh the review and check them again.';
  const unavailable='Listing imports are not available on this account yet. Contact support.';
  const signin='Your sign-in changed. Sign in again, then retry.';
  const table:Record<string,string>={AUTHORITY_DRAFT_IN_PROGRESS:DRAFT_IN_PROGRESS,DRAFT_SUPERSEDED:DRAFT_SUPERSEDED_MESSAGE};
  for(const code of ['ACCOUNT_CHANGED','ENTRY_REQUIRED'])table['AUTHORITY_'+code]=signin;
  for(const code of ['CSRF_REQUIRED','SESSION_CHANGED','FIRST_PARTY_SESSION_REQUIRED'])table[code]=signin;
  for(const code of ['SOURCE_MISMATCH','SOURCE_AMBIGUOUS','VECTOR_SELECTION_REQUIRED','HANDOFF_MALFORMED','HANDOFF_PACK_ID_UNSUPPORTED'])table['AUTHORITY_'+code]=again;
  for(const code of ['PURCHASER_STALE','SOURCE_STALE','BINDING_STALE','NATIVE_REVIEW_REQUIRED','REVIEW_REQUIRED','CONFIRMATION_MALFORMED'])table['AUTHORITY_'+code]=refresh;
  for(const code of ['IMPORT_DISABLED','VERSION_NOT_FOUND'])table['AUTHORITY_'+code]=unavailable;
  for(const code of ['IMPORT_KEY_CONFLICT','CONFIRMATION_KEY_CONFLICT'])table['AUTHORITY_'+code]='Start the import again from vectorAIz.';
  table.AUTHORITY_LISTING_DISABLED='Your company has turned listing off. Ask your company administrator to enable listing, then retry.';
  table.SELLER_DISABLED='Selling from vectorAIz is not available yet. Contact support.';
  const detail=(error as {response?:{data?:{detail?:{field?:unknown;message?:unknown;code?:unknown}}}})?.response?.data?.detail;
  if(detail&&typeof detail==='object'&&!detail.code&&typeof detail.field==='string'&&typeof detail.message==='string')return detail.message+((error as {response?:{status?:number}}).response?.status===422&&/contact details/i.test(detail.message)?' Edit it in vectorAIz and export again.':'');
  table.AUTHORITY_REQUEST_TOO_LARGE='Export again from vectorAIz with a smaller draft.';
  return customerRefusal(error,table,error instanceof HandoffError?again:'We could not complete the import or review. Try again, or contact support.');
}

export function estateIdentityIssue(terms: string[], host: string | null | undefined, names: string[]): string | null {
  if (!terms.some(term => term.trim())) return 'Enter at least one name to keep private before continuing.';
  if (!host) return 'We could not check the gateway address. Refresh the review and try again.';
  if (identityMatches(terms, [host]).length) return 'A private name appears in the gateway address. Choose a gateway with a neutral address.';
  if (identityMatches(terms, names).length) return 'A private name appears in the delivery name. Check the names you entered before continuing.';
  return null;
}

export function estateMessage(error: unknown): string {
  const code = authorityCode(error);
  const status = (error as {response?: {status?: number}})?.response?.status;
  const messages: Record<string, string> = {
    AUTHORITY_REVIEW_REQUIRED: 'This text was reviewed in vectorAIz. Open vectorAIz to edit it and review the listing again.',
    AUTHORITY_SAMPLE_MISMATCH: 'The selected file differs from the reviewed sample.',
    AUTHORITY_SAMPLE_FORMAT: 'This file could not be read as reviewed text or comma-separated values. Choose the file exported by vectorAIz.',
    AUTHORITY_SAMPLE_REQUIRED: 'Choose the reviewed sample before continuing.',
    AUTHORITY_REQUEST_TOO_LARGE: 'The listing link is too large to open. Review a shorter description in vectorAIz and open a fresh link.',
    AUTHORITY_SAMPLE_TOO_LARGE: 'The reviewed sample is too large to upload. Choose a smaller sample in vectorAIz and review the listing again.',
    AUTHORITY_MANDATE_NOT_CURRENT: 'The mandate is no longer current.',
    AUTHORITY_LISTING_STOPPED: 'The mandate has been withdrawn. Renew it in vectorAIz before publishing again.',
    AUTHORITY_ENFORCEMENT_UNAVAILABLE: 'We could not verify the current listing review. Try again.',
    AUTHORITY_REVIEW_STALE: 'The saved review changed. Refresh the review before continuing.',
    AUTHORITY_BINDING_STALE: 'The saved review changed. Refresh the review before continuing.',
    AUTHORITY_PURCHASER_STALE: 'The gateway files changed. Check the files again before continuing.',
    AUTHORITY_ESTATE_OPEN_ENDED_DISABLED: 'An open-ended mandate cannot be used for this listing. Review a dated mandate in vectorAIz.',
    AUTHORITY_DRAFT_IN_PROGRESS: DRAFT_IN_PROGRESS,
    DRAFT_SUPERSEDED: DRAFT_SUPERSEDED_MESSAGE,
    CSRF_REQUIRED: 'Your sign-in changed. Sign in again, then retry.',
    FIRST_PARTY_SESSION_REQUIRED: 'Sign in again before continuing.',
    SESSION_CHANGED: 'Your sign-in changed. Sign in again, then retry.',
  };
  if (code && Object.hasOwn(messages, code)) return messages[code];
  if (status === 503) return messages.AUTHORITY_ENFORCEMENT_UNAVAILABLE;
  if (status === 401) return messages.FIRST_PARTY_SESSION_REQUIRED;
  if (status === 413) return messages.AUTHORITY_SAMPLE_TOO_LARGE;
  return error instanceof HandoffError || status === 422
    ? 'Open a fresh listing link from vectorAIz and try again.'
    : 'We could not complete this step. Try again, or open a fresh link from vectorAIz.';
}
