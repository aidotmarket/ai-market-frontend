// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listingReturnRequest, type ListingReadbackFence, type ListingReturnOperation } from './listing-admission-http';

const origin = 'https://api.example.test';
const prepareUrl = origin + '/listing-continuity/return/prepare';
const cancelUrl = origin + '/listing-continuity/return/cancel';
const credential = 'a'.repeat(64);
const previousAttemptId = 'b'.repeat(64);
const operation: ListingReturnOperation = {
  flowId: '00000000-0000-4000-8000-000000000001',
  listingId: '00000000-0000-4000-8000-000000000002',
  destination: '/listings/synthetic-listing',
  requestId: '00000000-0000-4000-8000-000000000003',
  previousAttemptId,
  entry: 'login',
  revision: 5,
  selection: { kind: 'turn', ordinal: 3 },
};
const fence: ListingReadbackFence = {
  scope: {
    kind: 'listing', visitId: 'c'.repeat(64), generation: '1',
    flowId: operation.flowId, resourceId: operation.listingId, destination: operation.destination,
  },
  startedAt: 1_000_000,
  expiresAt: 1_060_000,
};
const receipt = { attemptId: 'd'.repeat(64), expiresAt: 1_030_000 };

function response(body: BodyInit, options: { url?: string; redirected?: boolean; status?: number;
  type?: string; cache?: string } = {}) {
  const result = new Response(body, {
    status: options.status ?? 200,
    headers: { 'Content-Type': options.type ?? 'application/json', 'Cache-Control': options.cache ?? 'no-store' },
  });
  Object.defineProperties(result, {
    url: { value: options.url ?? prepareUrl },
    redirected: { value: options.redirected ?? false },
  });
  return result;
}

function clocks() {
  return { monotonicNow: vi.fn(() => 123), authorizationTime: vi.fn<() => number | undefined>(() => 1_001_000) };
}

function beginBody() {
  const cancel = vi.fn();
  let release!: () => void;
  const readerStarted = new Promise<void>(resolve => { release = resolve; });
  let finish!: () => void;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify(receipt)));
      finish = () => controller.close();
    },
    pull() { release(); },
    cancel,
  }, { highWaterMark: 0 });
  return { response: response(stream), readerStarted, finish, cancel };
}

afterEach(() => vi.useRealTimers());

