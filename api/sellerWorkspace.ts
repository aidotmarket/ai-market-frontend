import axios from 'axios';
import { sessionCsrf } from '@/lib/session-csrf';
import { authSessionOwner, isAuthSessionOwner } from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import { api } from './client';
import {isEstateCapability, type EstatePublishedMandate, type ListingAuthorityReferences} from './listingAuthority';

const BASE_PATH = '/seller-workspace';
const SAFE_IDEMPOTENCY_KEY = /^[a-z0-9][a-z0-9_.:-]{0,127}$/;

export type CapabilityStatus = 'available' | 'disabled' | 'unavailable';

export interface CapabilityStage {
  enabled: boolean;
  status: CapabilityStatus;
  reason: string;
}

export interface ProviderCapabilities {
  connect: CapabilityStage;
  profile: CapabilityStage;
  discovery?: CapabilityStage | null;
  publish: CapabilityStage;
  delivery: CapabilityStage;
}

export type ConnectionScope = 'prefix' | 'whole_bucket';
export interface WholeBucketConfirmation { version: string; text: string }

export interface SellerWorkspaceCapabilities {
  whole_bucket_confirmation?: WholeBucketConfirmation | null;
  master: CapabilityStage;
  drafts?: CapabilityStage | null;
  listing_assistant?: CapabilityStage | null;
  sources?: CapabilityStage | null;
  review?: CapabilityStage | null;
  approval?: CapabilityStage | null;
  /** Backend ba3889064106cd2c4c815a69a25ba7b9bbb3b3d4 omits this flag-off and emits CapabilityStage flag-on. */
  samples?: CapabilityStage | null;
  sample_amendments?: CapabilityStage | null;
  /** Present only when the backend LISTING_LICENSES_ENABLED capability is on. */
  listing_licenses?: boolean;
  providers: {
    aws: ProviderCapabilities;
    r2: ProviderCapabilities;
  };
}

export type ConnectionStatus =
  | 'pending_authorization'
  | 'verified'
  | 'disabled'
  | 'revoked'
  | 'error'
  | 'expired';

export type RotationSubstate =
  | 'none'
  | 'pending_verification'
  | 'old_value_removal'
  | 'complete'
  | 'failed';

export interface SellerWorkspaceConnection extends ListingAuthorityReferences {
  id: string;
  provider: 'aws' | 'r2';
  status: ConnectionStatus;
  rotation_substate: RotationSubstate;
  version: number;
  provider_account_id: string | null;
  role_arn: string | null;
  bucket: string | null;
  prefix: string | null;
  scope?: ConnectionScope;
  region: string | null;
  authorization_expires_at: string;
  rotation_deadline: string | null;
  verified_at: string | null;
  rotated_at: string | null;
  revoked_at: string | null;
  disabled_at: string | null;
  expired_at: string | null;
  last_verification_status: string | null;
  redacted_error_code: string | null;
}

export interface AWSAuthorization {
  principal_arn: string;
  external_id: string;
  trust_policy: Record<string, unknown>;
  expires_at: string;
  expires_in_seconds: number;
  purpose: 'aws_external_id' | 'aws_external_id_rotation';
}

export interface ConnectionCreateResponse {
  connection: SellerWorkspaceConnection;
  authorization: AWSAuthorization | null;
}

export interface ConnectionMutationResponse {
  connection: SellerWorkspaceConnection;
  replayed: boolean;
}

export interface ConnectionScopeInput {
  scope?: ConnectionScope;
  whole_bucket_confirmed?: boolean;
  confirmation_version?: string;
}

export interface ConnectionVerifyRequest extends ConnectionScopeInput {
  role_arn: string;
  bucket: string;
  prefix: string;
  region: string;
}

export type SellerWorkspaceErrorCode =
  | 'authentication_required'
  | 'two_factor_required'
  | 'active_seller_required'
  | 'unavailable'
  | 'authorization_expired'
  | 'invalid_scope'
  | 'verification_failed'
  | 'verification_outcome_unknown'
  | 'rate_limited'
  | 'conflict'
  | 'not_found'
  | 'unknown';

export class SellerWorkspaceApiError extends Error {
  constructor(
    public readonly code: SellerWorkspaceErrorCode,
    public readonly status?: number,
    public readonly detail?: string,
  ) {
    super(code);
    this.name = 'SellerWorkspaceApiError';
  }
}

