import { sessionCsrf } from '@/lib/session-csrf';
import { scopeMatches, type CheckpointOptions } from './checkpoint';
import type { ListingScope } from './listing';
import type { ListingNavigationResolution } from './listing-admission';
import {
  boundedRequest,
  canonicalUUID,
  httpsOrigin,
  listingReturnMatchesFence,
  validListingReturnOperation,
  type ListingAdmissionSelector,
  type ListingReadbackFence,
  type ListingReturnOperation,
} from './listing-admission-http';

export type ListingBoundGrant = Extract<ReturnType<CheckpointOptions['authorization']>, { status: 'active' }>
  & { scope: ListingScope; accountId: string };

export type ListingPasswordSelection = Readonly<{
  flowId: string;
  listingId: string;
  destination: string;
  attemptId: string;
}>;

export type ListingPasswordMethod = 'password' | 'password-2fa' | 'verified-email-sign-in';

export type ListingPasswordHandoffResult =
  | Readonly<{
      status: 'completed';
      attemptId: string;
      accountId: string;
      method: ListingPasswordMethod;
      checkpointRevision: number;
      attemptGeneration: number;
      serverTime: number;
      registrationReplacement?: boolean;
    }>
  | Readonly<{
      status: 'pending' | 'expired' | 'wrong-flow' | 'interrupted' | 'unavailable';
      serverTime?: number;
    }>;

export type ListingPasswordRestoreResult = Readonly<{
  grant: ListingBoundGrant;
  serverTime: number;
  key: Uint8Array;
  readbackRevision?: number;
}>;

// Expected parallel BE delivery-mount routes behind fail-closed typed adapters.
export const LISTING_VISIT_ABANDON_PATH = '/listing-continuity/visit/abandon';
export const LISTING_CHECKPOINT_ABANDON_PATH = '/listing-continuity/checkpoint/abandon';
export const LISTING_RETURN_RESOLVE_PATH = '/listing-continuity/return/resolve';
export const LISTING_RETURN_HANDOFF_PATH = '/listing-continuity/return/handoff';
export const LISTING_RETURN_RECONCILE_PATH = '/listing-continuity/return/reconcile';
export const LISTING_RETURN_RESTORE_PATH = '/listing-continuity/return/restore';
export const LISTING_RETURN_ADVANCE_PATH = '/listing-continuity/return/advance';

const uuid4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hex64 = /^[a-f0-9]{64}$/;
const listingDestination = /^\/listings\/[a-zA-Z0-9](?:[a-zA-Z0-9._~-]*[a-zA-Z0-9])?$/;
const bearerFormat = /^[\x21-\x7e]{1,4096}$/;
const maxReturnRevision = 99_999_999_999_999;
const lifetime = 60 * 60 * 1000;
const maxJsonBytes = 4096;
const nonCompletedStatuses = new Set(['pending', 'expired', 'wrong-flow', 'interrupted', 'unavailable']);
const passwordMethods = new Set<ListingPasswordMethod>(['password', 'password-2fa', 'verified-email-sign-in']);
const navigationStatuses = new Set<Exclude<ListingNavigationResolution, undefined>>([
  'applied', 'stale', 'never-sent', 'pending', 'unknown', 'denied',
]);

function exact(value: unknown, fields: string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.keys(value).length === fields.length
    && fields.every(field => Object.hasOwn(value, field));
}

function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value) && !value.endsWith('\n') && !value.endsWith('\r');
}

export function validListingPasswordSelection(value: unknown): value is ListingPasswordSelection {
  return exact(value, ['flowId', 'listingId', 'destination', 'attemptId'])
    && matches(value.flowId, uuid4)
    && matches(value.listingId, canonicalUUID)
    && matches(value.destination, listingDestination)
    && matches(value.attemptId, hex64);
}

function validBearer(token: unknown): token is string {
  return matches(token, bearerFormat);
}

function parseKey(key: unknown) {
  if (!Array.isArray(key) || key.length !== 32 || !key.every(byte => integer(byte) && byte <= 255)) return;
  const serverKey = Uint8Array.from(key);
  key.fill(0);
  return serverKey;
}

