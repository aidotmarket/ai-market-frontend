// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import { openCheckpoint } from './checkpoint';
import {
  createHttpListingAdmissionProvider, createListingAdmissionProvider, type ListingAdmissionDependencies, type ListingScopeRestriction,
} from './listing-admission';
import { LISTING_TAB_FENCE } from './listing-admission-discovery';
import type { ListingAdmission } from './listing';
import type { Action } from './state';

const apiOrigin = 'https://api.example.test';
const marketplaceOrigin = 'https://market.example.test';
const resource = { listingId: '01234567-aaaa-bbbb-cccc-0123456789ab', destination: '/listings/Exact-Slug' };
const now = 1_800_000_000_000;
const grant = {
  status: 'active', accountId: null, credential: 'ab'.repeat(32), sessionGeneration: '1',
  startedAt: now - 1000, expiresAt: now + 59_000, minimumRevision: 0,
  scope: {
    kind: 'listing', visitId: 'cd'.repeat(32), generation: '1', flowId: '01234567-abcd-4abc-8abc-0123456789ab',
    resourceId: resource.listingId, destination: resource.destination,
  },
} as const;
const slot = 'ai-market:continuity:' + grant.scope.flowId;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function http(status: number, body?: unknown, endpoint = status === 204 ? 'visit' : 'checkpoint') {
  const headers = { 'Cache-Control': 'no-store', ...(body !== undefined && { 'Content-Type': 'application/json' }) };
  const response = new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
  Object.defineProperty(response, 'url', { value: `${apiOrigin}/listing-continuity/${endpoint}` });
  return response;
}

function delivery(authorization: object = grant, key: unknown = Array(32).fill(91)) {
  return http(200, { operation: 'start', authorization, key });
}

function storage() {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: vi.fn((name: string) => entries.get(name) ?? null),
    setItem: vi.fn((name: string, value: string) => { entries.set(name, value); }),
    removeItem: vi.fn((name: string) => { entries.delete(name); }),
  };
}

function browser() {
  let tail: Promise<unknown> = Promise.resolve();
  const locks = {
    request: vi.fn((_name: string, work: () => Promise<unknown>) => {
      const current = tail.then(work);
      tail = current.catch(() => undefined);
      return current;
    }),
  };
  return { locks, localStorage: storage(), whenIdle: () => tail };
}

const documents: EventTarget[] = [];

const clockBounds = {
  maxRoundTripMs: 2000, maxSampleAgeMs: 30_000, maxWallDivergenceMs: 5,
  maxElapsedErrorMs: 1, maxElapsedDriftPpm: 100, maxServerSkewMs: 2,
};

function readback(endpoint: 'restore' | 'revalidate', authorization: object = grant, serverTime = now) {
  return http(200, {
    authorization, serverTime, ...(endpoint === 'restore' && { operation: 'restore', key: Array(32).fill(91) }),
  }, endpoint);
}

function tab(shared = browser(), sessionStorage = storage(), api = apiOrigin, bounds?: typeof clockBounds,
  marketplaceOwner?: Parameters<typeof createListingAdmissionProvider>[3]) {
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async url =>
    url.endsWith('/visit') ? http(204) : delivery());
  let visible = true;
  const pathname = { origin: marketplaceOrigin, pathname: resource.destination };
  const doc = document.implementation.createHTMLDocument();
  Object.defineProperty(doc, 'visibilityState', { get: () => visible ? 'visible' : 'hidden' });
  const time = { wall: now, monotonic: 0 };
  const win = Object.assign(new EventTarget(), {
    navigator: { locks: shared.locks }, location: pathname, document: doc, sessionStorage,
    localStorage: shared.localStorage, fetch, crypto, Date: { now: () => time.wall }, performance: { now: () => time.monotonic },
  });
  Object.defineProperty(doc, 'defaultView', { value: win });
  documents.push(win);
  let invalidate = () => {};
  const deps = {
    deployment: { apiOrigin: api, marketplaceOrigin },
    canStart: vi.fn(() => true),
    now: vi.fn<() => number | undefined>(() => now),
    revalidate: vi.fn<ListingAdmissionDependencies['revalidate']>(async (_origin, issued) => issued),
    isCurrent: vi.fn(() => true),
    subscribe: vi.fn<ListingAdmissionDependencies['subscribe']>(listener => {
      invalidate = listener;
      return () => { invalidate = () => {}; };
    }),
    abandon: vi.fn<ListingAdmissionDependencies['abandon']>(async () => {}),
    abandonBootstrap: vi.fn<NonNullable<ListingAdmissionDependencies['abandonBootstrap']>>(async () => {}),
    stream: vi.fn<ListingAdmissionDependencies['stream']>(async () => ({ outcome: 'retrieval_unavailable' })),
  };
  const canRestore = vi.fn(() => true);
  if (bounds) fetch.mockImplementation(async url => {
    switch (url.split('/').at(-1)) {
      case 'clock': return http(200, { serverTime: now }, 'clock');
      case 'revalidate': return readback('revalidate');
      case 'restore': return readback('restore');
      case 'visit': return http(204);
      case 'checkpoint': return delivery();
      default: throw new Error('Unexpected mocked route');
    }
  });
  const provider = bounds ? createHttpListingAdmissionProvider(doc, {
    ...deps, canRestore, deployment: { ...deps.deployment, clock: bounds },
  }) : createListingAdmissionProvider(doc, deps, undefined, marketplaceOwner);
  return { provider, document: doc, win, deps, fetch, sessionStorage, pathname, time, canRestore, invalidate: () => invalidate(),
    visible(value: boolean, notify = true) {
      visible = value;
      if (notify) doc.dispatchEvent(new Event('visibilitychange'));
    } };
}

async function flushUntil(check: () => boolean) {
  for (let i = 0; i < 80 && !check(); i++) await Promise.resolve();
  expect(check()).toBe(true);
}

beforeEach(() => {
  useAuthStore.setState({ hydrated: true, isLoading: false, isAuthenticated: false, user: null, token: null, pendingTwoFactor: null });
});

function httpTab(sessionStorage = storage(), bounds = clockBounds) {
  return tab(browser(), sessionStorage, apiOrigin, bounds);
}

async function admit(t = httpTab(), question = '  Original question 🧪\n ') {
  t.provider.edit(resource, question);
  await flushUntil(() => !!t.provider.snapshot().admission);
  return t;
}

function openAdmission(admission: ListingAdmission) {
  const opened = openCheckpoint(admission.options, admission.operation, admission.credential, admission.key);
  if (opened.status !== 'ready') throw new Error(opened.status);
  return opened.checkpoint;
}

function accept(checkpoint: ReturnType<typeof openAdmission>, action: Action) {
  const result = checkpoint.accept(action);
  if (result.status !== 'accepted') throw new Error(result.status);
  return result.snapshot;
}