function safeError(error: unknown): SellerWorkspaceApiError {
  if (error instanceof SellerWorkspaceApiError) return error;
  if (!axios.isAxiosError(error)) return new SellerWorkspaceApiError('unknown');

  const status = error.response?.status;
  const backendDetail: unknown = error.response?.data?.detail;
  const detail = typeof backendDetail === 'string' ? backendDetail : undefined;
  const mapped = (code: SellerWorkspaceErrorCode) => new SellerWorkspaceApiError(code, status, detail);
  if (status === 401) return mapped('authentication_required');
  if (status === 403 && detail === 'Complete 2FA setup before connecting cloud storage') return mapped('two_factor_required');
  if (status === 403) return mapped('active_seller_required');
  if (status === 404) return mapped('not_found');
  if (status === 429) return mapped('rate_limited');
  if (status === 503 && detail === 'Connection verification outcome is unknown') {
    return mapped('verification_outcome_unknown');
  }
  if (status === 503) return mapped('unavailable');
  if (status === 409 && detail === 'Connection authorization is unavailable') {
    return mapped('authorization_expired');
  }
  if (status === 409) return mapped('conflict');
  if (status === 422 && detail === 'Connection scope is invalid') {
    return mapped('invalid_scope');
  }
  if (status === 422) return mapped('verification_failed');
  return mapped('unknown');
}

async function safely<T>(request: Promise<{ data: T }>): Promise<T> {
  try {
    return (await request).data;
  } catch (error) {
    throw safeError(error);
  }
}

function mutationHeaders(idempotencyKey: string) {
  if (!SAFE_IDEMPOTENCY_KEY.test(idempotencyKey)) {
    throw new SellerWorkspaceApiError('unavailable');
  }
  return { 'Idempotency-Key': idempotencyKey };
}

export function createIdempotencyKey(operation: string): string {
  const randomUUID = globalThis.crypto?.randomUUID;
  if (!randomUUID) {
    throw new SellerWorkspaceApiError('unavailable');
  }
  const uuid = randomUUID.call(globalThis.crypto).toLowerCase();
  const maxOperationLength = 128 - 'sw..'.length - uuid.length;
  const safeOperation = operation
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]/g, '-')
    .slice(0, maxOperationLength);
  const key = `sw.${safeOperation}.${uuid}`;
  if (!safeOperation || !SAFE_IDEMPOTENCY_KEY.test(key)) {
    throw new SellerWorkspaceApiError('unavailable');
  }
  return key;
}

export function isAWSConnectionAvailable(capabilities: SellerWorkspaceCapabilities): boolean {
  const connect = capabilities?.providers?.aws?.connect;
  return (
    capabilities?.master?.enabled === true &&
    capabilities.master.status === 'available' &&
    connect?.enabled === true &&
    connect.status === 'available'
  );
}

export function isR2ConnectionAvailable(capabilities: SellerWorkspaceCapabilities): boolean {
  const connect=capabilities?.providers?.r2?.connect;
  return capabilities?.master?.enabled === true && capabilities.master.status === 'available'
    && connect?.enabled === true && connect.status === 'available';
}

export function isStorageDiscoveryAvailable(capabilities: SellerWorkspaceCapabilities): boolean {
  const discovery=capabilities?.providers?.r2?.discovery;
  return isAWSDiscoveryAvailable(capabilities) || (isR2ConnectionAvailable(capabilities)
    && discovery?.enabled === true && discovery.status === 'available');
}

export interface R2ConnectionInput extends ConnectionScopeInput {
  account_id:string; jurisdiction:'default'|'eu'|'us'|'fedramp'; bucket:string; prefix:string;
  access_key_id:string; secret_access_key:string; dedicated_bucket_readonly:true; expected_version:number;
}

export function saveR2Connection(input:R2ConnectionInput,idempotencyKey:string,connectionId?:string):Promise<ConnectionMutationResponse> {
  const options={headers:mutationHeaders(idempotencyKey)};
  return safely(connectionId
    ? api.put(`${BASE_PATH}/connections/${encodeURIComponent(connectionId)}/r2-credentials`,input,options)
    : api.post(`${BASE_PATH}/connections/r2`,input,options));
}

export function getSellerWorkspaceCapabilities(): Promise<SellerWorkspaceCapabilities> {
  return safely(api.get(`${BASE_PATH}/capabilities`));
}