function parseBoundGrant(
  grant: unknown,
  selection: Pick<ListingPasswordSelection, 'flowId' | 'listingId' | 'destination'>,
  fence: ListingReadbackFence,
  credential: string,
  expectedAccountId: string,
  minimumRevisionFloor: number,
): ListingBoundGrant | undefined {
  if (!exact(grant, ['status', 'scope', 'credential', 'accountId', 'sessionGeneration', 'startedAt', 'expiresAt', 'minimumRevision'])
    || grant.status !== 'active'
    || !matches(grant.accountId, canonicalUUID)
    || grant.accountId !== expectedAccountId
    || typeof grant.sessionGeneration !== 'string'
    || !grant.sessionGeneration
    || grant.sessionGeneration.length > 128
    || /[\r\n\0]/.test(grant.sessionGeneration)
    || !matches(grant.credential, hex64)
    || grant.credential !== credential
    || !integer(grant.minimumRevision)
    || grant.minimumRevision < minimumRevisionFloor
    || grant.minimumRevision > maxReturnRevision
    || !integer(grant.startedAt)
    || !integer(grant.expiresAt)
    || grant.startedAt !== fence.startedAt
    || grant.expiresAt <= grant.startedAt
    || grant.expiresAt > fence.expiresAt
    || grant.expiresAt - grant.startedAt > lifetime) return;
  const { scope } = grant;
  if (!exact(scope, ['kind', 'visitId', 'generation', 'flowId', 'resourceId', 'destination'])
    || scope.kind !== 'listing'
    || !matches(scope.visitId, hex64)
    || scope.generation !== '1'
    || !matches(scope.flowId, uuid4)
    || scope.flowId !== selection.flowId
    || scope.resourceId !== selection.listingId
    || scope.destination !== selection.destination
    || !scopeMatches(scope as ListingScope, fence.scope)) return;
  return Object.freeze({
    ...grant,
    scope: Object.freeze({ ...scope }) as ListingScope,
  }) as ListingBoundGrant;
}

async function postNoStore(
  fetcher: typeof fetch,
  url: string,
  signal: AbortSignal,
  options: { body?: object; credential?: string; accessToken?: string } = {},
) {
  signal.throwIfAborted();
  const encoded = options.body !== undefined ? JSON.stringify(options.body) : undefined;
  if (encoded !== undefined && new TextEncoder().encode(encoded).length > maxJsonBytes) return;
  const headers: Record<string, string> = {};
  if (encoded !== undefined) headers['Content-Type'] = 'application/json';
  if (options.credential) headers['X-Listing-Flow-Grant'] = options.credential;
  if (options.accessToken) {
    headers.Authorization = `Bearer ${options.accessToken}`;
    headers['X-CSRF-Token'] = sessionCsrf(options.accessToken);
  }

  const response = await fetcher(url, {
    method: 'POST',
    mode: 'cors',
    credentials: 'include',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal,
    ...(Object.keys(headers).length > 0 && { headers }),
    ...(encoded !== undefined && { body: encoded }),
  });
  if (signal.aborted) {
    void response.body?.cancel().catch(() => undefined);
    signal.throwIfAborted();
  }
  if (response.redirected || response.url !== url || response.headers.get('cache-control') !== 'no-store') {
    void response.body?.cancel().catch(() => undefined);
    return;
  }
  return response;
}

async function readBoundedJson(response: Response | undefined, signal: AbortSignal, status = 200): Promise<unknown> {
  signal.throwIfAborted();
  if (response?.status !== status || response.headers.get('content-type') !== 'application/json') {
    void response?.body?.cancel().catch(() => undefined);
    return;
  }
  const reader = response.body?.getReader();
  if (!reader) return;
  const buffer = new Uint8Array(maxJsonBytes);
  let length = 0;
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)));
      if (length + value.length > buffer.length) {
        void reader.cancel().catch(() => undefined);
        return;
      }
      buffer.set(value, length);
      length += value.length;
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    buffer.fill(0);
    reader.releaseLock();
  }
}

export async function abandonListingVisitBootstrap(fetcher: typeof fetch, apiOrigin: string): Promise<boolean> {
  if (!httpsOrigin(apiOrigin)) return false;
  try {
    return await boundedRequest(async signal => {
      const response = await postNoStore(fetcher, apiOrigin + LISTING_VISIT_ABANDON_PATH, signal);
      if (response?.status === 204 && response.body === null) return true;
      void response?.body?.cancel().catch(() => undefined);
      return false;
    });
  } catch {
    return false;
  }
}

export async function abandonListingCheckpointDelivery(
  fetcher: typeof fetch,
  apiOrigin: string,
  selector: ListingAdmissionSelector,
): Promise<boolean> {
  if (!httpsOrigin(apiOrigin)
    || !exact(selector, ['admissionId', 'listingId', 'destination'])
    || !matches(selector.admissionId, canonicalUUID)
    || !matches(selector.listingId, canonicalUUID)
    || !matches(selector.destination, listingDestination)) return false;
  const body = { admissionId: selector.admissionId, listingId: selector.listingId, destination: selector.destination };
  try {
    return await boundedRequest(async signal => {
      const response = await postNoStore(fetcher, apiOrigin + LISTING_CHECKPOINT_ABANDON_PATH, signal, { body });
      if (response?.status === 204 && response.body === null) return true;
      void response?.body?.cancel().catch(() => undefined);
      return false;
    });
  } catch {
    return false;
  }
}

