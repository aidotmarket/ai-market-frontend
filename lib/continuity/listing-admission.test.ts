// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import { openCheckpoint } from './checkpoint';
import { createListingAdmissionProvider, type ListingAdmissionDependencies } from './listing-admission';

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

function tab(shared = browser(), sessionStorage = storage(), api = apiOrigin) {
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async url =>
    url.endsWith('/visit') ? http(204) : delivery());
  let visible = true;
  const pathname = { origin: marketplaceOrigin, pathname: resource.destination };
  const doc = new EventTarget();
  Object.defineProperty(doc, 'visibilityState', { get: () => visible ? 'visible' : 'hidden' });
  const win = Object.assign(new EventTarget(), {
    navigator: { locks: shared.locks }, location: pathname, document: doc, sessionStorage,
    localStorage: shared.localStorage, fetch, crypto,
  });
  const document = Object.assign(doc, { defaultView: win }) as unknown as Document;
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
  const provider = createListingAdmissionProvider(document, deps);
  return { provider, document, win, deps, fetch, sessionStorage, pathname, invalidate: () => invalidate(),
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
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(t.fetch).not.toHaveBeenCalled();
    advanceAuthSessionOwner(false);
    expect(t.provider.snapshot()).toEqual({ closed: true });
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

  it.each(['lost reply', 'seal failure', 'denial', 'bad scope', 'bad credential', 'bad bytes', 'bad generation', 'expired', 'future start', 'redirect'] as const)(
    'withholds and fences replacement after %s', async fault => {
      const t = tab();
      t.fetch.mockResolvedValueOnce(http(204));
      switch (fault) {
        case 'lost reply': t.fetch.mockRejectedValueOnce(new Error('synthetic checkpoint loss')); break;
        case 'denial': t.fetch.mockResolvedValueOnce(http(403, { error: 'unavailable' })); break;
        case 'bad scope': t.fetch.mockResolvedValueOnce(delivery({ ...grant, scope: { ...grant.scope, destination: '/listings/exact-slug' } })); break;
        case 'bad credential': t.fetch.mockResolvedValueOnce(delivery({ ...grant, credential: 'A'.repeat(64) })); break;
        case 'bad bytes': t.fetch.mockResolvedValueOnce(delivery(grant, Array(32).fill(256))); break;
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
});
