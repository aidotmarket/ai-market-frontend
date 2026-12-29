import type { AnonymousAllAILocale } from '@/lib/i18n/anonymous-allai';
import { sessionCsrf } from '@/lib/session-csrf';
import { scopeMatches, type CheckpointOptions } from './checkpoint';
import type { ListingQuestionResponse, ListingScope } from './listing';
import type { ListingNavigationResolution } from './listing-admission';
import {
  boundedRequest,
  canonicalUUID,
  httpsOrigin,
  LISTING_TURN_TIMEOUT_MS,
  listingReturnMatchesFence,
  validListingReturnOperation,
  type ListingAdmissionSelector,
  type ListingReadbackFence,
  type ListingReturnOperation,
} from './listing-admission-http';

export type ListingBoundGrant = Extract<ReturnType<CheckpointOptions['authorization']>, { status: 'active' }>
  & { scope: ListingScope; accountId: string };

export type ListingFlowSelector = Readonly<{
  flowId: string;
  listingId: string;
  destination: string;
}>;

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
  /**
   * Event ID of the edit the server currently accepts, describing `readbackRevision` when present and otherwise the
   * authorization's `minimumRevision`. Optional: absent from servers that do not report it.
   */
  readbackAcceptedEventId?: string;
}>;

export type ListingCheckpointDocumentInput = Readonly<{
  flowId: string;
  listingId: string;
  destination: string;
  epoch: number;
  activationId: string | null;
  /** Revision of the last accepted edit this requester holds; required unless `recover` is true. */
  acceptedRevision?: number;
  /** `eventId` of that accepted edit; `null` exactly when `acceptedRevision` is 0. Sent together with it. */
  acceptedEventId?: string | null;
  recover?: boolean;
}>;

/** Read-only writer projection returned with `stale` and `pending` (advisory; the next acquisition compares again). */
export type ListingWriterProjection = Readonly<{
  currentEpoch: number;
  acceptedRevision: number;
  acceptedEventId: string | null;
  serverTime: number;
}>;

export type ListingCheckpointDocumentResult =
  | Readonly<{ status: 'applied'; epoch: number; serverTime: number }>
  | (Readonly<{ status: 'pending' | 'stale' }> & ListingWriterProjection)
  | Readonly<{ status: 'unavailable' }>;

export type ListingAnonymousCheckpointEditInput = Readonly<{
  flowId: string;
  listingId: string;
  destination: string;
  eventId: string;
  activationId: string;
  epoch: number;
  previousEventId: string | null;
  previousRevision: number;
  nextRevision: number;
  previousAttemptId?: string | null;
  previousCanceled?: boolean;
  recover?: boolean;
}>;

export type ListingBoundCheckpointAdvance = ListingPasswordSelection & Readonly<{
  eventId: string;
  activationId: string;
  epoch: number;
  previousEventId: string;
  previousRevision: number;
  nextRevision: number;
  recover?: boolean;
}>;

export type ListingCheckpointEditResult =
  | Readonly<{ status: 'applied'; acceptedRevision: number; epoch: number; serverTime: number }>
  | Readonly<{ status: 'pending' | 'stale'; serverTime: number }>
  | Readonly<{ status: 'unavailable' }>;

export type ListingCheckpointNavigationInput = ListingReturnOperation & Readonly<{
  activationId: string;
  epoch: number;
  acceptedEventId: string;
  recover?: boolean;
}>;

export type ListingCheckpointNavigationResult =
  | Readonly<{ status: 'applied'; attemptId: string; acceptedRevision: number; epoch: number; serverTime: number }>
  | Readonly<{ status: 'pending' | 'stale'; serverTime: number }>
  | Readonly<{ status: 'unavailable' }>;

// Nine S2152 delivery-mount paths plus three companion custody-writer paths.
export const LISTING_VISIT_ABANDON_PATH = '/listing-continuity/visit/abandon';
export const LISTING_CHECKPOINT_ABANDON_PATH = '/listing-continuity/checkpoint/abandon';
export const LISTING_FLOW_REVOKE_PATH = '/listing-continuity/revoke';
export const LISTING_CHECKPOINT_DOCUMENT_PATH = '/listing-continuity/checkpoint/document';
export const LISTING_CHECKPOINT_EDIT_PATH = '/listing-continuity/checkpoint/edit';
export const LISTING_CHECKPOINT_NAVIGATION_PATH = '/listing-continuity/checkpoint/navigation';
export const LISTING_RETURN_RESOLVE_PATH = '/listing-continuity/return/resolve';
export const LISTING_RETURN_HANDOFF_PATH = '/listing-continuity/return/handoff';
export const LISTING_RETURN_RECONCILE_PATH = '/listing-continuity/return/reconcile';
export const LISTING_RETURN_RESTORE_PATH = '/listing-continuity/return/restore';
export const LISTING_RETURN_ADVANCE_PATH = '/listing-continuity/return/advance';
export const LISTING_RETURN_STREAM_PATH = '/listing-continuity/return/stream';