describe('HTTP listing replacement document', () => {
  it('withdraws provider authority at the drift-adjusted upper cutoff without a mounted reader', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const t = await admit(httpTab(storage(), { ...clockBounds, maxSampleAgeMs: 120_000, maxElapsedDriftPpm: 1000 }));
    const started = Date.now();
    t.win.performance.now = () => Date.now() - started;
    t.win.Date.now = () => now + (Date.now() - started);
    const admission = t.provider.snapshot().admission!;
    const seal = t.sessionStorage.entries.get(slot);
    const requests = t.fetch.mock.calls.length;
    // The sample starts at now + 3. With ceil and 1000 ppm drift, the
    // upper estimate first reaches now + 59000 at 58938 ms.
    await vi.advanceTimersByTimeAsync(58_937);
    expect(t.provider.snapshot().admission).toBe(admission);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.provider.snapshot()).toEqual({ closed: true });
    expect(t.sessionStorage.entries.get(slot)).toBe(seal);
    expect(t.fetch).toHaveBeenCalledTimes(requests);
  });

  it('reopens the exact last synchronous seal disarmed, with no writes or sends on reload', async () => {
    const original = await admit();
    const initial = original.provider.snapshot().admission!;
    const checkpoint = openAdmission(initial);
    const slotWrites = original.sessionStorage.setItem.mock.calls.filter(([name]) => name === slot);
    expect(slotWrites).toHaveLength(2);
    const first = '  Original question 🧪\n ';
    accept(checkpoint, { type: 'begin-turn' });
    accept(checkpoint, { type: 'finish-turn', ordinal: 1, result: { kind: 'answered', answer: '完成 🌍' } });
    accept(checkpoint, { type: 'edit-question', question: 'Refused' });
    accept(checkpoint, { type: 'begin-turn' });
    accept(checkpoint, { type: 'finish-turn', ordinal: 2, result: { kind: 'fallback', outcome: 'answer_unverified' }, privateReply: true });
    accept(checkpoint, { type: 'edit-question', question: 'Failed' });
    accept(checkpoint, { type: 'begin-turn' });
    accept(checkpoint, { type: 'finish-turn', ordinal: 3, result: { kind: 'failed' } });
    accept(checkpoint, { type: 'edit-question', question: 'Pending' });
    accept(checkpoint, { type: 'begin-turn', protectUntilTerminal: true });
    const saved = accept(checkpoint, { type: 'edit-question', question: '  Last accepted edit 🦉\n ' });
    const writes = original.sessionStorage.setItem.mock.calls.length;
    const locator = original.sessionStorage.getItem(LISTING_TAB_FENCE);
    expect(locator).not.toContain(grant.credential);
    expect(locator).not.toMatch(/Original question|Last accepted edit|key|ciphertext/);
    expect(original.win.localStorage.entries.size).toBe(0);

    // Replacement reads immediately. No unload handler is needed to save the last edit.
    const replacement = httpTab(original.sessionStorage);
    const pending = deferred<Response>();
    replacement.fetch.mockReturnValueOnce(pending.promise);
    expect(replacement.document).not.toBe(original.document);
    expect(replacement.provider.canEdit(resource)).toBe(false);
    replacement.provider.observeResource(resource);
    replacement.provider.edit(resource, 'Premature edit');
    expect(replacement.provider.snapshot()).toEqual({ closed: true });
    const init = { method: 'POST', mode: 'cors', credentials: 'include', redirect: 'error', cache: 'no-store',
      referrerPolicy: 'no-referrer', signal: expect.any(AbortSignal) };
    const selector = { flowId: grant.scope.flowId, ...resource };
    const readbackInit = {
      ...init, headers: { 'Content-Type': 'application/json', 'X-Listing-Flow-Grant': grant.credential },
      body: JSON.stringify(selector),
    };
    expect(original.fetch.mock.calls[0]).toEqual([apiOrigin + '/listing-continuity/clock', init]);
    expect(original.fetch.mock.calls[3]).toEqual([apiOrigin + '/listing-continuity/revalidate', readbackInit]);
    expect(replacement.fetch.mock.calls).toEqual([[apiOrigin + '/listing-continuity/restore', readbackInit]]);
    pending.resolve(readback('restore'));
    await flushUntil(() => !!replacement.provider.snapshot().admission);
    const restored = openAdmission(replacement.provider.snapshot().admission!);
    expect(restored.read()).toEqual({
      status: 'active', automaticSend: 'disarmed',
      snapshot: { ...saved, turns: [
        { ordinal: 1, question: first, result: { kind: 'answered', answer: '完成 🌍' } },
        { ordinal: 2, question: 'Refused', result: { kind: 'fallback', outcome: 'answer_unverified' }, privateReply: true },
        { ordinal: 3, question: 'Failed', result: { kind: 'failed' } },
        { ordinal: 4, question: 'Pending', result: { kind: 'interrupted' }, privateReply: true },
      ] },
    });
    expect(original.sessionStorage.setItem).toHaveBeenCalledTimes(writes);
    expect(replacement.fetch).toHaveBeenCalledOnce();
    expect(replacement.deps.stream).not.toHaveBeenCalled();
    expect(replacement.deps.abandon).not.toHaveBeenCalled();
    restored.release();
    checkpoint.release();
    original.win.dispatchEvent(new Event('pagehide'));
    expect([...initial.key]).toEqual(Array(32).fill(0));
  });

  it.each(['revision zero', 'discovery commit'] as const)('blocks reload after a partial first seal at %s', async fault => {
    const original = httpTab();
    const write = original.sessionStorage.setItem.getMockImplementation()!;
    original.sessionStorage.setItem.mockImplementation((name, value) => {
      if ((fault === 'revision zero' && name === slot && original.sessionStorage.entries.has(slot))
        || (fault === 'discovery commit' && name === LISTING_TAB_FENCE && JSON.parse(value).version === 1)) {
        throw new Error('Mock quota failure');
      }
      write(name, value);
    });
    original.provider.edit(resource, 'Unaccepted edit');
    await flushUntil(() => original.provider.snapshot().entry?.pending === false);
    expect(original.provider.snapshot()).toEqual({ closed: true, entry: { ...resource, question: 'Unaccepted edit', pending: false } });
    expect(original.sessionStorage.entries.has(slot)).toBe(true);
    expect(JSON.parse(original.sessionStorage.getItem(LISTING_TAB_FENCE)!)).toEqual({
      ...resource, admissionId: expect.any(String),
    });
    expect(original.deps.abandon).toHaveBeenCalledOnce();
    const replacement = httpTab(original.sessionStorage);
    replacement.provider.observeResource(resource);
    replacement.provider.edit(resource, 'Attempted replacement');
    expect(replacement.provider.canEdit(resource)).toBe(false);
    expect(replacement.fetch).not.toHaveBeenCalled();
  });

  it('refuses revision zero even with a matching locator and a fresh authorized key', async () => {
    const original = await admit();
    const revisionZero = original.sessionStorage.setItem.mock.calls.find(([name]) => name === slot)![1];
    original.sessionStorage.setItem(slot, revisionZero);
    const replacement = httpTab(original.sessionStorage);
    replacement.provider.observeResource(resource);
    expect(replacement.fetch).toHaveBeenCalledOnce();
    await flushUntil(() => replacement.fetch.mock.results.length === 1);
    await replacement.fetch.mock.results[0].value;
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(replacement.provider.snapshot()).toEqual({ closed: true });
    expect(replacement.provider.canEdit(resource)).toBe(false);
    expect(replacement.deps.abandon).not.toHaveBeenCalled();
  });

  it.each(['different resource', 'different flow', 'different owner', 'unavailable owner', 'missing envelope', 'generic refusal'] as const)(
    'withholds key and editing for %s', async fault => {
      const original = await admit();
      const replacement = httpTab(original.sessionStorage);
      if (fault === 'different resource') replacement.provider.observeResource({ ...resource, listingId: 'aa234567-aaaa-bbbb-cccc-0123456789ab' });
      else {
        if (fault === 'different flow') replacement.fetch.mockResolvedValueOnce(readback('restore', {
          ...grant, scope: { ...grant.scope, flowId: '21234567-abcd-4abc-8abc-0123456789ab' },
        }));
        if (fault === 'different owner') replacement.fetch.mockResolvedValueOnce(readback('restore', { ...grant, accountId: 'different' }));
        if (fault === 'unavailable owner') replacement.canRestore.mockReturnValue(false);
        if (fault === 'missing envelope') original.sessionStorage.removeItem(slot);
        if (fault === 'generic refusal') replacement.fetch.mockResolvedValueOnce(http(403, { error: 'unavailable' }, 'restore'));
        replacement.provider.observeResource(resource);
      }
      await Promise.all(replacement.fetch.mock.results.map(result => result.value));
      for (let i = 0; i < 30; i++) await Promise.resolve();
      expect(replacement.provider.snapshot().admission).toBeUndefined();
      expect(replacement.provider.canEdit(resource)).toBe(false);
      expect(replacement.fetch).toHaveBeenCalledTimes(
        ['different flow', 'different owner', 'generic refusal'].includes(fault) ? 1 : 0,
      );
      expect(original.sessionStorage.entries.has(slot)).toBe(fault !== 'missing envelope');
    },
  );

  it('fences crossed restore responses and an A→B→A transition', async () => {
    const original = await admit();
    const replacement = httpTab(original.sessionStorage);
    const stale = deferred<Response>();
    replacement.fetch.mockReturnValueOnce(stale.promise);
    replacement.provider.observeResource(resource);
    replacement.invalidate();
    expect(replacement.fetch.mock.calls[0][1]!.signal!.aborted).toBe(true);
    await flushUntil(() => !!replacement.provider.snapshot().admission);
    const active = replacement.provider.snapshot().admission!;
    stale.resolve(readback('restore', { ...grant, expiresAt: now + 800 }));
    await stale.promise;
    expect(replacement.provider.snapshot().admission).toBe(active);
    const pending = deferred<Response>();
    replacement.fetch.mockReturnValueOnce(pending.promise);
    replacement.invalidate();
    expect(active.options.authorization(grant.scope, grant.credential).status).toBe('unavailable');
    advanceAuthSessionOwner(false);
    advanceAuthSessionOwner(false);
    expect(replacement.fetch.mock.lastCall![1]!.signal!.aborted).toBe(true);
    pending.resolve(readback('revalidate'));
    await pending.promise;
    expect(replacement.provider.snapshot()).toEqual({ closed: true });
    expect([...active.key]).toEqual(Array(32).fill(0));
    expect(replacement.deps.stream).not.toHaveBeenCalled();
  });

  it('invalidates time on suspend and requires a fresh sample before republishing', async () => {
    const original = await admit();
    const active = original.provider.snapshot().admission!;
    original.time.wall += 10_000; // Wall clock advanced while the monotonic counter was suspended.
    expect(active.options.authorization(grant.scope, grant.credential).status).toBe('active');
    expect(active.options.authorizationTime?.()).toBeUndefined();
    original.visible(false);
    original.visible(true);
    expect(original.provider.snapshot()).toEqual({ closed: true });
    await flushUntil(() => !!original.provider.snapshot().admission);
    expect(original.fetch.mock.lastCall![0]).toMatch(/\/revalidate$/);
    expect(original.provider.snapshot().admission).not.toBe(active);
  });

  it('accepts a committed readback floor and rejects a later regression', async () => {
    const t = await admit();
    t.fetch.mockResolvedValueOnce(readback('revalidate', { ...grant, minimumRevision: 1 }));
    t.invalidate();
    await flushUntil(() => !!t.provider.snapshot().admission);
    const active = t.provider.snapshot().admission!;
    expect(active.options.authorization(grant.scope, grant.credential))
      .toMatchObject({ status: 'active', minimumRevision: 1 });
    t.fetch.mockResolvedValueOnce(readback('revalidate'));
    t.invalidate();
    await t.fetch.mock.results.at(-1)?.value;
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(t.provider.snapshot()).toEqual({ closed: true });
    expect(t.sessionStorage.entries.has(slot)).toBe(true);
  });

  it('keeps a shortened server deadline across replacement and rejects a longer readback', async () => {
    const original = await admit();
    const shortened = { ...grant, expiresAt: now + 800 };
    original.fetch.mockResolvedValueOnce(readback('revalidate', shortened));
    original.invalidate();
    await flushUntil(() => !!original.provider.snapshot().admission);
    const replacement = httpTab(original.sessionStorage);
    replacement.provider.observeResource(resource);
    await replacement.fetch.mock.results[0].value;
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(replacement.provider.snapshot()).toEqual({ closed: true });
    replacement.fetch.mockResolvedValueOnce(readback('restore', shortened));
    replacement.win.dispatchEvent(new Event('focus'));
    await flushUntil(() => !!replacement.provider.snapshot().admission);
    expect(replacement.provider.snapshot().admission!.options.authorization(grant.scope, grant.credential))
      .toMatchObject({ status: 'active', expiresAt: shortened.expiresAt });
    expect(original.sessionStorage.entries.has(slot)).toBe(true);
  });

  it.each(['revalidate', 'restore'] as const)('holds a shorter cutoff after a failed discovery write during %s', async operation => {
    vi.useFakeTimers();
    const original = await admit();
    const t = operation === 'restore' ? httpTab(original.sessionStorage) : original;
    const { sessionStorage } = t;
    const oldFence = sessionStorage.entries.get(LISTING_TAB_FENCE);
    const sealed = sessionStorage.entries.get(slot);
    const shortened = { ...grant, expiresAt: now + 800 };
    const failedWrite = vi.fn((name: string) => {
      expect(name).toBe(LISTING_TAB_FENCE);
      throw new Error('synthetic discovery write failure');
    });
    sessionStorage.setItem.mockImplementationOnce(failedWrite);
    const publications = vi.fn(() => t.provider.snapshot());
    t.provider.subscribe(publications);
    t.fetch.mockResolvedValueOnce(readback(operation, shortened));
    if (operation === 'restore') t.provider.observeResource(resource);
    else t.invalidate();
    await vi.advanceTimersByTimeAsync(0);
    expect(failedWrite).toHaveBeenCalledOnce();
    expect(t.provider.snapshot()).toEqual({ closed: true });
    expect(sessionStorage.entries.get(LISTING_TAB_FENCE)).toBe(oldFence);

    t.win.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.fetch.mock.lastCall![0]).toMatch(/\/restore$/);
    expect(t.provider.snapshot()).toEqual({ closed: true });
    expect(publications.mock.results.every(({ value }) => !value.admission)).toBe(true);
    expect(sessionStorage.entries.get(LISTING_TAB_FENCE)).toBe(oldFence);
    expect(sessionStorage.entries.get(slot)).toBe(sealed);

    t.fetch.mockResolvedValueOnce(readback('restore', shortened));
    t.win.dispatchEvent(new Event('focus'));
    await flushUntil(() => !!t.provider.snapshot().admission);
    const recovered = openAdmission(t.provider.snapshot().admission!);
    expect(recovered.deadline()).toBe(shortened.expiresAt);
    expect(recovered.read()).toMatchObject({ status: 'active', automaticSend: 'disarmed', snapshot: { revision: 1 } });
    expect(JSON.parse(sessionStorage.entries.get(LISTING_TAB_FENCE)!).expiresAt).toBe(shortened.expiresAt);
    expect(sessionStorage.entries.get(slot)).toBe(sealed);
    expect(t.deps.stream).not.toHaveBeenCalled();
    recovered.release();
  });

  it.each(['read', 'before write', 'after write'] as const)('withholds checkpoint results at the upper cutoff during %s', async operation => {
    vi.useFakeTimers();
    const original = httpTab();
    const { fetch, provider, sessionStorage, time } = original;
    const delayed = deferred<Response>();
    const shortened = { ...grant, expiresAt: now + 3500 };
    const roundTrip = 1500;
    fetch.mockResolvedValueOnce(http(200, { serverTime: now }, 'clock'))
      .mockResolvedValueOnce(http(204)).mockResolvedValueOnce(delivery()).mockReturnValueOnce(delayed.promise);
    provider.edit(resource, 'Accepted before the cutoff');
    await flushUntil(() => fetch.mock.calls.length === 4);
    time.monotonic += roundTrip;
    time.wall += roundTrip;
    delayed.resolve(readback('revalidate', shortened, time.wall)); // The server samples at the end of the round trip.
    await flushUntil(() => !!provider.snapshot().admission);
    const admission = provider.snapshot().admission!;
    const checkpoint = openAdmission(admission);
    const untilCutoff = shortened.expiresAt - admission.options.now!();
    expect(untilCutoff).toBeGreaterThan(0);
    const moveToCutoff = () => {
      time.monotonic += untilCutoff;
      time.wall += untilCutoff;
    };
    const originalEntries = [...sessionStorage.entries];
    const writeCount = sessionStorage.setItem.mock.calls.length;
    const landed = operation === 'after write';
    const question = 'Edit during the cutoff';
    if (landed) {
      const write = sessionStorage.setItem.getMockImplementation()!;
      sessionStorage.setItem.mockImplementationOnce((name, value) => {
        write(name, value);
        moveToCutoff();
      });
    } else {
      const read = sessionStorage.getItem.getMockImplementation()!;
      sessionStorage.getItem.mockImplementationOnce(name => {
        moveToCutoff();
        return read(name);
      });
    }
    const result = operation === 'read' ? checkpoint.read()
      : checkpoint.accept({ type: 'edit-question', question });
    expect(result).toEqual({ status: 'unavailable' });
    expect(time.wall).toBeLessThan(shortened.expiresAt);
    const sealedEntries = [...sessionStorage.entries];
    if (!landed) expect(sealedEntries).toEqual(originalEntries);
    await expect(admission.streamQuestion('Refused at the cutoff', 'en', new AbortController().signal))
      .rejects.toThrow('Listing Q&A unavailable');
    await vi.advanceTimersByTimeAsync(untilCutoff);
    expect(provider.snapshot()).toEqual({ closed: true });
    expect(checkpoint.read()).toEqual({ status: 'unavailable' });
    expect(sessionStorage.setItem).toHaveBeenCalledTimes(writeCount + Number(landed));
    expect(sessionStorage.removeItem).not.toHaveBeenCalled();
    expect([...sessionStorage.entries]).toEqual(sealedEntries);
    expect(original.deps.stream).not.toHaveBeenCalled();

    const replacement = httpTab(sessionStorage);
    replacement.time.wall = time.wall;
    replacement.fetch.mockResolvedValueOnce(readback('restore', shortened, time.wall));
    replacement.provider.observeResource(resource);
    await flushUntil(() => !!replacement.provider.snapshot().admission);
    const restored = openAdmission(replacement.provider.snapshot().admission!);
    expect(restored.read()).toMatchObject({ status: 'active', automaticSend: 'disarmed',
      snapshot: { revision: landed ? 2 : 1, draft: { question: landed ? question : 'Accepted before the cutoff' } } });
    expect(sessionStorage.setItem).toHaveBeenCalledTimes(writeCount + Number(landed));
    expect(replacement.deps.stream).not.toHaveBeenCalled();
    restored.release();
    checkpoint.release();
  });

  it.each(['headers', 'body'] as const)('times out a restore waiting for %s and permits read-only retry', async phase => {
    vi.useFakeTimers();
    const original = await admit();
    const replacement = httpTab(original.sessionStorage);
    const waiting = deferred<Response>();
    const cancel = vi.fn();
    if (phase === 'headers') replacement.fetch.mockReturnValueOnce(waiting.promise);
    else {
      const stalled = readback('restore');
      Object.defineProperty(stalled, 'body', { value: new ReadableStream({ cancel }) });
      replacement.fetch.mockResolvedValueOnce(stalled);
    }
    replacement.provider.observeResource(resource);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(replacement.fetch.mock.calls[0][1]!.signal!.aborted).toBe(true);
    expect(replacement.provider.snapshot()).toEqual({ closed: true });
    if (phase === 'headers') waiting.resolve(readback('restore'));
    else expect(cancel).toHaveBeenCalledOnce();
    replacement.win.dispatchEvent(new Event('focus'));
    await flushUntil(() => !!replacement.provider.snapshot().admission);
    expect(replacement.fetch.mock.calls.map(([url]) => url)).toEqual(Array(2).fill(apiOrigin + '/listing-continuity/restore'));
  });

  it('keeps a retired unsealed edit read-only only while the original owner remains eligible', async () => {
    const t = httpTab();
    const waiting = deferred<Response>();
    t.fetch.mockReturnValueOnce(waiting.promise);
    t.provider.edit(resource, 'Unsealed');
    t.invalidate();
    expect(t.provider.snapshot()).toMatchObject({ entry: { pending: false, question: 'Unsealed' }, closed: true });
    expect(t.fetch.mock.lastCall![1]!.signal!.aborted).toBe(true);
    t.deps.canStart.mockReturnValue(false);
    t.invalidate();
    expect(t.provider.snapshot()).toEqual({ closed: true });
    waiting.resolve(http(200, { serverTime: now }, 'clock'));
  });

  it.each(['visible', 'hidden again', 'owner changed'] as const)('gives a hidden pre-admission clock sample one retry, then handles %s', async state => {
    const t = httpTab();
    const first = deferred<Response>();
    const second = deferred<Response>();
    t.fetch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    t.provider.edit(resource, 'Kept while hidden');
    t.visible(false);
    expect(t.fetch.mock.calls[0][1]!.signal!.aborted).toBe(true);
    expect(t.provider.snapshot()).toEqual({ closed: true });
    expect(t.sessionStorage.entries.size).toBe(0);
    expect(t.win.localStorage.entries.size).toBe(0);
    if (state === 'owner changed') {
      advanceAuthSessionOwner(false);
      advanceAuthSessionOwner(false);
    }
    t.visible(true);
    if (state === 'hidden again') {
      t.visible(false);
      expect(t.fetch.mock.calls[1][1]!.signal!.aborted).toBe(true);
      t.visible(true);
    }
    first.resolve(http(200, { serverTime: now }, 'clock'));
    second.resolve(http(200, { serverTime: now }, 'clock'));
    if (state === 'visible') {
      await flushUntil(() => !!t.provider.snapshot().admission);
      expect(t.fetch.mock.calls.map(([url]) => url.split('/').at(-1)))
        .toEqual(['clock', 'clock', 'visit', 'checkpoint', 'revalidate']);
    } else {
      vi.useFakeTimers();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.fetch).toHaveBeenCalledTimes(state === 'hidden again' ? 2 : 1);
      expect(t.sessionStorage.entries.size).toBe(0);
      expect(t.provider.snapshot()).toEqual(state === 'hidden again' ? {
        entry: { ...resource, question: 'Kept while hidden', pending: false }, closed: true,
      } : { closed: true });
    }
    expect(t.deps.stream).not.toHaveBeenCalled();
  });

  it('requires explicit usable deployment bounds before admitting or restoring', () => {
    const t = httpTab(storage(), { ...clockBounds, maxServerSkewMs: NaN });
    expect(t.provider.canEdit(resource)).toBe(false);
    t.provider.edit(resource, 'Draft');
    t.provider.observeResource(resource);
    expect(t.fetch).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  for (const win of documents.splice(0)) win.dispatchEvent(new Event('pagehide'));
  vi.useRealTimers();
});

