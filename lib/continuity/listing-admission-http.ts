import { scopeMatches, type CheckpointOptions } from './checkpoint';
import type { AnonymousAllAILocale } from '@/lib/i18n/anonymous-allai';
import type { ListingQuestionResponse, ListingQuestionSelection, ListingScope } from './listing';

export type ListingInitialGrant = Extract<ReturnType<CheckpointOptions['authorization']>, { status: 'active' }>
  & { scope: ListingScope; accountId: null };

export type ListingAdmissionSelector = Readonly<{ admissionId: string; listingId: string; destination: string }>;

export const canonicalUUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const uuid4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hex = /^[a-f0-9]{64}$/;
const listingDestination = /^\/listings\/[a-zA-Z0-9](?:[a-zA-Z0-9._~-]*[a-zA-Z0-9])?$/;
const maxReturnRevision = 99_999_999_999_999;
const lifetime = 60 * 60 * 1000;
export const requestTimeout = 10_000;
const maxJsonBytes = 4096;
const maxQuestionBytes = 64 * 1024;
export const LISTING_TURN_TIMEOUT_MS = 45_000;
type ReadbackSelector = Readonly<{ flowId: string; listingId: string; destination: string }>;
type QuestionSelector = ReadbackSelector & { question: string; locale: AnonymousAllAILocale };
export type ListingReturnEntry = 'login' | 'register';
export type ListingReturnOperation = ReadbackSelector & Readonly<{
  requestId: string;
  previousAttemptId: string | null;
  entry: ListingReturnEntry;
  revision: number;
  selection: Readonly<ListingQuestionSelection>;
}>;
export type ListingReturnReceipt = Readonly<{ attemptId: string; expiresAt: number }>;

export function httpsOrigin(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value;
  } catch {
    return false;
  }
}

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

function parseGrant(grant: unknown, selector: Pick<ListingAdmissionSelector, 'listingId' | 'destination'>) {
  if (!exact(grant, ['status', 'scope', 'credential', 'accountId', 'sessionGeneration', 'startedAt', 'expiresAt', 'minimumRevision'])
    || grant.status !== 'active' || grant.accountId !== null || !integer(grant.minimumRevision) || grant.minimumRevision > maxReturnRevision
    || !matches(grant.credential, hex) || !integer(grant.startedAt) || !integer(grant.expiresAt)
    || grant.expiresAt <= grant.startedAt || grant.expiresAt - grant.startedAt > lifetime) return;
  const { scope } = grant;
  if (!exact(scope, ['kind', 'visitId', 'generation', 'flowId', 'resourceId', 'destination'])
    || scope.kind !== 'listing' || !matches(scope.visitId, hex) || scope.generation !== '1' || grant.sessionGeneration !== scope.generation
    || !matches(scope.flowId, uuid4) || scope.resourceId !== selector.listingId || scope.destination !== selector.destination) return;
  return Object.freeze({ ...grant, scope: Object.freeze(scope) }) as ListingInitialGrant;
}

function parseKey(key: unknown) {
  if (!Array.isArray(key) || key.length !== 32 || !key.every(byte => integer(byte) && byte <= 255)) return;
  const serverKey = Uint8Array.from(key);
  key.fill(0);
  return serverKey;
}