export async function listSellerWorkspaceConnections(signal?: AbortSignal): Promise<SellerWorkspaceConnection[]> {
  const response = await safely<{ connections: SellerWorkspaceConnection[] }>(
    signal ? api.get(`${BASE_PATH}/connections`, {signal}) : api.get(`${BASE_PATH}/connections`)
  );
  return response.connections;
}

export function createSellerWorkspaceConnection(
  idempotencyKey: string
): Promise<ConnectionCreateResponse> {
  return safely(
    api.post(`${BASE_PATH}/connections`, { provider: 'aws' }, {
      headers: mutationHeaders(idempotencyKey),
    })
  );
}

export function getSellerWorkspaceAuthorization(connectionId: string): Promise<AWSAuthorization> {
  return safely(api.get(`${BASE_PATH}/connections/${connectionId}/authorization`));
}

export function verifySellerWorkspaceConnection(
  connectionId: string,
  scope: ConnectionVerifyRequest,
  idempotencyKey: string
): Promise<ConnectionMutationResponse> {
  return safely(
    api.post(`${BASE_PATH}/connections/${connectionId}/verify`, scope, {
      headers: mutationHeaders(idempotencyKey),
    })
  );
}

export function rotateSellerWorkspaceConnection(
  connectionId: string,
  action: 'start' | 'complete',
  idempotencyKey: string
): Promise<ConnectionCreateResponse> {
  return safely(
    api.post(`${BASE_PATH}/connections/${connectionId}/rotate`, { action }, {
      headers: mutationHeaders(idempotencyKey),
    })
  );
}

export function disconnectSellerWorkspaceConnection(
  connectionId: string,
  idempotencyKey: string
): Promise<ConnectionMutationResponse> {
  return safely(
    api.post(`${BASE_PATH}/connections/${connectionId}/disconnect`, undefined, {
      headers: mutationHeaders(idempotencyKey),
    })
  );
}

export function isAWSDiscoveryAvailable(capabilities: SellerWorkspaceCapabilities): boolean {
  const stage = capabilities?.providers?.aws?.discovery;
  return isAWSConnectionAvailable(capabilities) && stage?.enabled === true && stage.status === 'available';
}

export function isAWSProfilingAvailable(capabilities: SellerWorkspaceCapabilities): boolean {
  const profile = capabilities?.providers?.aws?.profile;
  return capabilities?.master?.enabled === true && capabilities.master.status === 'available'
    && profile?.enabled === true && profile.status === 'available';
}

export interface WorkspaceObject {
  key: string;
  version_id: string | null;
  etag: string;
  size: number;
  last_modified: string;
  format_candidate: 'csv' | 'tsv' | 'json' | 'jsonl' | 'parquet' | 'unknown';
}

export interface WorkspaceProfileJob {
  id: string;
  connection_id: string;
  runtime_id: string;
  state: 'queued' | 'starting' | 'running' | 'validating_result' | 'cancel_requested' | 'succeeded' | 'failed' | 'cancelled' | 'expired';
  version: number;
  attempt: number;
  objects_completed: number;
  source_bytes_read: number;
  rows_examined: number;
  field_records_emitted: number;
  safe_failure_code: string | null;
  evidence_ref: string | null;
}

export interface WorkspaceProfileEvidence {
  id: string;
  result: {
    semantic_evidence: {
      observed: { objects_completed: number; rows_examined: number; source_bytes_read: number; truncated: boolean; truncation_reasons: string[] };
      objects: Array<{
        object_ref: string;
        format: string;
        size: number;
        warning_codes: string[];
        fields: Array<{
          position: string;
          physical_type: string;
          non_null_count: number;
          null_count: number;
          pii_classes: string[];
          quality_flags: string[];
        }>;
      }>;
    };
  };
}

export function listWorkspaceObjects(connectionId: string, prefix: string, cursor?: string, limit = 100) {
  return safely<{ objects: WorkspaceObject[]; next_cursor: string | null }>(api.get(
    `${BASE_PATH}/connections/${encodeURIComponent(connectionId)}/source-objects`,
    { params: { prefix, version_mode: 'current', limit, ...(cursor ? { cursor } : {}) } }
  ));
}

export function listWorkspaceProfileJobs(cursor?: string) {
  return safely<{ jobs: WorkspaceProfileJob[]; next_cursor: string | null }>(api.get(
    `${BASE_PATH}/profile-jobs`, { params: { limit: 50, ...(cursor ? { cursor } : {}) } }
  ));
}