describe('dormant listing admission', () => {
  it('uses the exact credentialed HTTP contract and seals the latest input before exposing an admission', async () => {
    const t = tab();
    expect(t.provider.snapshot()).toEqual({});
    expect(t.fetch).not.toHaveBeenCalled();
    const waiting = deferred<Response>();
    t.fetch.mockImplementationOnce(() => waiting.promise);
    t.provider.edit(resource, 'First');
    t.provider.edit(resource, '  Latest question 🧪\n ');
    await flushUntil(() => t.fetch.mock.calls.length === 1);
    expect(t.provider.snapshot().entry).toMatchObject({ question: '  Latest question 🧪\n ', pending: true });
    expect(t.sessionStorage.entries.size).toBe(0);
    waiting.resolve(http(204));
    await flushUntil(() => !!t.provider.snapshot().admission);
    const [visit, checkpoint] = t.fetch.mock.calls;
    const init = { method: 'POST', credentials: 'include', mode: 'cors', redirect: 'error', cache: 'no-store',
      referrerPolicy: 'no-referrer', signal: expect.any(AbortSignal) };
    expect(visit).toEqual([apiOrigin + '/listing-continuity/visit', init]);
    const selector = JSON.parse(checkpoint[1]!.body as string);
    expect(selector).toEqual({ admissionId: expect.stringMatching(/^[a-f0-9-]{36}$/), ...resource });
    expect(checkpoint).toEqual([apiOrigin + '/listing-continuity/checkpoint', {
      ...init, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(selector),
    }]);
    const writes = t.sessionStorage.setItem.mock.calls.filter(([name]) => name === slot);
    expect(writes).toHaveLength(2);
    expect(writes[1][1]).not.toContain('Latest question');
    expect(JSON.stringify([...t.sessionStorage.entries])).not.toContain('[91,91');
    const admission = t.provider.snapshot().admission!;
    const restored = openCheckpoint(admission.options, admission.operation, admission.credential, admission.key);
    expect(restored.status).toBe('ready');
    if (restored.status !== 'ready') throw new Error('Missing sealed checkpoint');
    expect(restored.checkpoint.read()).toMatchObject({
      status: 'active', snapshot: { revision: 1, draft: { question: '  Latest question 🧪\n ' } }, automaticSend: 'disarmed',
    });
    restored.checkpoint.release();
    expect(t.deps.stream).not.toHaveBeenCalled();
    expect(t.provider.snapshot().entry).toBeUndefined();
  });

  it.each(['bootstrap', 'checkpoint', 'revalidation with a hidden reply', 'revalidation with a late reply'] as const)(
    'withholds the latest edit while hidden during %s and resumes only the original admission', async phase => {
      const shared = browser();
      const t = tab(shared);
      const waiting = deferred<Response>();
      const checked = deferred<typeof grant>();
      const revalidating = phase.startsWith('revalidation');
      const stale = { ...grant, expiresAt: now + 1 };
      if (phase === 'bootstrap') t.fetch.mockReturnValueOnce(waiting.promise);
      if (phase === 'checkpoint') t.fetch.mockResolvedValueOnce(http(204)).mockReturnValueOnce(waiting.promise);
      if (revalidating) t.deps.revalidate.mockReturnValueOnce(checked.promise);

      t.provider.edit(resource, 'First edit');
      if (revalidating) await flushUntil(() => t.deps.revalidate.mock.calls.length === 1);
      else await flushUntil(() => t.fetch.mock.calls.length === (phase === 'bootstrap' ? 1 : 2));
      t.win.dispatchEvent(new Event('focus'));
      expect(t.provider.snapshot().entry?.question).toBe('First edit');
      const latest = '  Latest question 🧪\n ';
      t.provider.edit(resource, latest);
      t.visible(false);
      t.provider.observeRoute();
      expect(t.provider.snapshot()).toEqual({ closed: true });
      expect(t.provider.canEdit(resource)).toBe(false);
      t.provider.edit(resource, 'Hidden edit');

      if (revalidating) {
        expect(t.deps.revalidate.mock.calls[0][2].aborted).toBe(true);
        if (phase === 'revalidation with a hidden reply') {
          checked.resolve(stale);
          await checked.promise;
        }
      } else {
        waiting.resolve(phase === 'bootstrap' ? http(204) : delivery());
        await shared.whenIdle();
        expect(t.fetch).toHaveBeenCalledTimes(2);
        expect(t.deps.revalidate).not.toHaveBeenCalled();
      }
      expect(t.provider.snapshot()).toEqual({ closed: true });
      expect(t.sessionStorage.entries.has(slot)).toBe(false);
      t.visible(true);
      t.win.dispatchEvent(new Event('focus'));
      expect(t.provider.snapshot().entry?.question).toBe(latest);
      await flushUntil(() => !!t.provider.snapshot().admission);
      if (phase === 'revalidation with a late reply') {
        checked.resolve(stale);
        await checked.promise;
      }
      const active = t.provider.snapshot().admission!;
      const restored = openCheckpoint(active.options, active.operation, active.credential, active.key);
      if (restored.status !== 'ready') throw new Error('Missing sealed checkpoint');
      expect(restored.checkpoint.read()).toMatchObject({
        status: 'active', snapshot: { revision: 1, draft: { question: latest } }, automaticSend: 'disarmed',
      });
      expect(active.options.authorization(grant.scope, grant.credential)).toEqual(grant);
      restored.checkpoint.release();
      expect(t.fetch).toHaveBeenCalledTimes(2);
      expect(t.deps.revalidate).toHaveBeenCalledTimes(revalidating ? 2 : 1);
      expect(t.deps.abandon).not.toHaveBeenCalled();
      expect(t.deps.stream).not.toHaveBeenCalled();
    },
  );

  it('restores a failed hidden admission as read-only under the original binding', async () => {
    const t = tab();
    const waiting = deferred<Response>();
    t.fetch.mockResolvedValueOnce(http(204)).mockReturnValueOnce(waiting.promise);
    t.provider.edit(resource, 'Original draft');
    await flushUntil(() => t.fetch.mock.calls.length === 2);
    t.visible(false);
    waiting.resolve(http(403, { error: 'unavailable' }));
    await flushUntil(() => t.deps.abandon.mock.calls.length === 1);
    expect(t.provider.snapshot()).toEqual({ closed: true });
    t.visible(true);
    t.win.dispatchEvent(new Event('focus'));
    expect(t.provider.snapshot()).toMatchObject({ entry: { question: 'Original draft', pending: false }, closed: true });
    expect(t.provider.canEdit(resource)).toBe(false);
    expect(t.fetch).toHaveBeenCalledTimes(2);
    expect(t.deps.stream).not.toHaveBeenCalled();
  });

  it.each(['visible', 'hidden', 'owner retired', 'route retired', 'document retired'] as const)(
    'discards a successful late delivery after invalidation with the input %s', async state => {
      const shared = browser();
      const t = tab(shared);
      const waiting = deferred<Response>();
      const publish = vi.fn(() => t.provider.snapshot());
      const unsubscribe = t.provider.subscribe(publish);
      t.fetch.mockResolvedValueOnce(http(204)).mockReturnValueOnce(waiting.promise);
      t.provider.edit(resource, 'Original draft');
      await flushUntil(() => t.fetch.mock.calls.length === 2);
      if (state === 'hidden') t.visible(false);
      t.invalidate();
      expect(t.provider.canEdit(resource)).toBe(false);
      if (state === 'owner retired') advanceAuthSessionOwner(false);
      if (state === 'document retired') t.win.dispatchEvent(new Event('pagehide'));
      if (state === 'route retired') {
        t.pathname.pathname = '/listings/other';
        t.provider.observeRoute();
        t.pathname.pathname = resource.destination;
        t.provider.observeRoute();
      }

      waiting.resolve(delivery());
      await shared.whenIdle();
      if (state === 'hidden') {
        expect(t.provider.snapshot()).toEqual({ closed: true });
        t.visible(true);
      }
      if (state === 'visible' || state === 'hidden') {
        expect(t.provider.snapshot()).toMatchObject({ closed: true, entry: { question: 'Original draft', pending: false } });
        expect(t.provider.canEdit(resource)).toBe(false);
        t.provider.edit(resource, 'Rejected edit');
        expect(t.provider.snapshot().entry?.question).toBe('Original draft');
        advanceAuthSessionOwner(false);
      }
      expect(t.provider.snapshot()).toEqual({ closed: true });
      expect(t.deps.abandon).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ document: t.document }), JSON.parse(t.fetch.mock.calls[1][1]!.body as string),
      );
      expect(publish.mock.results.every(({ value }) => !value.admission)).toBe(true);
      expect(t.sessionStorage.setItem.mock.calls.filter(([name]) => name === slot)).toHaveLength(0);
      expect(t.deps.revalidate).not.toHaveBeenCalled();
      expect(t.deps.stream).not.toHaveBeenCalled();
      expect(t.fetch).toHaveBeenCalledTimes(2);
      unsubscribe();
    },
  );

  it.each(['before', 'after'] as const)('resumes when hide occurs %s authorization settles but before visibility withdrawal', async order => {
    const t = tab();
    const checked = deferred<typeof grant>();
    t.deps.revalidate.mockReturnValueOnce(checked.promise);
    t.provider.edit(resource, 'Original draft');
    await flushUntil(() => t.deps.revalidate.mock.calls.length === 1);
    if (order === 'before') t.visible(false, false);
    checked.resolve(grant);
    if (order === 'after') queueMicrotask(() => t.visible(false, false));
    await flushUntil(() => t.provider.snapshot().closed === true);
    expect(t.sessionStorage.entries.has(slot)).toBe(false);
    t.visible(false);
    t.visible(true);
    expect(t.provider.snapshot().entry).toMatchObject({ question: 'Original draft', pending: true });
    await flushUntil(() => !!t.provider.snapshot().admission);
    expect(t.deps.revalidate).toHaveBeenCalledTimes(2);
    expect(t.deps.abandon).not.toHaveBeenCalled();
    expect(t.deps.stream).not.toHaveBeenCalled();
  });

  it('keeps the active authority watch across unmount and fences callbacks from the prior watch', async () => {
    const t = tab();
    const waiting = deferred<Response>();
    t.fetch.mockReturnValueOnce(waiting.promise);
    const stale = vi.fn();
    let invalidateStale = () => {};
    t.deps.subscribe.mockImplementationOnce(invalidate => {
      invalidateStale = invalidate;
      return () => { stale(); invalidate(); };
    });
    const unmount = t.provider.subscribe(vi.fn());
    unmount();
    expect(stale).toHaveBeenCalledOnce();
    const remount = t.provider.subscribe(vi.fn());
    t.provider.edit(resource, 'Original draft');
    expect(t.deps.subscribe).toHaveBeenCalledTimes(2);
    remount();
    invalidateStale();
    expect(t.provider.snapshot().entry?.pending).toBe(true);
    await flushUntil(() => t.fetch.mock.calls.length === 1);
    t.invalidate();
    const unsubscribe = t.provider.subscribe(vi.fn());
    expect(t.provider.snapshot().entry).toMatchObject({ question: 'Original draft', pending: false });
    waiting.resolve(http(204));
    await flushUntil(() => t.win.localStorage.entries.size === 0);
    expect(t.fetch).toHaveBeenCalledTimes(1);
    expect(t.deps.subscribe).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('handles synchronous invalidation during direct subscription and its cleanup', () => {
    const t = tab();
    const unsubscribe = vi.fn();
    t.deps.subscribe.mockImplementationOnce(invalidate => {
      invalidate();
      return () => { unsubscribe(); invalidate(); };
    });
    t.provider.edit(resource, 'Original draft');
    expect(t.provider.snapshot().entry).toMatchObject({ question: 'Original draft', pending: false });
    expect(t.provider.canEdit(resource)).toBe(false);
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(t.fetch).not.toHaveBeenCalled();
    advanceAuthSessionOwner(false);
    expect(t.provider.snapshot()).toEqual({ closed: true });
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('serializes bootstrap across tabs and keeps independent admission IDs', async () => {
    const shared = browser();
    const a = tab(shared);
    const b = tab(shared);
    const waiting = deferred<Response>();
    a.fetch.mockImplementationOnce(() => waiting.promise);
    a.provider.edit(resource, 'a');
    b.provider.edit(resource, 'b');
    await flushUntil(() => a.fetch.mock.calls.length === 1);
    expect(b.fetch).not.toHaveBeenCalled();
    waiting.resolve(http(204));
    await flushUntil(() => !!a.provider.snapshot().admission && !!b.provider.snapshot().admission);
    expect(JSON.parse(a.fetch.mock.calls[1][1]!.body as string).admissionId)
      .not.toBe(JSON.parse(b.fetch.mock.calls[1][1]!.body as string).admissionId);
  });

  it('retains the shared bootstrap fence when Set-Cookie acknowledgement is uncertain', async () => {
    const shared = browser();
    const a = tab(shared);
    const b = tab(shared);
    a.fetch.mockRejectedValueOnce(new Error('synthetic bootstrap loss'));
    a.provider.edit(resource, 'a');
    b.provider.edit(resource, 'b');
    await flushUntil(() => b.provider.snapshot().entry?.pending === false);
    expect(a.fetch).toHaveBeenCalledTimes(1);
    expect(b.fetch).not.toHaveBeenCalled();
  });

  it.each(['bootstrap', 'checkpoint headers', 'checkpoint body'] as const)(
    'releases the lock after a %s timeout and preserves the uncertainty fences', async phase => {
      vi.useFakeTimers();
      const shared = browser();
      const t = tab(shared);
      const blocked = tab(shared, t.sessionStorage);
      const waiting = deferred<Response>();
      const cancel = vi.fn();
      if (phase === 'bootstrap') t.fetch.mockReturnValueOnce(waiting.promise);
      else {
        t.fetch.mockResolvedValueOnce(http(204));
        if (phase === 'checkpoint headers') t.fetch.mockReturnValueOnce(waiting.promise);
        else {
          const response = http(200, {});
          Object.defineProperty(response, 'body', { value: new ReadableStream({ cancel }) });
          t.fetch.mockResolvedValueOnce(response);
        }
      }
      t.provider.edit(resource, 'Draft held for review');
      blocked.provider.edit(resource, 'Blocked replacement');
      await flushUntil(() => t.fetch.mock.calls.length === (phase === 'bootstrap' ? 1 : 2));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(t.fetch.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
      expect(t.provider.snapshot()).toMatchObject({ closed: true, entry: { pending: false, question: 'Draft held for review' } });
      expect(blocked.provider.snapshot().entry?.pending).toBe(false);
      expect(blocked.fetch).not.toHaveBeenCalled();
      if (phase === 'bootstrap') {
        expect([...shared.localStorage.entries.values()]).toEqual(['pending']);
        expect(t.deps.abandon).not.toHaveBeenCalled();
        expect(t.deps.abandonBootstrap).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ document: t.document }));
        waiting.resolve(http(204));
      } else {
        const selector = JSON.parse(t.fetch.mock.calls[1][1]!.body as string);
        expect(shared.localStorage.entries.size).toBe(0);
        expect([...t.sessionStorage.entries.values()].map(value => JSON.parse(value))).toEqual([selector]);
        expect(t.deps.abandon).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ document: t.document }), selector);
        expect(t.deps.abandonBootstrap).not.toHaveBeenCalled();
        if (phase === 'checkpoint headers') waiting.resolve(delivery());
        else expect(cancel).toHaveBeenCalledOnce();
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(t.deps.revalidate).not.toHaveBeenCalled();
      expect(t.deps.stream).not.toHaveBeenCalled();
      expect(t.sessionStorage.entries.has(slot)).toBe(false);
      if (phase === 'bootstrap') expect([...shared.localStorage.entries.values()]).toEqual(['pending']);
    },
  );

  it.each(['lost reply', 'seal failure', 'denial', 'bad scope', 'bad credential', 'bad bytes', 'bad generation', 'nonzero admission revision', 'expired', 'future start', 'redirect'] as const)(
    'withholds and fences replacement after %s', async fault => {
      const t = tab();
      t.fetch.mockResolvedValueOnce(http(204));
      switch (fault) {
        case 'lost reply': t.fetch.mockRejectedValueOnce(new Error('synthetic checkpoint loss')); break;
        case 'denial': t.fetch.mockResolvedValueOnce(http(403, { error: 'unavailable' })); break;
        case 'bad scope': t.fetch.mockResolvedValueOnce(delivery({ ...grant, scope: { ...grant.scope, destination: '/listings/exact-slug' } })); break;
        case 'bad credential': t.fetch.mockResolvedValueOnce(delivery({ ...grant, credential: 'A'.repeat(64) })); break;
        case 'bad bytes': t.fetch.mockResolvedValueOnce(delivery(grant, Array(32).fill(256))); break;
        case 'nonzero admission revision': t.fetch.mockResolvedValueOnce(delivery({ ...grant, minimumRevision: 1 })); break;
        case 'bad generation': t.fetch.mockResolvedValueOnce(delivery({ ...grant, sessionGeneration: '2' })); break;
        case 'expired': t.fetch.mockResolvedValueOnce(delivery({ ...grant, expiresAt: now })); break;
        case 'future start': t.fetch.mockResolvedValueOnce(delivery({ ...grant, startedAt: now + 1 })); break;
        case 'redirect': {
          const redirected = delivery();
          Object.defineProperty(redirected, 'redirected', { value: true });
          t.fetch.mockResolvedValueOnce(redirected);
          break;
        }
        case 'seal failure': {
          const write = t.sessionStorage.setItem.getMockImplementation()!;
          t.sessionStorage.setItem.mockImplementation((name, value) => {
            if (name === slot) throw new Error('synthetic quota failure');
            write(name, value);
          });
          break;
        }
      }
      t.provider.edit(resource, 'Input retained for this document');
      await flushUntil(() => t.provider.snapshot().entry?.pending === false);
      expect(t.provider.snapshot().entry?.question).toBe('Input retained for this document');
      expect(t.provider.snapshot().admission).toBeUndefined();
      expect(t.deps.abandon).toHaveBeenCalledWith(
        expect.objectContaining({ document: t.document }),
        JSON.parse(t.fetch.mock.calls[1][1]!.body as string),
      );
      t.provider.edit(resource, 'second try');
      const reloaded = tab(browser(), t.sessionStorage);
      reloaded.provider.edit(resource, 'reload try');
      await flushUntil(() => reloaded.provider.snapshot().entry?.pending === false);
      expect(reloaded.fetch).not.toHaveBeenCalled();
      expect(t.fetch).toHaveBeenCalledTimes(2);
      expect(t.sessionStorage.getItem(slot)).toBeNull();
    },
  );

  it('accepts edits only with an eligible resource, exact location, settled anonymous owner and usable admission dependencies', () => {
    const noLocks = tab();
    Reflect.deleteProperty(noLocks.win.navigator, 'locks');
    const noClock = tab();
    noClock.deps.now.mockReturnValue(undefined);
    const noAuthority = tab();
    noAuthority.deps.canStart.mockReturnValue(false);
    const wrongAPI = tab(browser(), storage(), 'https://api.example.test/other');
    const wrongOrigin = tab();
    wrongOrigin.pathname.origin = 'https://other.example.test';
    const wrongRoute = tab();
    wrongRoute.pathname.pathname = resource.destination.toLowerCase();
    for (const t of [noLocks, noClock, noAuthority, wrongAPI, wrongOrigin, wrongRoute]) {
      expect(t.provider.canEdit(resource)).toBe(false);
      t.provider.edit(resource, 'draft');
      expect(t.provider.snapshot()).toEqual({});
      expect(t.fetch).not.toHaveBeenCalled();
    }
    const t = tab();
    for (const state of [{ hydrated: false }, { hydrated: true, isLoading: true }, { isLoading: false, token: 'synthetic' }]) {
      useAuthStore.setState(state);
      expect(t.provider.canEdit(resource)).toBe(false);
      t.provider.edit(resource, 'draft');
    }
    useAuthStore.setState({ token: null });
    expect(t.provider.canEdit({ ...resource, listingId: 'invalid' })).toBe(false);
    expect(t.provider.canEdit({ ...resource, destination: resource.destination + '?query' })).toBe(false);
    expect(t.provider.canEdit(resource)).toBe(true);
    expect(t.provider.snapshot()).toEqual({});
    expect(t.fetch).not.toHaveBeenCalled();
  });

  it('fences A→B→A even before a lost or late grant reaches the tab', async () => {
    const t = tab();
    const response = deferred<Response>();
    t.fetch.mockResolvedValueOnce(http(204)).mockImplementationOnce(() => response.promise);
    t.provider.edit(resource, 'private');
    await flushUntil(() => t.fetch.mock.calls.length === 2);
    t.visible(false);
    advanceAuthSessionOwner(false);
    advanceAuthSessionOwner(false);
    t.visible(true);
    expect(t.provider.snapshot()).toEqual({ closed: true });
    expect(t.deps.abandon).not.toHaveBeenCalled();
    response.resolve(delivery());
    await flushUntil(() => t.deps.abandon.mock.calls.length === 1);
    expect(t.sessionStorage.getItem(slot)).toBeNull();
    expect(t.deps.revalidate).not.toHaveBeenCalled();
  });

  it('rejects a pending grant after navigation away and back to the exact listing path', async () => {
    const t = tab();
    const checked = deferred<typeof grant>();
    t.deps.revalidate.mockImplementationOnce(() => checked.promise);
    t.provider.edit(resource, 'private');
    await flushUntil(() => t.deps.revalidate.mock.calls.length === 1);
    t.visible(false);
    t.pathname.pathname = '/listings/other';
    t.provider.observeRoute();
    t.pathname.pathname = resource.destination;
    t.provider.observeRoute();
    t.visible(true);
    checked.resolve(grant);
    await flushUntil(() => t.deps.abandon.mock.calls.length === 1);
    expect(t.provider.snapshot()).toEqual({ closed: true });
    expect(t.sessionStorage.getItem(slot)).toBeNull();
  });

  it('denies access immediately when the current decision loses authority', async () => {
    const t = tab();
    t.provider.edit(resource, 'private');
    await flushUntil(() => !!t.provider.snapshot().admission);
    const active = t.provider.snapshot().admission!;
    t.deps.isCurrent.mockReturnValue(false);
    expect(active.options.authorization(grant.scope, grant.credential)).toEqual({ status: 'unavailable' });
    await expect(active.streamQuestion('private', 'en', new AbortController().signal))
      .rejects.toThrow('Listing Q&A unavailable');
    expect(t.deps.stream).not.toHaveBeenCalled();
  });

  it('fences old revalidations, aborts a pending stream and never extends a shortened deadline', async () => {
    vi.useFakeTimers();
    const t = tab();
    t.provider.edit(resource, 'private');
    await flushUntil(() => !!t.provider.snapshot().admission);
    const initial = t.provider.snapshot().admission!;
    const stream = deferred<Awaited<ReturnType<ListingAdmissionDependencies['stream']>>>();
    t.deps.stream.mockImplementationOnce(() => stream.promise);
    const asking = initial.streamQuestion('private', 'en', new AbortController().signal);
    const refused = expect(asking).rejects.toThrow('Listing Q&A unavailable');
    const old = deferred<typeof grant>();
    t.deps.revalidate.mockImplementationOnce(() => old.promise);
    t.invalidate();
    expect(t.deps.stream.mock.calls[0][4].aborted).toBe(true);
    expect(initial.options.authorization(grant.scope, grant.credential).status).toBe('unavailable');
    const shortened = { ...grant, expiresAt: now + 300 };
    t.deps.revalidate.mockResolvedValueOnce(shortened);
    t.invalidate();
    await flushUntil(() => !!t.provider.snapshot().admission);
    const refreshed = t.provider.snapshot().admission!;
    expect(refreshed).not.toBe(initial);
    expect(refreshed.options.authorization(grant.scope, grant.credential)).toEqual(shortened);
    old.resolve(grant);
    stream.resolve({ outcome: 'retrieval_unavailable' });
    await refused;
    expect(t.provider.snapshot().admission).toBe(refreshed);
    t.invalidate();
    await flushUntil(() => t.deps.revalidate.mock.calls.length === 4);
    expect(t.provider.snapshot().admission).toBeUndefined();
    t.deps.now.mockReturnValue(now + 300);
    await vi.advanceTimersByTimeAsync(300);
    expect(t.sessionStorage.getItem(slot)).toBeNull();
    expect([...initial.key]).toEqual(Array(32).fill(0));
  });

  it('clears only the matching sealed slot on authoritative revocation', async () => {
    const t = tab();
    t.provider.edit(resource, 'private');
    await flushUntil(() => !!t.provider.snapshot().admission);
    const initial = t.provider.snapshot().admission!;
    t.deps.revalidate.mockResolvedValueOnce({ ...grant, credential: 'cc'.repeat(32), status: 'revoked' });
    t.invalidate();
    await flushUntil(() => t.deps.revalidate.mock.calls.length === 2);
    expect(t.sessionStorage.getItem(slot)).toBeTruthy();
    t.deps.revalidate.mockResolvedValueOnce({ ...grant, status: 'revoked' });
    t.invalidate();
    await flushUntil(() => t.sessionStorage.getItem(slot) === null);
    expect(t.provider.snapshot().admission).toBeUndefined();
    expect([...initial.key]).toEqual(Array(32).fill(0));
    expect(t.sessionStorage.entries.size).toBe(1);
  });

  it('carries a validated revalidation floor and cutoff forward when the clock check exits early', async () => {
    const t = tab();
    t.provider.edit(resource, 'private');
    await flushUntil(() => !!t.provider.snapshot().admission);
    // The response is valid, but the current time already reaches its narrowed cutoff.
    t.deps.revalidate.mockResolvedValueOnce({ ...grant, expiresAt: now, minimumRevision: 1 });
    t.invalidate();
    await flushUntil(() => t.deps.revalidate.mock.calls.length === 2);
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(t.provider.snapshot().admission).toBeUndefined();
    t.invalidate();
    await flushUntil(() => t.deps.revalidate.mock.calls.length === 3);
    expect(t.deps.revalidate.mock.calls[2][1]).toMatchObject({ expiresAt: now, minimumRevision: 1 });
    expect(t.sessionStorage.entries.has(slot)).toBe(true);
  });

  it.each(['expired', 'revoked'] as const)(
    'latches a fully validated %s revalidation for later generations before any request', async status => {
      const restrictions: ListingScopeRestriction[] = [];
      const bindResource = () => () => {};
      const owner = { bindResource, resolveNavigation: async () => undefined, restrictions };
      const t = tab(browser(), storage(), apiOrigin, undefined, owner);
      t.provider.edit(resource, 'private');
      await flushUntil(() => !!t.provider.snapshot().admission);
      // A mismatched credential is not authoritative for this scope.
      t.deps.revalidate.mockResolvedValueOnce({ ...grant, credential: 'cc'.repeat(32), status });
      t.invalidate();
      await flushUntil(() => t.deps.revalidate.mock.calls.length === 2);
      for (let i = 0; i < 30; i++) await Promise.resolve();
      expect(restrictions.some(known => known.expired || known.revoked)).toBe(false);
      t.deps.revalidate.mockResolvedValueOnce({ ...grant, status });
      t.invalidate();
      await flushUntil(() => t.sessionStorage.getItem(slot) === null);
      expect(restrictions).toEqual([expect.objectContaining({ [status]: true })]);
      // The restriction carries no credential, key or grant.
      expect(JSON.stringify(restrictions)).not.toContain(grant.credential);
      t.provider.dispose();
      const canRestore = vi.fn(() => true);
      const restore = vi.fn<NonNullable<ListingAdmissionDependencies['restore']>>(async () => undefined);
      const successor = createListingAdmissionProvider(t.document, { ...t.deps, canRestore, restore }, undefined, owner);
      successor.observeResource(resource);
      for (let i = 0; i < 30; i++) await Promise.resolve();
      expect(canRestore).not.toHaveBeenCalled();
      expect(restore).not.toHaveBeenCalled();
      expect(successor.snapshot().admission).toBeUndefined();
    },
  );
});

