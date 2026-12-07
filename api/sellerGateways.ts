import { api } from './client';
import { gatewayErrorCode } from './gatewayDelivery';
import { sessionCsrf } from '@/lib/session-csrf';
import { useAuthStore } from '@/store/auth';
import type { AxiosRequestConfig, AxiosResponse } from 'axios';
import type { DoorCheck, FilesPage, GatewayFile, GatewayMessageType, PairingCode, ReceivedPage, SellerGateway, WithRetry } from '@/types/sellerGateway';

import { isGatewayRelease, type GatewayOnboarding, type GatewayOnboardingSelectors, type GatewayPreparation, type GatewayRelease, type PairingAttempt, type PairingAttemptInput, type PairingCapabilities } from '@/types/sellerGateway';

/** Backend #1166: absent until deployed; never infer a revision from PATCH. */
export type AuthorityGateway = SellerGateway & {gateway_metadata_revision?:number};
export type AuthorityFilesPage = FilesPage & {gateway_metadata_revision?:number};

const gatewayPath = (id: string) => `/gateways/${encodeURIComponent(id)}`;
const filePath = (id: string, fileId: string) => `${gatewayPath(id)}/files/${encodeURIComponent(fileId)}`;

function retryAfterSeconds(headers: AxiosResponse['headers'] | undefined): number | null {
  const header = headers?.['retry-after'];
  if (header == null) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds);
  const retryAt = Date.parse(String(header));
  const serverDate = Date.parse(String(headers?.date));
  return Number.isFinite(retryAt) && Number.isFinite(serverDate)
    ? Math.max(0, Math.ceil((retryAt - serverDate) / 1000))
    : null;
}

function withRetry<T>(response: AxiosResponse<T>): WithRetry<T> {
  return { data: response.data, retryAfter: retryAfterSeconds(response.headers) };
}

export class PairingRequestError extends Error {
  constructor(
    readonly status: number | undefined,
    readonly code: string | null,
    readonly retryAfter: number | null,
    readonly retryAt: string | null,
  ) {
    super('Pairing request could not be completed');
  }
}

const safePairingCodes = ['pairing_rate_limited', 'pairing_retry', 'pairing_creation_closed', 'gateway_disabled'];

export function pairingRequestError(error: unknown): PairingRequestError {
  if (error instanceof PairingRequestError) return error;
  const response = (error as { response?: AxiosResponse })?.response;
  const details = response?.data?.error?.details;
  const retryAt = details?.retry_at;
  const code = gatewayErrorCode(error);
  return new PairingRequestError(
    response?.status,
    code && safePairingCodes.includes(code) ? code : null,
    retryAfterSeconds(response?.headers) ??
      (Number.isFinite(details?.retry_after_seconds) ? Math.max(0, details.retry_after_seconds) : null),
    typeof retryAt === 'string' && Number.isFinite(Date.parse(retryAt)) ? retryAt : null,
  );
}

export async function createPairingCode(signal?: AbortSignal): Promise<PairingCode> {
  try {
    const path = '/gateways/pairing-codes';
    return (signal ? await api.post<PairingCode>(path, {}, { signal }) : await api.post<PairingCode>(path, {})).data;
  } catch (error) {
    throw pairingRequestError(error);
  }
}

export async function getPairingCapabilities(signal?: AbortSignal): Promise<PairingCapabilities> {
  const { data } = await api.get<PairingCapabilities>('/gateways/pairing-capabilities', { signal });
  if (data.schema_version !== 1 || typeof data.onboarding_enabled !== 'boolean' ||
      !['legacy', 'new', 'closed'].includes(data.pairing_mode)) {
    throw new Error('Unsupported pairing capabilities');
  }
  return data;
}

const attemptsPath = '/gateways/pairing-attempts';

export async function createPairingAttempt(input: PairingAttemptInput, signal: AbortSignal): Promise<WithRetry<PairingAttempt>> {
  try {
    return withRetry(await api.post<PairingAttempt>(attemptsPath, input, { signal }));
  } catch (error) {
    // Axios errors retain the complete request body. Keep it out of caller errors.
    throw pairingRequestError(error);
  }
}

export async function getPairingAttempt(id: string, signal: AbortSignal): Promise<WithRetry<PairingAttempt>> {
  return withRetry(await api.get<PairingAttempt>(`${attemptsPath}/${encodeURIComponent(id)}`, { signal }));
}