export async function resolveListingReturnNavigation(
  fetcher: typeof fetch,
  apiOrigin: string,
  operation: ListingReturnOperation,
  fence: ListingReadbackFence,
  credential: string,
  parent: AbortSignal,
): Promise<ListingNavigationResolution> {
  if (!httpsOrigin(apiOrigin)
    || !matches(credential, hex64)
    || !validListingReturnOperation(operation)
    || !listingReturnMatchesFence(operation, fence)) return;
  const body: ListingReturnOperation = {
    flowId: operation.flowId,
    listingId: operation.listingId,
    destination: operation.destination,
    requestId: operation.requestId,
    previousAttemptId: operation.previousAttemptId,
    entry: operation.entry,
    revision: operation.revision,
    selection: operation.selection.kind === 'turn'
      ? { kind: 'turn', ordinal: operation.selection.ordinal }
      : { kind: 'draft', draftRevision: operation.selection.draftRevision },
  };
  try {
    return await boundedRequest(async signal => {
      const value = await readBoundedJson(
        await postNoStore(fetcher, apiOrigin + LISTING_RETURN_RESOLVE_PATH, signal, { body, credential }),
        signal,
      );
      if (exact(value, ['status']) && typeof value.status === 'string'
        && navigationStatuses.has(value.status as Exclude<ListingNavigationResolution, undefined>)) {
        return value.status as Exclude<ListingNavigationResolution, undefined>;
      }
    }, parent);
  } catch {
    return;
  }
}

export async function requestListingPasswordHandoff(
  fetcher: typeof fetch,
  apiOrigin: string,
  action: 'handoff' | 'reconcile',
  selection: ListingPasswordSelection,
  credential: string,
  accessToken: string,
  parent: AbortSignal,
): Promise<ListingPasswordHandoffResult> {
  if (parent.aborted
    || !httpsOrigin(apiOrigin)
    || (action !== 'handoff' && action !== 'reconcile')
    || !validListingPasswordSelection(selection)
    || !matches(credential, hex64)
    || !validBearer(accessToken)) return { status: 'unavailable' };
  const path = action === 'handoff' ? LISTING_RETURN_HANDOFF_PATH : LISTING_RETURN_RECONCILE_PATH;
  const body: ListingPasswordSelection = {
    flowId: selection.flowId,
    listingId: selection.listingId,
    destination: selection.destination,
    attemptId: selection.attemptId,
  };
  try {
    return await boundedRequest(async signal => {
      const value = await readBoundedJson(
        await postNoStore(fetcher, apiOrigin + path, signal, { body, credential, accessToken }),
        signal,
      );
      signal.throwIfAborted();
      if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'status')) {
        return { status: 'unavailable' };
      }
      const record = value as Record<string, unknown>;
      if (typeof record.status === 'string' && nonCompletedStatuses.has(record.status)) {
        const hasServerTime = Object.hasOwn(record, 'serverTime');
        const expectedFields = hasServerTime ? ['status', 'serverTime'] : ['status'];
        if (!exact(record, expectedFields) || (hasServerTime && (!integer(record.serverTime) || record.serverTime <= 0))) {
          return { status: 'unavailable' };
        }
        return {
          status: record.status as 'pending' | 'expired' | 'wrong-flow' | 'interrupted' | 'unavailable',
          ...(hasServerTime && { serverTime: record.serverTime as number }),
        };
      }
      if (record.status !== 'completed') return { status: 'unavailable' };
      const hasReplacement = Object.hasOwn(record, 'registrationReplacement');
      const expectedFields = hasReplacement
        ? ['status', 'attemptId', 'accountId', 'method', 'checkpointRevision', 'attemptGeneration', 'serverTime', 'registrationReplacement']
        : ['status', 'attemptId', 'accountId', 'method', 'checkpointRevision', 'attemptGeneration', 'serverTime'];
      if (!exact(record, expectedFields)
        || record.attemptId !== selection.attemptId
        || !matches(record.accountId, canonicalUUID)
        || typeof record.method !== 'string'
        || !passwordMethods.has(record.method as ListingPasswordMethod)
        || !integer(record.checkpointRevision)
        || record.checkpointRevision < 1
        || record.checkpointRevision > maxReturnRevision
        || !integer(record.attemptGeneration)
        || record.attemptGeneration < 1
        || record.attemptGeneration > maxReturnRevision
        || !integer(record.serverTime)
        || record.serverTime <= 0
        || (hasReplacement && typeof record.registrationReplacement !== 'boolean')) {
        return { status: 'unavailable' };
      }
      return {
        status: 'completed',
        attemptId: record.attemptId,
        accountId: record.accountId,
        method: record.method as ListingPasswordMethod,
        checkpointRevision: record.checkpointRevision,
        attemptGeneration: record.attemptGeneration,
        serverTime: record.serverTime,
        ...(hasReplacement && { registrationReplacement: record.registrationReplacement as boolean }),
      };
    }, parent);
  } catch {
    return { status: 'unavailable' };
  }
}

