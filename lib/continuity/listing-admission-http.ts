import type { CheckpointOptions } from './checkpoint';
import type { ListingScope } from './listing';

export type ListingInitialGrant = Extract<ReturnType<CheckpointOptions['authorization']>, { status: 'active' }>
  & { scope: ListingScope; accountId: null };

export type ListingAdmissionSelector = Readonly<{ admissionId: string; listingId: string; destination: string }>;

export const canonicalUUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const uuid4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hex = /^[a-f0-9]{64}$/;
const lifetime = 60 * 60 * 1000;
const requestTimeout = 10_000;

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

function parseDelivery(value: unknown, selector: ListingAdmissionSelector) {
  if (!exact(value, ['operation', 'authorization', 'key']) || value.operation !== 'start') return;
  const { authorization: grant, key } = value;
  if (!exact(grant, ['status', 'scope', 'credential', 'accountId', 'sessionGeneration', 'startedAt', 'expiresAt', 'minimumRevision'])
    || grant.status !== 'active' || grant.accountId !== null || grant.minimumRevision !== 0
    || !matches(grant.credential, hex) || !integer(grant.startedAt) || !integer(grant.expiresAt)
    || grant.expiresAt <= grant.startedAt || grant.expiresAt - grant.startedAt > lifetime) return;
  const { scope } = grant;
  if (!exact(scope, ['kind', 'visitId', 'generation', 'flowId', 'resourceId', 'destination'])
    || scope.kind !== 'listing' || !matches(scope.visitId, hex) || scope.generation !== '1' || grant.sessionGeneration !== scope.generation
    || !matches(scope.flowId, uuid4) || scope.resourceId !== selector.listingId || scope.destination !== selector.destination
    || !Array.isArray(key) || key.length !== 32 || !key.every(byte => integer(byte) && byte <= 255)) return;
  const serverKey = Uint8Array.from(key);
  key.fill(0);
  return { grant: Object.freeze({ ...grant, scope: Object.freeze(scope) }) as ListingInitialGrant, key: serverKey };
}

async function post(fetcher: typeof fetch, url: string, signal: AbortSignal, selector?: ListingAdmissionSelector) {
  const response = await fetcher(url, {
    method: 'POST',
    mode: 'cors',
    credentials: 'include',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal,
    ...(selector && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(selector) }),
  });
  if (signal.aborted) {
    void response.body?.cancel().catch(() => undefined);
    signal.throwIfAborted();
  }
  if (response.redirected || response.url !== url || response.headers.get('cache-control') !== 'no-store') return;
  return response;
}

async function boundedRequest<T>(run: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(controller.signal.reason);
    }, requestTimeout);
  });
  try {
    return await Promise.race([run(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}

export function bootstrapListingVisit(fetcher: typeof fetch, origin: string) {
  return boundedRequest(async signal => {
    const response = await post(fetcher, origin + '/listing-continuity/visit', signal);
    return response?.status === 204 && response.body === null;
  });
}

export function deliverListingCheckpoint(fetcher: typeof fetch, origin: string, selector: ListingAdmissionSelector) {
  return boundedRequest(signal => receiveCheckpoint(fetcher, origin, selector, signal));
}

async function receiveCheckpoint(fetcher: typeof fetch, origin: string, selector: ListingAdmissionSelector, signal: AbortSignal) {
  const response = await post(fetcher, origin + '/listing-continuity/checkpoint', signal, selector);
  signal.throwIfAborted();
  if (response?.status !== 200 || response.headers.get('content-type') !== 'application/json') return;
  // The initial grant is small. Bound the bytes before parsing, including on a misconfigured origin.
  const reader = response.body?.getReader();
  if (!reader) return;
  const buffer = new Uint8Array(4096);
  let length = 0;
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return parseDelivery(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length))), selector);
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