export async function getPairingAttemptByRequest(id: string, signal: AbortSignal): Promise<WithRetry<PairingAttempt>> {
  return withRetry(await api.get<PairingAttempt>(`${attemptsPath}/by-request/${encodeURIComponent(id)}`, { signal }));
}

export async function cancelPairingAttempt(id: string, signal: AbortSignal): Promise<WithRetry<PairingAttempt>> {
  return withRetry(await api.delete<PairingAttempt>(`${attemptsPath}/${encodeURIComponent(id)}`, { signal }));
}

export async function getGatewayOnboarding(signal: AbortSignal, selectors?: GatewayOnboardingSelectors): Promise<WithRetry<GatewayOnboarding>> {
  const result = withRetry(await api.get<GatewayOnboarding>('/gateways/onboarding', { signal, params: selectors, timeout: 15_000 }));
  const { data } = result;
  if (data?.schema_version !== 1 || !Number.isFinite(Date.parse(data.as_of)) ||
      typeof data.ready_to_list !== 'boolean' || !Array.isArray(data.items) ||
      !Array.isArray(data.missing_steps) || !data.evidence ||
      (selectors?.gateway_id && data.gateway_id !== selectors.gateway_id) ||
      !Number.isInteger(data.retry_after_seconds) || data.retry_after_seconds < 1 || data.retry_after_seconds > 60) {
    throw new Error('Unsupported gateway checklist');
  }
  return result;
}

export function gatewayChecklistRequestError(error: unknown) {
  const response = (error as { response?: AxiosResponse })?.response;
  const reset = Date.parse(response?.data?.error?.details?.reset_at);
  const now = Date.parse(String(response?.headers?.date));
  return {
    code: gatewayErrorCode(error),
    retryAfter: retryAfterSeconds(response?.headers) ??
      (Number.isFinite(reset) ? Math.max(0, Math.ceil((reset - (Number.isFinite(now) ? now : Date.now())) / 1000)) : null),
    resetAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null,
  };
}

function onboardingMutationOptions(signal: AbortSignal) {
  const token = useAuthStore.getState().token;
  if (!token) throw new Error('FIRST_PARTY_SESSION_REQUIRED');
  return { signal, headers: { 'X-CSRF-Token': sessionCsrf(token) } };
}

export async function startGatewayOnboarding(requestId: string, signal: AbortSignal): Promise<{ started_at: string }> {
  return (await api.post<{ started_at: string }>('/gateways/onboarding-start', { request_id: requestId }, onboardingMutationOptions(signal))).data;
}

export async function saveGatewayPreparation(input: GatewayPreparation, signal: AbortSignal): Promise<GatewayOnboarding> {
  return (await api.patch<GatewayOnboarding>('/gateways/onboarding', input, onboardingMutationOptions(signal))).data;
}

export async function acknowledgeGatewayLocalReport(id: string, signal: AbortSignal): Promise<void> {
  await api.patch(`${gatewayPath(id)}/onboarding`, { local_report_ack: true }, onboardingMutationOptions(signal));
}