const uuid4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hex64 = /^[a-f0-9]{64}$/;
const listingDestination = /^\/listings\/[a-zA-Z0-9](?:[a-zA-Z0-9._~-]*[a-zA-Z0-9])?$/;
const bearerFormat = /^[\x21-\x7e]{1,4096}$/;
const maxReturnRevision = 99_999_999_999_999;
const lifetime = 60 * 60 * 1000;
const maxJsonBytes = 4096;
const maxQuestionBytes = 64 * 1024;
const nonCompletedStatuses = new Set(['pending', 'expired', 'wrong-flow', 'interrupted', 'unavailable']);
const passwordMethods = new Set<ListingPasswordMethod>(['password', 'password-2fa', 'verified-email-sign-in']);
const navigationStatuses = new Set<Exclude<ListingNavigationResolution, undefined>>([
  'applied', 'stale', 'never-sent', 'pending', 'denied',
]);

function exact(value: unknown, fields: string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.keys(value).length === fields.length
    && fields.every(field => Object.hasOwn(value, field));
}

function allowedKeys(value: unknown, required: string[], optional: string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const keys = Object.keys(value);
  if (!required.every(field => Object.hasOwn(value, field))) return false;
  const permitted = new Set([...required, ...optional]);
  return keys.every(key => permitted.has(key));
}

function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value) && !value.endsWith('\n') && !value.endsWith('\r');
}