export function cancelWorkspaceProfileJob(job: WorkspaceProfileJob, idempotencyKey: string) {
  return safely<WorkspaceProfileJob>(api.post(`${BASE_PATH}/profile-jobs/${encodeURIComponent(job.id)}/cancel`,
    { expected_version: job.version }, { headers: mutationHeaders(idempotencyKey) }));
}

export function getWorkspaceProfileEvidence(evidenceId: string) {
  return safely<WorkspaceProfileEvidence>(api.get(`${BASE_PATH}/profile-evidence/${encodeURIComponent(evidenceId)}`));
}

export interface SampleLimits { max_files:number; max_file_bytes:number; max_total_bytes:number }
// Backend-documented defaults. These are not independently environment-tunable in the client.
export const SAMPLE_MAX_FILES = 10;
export const SAMPLE_MAX_TOTAL_BYTES = 256 * 1024 * 1024;
export const SAMPLE_MAX_FILE_BYTES = 64 * 1024 * 1024;
export const DEFAULT_SAMPLE_LIMITS:SampleLimits={max_files:SAMPLE_MAX_FILES,max_file_bytes:SAMPLE_MAX_FILE_BYTES,max_total_bytes:SAMPLE_MAX_TOTAL_BYTES};

export interface SampleUploadReceipt { index:number; size:number; sha256:string; binding:'etag_md5'|'size_only' }

export async function uploadWorkspaceSample(connectionId:string,sourceVersion:number,index:number,file:File,
  idempotencyKey:string,onProgress:(loaded:number,total:number)=>void,draftId?:string):Promise<SampleUploadReceipt> {
  // An upload resolved through the current-draft pointer can still be organization-bound.
  const owner = authSessionOwner();
  const token = useAuthStore.getState().token;
  const {data} = await api.post<SampleUploadReceipt>(
    `${BASE_PATH}/listing-source/${encodeURIComponent(connectionId)}/${sourceVersion}/samples/${index}`,
    file,
    {params:{size:file.size,...(draftId ? {draft_id:draftId} : {})},
      headers:{...mutationHeaders(idempotencyKey),'Content-Type':'application/octet-stream',
        ...(token ? {'X-CSRF-Token':sessionCsrf(token)} : {})},
      onUploadProgress:event=>onProgress(event.loaded,event.total ?? file.size)},
  );
  if (!isAuthSessionOwner(owner)) throw new Error('SESSION_CHANGED');
  return data;
}

// C2 first-party intake. Private purchaser data is never sent to approval.
export interface AuthorityCapabilities {
  import_enabled:boolean; contract_version:string; handoff_versions:number[];
  estate_import_enabled?: boolean;
  estate_presentation_version?: string;
  estate_inventory_version?: string;
}
export type AuthorityTarget =
  | {type:'bucket';selection:import('./sellerListingSource').SourceContent}
  | {type:'gateway';gateway_id:string;file_ids:string[];expected_metadata_revision:number;delivery_name?:'estate.zip'};
export interface AuthorityImportRequest {
  contract_version:'listing-authority-v1'; handoff:string; idempotency_key:string;
  account_id:string; account_confirmed:true; target_confirmed:true; target:AuthorityTarget;
}
export interface AuthorityImportReceipt {
  import_id:string; draft_id:string; listing_id:string|null; authority_version_id:string;
}
export interface PurchaserView {
  door_host:string|null; seller_attestation:string;
  files:Array<{file_id:string;delivery_name:string;size_bytes:number;columns:Array<{name:string;type?:string}>}>;
}
export interface AuthorityReview {
  authority_version_id:string; binding_hash:string;
  public_review:{public_fields:Record<string,unknown>;rendered_html:string;render_hash:string;presentation_version:string;inventory_version:string};
  native_confirmed:boolean; purchaser_confirmed:boolean; purchaser_view:PurchaserView|null;
  purchaser_view_hash:string|null; gateway_metadata_revision:number|null;
  seller_review?: {
    blocked?: string;
    review_hash?: string;
    render_hash?: string;
    authority_binding_hash?: string;
    public_preview?: {public_fields: Record<string, unknown>};
    statement_variants?: Partial<Record<import('./listingAuthority').AuthorityStatementVariant, string>>;
    frozen_confirmation?: {authority_version_id: string; approval_id?: string; authority_binding_hash?: string; binding_hash?: string; state: string};
  };
  published?: {listing_version_id: string; stop_sequence: number; state: 'current' | 'stopped' | 'historical'; estate?: EstatePublishedMandate};
}