describe('marketplace provider succession', () => {
  it('starts a fresh successor only for the same retired resource owner and never revives the predecessor', () => {
    const doc = document.implementation.createHTMLDocument();
    const win = Object.assign(new EventTarget(), {
      location: { origin: marketplaceOrigin, pathname: resource.destination }, document: doc, sessionStorage: storage(),
      fetch: vi.fn(), crypto, Date: { now: () => now }, performance: { now: () => 0 },
    });
    Object.defineProperty(doc, 'defaultView', { value: win });
    Object.defineProperty(doc, 'visibilityState', { get: () => 'visible' });
    documents.push(win);
    const owner = () => () => {};
    const other = () => () => {};
    const create = (bindResource: () => () => void) => createHttpListingAdmissionProvider(doc, {
      deployment: { apiOrigin, marketplaceOrigin, clock: clockBounds },
      canStart: () => true, canRestore: () => true, isCurrent: () => true,
      subscribe: () => () => {}, abandon: async () => {},
      marketplaceOwner: { bindResource, resolveNavigation: async () => undefined },
    });
    const predecessor = create(owner);
    expect(() => create(owner)).toThrow('already belongs');
    predecessor.dispose();
    expect(() => create(other)).toThrow('already belongs');
    const successor = create(owner);
    expect(successor).not.toBe(predecessor);
    expect(createListingAdmissionProvider(doc, {} as ListingAdmissionDependencies)).toBe(successor);
    expect(predecessor.canEdit(resource)).toBe(false);
    predecessor.edit(resource, 'A replacement question');
    expect(predecessor.snapshot()).toEqual({ closed: true });
    expect(win.fetch).not.toHaveBeenCalled();
  });
});