export function validListingFlowSelector(value: unknown): value is ListingFlowSelector {
  return exact(value, ['flowId', 'listingId', 'destination'])
    && matches(value.flowId, uuid4)
    && matches(value.listingId, canonicalUUID)
    && matches(value.destination, listingDestination);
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

async function untilAborted<T>(signal: AbortSignal, run: () => Promise<T>) {
  signal.throwIfAborted();
  let abort!: () => void;
  const canceled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([canceled, run()]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function postNoStore(
  fetcher: typeof fetch,
  url: string,
  signal: AbortSignal,
  options: { body?: object; credential?: string; accessToken?: string; idempotencyKey?: string; maxBytes?: number } = {},
) {
  signal.throwIfAborted();
  const limit = options.maxBytes ?? maxJsonBytes;
  const encoded = options.body !== undefined ? JSON.stringify(options.body) : undefined;
  if (encoded !== undefined && new TextEncoder().encode(encoded).length > limit) return;
  const headers: Record<string, string> = {};
  if (encoded !== undefined) headers['Content-Type'] = 'application/json';
  if (options.credential) headers['X-Listing-Flow-Grant'] = options.credential;
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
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

/** An accepted-edit identity: the event ID is `null` exactly when the revision is 0. */
function validAcceptedEdit(revision: unknown, eventId: unknown): boolean {
  return integer(revision)
    && revision <= maxReturnRevision
    && (revision === 0 ? eventId === null : matches(eventId, canonicalUUID));
}

function parseEditAck(value: unknown, expectedRevision: number, expectedEpoch: number): ListingCheckpointEditResult {
  if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'status')) {
    return { status: 'unavailable' };
  }
  const record = value as Record<string, unknown>;
  if ((record.status === 'pending' || record.status === 'stale')
    && exact(record, ['status', 'serverTime'])
    && integer(record.serverTime)
    && record.serverTime > 0) {
    return { status: record.status, serverTime: record.serverTime };
  }
  if (record.status === 'applied'
    && exact(record, ['status', 'acceptedRevision', 'epoch', 'serverTime'])
    && integer(record.acceptedRevision)
    && record.acceptedRevision === expectedRevision
    && integer(record.epoch)
    && record.epoch === expectedEpoch
    && integer(record.serverTime)
    && record.serverTime > 0) {
    return {
      status: 'applied',
      acceptedRevision: record.acceptedRevision,
      epoch: record.epoch,
      serverTime: record.serverTime,
    };
  }
  return { status: 'unavailable' };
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

export async function revokeListingFlow(
  fetcher: typeof fetch,
  apiOrigin: string,
  selector: ListingFlowSelector,
  credential: string,
  parent?: AbortSignal,
): Promise<boolean> {
  if (parent?.aborted
    || !httpsOrigin(apiOrigin)
    || !validListingFlowSelector(selector)
    || !matches(credential, hex64)) return false;
  const body: ListingFlowSelector = {
    flowId: selector.flowId,
    listingId: selector.listingId,
    destination: selector.destination,
  };
  try {
    return await boundedRequest(async signal => {
      const response = await postNoStore(fetcher, apiOrigin + LISTING_FLOW_REVOKE_PATH, signal, { body, credential });
      if (response?.status === 204 && response.body === null) return true;
      void response?.body?.cancel().catch(() => undefined);
      return false;
    }, parent);
  } catch {
    return false;
  }
}

export async function deliverListingCheckpointDocument(
  fetcher: typeof fetch,
  apiOrigin: string,
  input: ListingCheckpointDocumentInput,
  credential: string,
  parent?: AbortSignal,
  accessToken?: string,
): Promise<ListingCheckpointDocumentResult> {
  if (parent?.aborted
    || !httpsOrigin(apiOrigin)
    || !matches(credential, hex64)
    || (accessToken !== undefined && !validBearer(accessToken))
    || !allowedKeys(
      input,
      ['flowId', 'listingId', 'destination', 'epoch', 'activationId'],
      ['acceptedRevision', 'acceptedEventId', 'recover'],
    )
    || !matches(input.flowId, uuid4)
    || !matches(input.listingId, canonicalUUID)
    || !matches(input.destination, listingDestination)
    || !integer(input.epoch)
    || input.epoch >= maxReturnRevision
    || (input.activationId !== null && !matches(input.activationId, canonicalUUID))
    || (input.recover !== undefined && typeof input.recover !== 'boolean')) {
    return { status: 'unavailable' };
  }
  const hasRevision = Object.hasOwn(input, 'acceptedRevision');
  const hasEventId = Object.hasOwn(input, 'acceptedEventId');
  // The accepted-edit proof is sent both or neither, and is mandatory on every non-recover acquisition.
  if (hasRevision !== hasEventId || (!hasRevision && input.recover !== true)) return { status: 'unavailable' };
  if (hasRevision && !validAcceptedEdit(input.acceptedRevision, input.acceptedEventId)) return { status: 'unavailable' };
  const body = {
    flowId: input.flowId,
    listingId: input.listingId,
    destination: input.destination,
    epoch: input.epoch,
    activationId: input.activationId,
    ...(hasRevision && { acceptedRevision: input.acceptedRevision, acceptedEventId: input.acceptedEventId }),
    ...(input.recover !== undefined && { recover: input.recover }),
  };
  try {
    return await boundedRequest(async signal => {
      const value = await readBoundedJson(
        await postNoStore(fetcher, apiOrigin + LISTING_CHECKPOINT_DOCUMENT_PATH, signal, {
          body,
          credential,
          ...(accessToken !== undefined && { accessToken }),
        }),
        signal,
      );
      signal.throwIfAborted();
      if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'status')) {
        return { status: 'unavailable' };
      }
      const record = value as Record<string, unknown>;
      if ((record.status === 'pending' || record.status === 'stale')
        && exact(record, ['status', 'currentEpoch', 'acceptedRevision', 'acceptedEventId', 'serverTime'])
        && integer(record.currentEpoch)
        && record.currentEpoch < maxReturnRevision
        && validAcceptedEdit(record.acceptedRevision, record.acceptedEventId)
        && integer(record.serverTime)
        && record.serverTime > 0) {
        return {
          status: record.status,
          currentEpoch: record.currentEpoch,
          acceptedRevision: record.acceptedRevision as number,
          acceptedEventId: record.acceptedEventId as string | null,
          serverTime: record.serverTime,
        };
      }
      if (record.status === 'applied'
        && exact(record, ['status', 'epoch', 'serverTime'])
        && integer(record.epoch)
        && record.epoch === input.epoch + 1
        && integer(record.serverTime)
        && record.serverTime > 0) {
        return { status: 'applied', epoch: record.epoch, serverTime: record.serverTime };
      }
      return { status: 'unavailable' };
    }, parent);
  } catch {
    return { status: 'unavailable' };
  }
}

export async function deliverListingCheckpointEdit(
  fetcher: typeof fetch,
  apiOrigin: string,
  input: ListingAnonymousCheckpointEditInput,
  credential: string,
  parent?: AbortSignal,
): Promise<ListingCheckpointEditResult> {
  if (parent?.aborted
    || !httpsOrigin(apiOrigin)
    || !matches(credential, hex64)
    || !allowedKeys(
      input,
      ['flowId', 'listingId', 'destination', 'eventId', 'activationId', 'epoch', 'previousEventId', 'previousRevision', 'nextRevision'],
      ['previousAttemptId', 'previousCanceled', 'recover'],
    )
    || !matches(input.flowId, uuid4)
    || !matches(input.listingId, canonicalUUID)
    || !matches(input.destination, listingDestination)
    || !matches(input.eventId, canonicalUUID)
    || !matches(input.activationId, canonicalUUID)
    || !integer(input.epoch)
    || input.epoch < 1
    || input.epoch > maxReturnRevision
    || (input.previousEventId !== null && !matches(input.previousEventId, canonicalUUID))
    || !integer(input.previousRevision)
    || !integer(input.nextRevision)
    || (input.previousRevision === 0) !== (input.previousEventId === null)
    || input.nextRevision <= input.previousRevision
    || input.nextRevision > maxReturnRevision
    || (input.previousAttemptId !== undefined && input.previousAttemptId !== null && !matches(input.previousAttemptId, hex64))
    || (input.previousCanceled !== undefined && typeof input.previousCanceled !== 'boolean')
    || (input.recover !== undefined && typeof input.recover !== 'boolean')) {
    return { status: 'unavailable' };
  }
  const body = {
    flowId: input.flowId,
    listingId: input.listingId,
    destination: input.destination,
    eventId: input.eventId,
    activationId: input.activationId,
    epoch: input.epoch,
    previousEventId: input.previousEventId,
    previousRevision: input.previousRevision,
    nextRevision: input.nextRevision,
    ...(input.previousAttemptId !== undefined && { previousAttemptId: input.previousAttemptId }),
    ...(input.previousCanceled !== undefined && { previousCanceled: input.previousCanceled }),
    ...(input.recover !== undefined && { recover: input.recover }),
  };
  try {
    return await boundedRequest(async signal => {
      const value = await readBoundedJson(
        await postNoStore(fetcher, apiOrigin + LISTING_CHECKPOINT_EDIT_PATH, signal, { body, credential }),
        signal,
      );
      signal.throwIfAborted();
      return parseEditAck(value, input.nextRevision, input.epoch);
    }, parent);
  } catch {
    return { status: 'unavailable' };
  }
}

export async function deliverListingCheckpointNavigation(
  fetcher: typeof fetch,
  apiOrigin: string,
  input: ListingCheckpointNavigationInput,
  fence: ListingReadbackFence,
  credential: string,
  parent?: AbortSignal,
): Promise<ListingCheckpointNavigationResult> {
  if (parent?.aborted
    || !httpsOrigin(apiOrigin)
    || !matches(credential, hex64)
    || !allowedKeys(
      input,
      ['flowId', 'listingId', 'destination', 'requestId', 'previousAttemptId', 'entry', 'revision', 'selection', 'activationId', 'epoch', 'acceptedEventId'],
      ['recover'],
    )
    || !matches(input.activationId, canonicalUUID)
    || !matches(input.acceptedEventId, canonicalUUID)
    || !integer(input.epoch)
    || input.epoch < 1
    || input.epoch > maxReturnRevision
    || (input.recover !== undefined && typeof input.recover !== 'boolean')) {
    return { status: 'unavailable' };
  }
  const operation: ListingReturnOperation = {
    flowId: input.flowId,
    listingId: input.listingId,
    destination: input.destination,
    requestId: input.requestId,
    previousAttemptId: input.previousAttemptId,
    entry: input.entry,
    revision: input.revision,
    selection: input.selection?.kind === 'turn'
      ? { kind: 'turn', ordinal: input.selection.ordinal }
      : { kind: 'draft', draftRevision: (input.selection as { draftRevision: number })?.draftRevision },
  };
  if (!validListingReturnOperation(operation) || !listingReturnMatchesFence(operation, fence)) {
    return { status: 'unavailable' };
  }
  const body = {
    ...operation,
    activationId: input.activationId,
    epoch: input.epoch,
    acceptedEventId: input.acceptedEventId,
    ...(input.recover !== undefined && { recover: input.recover }),
  };
  try {
    return await boundedRequest(async signal => {
      const value = await readBoundedJson(
        await postNoStore(fetcher, apiOrigin + LISTING_CHECKPOINT_NAVIGATION_PATH, signal, { body, credential }),
        signal,
      );
      signal.throwIfAborted();
      if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'status')) {
        return { status: 'unavailable' };
      }
      const record = value as Record<string, unknown>;
      if ((record.status === 'pending' || record.status === 'stale')
        && exact(record, ['status', 'serverTime'])
        && integer(record.serverTime)
        && record.serverTime > 0) {
        return { status: record.status, serverTime: record.serverTime };
      }
      if (record.status === 'applied'
        && exact(record, ['status', 'attemptId', 'acceptedRevision', 'epoch', 'serverTime'])
        && matches(record.attemptId, hex64)
        && record.attemptId !== operation.previousAttemptId
        && integer(record.acceptedRevision)
        && record.acceptedRevision === operation.revision
        && integer(record.epoch)
        && record.epoch === input.epoch
        && integer(record.serverTime)
        && record.serverTime > 0) {
        return {
          status: 'applied',
          attemptId: record.attemptId,
          acceptedRevision: record.acceptedRevision,
          epoch: record.epoch,
          serverTime: record.serverTime,
        };
      }
      return { status: 'unavailable' };
    }, parent);
  } catch {
    return { status: 'unavailable' };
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
      const hasAcceptedEvent = Object.hasOwn(record, 'readbackAcceptedEventId');
      const expectedFields = ['operation', 'authorization', 'serverTime', 'key',
        ...(hasReadback ? ['readbackRevision'] : []),
        ...(hasAcceptedEvent ? ['readbackAcceptedEventId'] : [])];
      if (!exact(record, expectedFields) || record.operation !== 'restore' || !integer(record.serverTime)
        || (hasAcceptedEvent && !matches(record.readbackAcceptedEventId, canonicalUUID))) {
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
        ...(hasAcceptedEvent && { readbackAcceptedEventId: record.readbackAcceptedEventId as string }),
      };
    }, parent);
  } catch {
    return;
  }
}