export async function getGatewayRelease(signal: AbortSignal): Promise<GatewayRelease> {
  const response = await fetch(`${api.defaults.baseURL}/gateways/release-configuration`, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('Gateway release lookup failed');
  const data: unknown = await response.json();
  if (!isGatewayRelease(data)) throw new Error('Unsupported gateway release');
  return data;
}

export async function listSellerGateways(): Promise<AuthorityGateway[]> {
  return (await api.get<{ gateways: AuthorityGateway[] }>('/gateways')).data.gateways;
}
export async function getSellerGateway(id: string): Promise<AuthorityGateway> {
  return (await api.get<AuthorityGateway>(gatewayPath(id))).data;
}
export async function patchSellerGateway(id: string, body: { name?: string; door_url?: string | null }): Promise<SellerGateway> {
  return (await api.patch<SellerGateway>(gatewayPath(id), body)).data;
}
export async function revokeSellerGateway(id: string, confirmOpenOrders = false): Promise<void> {
  await api.delete(gatewayPath(id), { data: confirmOpenOrders ? { confirm_open_orders: true } : {} });
}
export async function startDoorCheck(id: string, signal?: AbortSignal): Promise<WithRetry<{ door_check: DoorCheck; next_attempt_at?: string }>> {
  const path = `${gatewayPath(id)}/door-check`;
  type DoorCheckResponse = { door_check: DoorCheck; next_attempt_at?: string };
  const response = signal
    ? await api.post<DoorCheckResponse>(path, {}, { signal })
    : await api.post<DoorCheckResponse>(path, {});
  return withRetry(response);
}
export async function acknowledgeGatewayIdentity(id: string): Promise<SellerGateway> {
  return (await api.post<SellerGateway>(`${gatewayPath(id)}/identity-acknowledgement`, { acknowledged: true })).data;
}
export async function listGatewayFiles(id: string, cursor?: string, limit = 100): Promise<AuthorityFilesPage> {
  return (await api.get<AuthorityFilesPage>(`${gatewayPath(id)}/files`, { params: { cursor, limit } })).data;
}
export interface GatewayListingSource { type: 'gateway'; gateway_id: string; file_ids: string[] }
export async function getGatewayListingSource(listingId: string, options?: Pick<AxiosRequestConfig, 'timeout' | 'signal'>): Promise<GatewayListingSource | null> {
  return (await api.get<{ source: GatewayListingSource | null }>(`/listings/${encodeURIComponent(listingId)}/gateway-source`, options)).data.source;
}
export async function saveGatewayListingSource(listingId: string, source: GatewayListingSource): Promise<GatewayListingSource> {
  return (await api.put<{ source: GatewayListingSource }>(`/listings/${encodeURIComponent(listingId)}/gateway-source`, { source })).data.source;
}
export async function getGatewayFile(id: string, fileId: string): Promise<WithRetry<GatewayFile>> {
  return withRetry(await api.get<GatewayFile>(filePath(id, fileId)));
}
export async function describeGatewayFile(id: string, fileId: string): Promise<WithRetry<GatewayFile>> {
  return withRetry(await api.post<GatewayFile>(`${filePath(id, fileId)}/describe`, { confirm: true }));
}
export async function listReceivedMessages(id: string, cursor?: string, limit = 100, messageType?: GatewayMessageType): Promise<ReceivedPage> {
  return (await api.get<ReceivedPage>(`${gatewayPath(id)}/received`, { params: { cursor, limit, message_type: messageType } })).data;
}

export function gatewayErrorDetails(error: unknown): { open_order_count?: number } | null {
  const details = (error as { response?: { data?: { error?: { details?: unknown } } } })?.response?.data?.error?.details;
  return details && typeof details === 'object' ? details as { open_order_count?: number } : null;
}

/** Selection and revision come from the same pages. A moving inventory must
 * start again; a subsequent gateway detail read cannot repair this selection. */
export async function readAuthorityGatewayFiles(id:string):Promise<{files:GatewayFile[];revision:number}|null>{
  let cursor:string|undefined;let revision:number|undefined;
  const files:GatewayFile[]=[];const cursors=new Set<string>();const ids=new Set<string>();
  for(let page=0;page<1000;page++){
    const result=await listGatewayFiles(id,cursor);
    const value=result.gateway_metadata_revision;
    if(value===undefined)return null;
    if(!Number.isSafeInteger(value)||value<0||revision!==undefined&&revision!==value)throw new Error('AUTHORITY_PURCHASER_STALE');
    revision=value;
    for(const file of result.files){if(ids.has(file.file_id))throw new Error('AUTHORITY_PURCHASER_STALE');ids.add(file.file_id);files.push(file);}
    if(!result.next_cursor)return {files,revision};
    if(cursors.has(result.next_cursor))throw new Error('AUTHORITY_PURCHASER_STALE');
    cursors.add(result.next_cursor);cursor=result.next_cursor;
  }
  throw new Error('AUTHORITY_PURCHASER_STALE');
}

export async function publishEstateGateway(listingId: string, versionId: string, bindingHash: string, key: string, signal?: AbortSignal) {
  const {nativeWrite} = await import('./connector-seller-settings');
  return nativeWrite(`/listings/${encodeURIComponent(listingId)}/publish`, {
    contract_version: 'listing-authority-v1', authority_version_id: versionId,
    expected_binding_hash: bindingHash, idempotency_key: key,
  }, signal);
}