describe('listing return transport', () => {
  it('uses the exact credentialed prepare POST and accepts a bounded receipt', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(JSON.stringify(receipt)));
    const draft = { ...operation, previousAttemptId: null, entry: 'register',
      selection: { kind: 'draft', draftRevision: 5 } } satisfies ListingReturnOperation;
    await expect(listingReturnRequest(fetcher, origin, 'prepare', draft, fence, credential,
      new AbortController().signal, clocks())).resolves.toEqual(receipt);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(prepareUrl, {
      method: 'POST', mode: 'cors', credentials: 'include', redirect: 'error', cache: 'no-store',
      referrerPolicy: 'no-referrer', signal: expect.any(AbortSignal), body: JSON.stringify(draft),
      headers: { 'Content-Type': 'application/json', 'X-Listing-Flow-Grant': credential },
    });
  });

  it('replays the identical operation after an unanswered prepare and checks known cancellation identity', async () => {
    const reply = (value: typeof receipt) => response(JSON.stringify(value), { url: cancelUrl });
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('synthetic interruption'))
      .mockResolvedValueOnce(reply(receipt))
      .mockResolvedValueOnce(reply({ ...receipt, attemptId: 'e'.repeat(64) }))
      .mockResolvedValueOnce(reply({ ...receipt, expiresAt: receipt.expiresAt + 1 }))
      .mockResolvedValueOnce(reply(receipt));
    const parent = new AbortController().signal;
    const options = clocks();
    await expect(listingReturnRequest(fetcher, origin, 'prepare', operation, fence, credential, parent, options))
      .resolves.toBeUndefined();
    await expect(listingReturnRequest(fetcher, origin, 'cancel', operation, fence, credential, parent, options))
      .resolves.toEqual(receipt);
    const known = { ...options, preparedReceipt: receipt };
    for (let count = 0; count < 2; count++) {
      await expect(listingReturnRequest(fetcher, origin, 'cancel', operation, fence, credential, parent, known))
        .resolves.toBeUndefined();
    }
    await expect(listingReturnRequest(fetcher, origin, 'cancel', operation, fence, credential, parent, known))
      .resolves.toEqual(receipt);
    expect(fetcher.mock.calls.map(([url, init]) => [url, init?.body])).toEqual(
      [prepareUrl, cancelUrl, cancelUrl, cancelUrl, cancelUrl].map(url => [url, JSON.stringify(operation)]),
    );
  });

  it('can acknowledge cancellation after the reservation cutoff while the flow is still live', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(JSON.stringify(receipt), { url: cancelUrl }));
    const options = clocks();
    options.authorizationTime.mockReturnValue(receipt.expiresAt);
    await expect(listingReturnRequest(fetcher, origin, 'cancel', operation, fence, credential,
      new AbortController().signal, { ...options, preparedReceipt: receipt })).resolves.toEqual(receipt);
  });

  it.each([
    { question: 'synthetic content' }, { requestId: 'invalid' }, { previousAttemptId: undefined },
    { previousAttemptId: 'a'.repeat(64) + '\n' }, { entry: 'verify' }, { revision: 0 }, { revision: 1.5 },
    { revision: 100_000_000_000_000 }, { selection: { kind: 'turn', ordinal: 6 } },
    { selection: { kind: 'draft', draftRevision: 0 } }, { selection: { kind: 'draft', ordinal: 1 } },
    { selection: { kind: 'turn', ordinal: 1, text: 'synthetic content' } },
    { flowId: '00000000-0000-4000-8000-000000000004' },
    { listingId: '00000000-0000-4000-8000-000000000004' }, { destination: '/listings/other' },
  ])('refuses invalid or out-of-scope operation fields %j before fetch', async patch => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(listingReturnRequest(fetcher, origin, 'prepare', { ...operation, ...patch } as ListingReturnOperation,
      fence, credential, new AbortController().signal, clocks())).resolves.toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('refuses unusable fences, insecure origins, grant syntax and unavailable time before fetch', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const signal = new AbortController().signal;
    const stable = clocks();
    const expired = clocks();
    expired.authorizationTime.mockReturnValue(fence.expiresAt);
    const unavailable = clocks();
    unavailable.authorizationTime.mockReturnValue(undefined);
    await listingReturnRequest(fetcher, 'http://api.example.test', 'prepare', operation, fence, credential, signal, stable);
    await listingReturnRequest(fetcher, origin, 'prepare', operation, fence, 'invalid', signal, stable);
    await listingReturnRequest(fetcher, origin, 'prepare', operation,
      { ...fence, scope: { ...fence.scope, generation: '2' } }, credential, signal, stable);
    await listingReturnRequest(fetcher, origin, 'prepare', operation, fence, credential, signal, expired);
    await listingReturnRequest(fetcher, origin, 'prepare', operation, fence, credential, signal, unavailable);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    { url: prepareUrl + '?extra=1' }, { redirected: true }, { status: 201 },
    { cache: 'private' }, { type: 'text/plain' },
  ])('rejects invalid HTTP receipts %j', async patch => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(JSON.stringify(receipt), patch));
    await expect(listingReturnRequest(fetcher, origin, 'prepare', operation, fence, credential,
      new AbortController().signal, clocks())).resolves.toBeUndefined();
  });

  it.each([
    '{', ' '.repeat(4096) + JSON.stringify(receipt), 'null',
    JSON.stringify({ ...receipt, authorization: 'synthetic' }),
    JSON.stringify({ ...receipt, attemptId: 'invalid' }), JSON.stringify({ ...receipt, attemptId: previousAttemptId }),
    JSON.stringify({ ...receipt, expiresAt: fence.startedAt }),
    JSON.stringify({ ...receipt, expiresAt: fence.expiresAt + 1 }),
    JSON.stringify({ ...receipt, expiresAt: receipt.expiresAt + 0.5 }),
  ])('rejects malformed, oversized or out-of-bounds JSON receipt %#', async body => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(body));
    await expect(listingReturnRequest(fetcher, origin, 'prepare', operation, fence, credential,
      new AbortController().signal, clocks())).resolves.toBeUndefined();
  });

  it('checks time after reading and parsing the body even if the request timer cannot run', async () => {
    vi.useFakeTimers();
    for (const late of [{ elapsed: 10_000 }, { serverNow: receipt.expiresAt }, { serverNow: undefined }]) {
      const body = beginBody();
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(body.response);
      const options = clocks();
      const pending = listingReturnRequest(fetcher, origin, 'prepare', operation, fence, credential,
        new AbortController().signal, options);
      await body.readerStarted;
      if (late.elapsed !== undefined) options.monotonicNow.mockReturnValue(123 + late.elapsed);
      if ('serverNow' in late) options.authorizationTime.mockReturnValue(late.serverNow);
      body.finish();
      await expect(pending).resolves.toBeUndefined();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['timer', 'parent'] as const)('cancels a stalled response body on %s abort', async cause => {
    vi.useFakeTimers();
    const body = beginBody();
    const parent = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(body.response);
    const pending = listingReturnRequest(fetcher, origin, 'prepare', operation, fence, credential, parent.signal, clocks());
    await body.readerStarted;
    if (cause === 'timer') await vi.advanceTimersByTimeAsync(10_000);
    else parent.abort();
    await expect(pending).resolves.toBeUndefined();
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(body.cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('honors parent abort before dispatch and while waiting for headers', async () => {
    const parent = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}));
    const pending = listingReturnRequest(fetcher, origin, 'prepare', operation, fence, credential, parent.signal, clocks());
    parent.abort();
    await expect(pending).resolves.toBeUndefined();
    await expect(listingReturnRequest(fetcher, origin, 'cancel', operation, fence, credential, parent.signal, clocks()))
      .resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