export async function requestListingPasswordRestore(
  fetcher: typeof fetch,
  apiOrigin: string,
  selection: ListingPasswordSelection,
  fence: ListingReadbackFence,
  credential: string,
  expectedAccountId: string,
  minimumRevisionFloor: number,
  accessToken: string,
  parent: AbortSignal,
): Promise<ListingPasswordRestoreResult | undefined> {
  if (parent.aborted
    || !httpsOrigin(apiOrigin)
    || !validListingPasswordSelection(selection)
    || !matches(credential, hex64)
    || !matches(expectedAccountId, canonicalUUID)
    || !integer(minimumRevisionFloor)
    || minimumRevisionFloor < 1
    || minimumRevisionFloor > maxReturnRevision
    || !validBearer(accessToken)) return;
  const body: ListingPasswordSelection = {
    flowId: selection.flowId,
    listingId: selection.listingId,
    destination: selection.destination,
    attemptId: selection.attemptId,
  };
  try {
    return await boundedRequest(async signal => {
      const value = await readBoundedJson(
        await postNoStore(fetcher, apiOrigin + LISTING_RETURN_RESTORE_PATH, signal, { body, credential, accessToken }),
        signal,
      );
      signal.throwIfAborted();
      if (typeof value !== 'object' || value === null) return;
      const record = value as Record<string, unknown>;
      const hasReadback = Object.hasOwn(record, 'readbackRevision');
      const expectedFields = hasReadback
        ? ['operation', 'authorization', 'serverTime', 'key', 'readbackRevision']
        : ['operation', 'authorization', 'serverTime', 'key'];
      if (!exact(record, expectedFields) || record.operation !== 'restore' || !integer(record.serverTime)) {
        if (Array.isArray(record.key)) record.key.fill(0);
        return;
      }
      const key = parseKey(record.key);
      if (!key) return;
      const grant = parseBoundGrant(record.authorization, selection, fence, credential, expectedAccountId, minimumRevisionFloor);
      const readbackRevision = hasReadback ? record.readbackRevision : undefined;
      if (!grant
        || record.serverTime < grant.startedAt
        || record.serverTime >= grant.expiresAt
        || (hasReadback && (!integer(readbackRevision) || readbackRevision < grant.minimumRevision || readbackRevision > maxReturnRevision))) {
        key.fill(0);
        return;
      }
      return {
        grant,
        serverTime: record.serverTime,
        key,
        ...(hasReadback && { readbackRevision: readbackRevision as number }),
      };
    }, parent);
  } catch {
    return;
  }
}

export async function advanceListingBoundCheckpoint(
  fetcher: typeof fetch,
  apiOrigin: string,
  selection: ListingPasswordSelection,
  credential: string,
  previousRevision: number,
  nextRevision: number,
  accessToken: string,
  parent?: AbortSignal,
): Promise<boolean> {
  if (parent?.aborted
    || !httpsOrigin(apiOrigin)
    || !validListingPasswordSelection(selection)
    || !matches(credential, hex64)
    || !integer(previousRevision)
    || !integer(nextRevision)
    || previousRevision < 1
    || nextRevision <= previousRevision
    || nextRevision > maxReturnRevision
    || !validBearer(accessToken)) return false;
  const body = {
    flowId: selection.flowId,
    listingId: selection.listingId,
    destination: selection.destination,
    attemptId: selection.attemptId,
    previousRevision,
    nextRevision,
  };
  try {
    return await boundedRequest(async signal => {
      const response = await postNoStore(fetcher, apiOrigin + LISTING_RETURN_ADVANCE_PATH, signal, {
        body,
        credential,
        accessToken,
      });
      if (response?.status === 204 && response.body === null) return true;
      void response?.body?.cancel().catch(() => undefined);
      return false;
    }, parent);
  } catch {
    return false;
  }
}