async function post(fetcher: typeof fetch, url: string, signal: AbortSignal,
  selector?: ListingAdmissionSelector | ReadbackSelector | QuestionSelector | ListingReturnOperation,
  credential?: string, attemptId?: string) {
  signal.throwIfAborted();
  const body = selector && JSON.stringify(selector);
  if (body && new TextEncoder().encode(body).length > (attemptId ? maxQuestionBytes : maxJsonBytes)) return;
  const response = await fetcher(url, {
    method: 'POST',
    mode: 'cors',
    credentials: 'include',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal,
    ...(body && {
      headers: {
        'Content-Type': 'application/json',
        ...(credential && { 'X-Listing-Flow-Grant': credential }),
        ...(attemptId && { 'Idempotency-Key': attemptId }),
      },
      body,
    }),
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

export async function boundedRequest<T>(run: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  parent?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, requestTimeout);
  try {
    if (parent?.aborted) abort();
    return await untilAborted(controller.signal, () => run(controller.signal));
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', abort);
  }
}

// Chrome can expose an empty stream for a network 204. Check EOF within boundedRequest.
export async function emptyListingReply(response: Response | undefined, signal: AbortSignal) {
  signal.throwIfAborted();
  if (response?.status !== 204) {
    void response?.body?.cancel().catch(() => undefined);
    return false;
  }
  const reader = response.body?.getReader();
  if (!reader) return true;
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return true;
      if (value.byteLength) {
        cancel();
        return false;
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export function bootstrapListingVisit(fetcher: typeof fetch, origin: string, onRefusal?: () => void) {
  return boundedRequest(async signal => {
    const response = await post(fetcher, origin + '/listing-continuity/visit', signal);
    if (response?.status === 403) onRefusal?.();
    return emptyListingReply(response, signal);
  });
}

export function deliverListingCheckpoint(fetcher: typeof fetch, origin: string, selector: ListingAdmissionSelector, onRefusal?: () => void) {
  return boundedRequest(async signal => {
    const response = await post(fetcher, origin + '/listing-continuity/checkpoint', signal, selector);
    if (response?.status === 403) onRefusal?.();
    const value = await readJson(response, signal);
    signal.throwIfAborted();
    if (!exact(value, ['operation', 'authorization', 'key']) || value.operation !== 'start') return;
    const grant = parseGrant(value.authorization, selector);
    if (grant?.minimumRevision !== 0) return;
    const key = parseKey(value.key);
    if (key) return { grant, key };
  });
}

async function readJson(response: Response | undefined, signal: AbortSignal, status = 200): Promise<unknown> {
  signal.throwIfAborted();
  if (response?.status !== status || response.headers.get('content-type') !== 'application/json') {
    void response?.body?.cancel().catch(() => undefined);
    return;
  }
  // Bound the bytes before parsing, including on a misconfigured origin.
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

export async function streamListingQuestion(fetcher: typeof fetch, apiOrigin: string,
  resource: Pick<ListingAdmissionSelector, 'listingId' | 'destination'>, grant: ListingInitialGrant,
  question: string, locale: AnonymousAllAILocale, parent: AbortSignal,
  newAttemptId: () => string): Promise<ListingQuestionResponse> {
  if (parent.aborted || !httpsOrigin(apiOrigin) || grant.accountId !== null || !matches(grant.credential, hex)
    || !matches(grant.scope.flowId, uuid4) || !matches(resource.listingId, canonicalUUID)
    || grant.scope.resourceId !== resource.listingId || grant.scope.destination !== resource.destination
    || !question.trim() || !['en', 'es', 'zh-Hans'].includes(locale)) return { interrupted: true };
  // Python's message schema counts Unicode code points.
  if (question.length > 8000 || (question.length > 4000 && [...question].length > 4000)) {
    return { outcome: 'message_too_long' };
  }
  const signal = AbortSignal.any([parent, AbortSignal.timeout(LISTING_TURN_TIMEOUT_MS)]);
  try {
    const attemptId = newAttemptId();
    if (!matches(attemptId, canonicalUUID)) return { interrupted: true };
    const selector = { flowId: grant.scope.flowId, listingId: resource.listingId, destination: resource.destination, question, locale };
    const response = await untilAborted(signal, () =>
      post(fetcher, apiOrigin + '/listing-continuity/stream', signal, selector, grant.credential, attemptId));
    if (signal.aborted) {
      void response?.body?.cancel().catch(() => undefined);
      return { interrupted: true };
    }
    if (response?.status === 200) {
      const type = response.headers.get('content-type');
      if (response.body && (type === 'text/event-stream' || type === 'text/event-stream; charset=utf-8')) {
        return { body: response.body, managedSignal: signal };
      }
    }
    const refusal = await untilAborted(signal, () => readJson(response, signal, 429));
    if (exact(refusal, ['error']) && refusal.error === 'rate_limited') return { outcome: 'rate_limited' };
  } catch { /* The delivery or writer result can be uncertain. */ }
  return { interrupted: true };
}

export async function readListingClock(fetcher: typeof fetch, origin: string, parent: AbortSignal) {
  if (!httpsOrigin(origin)) return;
  try {
    return await boundedRequest(async signal => {
      const value = await readJson(await post(fetcher, origin + '/listing-continuity/clock', signal), signal);
      if (exact(value, ['serverTime']) && integer(value.serverTime) && value.serverTime > 0) return value.serverTime;
    }, parent);
  } catch { /* Unavailable, including a refused or interrupted sample. */ }
}

export type ListingReadbackFence = Pick<ListingInitialGrant, 'scope' | 'startedAt' | 'expiresAt'>;

export function validListingReturnOperation(value: unknown): value is ListingReturnOperation {
  if (!exact(value, ['flowId', 'listingId', 'destination', 'requestId', 'previousAttemptId', 'entry', 'revision', 'selection'])
    || !matches(value.flowId, uuid4) || !matches(value.listingId, canonicalUUID)
    || !matches(value.requestId, canonicalUUID) || !matches(value.destination, listingDestination)
    || (value.previousAttemptId !== null && !matches(value.previousAttemptId, hex))
    || (value.entry !== 'login' && value.entry !== 'register') || !integer(value.revision)
    || value.revision < 1 || value.revision > maxReturnRevision) return false;
  const { selection } = value;
  const position = exact(selection, ['kind', 'ordinal']) && selection.kind === 'turn' ? selection.ordinal
    : exact(selection, ['kind', 'draftRevision']) && selection.kind === 'draft' ? selection.draftRevision : undefined;
  return integer(position) && position > 0 && position <= value.revision;
}

export function listingReturnMatchesFence(operation: ListingReturnOperation, fence: ListingReadbackFence) {
  return fence.scope.kind === 'listing' && fence.scope.generation === '1' && matches(fence.scope.visitId, hex)
    && operation.flowId === fence.scope.flowId && operation.listingId === fence.scope.resourceId
    && operation.destination === fence.scope.destination
    && integer(fence.startedAt) && integer(fence.expiresAt) && fence.expiresAt > fence.startedAt
    && fence.expiresAt - fence.startedAt <= lifetime;
}

export function validListingReturnReceipt(value: unknown, operation: ListingReturnOperation, startedAt: number, cutoff: number):
  value is ListingReturnReceipt {
  return exact(value, ['attemptId', 'expiresAt']) && matches(value.attemptId, hex)
    && value.attemptId !== operation.previousAttemptId && integer(value.expiresAt)
    && value.expiresAt > startedAt && value.expiresAt <= cutoff;
}

type ListingReturnRequestOptions = {
  monotonicNow: () => number;
  authorizationTime: () => number | undefined;
  preparedReceipt?: ListingReturnReceipt;
  /** A shortened live cutoff can coexist with the original cancellation receipt. */
  liveCutoff?: number;
};

/** Callers supply the qualified server clock and the exact operation saved in the tab journal. */
export async function listingReturnRequest(fetcher: typeof fetch, origin: string, action: 'prepare' | 'cancel',
  operation: ListingReturnOperation, fence: ListingReadbackFence, credential: string, parent: AbortSignal,
  { monotonicNow, authorizationTime, preparedReceipt, liveCutoff }: ListingReturnRequestOptions) {
  if (!httpsOrigin(origin) || !matches(credential, hex) || (action !== 'prepare' && action !== 'cancel')
    || !validListingReturnOperation(operation) || !listingReturnMatchesFence(operation, fence)) return;
  const { startedAt, expiresAt } = fence;
  if (preparedReceipt && (action !== 'cancel' || !validListingReturnReceipt(preparedReceipt, operation, startedAt, expiresAt))) return;
  const deadline = liveCutoff ?? expiresAt;
  if (!integer(deadline) || deadline <= startedAt || deadline > expiresAt) return;
  const expectedAttempt = preparedReceipt?.attemptId;
  const cutoff = preparedReceipt?.expiresAt ?? expiresAt;
  const { flowId, listingId, destination, requestId, previousAttemptId, entry, revision, selection } = operation;
  const payload = {
    flowId, listingId, destination, requestId, previousAttemptId, entry, revision,
    selection: selection.kind === 'turn' ? { kind: 'turn', ordinal: selection.ordinal }
      : { kind: 'draft', draftRevision: selection.draftRevision },
  } satisfies ListingReturnOperation;
  try {
    if (parent.aborted) return;
    const started = monotonicNow();
    const before = authorizationTime();
    if (!Number.isFinite(started) || started < 0 || before === undefined
      || !Number.isFinite(before) || before < startedAt || before >= deadline) return;
    const receipt = await boundedRequest(async signal => {
      const response = await post(fetcher, origin + '/listing-continuity/return/' + action, signal, payload, credential);
      if (signal.aborted) {
        void response?.body?.cancel().catch(() => undefined);
        signal.throwIfAborted();
      }
      const value = await readJson(response, signal);
      if (!validListingReturnReceipt(value, payload, startedAt, cutoff)
        || (expectedAttempt !== undefined && value.attemptId !== expectedAttempt)) return;
      const now = authorizationTime();
      const elapsed = monotonicNow() - started;
      signal.throwIfAborted();
      // Cancellation can acknowledge an expired reservation while the flow is still live.
      const responseDeadline = action === 'prepare' ? Math.min(deadline, value.expiresAt) : deadline;
      if (now !== undefined && now >= before && now < responseDeadline && elapsed >= 0 && elapsed < requestTimeout) return value;
    }, parent);
    if (!parent.aborted) return receipt;
  } catch { /* The same persisted operation can be canceled after an uncertain result. */ }
}

export async function readListingCheckpoint(fetcher: typeof fetch, origin: string, operation: 'restore' | 'revalidate',
  fence: ListingReadbackFence, credential: string, parent: AbortSignal) {
  if (!httpsOrigin(origin) || !matches(credential, hex)) return;
  const selector = { flowId: fence.scope.flowId, listingId: fence.scope.resourceId, destination: fence.scope.destination };
  try {
    return await boundedRequest(async signal => {
      const value = await readJson(await post(fetcher, origin + '/listing-continuity/' + operation, signal, selector, credential), signal);
      signal.throwIfAborted();
      const fields = operation === 'restore' ? ['operation', 'authorization', 'serverTime', 'key'] : ['authorization', 'serverTime'];
      if (!exact(value, fields) || (operation === 'restore' && value.operation !== 'restore') || !integer(value.serverTime)) return;
      const grant = parseGrant(value.authorization, selector);
      if (!grant || !scopeMatches(grant.scope, fence.scope) || grant.credential !== credential
        || grant.startedAt !== fence.startedAt || grant.expiresAt > fence.expiresAt
        || value.serverTime < grant.startedAt || value.serverTime >= grant.expiresAt) return;
      const key = operation === 'restore' ? parseKey(value.key) : undefined;
      if (operation === 'restore' && !key) return;
      return { serverTime: value.serverTime, grant, key };
    }, parent);
  } catch { /* A generic refusal conveys no authoritative retirement. */ }
}