export async function getAuthorityCapabilities(){const {nativeRead}=await import('./connector-seller-settings');return nativeRead<AuthorityCapabilities>('/listing-authority/capabilities');}
export const authorityAvailable=(c:AuthorityCapabilities)=>c.import_enabled===true&&c.contract_version==='listing-authority-v1'&&Array.isArray(c.handoff_versions)&&c.handoff_versions.includes(1);
export const estateAvailable = isEstateCapability;

export interface EstateSampleReceipt {receipt:string;size:number;sha256:string}
export async function uploadEstateSample(importId: string, file: File, mediaType: 'text/plain' | 'text/csv', key: string, signal?: AbortSignal) {
  const {nativeClient, nativeSession, sessionLifecycle} = await import('./connector-seller-settings');
  const same = sessionLifecycle();
  const {headers} = nativeSession();
  signal?.throwIfAborted();
  // A raw File gives the browser a known Content-Length. Length is a forbidden request header in browsers.
  const {data} = await nativeClient.put<EstateSampleReceipt>(`/listing-authority/imports/${encodeURIComponent(importId)}/estate-sample`, file, {
    headers: {...headers, 'Content-Type': mediaType, 'Idempotency-Key': key}, signal,
  });
  if (!same()) throw new Error('SESSION_CHANGED');
  signal?.throwIfAborted();
  return data;
}

export type EstateReconfirmationReceipt = {draft_id: string; authority_version_id: string; listing_id: string};
export async function changeEstateMandate(versionId: string, listingVersion: string, key: string, action: 'withdraw' | 'reconfirm') {
  const {nativeWrite} = await import('./connector-seller-settings');
  return nativeWrite<EstateReconfirmationReceipt | {receipt: string; cutoff_at: string; authority_version_id: string}>(
    `/listing-authority/versions/${encodeURIComponent(versionId)}/estate-${action}`, {
      expected_current_version: listingVersion, idempotency_key: key,
      ...(action === 'withdraw' ? {reason: 'mandate_withdrawn'} : {confirmed: true}),
    },
  );
}

export async function importAuthorityDraft(body: AuthorityImportRequest) {
  // The import router has a separate JSON body limit. Include the 64-character
  // CSRF field added by nativeWrite when measuring the wire request.
  const bytes = new TextEncoder().encode(JSON.stringify({...body, csrf: '0'.repeat(64)})).length;
  if (bytes > 64 * 1024) throw new Error('AUTHORITY_REQUEST_TOO_LARGE');
  const {nativeWrite} = await import('./connector-seller-settings');
  return nativeWrite<AuthorityImportReceipt>('/listing-authority/imports', body);
}
export async function readAuthorityReview(id:string){const {nativeRead}=await import('./connector-seller-settings');return nativeRead<AuthorityReview>('/listing-authority/versions/'+encodeURIComponent(id)+'/review');}
export async function confirmAuthorityReview(review:AuthorityReview,kind:'native'|'purchaser',key:string){
  const {nativeWrite}=await import('./connector-seller-settings');
  return nativeWrite<{event_id:string;authority_version_id:string}>('/listing-authority/versions/'+encodeURIComponent(review.authority_version_id)+'/confirm-'+kind,{
    contract_version:'listing-authority-v1',authority_version_id:review.authority_version_id,
    expected_binding_hash:review.binding_hash,idempotency_key:key,confirmed:true,
    ...(kind==='purchaser'?{gateway_metadata_revision:review.gateway_metadata_revision,view_hash:review.purchaser_view_hash}:{}),
  });
}

export async function setEstateWorkspaceVisibility(listingId: string, versionId: string, listed: boolean, key: string) {
  const {data: result} = await api.post<{listing_id: string; listing_version_id: string; status: string}>(
    `/seller-workspace/listing-publications/${encodeURIComponent(listingId)}/visibility`, {
      request_id: key, expected_version: versionId, expected_status: listed ? 'unlisted' : 'published', listed,
    }).catch((failure: unknown) => {
      if (axios.isAxiosError(failure) && failure.response?.status === 409) throw new Error('AUTHORITY_REVIEW_STALE');
      throw failure;
    });
  if (result.listing_id !== listingId || result.listing_version_id !== versionId ||
      result.status !== (listed ? 'published' : 'unlisted')) throw new Error('AUTHORITY_REVIEW_STALE');
}