export async function advanceListingBoundCheckpoint(
  fetcher: typeof fetch,
  apiOrigin: string,
  input: ListingBoundCheckpointAdvance,
  credential: string,
  accessToken: string,
  parent?: AbortSignal,
): Promise<ListingCheckpointEditResult> {
  if (parent?.aborted
    || !httpsOrigin(apiOrigin)
    || !matches(credential, hex64)
    || !validBearer(accessToken)
    || !allowedKeys(
      input,
      ['flowId', 'listingId', 'destination', 'attemptId', 'eventId', 'activationId', 'epoch', 'previousEventId', 'previousRevision', 'nextRevision'],
      ['recover'],
    )
    || !validListingPasswordSelection({
      flowId: input.flowId,
      listingId: input.listingId,
      destination: input.destination,
      attemptId: input.attemptId,
    })
    || !matches(input.eventId, canonicalUUID)
    || !matches(input.activationId, canonicalUUID)
    || !matches(input.previousEventId, canonicalUUID)
    || !integer(input.epoch)
    || input.epoch < 1
    || input.epoch > maxReturnRevision
    || !integer(input.previousRevision)
    || !integer(input.nextRevision)
    || input.previousRevision < 1
    || input.nextRevision <= input.previousRevision
    || input.nextRevision > maxReturnRevision
    || (input.recover !== undefined && typeof input.recover !== 'boolean')) {
    return { status: 'unavailable' };
  }
  const body = {
    flowId: input.flowId,
    listingId: input.listingId,
    destination: input.destination,
    attemptId: input.attemptId,
    eventId: input.eventId,
    activationId: input.activationId,
    epoch: input.epoch,
    previousEventId: input.previousEventId,
    previousRevision: input.previousRevision,
    nextRevision: input.nextRevision,
    ...(input.recover !== undefined && { recover: input.recover }),
  };
  try {
    return await boundedRequest(async signal => {
      const value = await readBoundedJson(
        await postNoStore(fetcher, apiOrigin + LISTING_RETURN_ADVANCE_PATH, signal, {
          body,
          credential,
          accessToken,
        }),
        signal,
      );
      signal.throwIfAborted();
      return parseEditAck(value, input.nextRevision, input.epoch);
    }, parent);
  } catch {
    return { status: 'unavailable' };
  }
}

export type ListingBoundQuestionResult = Readonly<{
  response: ListingQuestionResponse;
  /**
   * True once the server is finished with this Idempotency-Key: the answer stream opened, a 409 said the turn
   * completed, was interrupted or did not match, or the server answered 429 or 403. Asking again then needs a fresh key. Otherwise the same question
   * may be retried with the same key.
   */
  keyConsumed: boolean;
}>;

const turnConflictStatuses = new Set(['pending', 'busy', 'completed', 'interrupted', 'mismatch']);

export async function streamBoundListingQuestion(
  fetcher: typeof fetch,
  apiOrigin: string,
  selection: ListingPasswordSelection,
  grant: ListingBoundGrant,
  question: string,
  locale: AnonymousAllAILocale,
  accessToken: string,
  parent: AbortSignal,
  idempotencyKey: string,
): Promise<ListingBoundQuestionResult> {
  const unavailable = { response: { interrupted: true }, keyConsumed: false } as const;
  if (parent.aborted
    || !httpsOrigin(apiOrigin)
    || !validListingPasswordSelection(selection)
    || !matches(grant.accountId, canonicalUUID)
    || !matches(grant.credential, hex64)
    || grant.scope.flowId !== selection.flowId
    || grant.scope.resourceId !== selection.listingId
    || grant.scope.destination !== selection.destination
    || !matches(idempotencyKey, canonicalUUID)
    || !question.trim()
    || !['en', 'es', 'zh-Hans'].includes(locale)
    || !validBearer(accessToken)) {
    return unavailable;
  }
  if (question.length > 8000 || (question.length > 4000 && [...question].length > 4000)) {
    return { response: { outcome: 'message_too_long' }, keyConsumed: false };
  }
  const signal = AbortSignal.any([parent, AbortSignal.timeout(LISTING_TURN_TIMEOUT_MS)]);
  try {
    const body = {
      flowId: selection.flowId,
      listingId: selection.listingId,
      destination: selection.destination,
      attemptId: selection.attemptId,
      question,
      locale,
    };
    const response = await untilAborted(signal, () => postNoStore(
      fetcher,
      apiOrigin + LISTING_RETURN_STREAM_PATH,
      signal,
      {
        body,
        credential: grant.credential,
        idempotencyKey,
        accessToken,
        maxBytes: maxQuestionBytes,
      },
    ));
    if (signal.aborted || !response) {
      void response?.body?.cancel().catch(() => undefined);
      return unavailable;
    }
    if (response.status === 200) {
      const type = response.headers.get('content-type');
      if (response.body && (type === 'text/event-stream' || type === 'text/event-stream; charset=utf-8')) {
        return { response: { body: response.body, managedSignal: signal }, keyConsumed: true };
      }
      void response.body?.cancel().catch(() => undefined);
      return unavailable;
    }
    if (response.status === 409) {
      const conflict = await untilAborted(signal, () => readBoundedJson(response, signal, 409));
      if (!exact(conflict, ['error', 'status']) || conflict.error !== 'turn_conflict'
        || typeof conflict.status !== 'string' || !turnConflictStatuses.has(conflict.status)) return unavailable;
      // The same key is still running, or another question is: the customer may ask again later.
      if (conflict.status === 'pending' || conflict.status === 'busy') {
        return { response: { interrupted: true, turnConflict: conflict.status }, keyConsumed: false };
      }
      // completed / interrupted: the server keeps no replayable copy. mismatch: fail closed. Either way only a
      // fresh question from the customer, under a fresh key, may follow.
      return { response: { interrupted: true }, keyConsumed: true };
    }
    // The server claims the key before it can answer 429, and may answer 403 after the claim; either way it then
    // closes the key as interrupted, so only a fresh key may follow. A 403 before the claim looks the same, and a
    // fresh key is harmless there because the server never stored the old one.
    if (response.status === 429) {
      const refusal = await untilAborted(signal, () => readBoundedJson(response, signal, 429)).catch(() => undefined);
      if (exact(refusal, ['error']) && refusal.error === 'rate_limited') {
        return { response: { outcome: 'rate_limited' }, keyConsumed: true };
      }
      return { ...unavailable, keyConsumed: true };
    }
    if (response.status === 403) {
      void response.body?.cancel().catch(() => undefined);
      return { ...unavailable, keyConsumed: true };
    }
    // Any other status is unavailable.
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // Transport failure, parse failure or cancellation fails closed without touching anonymous sessions.
  }
  return unavailable;
}
