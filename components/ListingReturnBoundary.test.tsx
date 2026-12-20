// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://market.example.test/"}

import { StrictMode, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as authApi from '@/api/auth';
import { ListingInquiry } from '@/app/listings/[slug]/CurrentSampleFiles';
import LoginForm from '@/app/login/LoginForm';
import RegisterForm from '@/app/register/RegisterForm';
import { TermsVersionProvider } from '@/components/legal/VersionedTermsCopy';
import { advanceAuthSessionOwner, authSessionOwner } from '@/lib/auth-session-owner';
import { openCheckpoint, type CheckpointOptions } from '@/lib/continuity/checkpoint';
import { createHttpListingAdmissionProvider, createListingAdmissionProvider,
  type ListingAdmissionDependencies, type ListingNavigationResolution } from '@/lib/continuity/listing-admission';
import { LISTING_TAB_FENCE } from '@/lib/continuity/listing-admission-discovery';
import { LISTING_RETURN_JOURNAL } from '@/lib/continuity/listing-return-journal';
import { createMarketplaceListingDocumentOwner, type ListingDocumentDecision, type ListingDocumentDependencies } from '@/lib/continuity/listing-document-owner';
import type { ListingReturnOperation } from '@/lib/continuity/listing-admission-http';
import type { ListingAdmission, ListingReturnIntent } from '@/lib/continuity/listing';
import { anonymousAllAIResources } from '@/lib/i18n/anonymous-allai';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import type { ListingReturnAdapter } from './ListingReturnBoundary';
import { SupportPrivateBoundary } from './SupportPrivateBoundary';

const router = vi.hoisted(() => ({ replace: vi.fn(), link: vi.fn(), push: vi.fn() }));
const writes = vi.hoisted(() => ({ createInquiry: vi.fn(), replyToConversation: vi.fn(), getConversation: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => location.pathname,
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(location.search),
}));
vi.mock('next/link', () => ({
  default: ({ onNavigate, prefetch: _prefetch, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    onNavigate?: (event: { preventDefault: () => void }) => void;
    prefetch?: boolean;
  }) => <a {...props} onClick={event => {
    event.preventDefault();
    let allowed = true;
    onNavigate?.({ preventDefault: () => { allowed = false; } });
    if (allowed) router.link(props.href);
  }} />,
}));
vi.mock('@/api/conversations', () => writes);
vi.mock('@/api/connector-oauth', () => ({ getConnectorStatus: vi.fn().mockResolvedValue(false) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/Providers', () => ({ Providers: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/Layout', () => ({ Layout: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/PendingProfileChanges', () => ({ PendingProfileChanges: () => null }));
vi.mock('@/components/allai/AllAIContext', () => ({
  AllAIProvider: ({ children }: { children: ReactNode }) => children,
  useAllAILocale: () => 'en',
  usePublicListingAllAI: () => {},
}));
vi.mock('@/components/allai/AllAIFab', () => ({ default: () => null }));
vi.mock('@/components/allai/AllAIPanel', () => ({ default: () => null }));

type Decision = Awaited<ReturnType<ListingReturnAdapter['reconcile']>>;
type Completion = Extract<Decision, { status: 'completed' }>;
const destination = '/listings/alpha';
const buyer = '8a954578-e959-4675-95fc-d808e07d5a31';
const copy = anonymousAllAIResources('en').listingRecovery;
const first = 'Can the source data be sampled? 🧪';
const selected = 'Which regions does this dataset cover? 🌍';
const independent = 'An independent unsent edit 🦉';
const authURL = '/login?redirect=%2Flistings%2Falpha';
const registrationURL = '/register?redirect=%2Flistings%2Falpha';

function auth(accountId: string | null, verified = true) {
  useAuthStore.setState({
    user: accountId ? { id: accountId, email_verified_at: verified ? '2026-12-16T08:30:00Z' : null } as User : null,
    isAuthenticated: Boolean(accountId), hydrated: true, token: accountId ? 'synthetic-token' : null,
  });
}

function fixture() {
  const scope = {
    kind: 'listing', resourceId: 'listing-a', destination, visitId: 'visit', generation: 'generation', flowId: 'flow',
  } as const;
  const credential = 'a7'.repeat(32);
  const now = 100_000;
  const initial = {
    status: 'active', scope, credential, accountId: null, sessionGeneration: 'anonymous',
    startedAt: now, expiresAt: now + 60_000, minimumRevision: 0,
  } as const;
  let time = now;
  let decision: Decision = { status: 'pending' };
  let authority = true;
  let intent: ListingReturnIntent | undefined;
  let attempt = 0;
  let eligiblePath = destination;
  const listeners = new Set<() => void>();
  const invalidation = () => listeners.forEach(listener => listener());
  const storage = {
    getItem: vi.fn((name: string) => sessionStorage.getItem(name)),
    setItem: vi.fn((name: string, value: string) => sessionStorage.setItem(name, value)),
    removeItem: vi.fn((name: string) => sessionStorage.removeItem(name)),
  };
  const options = { scope, authorization: () => initial, now: () => time, storage };
  const streamQuestion = vi.fn<ListingAdmission['streamQuestion']>().mockResolvedValue({ outcome: 'retrieval_unavailable' });
  const start: ListingAdmission = {
    options, credential, key: new Uint8Array(32).fill(17), streamQuestion, authOwner: authSessionOwner(), operation: 'start',
  };
  const adapter = {
    prepare: vi.fn<ListingReturnAdapter['prepare']>(value => { intent = value; return `auth-attempt-${++attempt}`; }),
    reconcile: vi.fn<ListingReturnAdapter['reconcile']>(async () => decision),
    isCurrent: vi.fn<ListingReturnAdapter['isCurrent']>((result, origin) =>
      authority && result === decision && origin.document === document
      && (origin.pathname === eligiblePath || origin.pathname === destination)),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  function complete(method: Completion['method'] = 'oauth') {
    if (!intent) throw new Error('Missing fixture intent');
    const revision = intent.revision;
    const authorization = vi.fn<CheckpointOptions['authorization']>(() => ({
      ...initial, accountId: buyer, sessionGeneration: 'signed-in', minimumRevision: revision,
    }));
    const result: Completion = {
      status: 'completed', id: `auth-attempt-${attempt}`, method, accountId: buyer, intent,
      admission: { ...start, operation: 'restore', authOwner: authSessionOwner(), options: { ...options, authorization } },
    };
    decision = result;
    return result;
  }
  return {
    adapter, start, streamQuestion, storage, complete, invalidation,
    at: (path: string) => { eligiblePath = new URL(path, location.origin).pathname; },
    verdict: (value: Decision) => { decision = value; },
    expire: () => { time = initial.expiresAt; },
    deny: () => { authority = false; },
  };
}

function route(href: string) {
  history.replaceState(null, '', href);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const edit = (value: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), { target: { value } });
const question = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).value;
const lifecycle = (name: string, target: EventTarget = window) => act(async () => { target.dispatchEvent(new Event(name)); });

it('admits only on the first edit and retains it through StrictMode and a widget remount with send disarmed', async () => {
  const f = fixture();
  const apiOrigin = 'https://api.example.test';
  const listingId = '01234567-aaaa-bbbb-cccc-0123456789ab';
  const flowId = '01234567-abcd-4abc-8abc-0123456789ab';
  const key = Array(32).fill(11);
  const startedAt = 100_000;
  const scope = { kind: 'listing', resourceId: listingId, destination, visitId: 'aa'.repeat(32), generation: '1', flowId };
  const authorization = {
    status: 'active', scope, accountId: null, credential: 'bb'.repeat(32), sessionGeneration: '1',
    startedAt, expiresAt: startedAt + 60_000, minimumRevision: 0,
  };
  const bootstrap = deferred<Response>();
  const response = (endpoint: string, status: number, body?: object) => {
    const result = new Response(body ? JSON.stringify(body) : null, { status, headers: {
      'Cache-Control': 'no-store', ...(body && { 'Content-Type': 'application/json' }),
    } });
    Object.defineProperty(result, 'url', { value: apiOrigin + '/listing-continuity/' + endpoint });
    return result;
  };
  const fetcher = vi.fn<(url: string) => Promise<Response>>()
    .mockReturnValueOnce(bootstrap.promise)
    .mockResolvedValueOnce(response('checkpoint', 200, { operation: 'start', authorization, key }));
  vi.stubGlobal('fetch', fetcher);
  const locks = Object.getOwnPropertyDescriptor(navigator, 'locks');
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: (_name: string, work: () => Promise<unknown>) => work(),
  } });
  const stream = vi.fn<ListingAdmissionDependencies['stream']>(async () => ({ outcome: 'retrieval_unavailable' }));
  let eligible = true;
  const authorityListeners = new Set<() => void>();
  let peakAuthoritySubscriptions = 0;
  const subscribe = vi.fn<ListingAdmissionDependencies['subscribe']>(invalidate => {
    authorityListeners.add(invalidate);
    peakAuthoritySubscriptions = Math.max(peakAuthoritySubscriptions, authorityListeners.size);
    invalidate();
    return () => { authorityListeners.delete(invalidate); invalidate(); };
  });
  const setEligible = (value: boolean) => act(() => {
    eligible = value;
    authorityListeners.forEach(invalidate => invalidate());
  });
  const initialProvider = createListingAdmissionProvider(document, {
    deployment: { apiOrigin, marketplaceOrigin: location.origin },
    now: () => startedAt + 100,
    canStart: () => eligible,
    revalidate: async (_origin, grant) => grant,
    isCurrent: () => true,
    subscribe,
    abandon: async () => {},
    stream,
  });
  const listing = (instance: string) => <StrictMode>
    <SupportPrivateBoundary listingReturnAdapter={f.adapter} listingAdmissionProvider={initialProvider}>
      <ListingInquiry key={instance} listingId={listingId} listingSlug="alpha" listingTitle="Fixture"
        showSample={false} schemaHref="#listing-schema" />
    </SupportPrivateBoundary>
  </StrictMode>;
  try {
    useAuthStore.setState({ hydrated: false, isLoading: false });
    const view = render(listing('one'));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    expect(textarea.readOnly).toBe(true);
    edit('Edit before hydration');
    expect(question()).toBe('');
    expect(fetcher).not.toHaveBeenCalled();
    act(() => useAuthStore.setState({ hydrated: true, isLoading: true }));
    expect(textarea.readOnly).toBe(true);
    edit('Edit during session loading');
    expect(question()).toBe('');
    expect(fetcher).not.toHaveBeenCalled();
    setEligible(false);
    act(() => useAuthStore.setState({ isLoading: false }));
    expect(textarea.readOnly).toBe(true);
    setEligible(true);
    expect(textarea.readOnly).toBe(false);
    expect(authorityListeners.size).toBe(1);
    setEligible(false);
    expect(textarea.readOnly).toBe(true);
    edit('Edit while authority is unavailable');
    expect(question()).toBe('');
    setEligible(true);
    expect(textarea.readOnly).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    const subscriptionsBeforeEdit = subscribe.mock.calls.length;
    edit(first);
    expect(fetcher).toHaveBeenCalledTimes(1);
    view.rerender(listing('two'));
    expect(subscribe).toHaveBeenCalledTimes(subscriptionsBeforeEdit);
    expect(question()).toBe(first);
    edit(independent);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await lifecycle('visibilitychange', document);
    expect(question()).toBe('');
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).readOnly).toBe(true);
    visibility.mockReturnValue('visible');
    await lifecycle('visibilitychange', document);
    await lifecycle('focus');
    expect(question()).toBe(independent);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => { bootstrap.resolve(response('visit', 204)); });
    expect(await screen.findByRole('button', { name: 'Ask allAI' })).toBeTruthy();
    expect(question()).toBe(independent);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(stream).not.toHaveBeenCalled();
    const sealed = sessionStorage.getItem('ai-market:continuity:' + flowId);
    expect(sealed).toBeTruthy();
    view.rerender(listing('three'));
    expect(question()).toBe(independent);
    expect(sessionStorage.getItem('ai-market:continuity:' + flowId)).toBe(sealed);
    expect(stream).not.toHaveBeenCalled();
    expect(writes.createInquiry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('link', { name: copy.sellerSignIn }));
    expect(f.adapter.prepare).toHaveBeenCalledExactlyOnceWith(
      { scope, revision: 1, selection: { kind: 'draft', draftRevision: 1 } }, 'login', { document, pathname: destination },
    );
    await lifecycle('pagehide');
    expect(peakAuthoritySubscriptions).toBe(1);
    expect(authorityListeners.size).toBe(0);
    expect(question()).toBe('');
    expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
    expect(writes.createInquiry).not.toHaveBeenCalled();
  } finally {
    await lifecycle('pagehide');
    if (locks) Object.defineProperty(navigator, 'locks', locks);
    else Reflect.deleteProperty(navigator, 'locks');
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); }));
  }
});

function httpListing({ withReturnAuthority = true, withDocumentOwner = false,
  withNavigationResolver = true, maxSampleAgeMs = 55_000, maxElapsedDriftPpm = 100 } = {}) {
  const f = fixture();
  const listingId = '01234567-aaaa-bbbb-cccc-0123456789ab';
  const apiOrigin = 'https://api.example.test';
  const scope = { kind: 'listing' as const, resourceId: listingId, destination, visitId: 'aa'.repeat(32), generation: '1',
    flowId: '01234567-abcd-4abc-8abc-0123456789ab' };
  const authorization = {
    status: 'active', scope, accountId: null, credential: 'bb'.repeat(32), sessionGeneration: '1',
    startedAt: 100_000, expiresAt: 160_000, minimumRevision: 0,
  } as const;
  const key = Array(32).fill(11);
  const response = (endpoint: string, body?: object, status = body ? 200 : 204) => {
    const stream = body instanceof ReadableStream;
    const result = new Response(stream ? body : body ? JSON.stringify(body) : null, { status, headers: {
      'Cache-Control': 'no-store', ...(body && { 'Content-Type': stream ? 'text/event-stream; charset=utf-8' : 'application/json' }),
    } });
    Object.defineProperty(result, 'url', { value: apiOrigin + '/listing-continuity/' + endpoint });
    return result;
  };
  const held = new Map<string, Promise<Response>>();
  const started = Date.now();
  const clock = { monotonic: 0, wall: 0 };
  const elapsed = () => withDocumentOwner ? clock.monotonic : Date.now() - started;
  const serverTime = () => 100_500 + elapsed();
  let minimumRevision = 0;
  let expiresAt: number = authorization.expiresAt;
  const restore = () => response('restore', {
    operation: 'restore', authorization: { ...authorization, minimumRevision, expiresAt }, serverTime: serverTime(), key,
  });
  const returnRequests: Array<{ endpoint: string; operation: ListingReturnOperation; init: RequestInit }> = [];
  const receipt = (endpoint: string, attemptId = 'c1'.repeat(32), expiresAt: number = authorization.expiresAt) =>
    response('return/' + endpoint, { attemptId, expiresAt });
  const returnAuthority = vi.fn<NonNullable<Parameters<typeof createHttpListingAdmissionProvider>[1]['returnAuthority']>>(() => 'active');
  const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url, init) => {
    const endpoint = url.split('/').at(-1)!;
    if (endpoint === 'prepare' || endpoint === 'cancel') {
      returnRequests.push({ endpoint, operation: JSON.parse(String(init?.body)), init: init! });
    }
    const next = held.get(endpoint);
    if (next) {
      held.delete(endpoint);
      return next;
    }
    switch (endpoint) {
      case 'clock': return response('clock', { serverTime: serverTime() });
      case 'visit': return response('visit');
      case 'checkpoint': return response('checkpoint', { operation: 'start', authorization, key });
      case 'revalidate': return response('revalidate', { authorization: { ...authorization, minimumRevision, expiresAt }, serverTime: serverTime() });
      case 'restore': return restore();
      case 'prepare': {
        minimumRevision = returnRequests.at(-1)!.operation.revision;
        return receipt(endpoint);
      }
      case 'cancel': return receipt(endpoint);
      default: throw new Error('Unexpected mocked route');
    }
  });
  const documents: EventTarget[] = [];
  const authorityListeners = new Set<() => void>();
  const authority = new Map<ListingDocumentDecision['action'], 'active' | 'revoked'>([
    ['start', 'active'], ['restore', 'active'], ['current', 'active'],
  ]);
  const decisions = vi.fn((request: ListingDocumentDecision) => {
    if (request.listingId !== listingId || request.destination !== destination) return;
    if ('scope' in request && (request.scope.flowId !== scope.flowId || request.scope.visitId !== scope.visitId)) return;
    return authority.get(request.action);
  });
  function setAuthority(action: ListingDocumentDecision['action'], decision?: 'active' | 'revoked', notify = true) {
    if (decision) authority.set(action, decision);
    else authority.delete(action);
    if (notify) authorityListeners.forEach(listener => listener());
  }
  const resolveNavigation = vi.fn<NonNullable<ListingDocumentDependencies['resolveNavigation']>>(async () => 'applied');
  let nextId = 0;
  const abandon = vi.fn(async () => {});
  const abandonedBootstrap = vi.fn(async () => {});
  const makeDocument = () => {
    const current = document.implementation.createHTMLDocument();
    const win = Object.assign(new EventTarget(), {
      document: current, location: window.location, fetch: fetcher, sessionStorage,
      Date: withDocumentOwner ? { now: () => started + clock.wall } : Date,
      performance: { now: elapsed },
      crypto: { randomUUID: () => `01234567-abcd-4abc-8abc-${String(++nextId).padStart(12, '0')}` },
      localStorage, navigator: { locks: { request: (_name: string, work: () => Promise<unknown>) => work() } },
    });
    Object.defineProperties(current, { defaultView: { value: win }, visibilityState: { get: () => document.visibilityState } });
    documents.push(win);
    let invalidate = () => {};
    const deployment = { apiOrigin, marketplaceOrigin: location.origin, clock: {
      maxRoundTripMs: 2000, maxSampleAgeMs, maxWallDivergenceMs: 20,
      maxElapsedErrorMs: 1, maxElapsedDriftPpm, maxServerSkewMs: 2,
    } };
    const provider = withDocumentOwner ? createMarketplaceListingDocumentOwner(current, {
      deployment, abandon, abandonBootstrap: abandonedBootstrap, decide: decisions,
      ...(withNavigationResolver && { resolveNavigation }),
      subscribe(listener) {
        authorityListeners.add(listener);
        return () => { authorityListeners.delete(listener); };
      },
    }) : createHttpListingAdmissionProvider(current, {
      deployment,
      canStart: () => true, canRestore: () => true, isCurrent: () => true,
      ...(withReturnAuthority && { returnAuthority }),
      subscribe(listener) {
        invalidate = listener;
        return () => { invalidate = () => {}; };
      },
      abandon, abandonBootstrap: abandonedBootstrap,
    });
    return { win, current, provider, invalidate: () => invalidate() };
  };
  const original = makeDocument();
  const listing = ({ provider }: ReturnType<typeof makeDocument>, resourceId = listingId) => <StrictMode>
    <SupportPrivateBoundary listingReturnAdapter={f.adapter} listingAdmissionProvider={provider}>
      {location.pathname === '/login' ? <LoginForm />
        : location.pathname === '/register' ? <TermsVersionProvider initialVersion="1.2"><RegisterForm /></TermsVersionProvider>
          : (!withDocumentOwner || location.pathname === destination)
            && <ListingInquiry listingId={resourceId} listingSlug="alpha" listingTitle="Fixture" showSample={false} schemaHref="#listing-schema" />}
    </SupportPrivateBoundary>
  </StrictMode>;
  const endpoints = () => fetcher.mock.calls.map(([url]) => url.split('/').at(-1));
  const turns = () => fetcher.mock.calls.filter(([url]) => url === apiOrigin + '/listing-continuity/stream');
  const ask = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' })); });
  async function admit() {
    const view = render(listing(original));
    await screen.findByRole('textbox', { name: 'Your question' });
    edit(first);
    await screen.findByRole('button', { name: 'Ask allAI' });
    return view;
  }
  async function close() {
    for (const win of documents) await lifecycle('pagehide', win);
  }
  function snapshot() {
    const opened = openCheckpoint({
      scope, storage: sessionStorage, now: serverTime, authorization: () => authorization,
    }, 'restore', authorization.credential, Uint8Array.from(key));
    if (opened.status !== 'ready') throw new Error('Expected a sealed HTTP checkpoint');
    try {
      const read = opened.checkpoint.read();
      if (read.status !== 'active' || read.snapshot.kind !== 'listing') throw new Error('Expected a listing snapshot');
      return read.snapshot;
    } finally { opened.checkpoint.release(); }
  }
  return { f, original, makeDocument, listing, admit, ask, close, response, restore, held, endpoints, turns,
    abandon, abandonedBootstrap, scope, authorization, apiOrigin, snapshot, returnRequests, receipt, returnAuthority,
    authorityListeners, clock, decisions, resolveNavigation, setAuthority, fetcher, listingId,
    setCutoff: (cutoff: number) => { expiresAt = cutoff; },
    setFloor: (revision: number) => { minimumRevision = revision; } };
}

function expectProtectedHttpTurn(h: ReturnType<typeof httpListing>, revision: number) {
  const turn = screen.getByRole('listitem');
  expect(within(turn).getByText(first)).toBeTruthy();
  expect(within(turn).getByText('allAI did not finish answering this question.')).toBeTruthy();
  expect(within(turn).queryByRole('button', { name: copy.askSeller })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: copy.askSeller }).disabled).toBe(false);
  expect(screen.queryByRole('link', { name: copy.sellerSignIn })).toBeNull();
  expect(question()).toBe(independent);
  expect(h.snapshot()).toMatchObject({
    revision, draft: { question: independent },
    turns: [{ ordinal: 1, question: first, result: { kind: 'interrupted' }, privateReply: true }],
  });
  expect(h.turns()).toHaveLength(1);
  expect(h.f.adapter.prepare).not.toHaveBeenCalled();
  expect(writes.createInquiry).not.toHaveBeenCalled();
}

async function reloadHttpListing(h: ReturnType<typeof httpListing>, view: ReturnType<typeof render>) {
  view.unmount();
  await act(async () => { render(h.listing(h.makeDocument())); });
}

function questionStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({ start: value => { controller = value; }, cancel });
  const bytes = (value: Uint8Array) => controller.enqueue(value);
  const chunk = (value: string) => bytes(new TextEncoder().encode(value));
  const frame = (name: string, value: object) => `event: ${name}\ndata: ${JSON.stringify(value)}\n\n`;
  const answer = (text: string) => frame('answer', { type: 'answer', outcome: 'answer', text, locale: 'en',
    source_revision_set: 'c'.repeat(64), next_step: null });
  return { body, cancel, bytes, chunk, frame, answer, close: () => controller.close() };
}

async function chooseHttpReturn(entry: 'login' | 'register') {
  fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: entry === 'login' ? copy.sellerSignIn : copy.sellerSignUp })));
}

describe('marketplace document owner and HTTP admission', () => {
  it('withdraws idle history, controls and pending HTTP transport at the drift-adjusted upper cutoff', async () => {
    const h = httpListing({ withDocumentOwner: true, maxSampleAgeMs: 120_000, maxElapsedDriftPpm: 1000 });
    const slot = 'ai-market:continuity:' + h.scope.flowId;
    try {
      render(h.listing(h.original));
      await screen.findByRole('textbox', { name: 'Your question' });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const start = Date.now();
      const elapsed = () => Date.now() - start;
      vi.spyOn(h.original.win.performance, 'now').mockImplementation(elapsed);
      vi.spyOn(h.original.win.Date, 'now').mockImplementation(() => start + elapsed());
      await act(async () => edit(first));
      const completed = questionStream();
      h.held.set('stream', Promise.resolve(h.response('stream', completed.body)));
      await h.ask();
      await act(async () => {
        completed.chunk(completed.answer('Earlier answer'));
        completed.chunk(completed.frame('done', { outcome: 'answer' }));
        completed.close();
      });
      await act(async () => vi.advanceTimersByTimeAsync(50_000));
      const late = deferred<Response>();
      h.held.set('stream', late.promise);
      edit('A pending question');
      await h.ask();
      edit(independent);
      const seal = sessionStorage.getItem(slot);
      expect(seal).toBeTruthy();
      const signal = h.turns().at(-1)?.[1]?.signal;
      const endpoints = h.endpoints();

      // The upper estimate starts at 100503 and first reaches 160000 at
      // 59437 ms, before the unadjusted 59497 ms and the transport timeout.
      await act(async () => vi.advanceTimersByTimeAsync(9_436));
      expect(question()).toBe(independent);
      expect(screen.getByText('Earlier answer')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Ask allAI' })).toBeTruthy();
      expect(signal?.aborted).toBe(false);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(signal?.aborted).toBe(true);
      expect(question()).toBe('');
      expect(screen.queryByText('Earlier answer')).toBeNull();
      expect(screen.queryByRole('list')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
      expect(screen.queryByRole('button', { name: copy.askSeller })).toBeNull();
      expect(sessionStorage.getItem(slot)).toBe(seal);

      await act(async () => vi.advanceTimersByTimeAsync(126));
      expect(question()).toBe('');
      expect(sessionStorage.getItem(slot)).toBe(seal);
      // The lower bound crosses at 59564 ms. Existing confirmation checks
      // observe it at 59587 ms and expose only the read-only draft.
      await act(async () => vi.advanceTimersByTimeAsync(24));
      expect(question()).toBe(independent);
      expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).readOnly).toBe(true);
      expect(screen.queryByRole('list')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
      expect(sessionStorage.getItem(slot)).toBeNull();
      await act(async () => late.resolve(h.response('stream', questionStream().body)));
      expect(question()).toBe(independent);
      expect(h.endpoints()).toEqual(endpoints);
      expect(writes.createInquiry).not.toHaveBeenCalled();
    } finally {
      await h.close();
      vi.useRealTimers();
    }
  });

  it('withholds at the qualified upper bound and copies only the mounted draft at the lower bound', async () => {
    const h = httpListing({ withDocumentOwner: true });
    h.setCutoff(101_000);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const slot = 'ai-market:continuity:' + h.scope.flowId;
    try {
      const view = render(h.listing(h.original));
      await screen.findByRole('textbox', { name: 'Your question' });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await act(async () => edit(first));
      const completed = questionStream();
      h.held.set('stream', Promise.resolve(h.response('stream', completed.body)));
      await h.ask();
      await act(async () => {
        completed.chunk(completed.answer('Earlier answer'));
        completed.chunk(completed.frame('done', { outcome: 'answer' }));
        completed.close();
      });
      expect(screen.getByText('Earlier answer')).toBeTruthy();

      const late = deferred<Response>();
      h.held.set('stream', late.promise);
      edit('A pending question');
      await h.ask();
      edit(independent);
      const publication = h.original.provider.snapshot().admission!;
      const sealed = sessionStorage.getItem(slot);
      expect(sealed).not.toContain(independent);
      const signal = h.turns().at(-1)?.[1]?.signal;
      const endpoints = h.endpoints();

      h.clock.monotonic = h.clock.wall = 497;
      const sample = vi.spyOn(h.original.win.performance, 'now');
      expect(publication.options.authorization(h.scope, h.authorization.credential).status).toBe('active');
      expect(sample).not.toHaveBeenCalled();
      sample.mockRestore();
      expect(signal?.aborted).toBe(false);
      expect(sessionStorage.getItem(slot)).toBe(sealed);
      await lifecycle('focus', h.original.win);
      await lifecycle('focus');
      expect(signal?.aborted).toBe(true);
      expect(question()).toBe('');
      expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
      expect(sessionStorage.getItem(slot)).toBe(sealed);

      h.clock.monotonic = h.clock.wall = 510;
      await lifecycle('focus', h.original.win);
      await lifecycle('focus');
      expect(question()).toBe(independent);
      expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).readOnly).toBe(true);
      expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
      expect(screen.queryByRole('button', { name: copy.askSeller })).toBeNull();
      expect(screen.queryByText('Earlier answer')).toBeNull();
      expect(sessionStorage.getItem(slot)).toBeNull();
      expect(publication.key.every(byte => byte === 0)).toBe(true);

      visibility.mockReturnValue('hidden');
      await lifecycle('visibilitychange', h.original.current);
      await lifecycle('visibilitychange', document);
      expect(question()).toBe('');
      visibility.mockReturnValue('visible');
      await lifecycle('visibilitychange', h.original.current);
      await lifecycle('visibilitychange', document);
      expect(question()).toBe(independent);
      await act(async () => late.resolve(h.response('stream', questionStream().body)));
      expect(question()).toBe(independent);
      expect(h.endpoints()).toEqual(endpoints);
      expect(writes.createInquiry).not.toHaveBeenCalled();
      const clockReads = vi.spyOn(h.original.win.performance, 'now');
      h.clock.monotonic = h.clock.wall = 50_000;
      await act(async () => vi.advanceTimersByTimeAsync(50_000 - 510));
      expect(question()).toBe(independent);
      h.clock.monotonic = h.clock.wall = 55_001;
      await act(async () => vi.advanceTimersByTimeAsync(55_001 - 50_000));
      expect(question()).toBe('');
      expect(screen.queryByText(/available to copy/)).toBeNull();
      expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
      expect(screen.queryByRole('button', { name: copy.askSeller })).toBeNull();
      expect(screen.queryByText('Earlier answer')).toBeNull();
      expect(sessionStorage.getItem(slot)).toBeNull();
      expect(h.endpoints()).toEqual(endpoints);
      expect(writes.createInquiry).not.toHaveBeenCalled();
      expect(clockReads).not.toHaveBeenCalled();
      clockReads.mockRestore();

      h.clock.monotonic = h.clock.wall = 100;
      await lifecycle('focus', h.original.win);
      await lifecycle('focus');
      expect(question()).toBe('');
      expect(publication.options.authorizationTime?.()).toBeUndefined();
      expect(h.endpoints()).toEqual(endpoints);
      view.unmount();
      render(h.listing(h.original));
      expect(question()).toBe('');
      expect(sessionStorage.getItem(slot)).toBeNull();
    } finally {
      await h.close();
      vi.useRealTimers();
    }
  });

  it('honors a narrower checkpoint deadline in the HTTP clock adapter', async () => {
    const h = httpListing({ withDocumentOwner: true });
    try {
      await h.admit();
      const publication = h.original.provider.snapshot().admission!;
      const timing = publication.qualifiedClock!;
      const endpoints = h.endpoints();
      expect(timing(101_000)).toBe('active');
      for (const invalid of [NaN, Infinity, 100_000, 99_999, 100_500.5]) {
        expect(timing(invalid)).toBe('uncertain');
        expect(publication.qualifiedUpperCutoffDelay?.(invalid)).toBe(0);
      }
      expect(timing(101_000)).toBe('active');
      expect(publication.key.some(byte => byte !== 0)).toBe(true);
      h.clock.monotonic = h.clock.wall = 497;
      expect(timing(101_000)).toBe('uncertain');
      h.clock.monotonic = h.clock.wall = 510;
      expect(timing(101_000)).toBe('expired');
      expect(publication.key.every(byte => byte === 0)).toBe(true);
      h.clock.monotonic = h.clock.wall = 100;
      expect(timing(101_000)).toBe('retired');
      expect(publication.options.authorizationTime?.()).toBeUndefined();
      expect(h.endpoints()).toEqual(endpoints);
    } finally { await h.close(); }
  });

  it.each(['timer', 'focus'] as const)('latches a qualified cutoff first observed by the provider %s', async event => {
    const h = httpListing({ withDocumentOwner: true });
    h.setCutoff(101_000);
    const slot = 'ai-market:continuity:' + h.scope.flowId;
    try {
      render(h.listing(h.original));
      await screen.findByRole('textbox', { name: 'Your question' });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await act(async () => edit(first));
      const original = h.original.provider.snapshot().admission!;
      const late = deferred<Response>();
      h.held.set('stream', late.promise);
      await h.ask();
      edit(independent);
      const signal = h.turns()[0][1]?.signal;
      signal?.addEventListener('abort', () => {
        // Regress the clocks before the mounted reader gets its first sample.
        h.clock.monotonic = h.clock.wall = 100;
      }, { once: true });
      h.clock.monotonic = h.clock.wall = 510;
      if (event === 'timer') await act(async () => vi.advanceTimersByTimeAsync(500));
      else await lifecycle('focus', h.original.win);
      expect(signal?.aborted).toBe(true);
      expect(original.key.every(byte => byte === 0)).toBe(true);
      expect(original.options.authorizationTime?.()).toBeUndefined();
      await lifecycle('focus');
      expect(question()).toBe('');
      expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
      expect(sessionStorage.getItem(slot)).toBeNull();
      await act(async () => late.resolve(h.response('stream', questionStream().body)));
      expect(h.endpoints()).toEqual(['clock', 'visit', 'checkpoint', 'revalidate', 'stream']);
      expect(question()).toBe('');
    } finally {
      await h.close();
      vi.useRealTimers();
    }
  });

  it('waits for the mounted listing and settled auth, then rejects a late delivery after an owner change', async () => {
    useAuthStore.setState({ hydrated: false, isLoading: true });
    const h = httpListing({ withDocumentOwner: true });
    const held = deferred<Response>();
    try {
      render(h.listing(h.original));
      const input = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
      expect(input.readOnly).toBe(true);
      expect(h.endpoints()).toEqual([]);
      act(() => useAuthStore.setState({ hydrated: true, isLoading: false }));
      expect(input.readOnly).toBe(false);
      expect(h.endpoints()).toEqual([]);
      h.held.set('checkpoint', held.promise);
      await act(async () => edit(first));
      expect(h.endpoints()).toEqual(['clock', 'visit', 'checkpoint']);
      act(() => advanceAuthSessionOwner(false));
      expect(question()).toBe('');
      await act(async () => held.resolve(h.response('checkpoint', {
        operation: 'start', authorization: h.authorization, key: Array(32).fill(11),
      })));
      expect(h.abandon).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ document: h.original.current }),
        expect.objectContaining({ listingId: h.listingId, destination }));
      expect(h.original.provider.snapshot().admission).toBeUndefined();
      expect(h.endpoints()).not.toContain('revalidate');
    } finally { await h.close(); }
  });

  it('withdraws synchronously on loss, rejects an aborted restore and recovers only with fresh permission and clock', async () => {
    const h = httpListing({ withDocumentOwner: true });
    try {
      await h.admit();
      const { provider } = h.original;
      const initial = provider.snapshot().admission!;
      const slot = 'ai-market:continuity:' + h.scope.flowId;
      const sealed = sessionStorage.getItem(slot);
      act(() => h.setAuthority('restore'));
      expect(question()).toBe('');
      expect(initial.key.every(byte => byte === 0)).toBe(true);
      expect(h.endpoints()).not.toContain('restore');

      const late = deferred<Response>();
      h.held.set('restore', late.promise);
      await act(async () => h.setAuthority('restore', 'active'));
      const signal = h.fetcher.mock.calls.at(-1)?.[1]?.signal;
      expect(h.endpoints().at(-1)).toBe('restore');
      act(() => useAuthStore.setState({ isLoading: true }));
      expect(signal?.aborted).toBe(true);
      await act(async () => late.resolve(h.restore()));
      expect(question()).toBe('');
      await act(async () => useAuthStore.setState({ isLoading: false }));
      expect(question()).toBe(first);
      const recovered = provider.snapshot().admission!;
      expect(recovered).not.toBe(initial);
      h.clock.wall = 100;
      act(() => expect(recovered.options.authorizationTime?.()).toBeUndefined());
      expect(question()).toBe('');
      expect(recovered.key.every(byte => byte === 0)).toBe(true);
      expect(sessionStorage.getItem(slot)).toBe(sealed);

      h.clock.monotonic = 100;
      await lifecycle('focus', h.original.win);
      expect(question()).toBe(first);
      await act(async () => h.setAuthority('restore', 'revoked'));
      expect(question()).toBe('');
      const requests = h.endpoints().length;
      await act(async () => h.setAuthority('restore', 'active'));
      expect(h.endpoints()).toHaveLength(requests);
      expect(sessionStorage.getItem(slot)).toBe(sealed);
      expect(h.abandon).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });

  it.each(['clock divergence', 'aged sample', 'expired flow', 'ineligible owner', 'retired document'] as const)(
    'handles %s detected during an edit before the expiry timer runs', async timing => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      useAuthStore.setState({ isLoading: false });
      const h = httpListing({ withDocumentOwner: true });
      try {
        render(h.listing(h.original));
        await screen.findByRole('textbox', { name: 'Your question' });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await act(async () => edit(first));
        expect(question()).toBe(first);
        const { provider } = h.original;
        const initial = provider.snapshot().admission!;
        const slot = `ai-market:continuity:${h.scope.flowId}`;
        const sealed = sessionStorage.getItem(slot);
        expect(sealed).not.toBeNull();
        expect(h.endpoints()).toEqual(['clock', 'visit', 'checkpoint', 'revalidate']);

        // Move the browser clocks independently of the queued expiry timer.
        if (timing === 'expired flow' || timing === 'aged sample') {
          h.clock.monotonic = h.clock.wall = timing === 'expired flow' ? 60_000 : 55_000;
        } else {
          h.clock.wall = 100;
        }
        act(() => edit(independent));
        expect(provider.snapshot().admission).toBeUndefined();
        expect(initial.key.every(byte => byte === 0)).toBe(true);
        expect(sessionStorage.getItem(slot)).toBe(sealed);

        if (timing === 'ineligible owner') h.setAuthority('restore', undefined, false);
        if (timing === 'retired document') act(() => provider.dispose());
        await act(async () => vi.advanceTimersByTimeAsync(0));

        const recovers = timing === 'clock divergence' || timing === 'aged sample';
        const attempts = recovers || timing === 'expired flow' ? ['restore'] : [];
        expect(h.endpoints()).toEqual(['clock', 'visit', 'checkpoint', 'revalidate', ...attempts]);
        if (recovers) expect(provider.snapshot().admission).toBeDefined();
        else expect(provider.snapshot().admission).toBeUndefined();
        expect(question()).toBe(recovers ? first : '');
        expect(sessionStorage.getItem(slot)).toBe(sealed);
        expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
        expect(screen.queryByText(copy.sellerDraft)).toBeNull();
        expect(router.push).not.toHaveBeenCalled();
      } finally {
        await h.close();
        vi.useRealTimers();
      }
    },
  );

  it.each(['return', 'route change', 'account change', 'owner change'] as const)(
    'bounds repeated clock loss during sealed widget reopening before %s', async next => {
      const h = httpListing({ withDocumentOwner: true });
      const { provider, win, current } = h.original;
      const publications: ListingAdmission[] = [];
      let loseClock = false;
      const view = render(h.listing(h.original));
      await screen.findByRole('textbox', { name: 'Your question' });
      const slot = `ai-market:continuity:${h.scope.flowId}`;
      const admitted = ['clock', 'visit', 'checkpoint', 'revalidate'];

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      // The controller has authenticated and decrypted the readback. Move the wall
      // clock before the widget's layout effect opens that publication.
      const unsubscribe = provider.subscribe(() => {
        const admission = provider.snapshot().admission;
        if (!admission) return;
        publications.push(admission);
        if (loseClock) h.clock.wall += 100;
      });
      try {
        await act(async () => edit(first));
        edit(independent);
        const initial = provider.snapshot().admission!;
        const sealed = sessionStorage.getItem(slot);
        expect(sealed).not.toBeNull();
        expect(h.snapshot().draft.question).toBe(independent);

        loseClock = true;
        await lifecycle('focus', win);
        expect(h.endpoints()).toEqual([...admitted, 'restore']);
        expect(question()).toBe('');
        await act(async () => vi.advanceTimersByTimeAsync(0));
        expect(h.endpoints()).toEqual([...admitted, 'restore', 'restore']);
        expect(publications).toHaveLength(3);
        await act(async () => vi.advanceTimersByTimeAsync(5));
        const bounded = [...admitted, 'restore', 'restore'];
        expect(h.endpoints()).toEqual(bounded);
        expect(provider.snapshot().admission).toBeUndefined();
        expect(question()).toBe('');
        expect(publications[0]).toBe(initial);
        for (const admission of publications) {
          expect(admission.key.every(byte => byte === 0)).toBe(true);
          expect(admission.options.authorization(h.scope, h.authorization.credential)).toEqual({ status: 'unavailable' });
        }
        expect(sessionStorage.getItem(slot)).toBe(sealed);

        loseClock = false;
        if (next === 'return') {
          const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
          await lifecycle('visibilitychange', current);
          expect(h.endpoints()).toEqual(bounded);
          visibility.mockReturnValue('visible');
          await lifecycle('visibilitychange', current);
          expect(h.endpoints()).toEqual([...bounded, 'restore']);
          expect(question()).toBe(independent);
          expect(provider.snapshot().admission).toBeDefined();
          expect(publications).toHaveLength(4);
        } else {
          const late = deferred<Response>();
          h.held.set('restore', late.promise);
          await lifecycle('focus', win);
          expect(h.endpoints()).toEqual([...bounded, 'restore']);
          const signal = h.fetcher.mock.calls.at(-1)?.[1]?.signal;
          if (next === 'route change') {
            route('/listings');
            await lifecycle('popstate', win);
            view.rerender(h.listing(h.original));
          } else if (next === 'account change') {
            act(() => auth(buyer));
          } else {
            h.setAuthority('restore', undefined, false);
            act(() => advanceAuthSessionOwner(false));
          }
          expect(signal?.aborted).toBe(true);
          await act(async () => late.resolve(h.restore()));
          await act(async () => vi.advanceTimersByTimeAsync(100));
          expect(provider.snapshot().admission).toBeUndefined();
          expect(publications).toHaveLength(3);
          expect(h.endpoints()).toEqual([...bounded, 'restore']);
        }
        expect(sessionStorage.getItem(slot)).toBe(sealed);
        expect(h.returnRequests).toEqual([]);
        expect(h.f.adapter.prepare).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
        expect(router.push).not.toHaveBeenCalled();
      } finally {
        unsubscribe();
        await h.close();
        vi.useRealTimers();
      }
    },
  );

  it('fences hidden tabs, mismatched resources, route visits, account switches and disposal', async () => {
    const h = httpListing({ withDocumentOwner: true });
    try {
      const view = await h.admit();
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      await lifecycle('visibilitychange', h.original.current);
      expect(question()).toBe('');
      const before = h.endpoints().length;
      await act(async () => h.setAuthority('restore', 'active'));
      expect(h.endpoints()).toHaveLength(before);
      visibility.mockReturnValue('visible');
      await lifecycle('visibilitychange', h.original.current);
      expect(question()).toBe(first);
      const previous = h.decisions.mock.calls.filter(([decision]) => decision.action === 'restore').at(-1)?.[0];

      await act(async () => view.rerender(h.listing(h.original, buyer)));
      expect(question()).toBe('');
      route('/listings');
      await lifecycle('popstate', h.original.win);
      view.rerender(h.listing(h.original));
      route(destination);
      await act(async () => view.rerender(h.listing(h.original)));
      expect(question()).toBe(first);
      const current = h.decisions.mock.calls.filter(([decision]) => decision.action === 'restore').at(-1)?.[0];
      expect(current?.routeVisit).not.toBe(previous?.routeVisit);

      act(() => { auth(buyer); auth('different-account'); auth(null); });
      expect(question()).toBe('');
      const requests = h.endpoints().length;
      await lifecycle('focus', h.original.win);
      expect(h.endpoints()).toHaveLength(requests);
      act(() => h.original.provider.dispose());
      expect(h.authorityListeners.size).toBe(0);
      expect(h.original.provider.canEdit({ listingId: h.listingId, destination })).toBe(false);
    } finally { await h.close(); }
  });

  it.each([
    ['pending', false], ['pending', true], ['prepared', false], ['prepared', true],
    ['canceled', false], ['canceled', true],
  ] as const)('holds and reconciles a %s write with successor persisted=%s', async (phase, persisted) => {
    const h = httpListing({ withDocumentOwner: true });
    const latePrepare = deferred<Response>();
    try {
      await h.admit();
      const sealed = h.snapshot();
      h.setAuthority('prepare', 'active', false);
      h.setAuthority('cancel', 'active', false);
      const get = Storage.prototype.getItem;
      const set = Storage.prototype.setItem;
      let failWrite = true;
      let failRead = false;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name, value) {
        if (failWrite && name === LISTING_RETURN_JOURNAL && JSON.parse(value).phase === phase) {
          failWrite = false;
          if (!persisted) throw new Error('Journal write interrupted');
          set.call(this, name, value);
          failRead = true;
          return;
        }
        set.call(this, name, value);
      });
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, name) {
        if (failRead && name === LISTING_RETURN_JOURNAL) {
          failRead = false;
          throw new Error('Journal acknowledgement lost');
        }
        return get.call(this, name);
      });
      const held = vi.fn();
      const unsubscribe = h.original.provider.subscribe(() => {
        if (h.original.provider.snapshot().returnHold) held();
      });
      try {
        if (phase === 'canceled') h.held.set('prepare', latePrepare.promise);
        if (phase === 'pending') {
          const { provider } = h.original;
          const launch = vi.fn();
          await act(async () => {
            expect(provider.navigateReturn!(provider.snapshot().admission!, {
              scope: h.scope, revision: 1, selection: { kind: 'draft', draftRevision: 1 },
            }, 'register', launch)).toBe(false);
          });
          expect(launch).not.toHaveBeenCalled();
        } else {
          await chooseHttpReturn('register');
        }
        if (phase === 'canceled') await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
        expect(failWrite).toBe(false);
        expect(held).toHaveBeenCalled();
        expect(h.resolveNavigation).not.toHaveBeenCalled();
        expect(router.push).not.toHaveBeenCalled();
        const raw = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
        expect(raw && JSON.parse(raw).phase).toBe(persisted ? phase : phase === 'pending' ? null : 'pending');
        const restored = phase === 'pending' ? !persisted : phase === 'canceled' && persisted;
        if (!restored) {
          expect(question()).toBe('');
          expect(h.endpoints()).not.toContain('restore');
          await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
        }
        expect(question()).toBe(first);
        expect(h.endpoints().filter(endpoint => endpoint === 'restore')).toHaveLength(1);
        const requests = h.returnRequests.map(({ endpoint }) => endpoint);
        expect(requests).toEqual(phase === 'pending' ? (persisted ? ['cancel'] : [])
          : phase === 'canceled' && !persisted ? ['prepare', 'cancel', 'cancel'] : ['prepare', 'cancel']);
        expect(new Set(h.returnRequests.map(({ init }) => init.body)).size).toBe(requests.length ? 1 : 0);
        await act(async () => latePrepare.resolve(h.receipt('prepare')));
        expect(h.snapshot()).toEqual(sealed);
        expect(h.turns()).toHaveLength(0);
        expect(writes.createInquiry).not.toHaveBeenCalled();
        expect(router.push).not.toHaveBeenCalled();
        expect(router.replace).not.toHaveBeenCalled();
      } finally { unsubscribe(); }
    } finally { await h.close(); }
  });

  it('keeps an acknowledged launch disarmed when canceled write recovery finds its prepared predecessor', async () => {
    const h = httpListing({ withDocumentOwner: true });
    try {
      await h.admit();
      h.setAuthority('prepare', 'active', false);
      h.setAuthority('cancel', 'active', false);
      const { provider } = h.original;
      const launch = vi.fn<Parameters<NonNullable<typeof provider.navigateReturn>>[3]>();
      await act(async () => {
        provider.navigateReturn!(provider.snapshot().admission!, {
          scope: h.scope, revision: 1, selection: { kind: 'draft', draftRevision: 1 },
        }, 'login', launch);
      });
      expect(launch).toHaveBeenCalledOnce();
      const [, current] = launch.mock.calls[0];
      expect(current()).toBe(true);
      const set = Storage.prototype.setItem;
      const block = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name, value) {
        if (name === LISTING_RETURN_JOURNAL) throw new Error('Journal write interrupted');
        set.call(this, name, value);
      });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
      expect(h.resolveNavigation).not.toHaveBeenCalled();
      expect(JSON.parse(sessionStorage.getItem(LISTING_RETURN_JOURNAL)!)).toMatchObject({ phase: 'prepared' });
      expect(current()).toBe(false);
      expect(h.endpoints()).not.toContain('restore');
      expect(launch).toHaveBeenCalledOnce();
      block.mockRestore();
    } finally { await h.close(); }
  });

  it('reopens after replacement when the canceled receipt landed before acknowledgement was lost', async () => {
    const h = httpListing({ withDocumentOwner: true });
    const prepare = deferred<Response>();
    try {
      const view = await h.admit();
      const sealed = h.snapshot();
      h.setAuthority('prepare', 'active', false);
      h.setAuthority('cancel', 'active', false);
      h.held.set('prepare', prepare.promise);
      await chooseHttpReturn('register');
      const set = Storage.prototype.setItem;
      let failRead = false;
      const loseAck = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name, value) {
        set.call(this, name, value);
        if (name === LISTING_RETURN_JOURNAL) {
          failRead = true;
          throw new Error('Journal acknowledgement lost');
        }
      });
      const get = Storage.prototype.getItem;
      const loseRead = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, name) {
        if (failRead && name === LISTING_RETURN_JOURNAL) {
          failRead = false;
          throw new Error('Journal reconciliation read unavailable');
        }
        return get.call(this, name);
      });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
      expect(screen.getByRole('button', { name: copy.cancel })).toBeTruthy();
      expect(h.endpoints()).not.toContain('restore');
      expect(JSON.parse(sessionStorage.getItem(LISTING_RETURN_JOURNAL)!)).toMatchObject({ phase: 'canceled', prepared: false });
      loseAck.mockRestore();
      loseRead.mockRestore();
      await lifecycle('pagehide', h.original.win);
      await reloadHttpListing(h, view);
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel']);
      expect(h.endpoints().at(-1)).toBe('restore');
      expect(question()).toBe(first);
      await act(async () => prepare.resolve(h.receipt('prepare')));
      expect(h.snapshot()).toEqual(sealed);
      expect(router.push).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
    } finally { await h.close(); }
  });

  it.each(['pending', 'unknown', 'denied', undefined] as const)(
    'holds replacement cancellation and readback while navigation resolution is %s', async resolution => {
      const h = httpListing({ withDocumentOwner: true });
      const lateCancel = deferred<Response>();
      try {
        const view = await h.admit();
        h.setAuthority('prepare', 'active', false);
        h.setAuthority('cancel', 'active', false);
        const lost = deferred<Response>();
        h.held.set('prepare', lost.promise);
        h.held.set('cancel', lateCancel.promise);
        await chooseHttpReturn('login');
        await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
        const raw = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
        await lifecycle('pagehide', h.original.win);
        view.unmount();
        h.resolveNavigation.mockResolvedValue(resolution);
        const replacement = h.makeDocument();
        await act(async () => { render(h.listing(replacement)); });
        const [request] = h.resolveNavigation.mock.calls[0];
        expect(request).toMatchObject({ document: replacement.current, authOwner: authSessionOwner(), scope: h.scope,
          operation: h.returnRequests[0].operation });
        expect(typeof request.routeVisit).toBe('symbol');
        await act(async () => {
          lost.resolve(h.receipt('prepare'));
          lateCancel.resolve(h.receipt('cancel'));
        });
        expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(raw);
        expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel']);
        expect(h.endpoints()).not.toContain('restore');
        expect(question()).toBe('');
        h.resolveNavigation.mockResolvedValue('stale');
        await act(async () => h.setAuthority('cancel', 'active'));
        expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel', 'cancel']);
        expect(h.returnRequests[2].init.body).toBe(h.returnRequests[0].init.body);
        expect(h.endpoints().at(-1)).toBe('restore');
        expect(question()).toBe(first);
        expect(router.push).not.toHaveBeenCalled();
      } finally { await h.close(); }
    },
  );

  it.each((['applied', 'stale', 'never-sent'] as const).flatMap(resolution =>
    [10_000, 10_001, -1, NaN, Infinity].map(elapsed => ({ resolution, elapsed })),
  ))('holds a cold departure when $resolution settles after $elapsed monotonic ms', async ({ resolution, elapsed }) => {
    const h = httpListing({ withDocumentOwner: true });
    const late = deferred<ListingNavigationResolution>();
    const prepare = deferred<Response>();
    try {
      const view = await h.admit();
      h.setAuthority('prepare', 'active', false);
      h.setAuthority('cancel', 'active', false);
      h.held.set('prepare', prepare.promise);
      await chooseHttpReturn('register');
      const raw = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
      const slot = 'ai-market:continuity:' + h.scope.flowId;
      const sealed = sessionStorage.getItem(slot);
      await lifecycle('pagehide', h.original.win);
      h.clock.monotonic = h.clock.wall = 1_000;
      h.resolveNavigation.mockReturnValue(late.promise);
      await reloadHttpListing(h, view);
      expect(h.resolveNavigation).toHaveBeenCalledOnce();
      const [, signal] = h.resolveNavigation.mock.calls[0];
      // Advance the injected reading without running the request's timeout callback.
      h.clock.monotonic += elapsed;
      h.clock.wall += elapsed;
      await act(async () => {
        late.resolve(resolution);
        prepare.resolve(h.receipt('prepare'));
      });
      expect(signal.aborted).toBe(false);
      expect(screen.getByRole<HTMLButtonElement>('button', { name: copy.cancel }).disabled).toBe(false);
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(raw);
      expect(sessionStorage.getItem(slot)).toBe(sealed);
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare']);
      expect(h.endpoints()).not.toContain('restore');
      expect(question()).toBe('');
      expect(router.push).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });

  it.each([
    ['pending', false], ['pending', true], ['prepared', false], ['prepared', true],
  ] as const)('keeps an acknowledged %s hold retryable after one read fails, changed fence=%s', async (phase, changedFence) => {
    const h = httpListing({ withDocumentOwner: true });
    const prepare = deferred<Response>();
    try {
      await h.admit();
      h.setAuthority('prepare', 'active', false);
      h.setAuthority('cancel', 'active', false);
      if (phase === 'pending') h.held.set('prepare', prepare.promise);
      const { provider } = h.original;
      const launch = vi.fn();
      await act(async () => {
        expect(provider.navigateReturn!(provider.snapshot().admission!, {
          scope: h.scope, revision: 1, selection: { kind: 'draft', draftRevision: 1 },
        }, 'login', launch)).toBe(true);
      });
      expect(launch).toHaveBeenCalledTimes(phase === 'prepared' ? 1 : 0);
      const raw = sessionStorage.getItem(LISTING_RETURN_JOURNAL)!;
      expect(JSON.parse(raw).phase).toBe(phase);
      const slot = 'ai-market:continuity:' + h.scope.flowId;
      const sealed = sessionStorage.getItem(slot);

      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      await lifecycle('visibilitychange', h.original.current);
      expect(provider.snapshot().returnHold).toBeUndefined();
      const get = Storage.prototype.getItem;
      const readCheckpoint = vi.fn();
      const failure = vi.fn();
      const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, name) {
        if (name === slot) readCheckpoint();
        if (name === LISTING_RETURN_JOURNAL && !failure.mock.calls.length) {
          failure();
          throw new Error('Transient journal read failure');
        }
        return get.call(this, name);
      });
      const write = vi.spyOn(Storage.prototype, 'setItem');
      const remove = vi.spyOn(Storage.prototype, 'removeItem');
      visibility.mockReturnValue('visible');
      await lifecycle('visibilitychange', h.original.current);
      const cancel = screen.getByRole<HTMLButtonElement>('button', { name: copy.cancel });
      expect(cancel.disabled).toBe(false);
      expect(failure).toHaveBeenCalledOnce();
      expect(h.resolveNavigation).not.toHaveBeenCalled();
      expect(readCheckpoint).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(question()).toBe('');
      expect(h.endpoints()).not.toContain('restore');
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare']);
      if (changedFence) {
        sessionStorage.setItem(LISTING_TAB_FENCE, 'replaced');
        write.mockClear();
      }
      await act(async () => fireEvent.click(cancel));
      await act(async () => prepare.resolve(h.receipt('prepare')));
      if (changedFence) {
        expect(screen.getByRole<HTMLButtonElement>('button', { name: copy.cancel }).disabled).toBe(false);
        expect(h.resolveNavigation).not.toHaveBeenCalled();
        expect(readCheckpoint).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(h.endpoints()).not.toContain('restore');
        expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare']);
        expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(raw);
        expect(question()).toBe('');
      } else {
        expect(h.resolveNavigation).toHaveBeenCalledOnce();
        expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel']);
        expect(h.returnRequests[0].init.body).toBe(h.returnRequests[1].init.body);
        expect(h.endpoints().at(-1)).toBe('restore');
        expect(question()).toBe(first);
      }
      read.mockRestore();
      expect(sessionStorage.getItem(slot)).toBe(sealed);
      expect(launch).toHaveBeenCalledTimes(phase === 'prepared' ? 1 : 0);
      expect(router.push).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });

  it.each(['absent', 'unknown'] as const)('retires an exact cold journal at confirmed cutoff with resolver %s', async resolver => {
    const h = httpListing({ withDocumentOwner: true, withNavigationResolver: resolver !== 'absent' });
    const prepare = deferred<Response>();
    const navigation = deferred<ListingNavigationResolution>();
    try {
      const view = await h.admit();
      h.setAuthority('prepare', 'active', false);
      h.setAuthority('cancel', 'active', false);
      h.held.set('prepare', prepare.promise);
      await chooseHttpReturn('login');
      expect(JSON.parse(sessionStorage.getItem(LISTING_RETURN_JOURNAL)!).phase).toBe('pending');
      const slot = 'ai-market:continuity:' + h.scope.flowId;
      const sealed = sessionStorage.getItem(slot);
      const fence = sessionStorage.getItem(LISTING_TAB_FENCE);
      await lifecycle('pagehide', h.original.win);
      if (resolver === 'unknown') {
        h.clock.monotonic = h.clock.wall = 59_000;
        h.resolveNavigation.mockReturnValue(navigation.promise);
        await reloadHttpListing(h, view);
        expect(h.resolveNavigation).toHaveBeenCalledOnce();
        expect(screen.getByRole('button', { name: copy.cancel })).toBeTruthy();
      }
      h.clock.monotonic = h.clock.wall = 60_000;
      if (resolver === 'absent') await reloadHttpListing(h, view);
      else await act(async () => navigation.resolve('unknown'));
      expect(h.resolveNavigation).toHaveBeenCalledTimes(resolver === 'unknown' ? 1 : 0);
      await act(async () => prepare.resolve(h.receipt('prepare')));
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeNull();
      expect(sessionStorage.getItem(slot)).toBe(sealed);
      expect(sessionStorage.getItem(LISTING_TAB_FENCE)).toBe(fence);
      expect(screen.queryByRole('button', { name: copy.cancel })).toBeNull();
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare']);
      expect(h.endpoints()).not.toContain('restore');
      expect(question()).toBe('');
      expect(router.push).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });

  it.each(['hidden', 'resource', 'account', 'tab fence', 'clock'] as const)(
    'fences a late owner resolution when the %s changes', async crossing => {
      const h = httpListing({ withDocumentOwner: true });
      const late = deferred<ListingNavigationResolution>();
      const prepare = deferred<Response>();
      try {
        const view = await h.admit();
        const slot = 'ai-market:continuity:' + h.scope.flowId;
        const sealed = sessionStorage.getItem(slot);
        h.setAuthority('prepare', 'active', false);
        h.setAuthority('cancel', 'active', false);
        h.held.set('prepare', prepare.promise);
        await chooseHttpReturn('register');
        const raw = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
        h.resolveNavigation.mockReturnValue(late.promise);
        await act(async () => h.setAuthority('cancel', 'active'));
        const [, signal] = h.resolveNavigation.mock.calls[0];
        if (crossing === 'hidden') {
          vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
          await lifecycle('visibilitychange', h.original.current);
        }
        if (crossing === 'resource') view.rerender(h.listing(h.original, buyer));
        if (crossing === 'account') act(() => auth(buyer));
        if (crossing === 'tab fence') sessionStorage.setItem(LISTING_TAB_FENCE, 'replaced');
        if (crossing === 'clock') {
          h.clock.wall += 100;
          h.held.set('clock', Promise.resolve(h.response('clock', undefined, 503)));
        }
        await act(async () => {
          late.resolve('applied');
          prepare.resolve(h.receipt('prepare'));
        });
        if (crossing === 'hidden' || crossing === 'resource' || crossing === 'account') expect(signal.aborted).toBe(true);
        if (crossing === 'clock') expect(h.endpoints().at(-1)).toBe('clock');
        expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare']);
        expect(h.endpoints()).not.toContain('restore');
        expect(question()).toBe('');
        expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(raw);
        expect(sessionStorage.getItem(slot)).toBe(sealed);
        expect(router.push).not.toHaveBeenCalled();
        expect(router.replace).not.toHaveBeenCalled();
      } finally { await h.close(); }
    },
  );

  it('requires separate prepare and replacement cancel decisions and preserves the exact journal on a late reply', async () => {
    const h = httpListing({ withDocumentOwner: true });
    try {
      const view = await h.admit();
      await chooseHttpReturn('register');
      expect(h.returnRequests).toHaveLength(0);
      const lost = deferred<Response>();
      h.held.set('prepare', lost.promise);
      await act(async () => h.setAuthority('prepare', 'active'));
      await chooseHttpReturn('register');
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare']);
      const initial = h.returnRequests[0];
      const endpointsBeforeReplacement = h.endpoints();
      const journal = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
      await lifecycle('pagehide', h.original.win);
      expect(initial.init.signal?.aborted).toBe(true);
      expect(h.authorityListeners.size).toBe(0);
      view.unmount();
      const replacement = h.makeDocument();
      await act(async () => { render(h.listing(replacement)); });
      expect(question()).toBe('');
      expect(h.returnRequests).toHaveLength(1);
      expect(h.endpoints()).toEqual(endpointsBeforeReplacement);
      await act(async () => lost.resolve(h.receipt('prepare')));
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(journal);
      expect(router.push).not.toHaveBeenCalled();
      await act(async () => h.setAuthority('cancel', 'active'));
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel']);
      expect(h.returnRequests[1].init.body).toBe(initial.init.body);
      expect(h.endpoints().slice(-2)).toEqual(['cancel', 'restore']);
      expect(h.endpoints().filter(value => value === 'checkpoint')).toHaveLength(1);
      expect(question()).toBe(first);
      expect(h.turns()).toHaveLength(0);
      expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
    } finally { await h.close(); }
  });

  it('waits through delayed restore and cancellation authority after same-document anonymous owner reentry', async () => {
    const h = httpListing({ withDocumentOwner: true });
    const lostPrepare = deferred<Response>();
    try {
      await h.admit();
      const sealed = h.snapshot();
      h.setAuthority('prepare', 'active', false);
      h.held.set('prepare', lostPrepare.promise);
      await chooseHttpReturn('register');
      const [prepare] = h.returnRequests;
      // The server committed prepare before the response was lost.
      h.setFloor(sealed.revision);
      h.setAuthority('restore', undefined, false);
      const oldAuthorityListener = [...h.authorityListeners][0];
      await act(async () => { advanceAuthSessionOwner(false); });
      expect(prepare.init.signal?.aborted).toBe(true);
      await act(async () => lostPrepare.resolve(h.receipt('prepare')));
      expect(question()).toBe('');
      expect(h.authorityListeners.size).toBe(1);
      expect(h.authorityListeners.has(oldAuthorityListener)).toBe(false);

      const published = vi.fn();
      const { provider } = h.original;
      const stop = provider.subscribe(() => {
        if (provider.snapshot().admission) published(provider.snapshot().admission);
      });
      try {
        await act(async () => h.setAuthority('restore', 'active'));
        expect(h.returnRequests).toEqual([prepare]);
        expect(published).not.toHaveBeenCalled();
        h.setAuthority('cancel', 'active', false);
        await act(async () => oldAuthorityListener());
        expect(h.returnRequests).toEqual([prepare]);
        await act(async () => h.setAuthority('cancel', 'active'));
        expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel']);
        expect(h.returnRequests[1].init.body).toBe(prepare.init.body);
        expect(h.endpoints().slice(-2)).toEqual(['cancel', 'restore']);
        expect(h.endpoints().filter(value => value === 'restore')).toHaveLength(1);
        expect(published).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ authOwner: authSessionOwner() }));
        expect(JSON.parse(sessionStorage.getItem(LISTING_RETURN_JOURNAL)!)).toMatchObject({
          phase: 'canceled', prepared: false,
        });
        expect(h.snapshot()).toEqual(sealed);
        expect(question()).toBe(first);
        expect(router.push).not.toHaveBeenCalled();
        expect(router.replace).not.toHaveBeenCalled();
        expect(h.turns()).toHaveLength(0);
        expect(writes.createInquiry).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
      } finally { stop(); }
    } finally { await h.close(); }
  });

  it('suspends across index navigation and transient same-owner auth loading during visibility changes', async () => {
    const h = httpListing({ withDocumentOwner: true });
    try {
      const view = await h.admit();
      const previous = h.original.provider.snapshot().admission!;
      const owner = authSessionOwner();
      edit(independent);
      const sealed = h.snapshot();
      route('/listings');
      await act(async () => view.rerender(h.listing(h.original)));
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      await lifecycle('visibilitychange', h.original.current);
      visibility.mockReturnValue('visible');
      await lifecycle('visibilitychange', h.original.current);
      expect(h.endpoints()).not.toContain('restore');

      route(destination);
      visibility.mockReturnValue('hidden');
      act(() => useAuthStore.setState({ isLoading: true }));
      await act(async () => view.rerender(h.listing(h.original)));
      await lifecycle('visibilitychange', h.original.current);
      visibility.mockReturnValue('visible');
      await lifecycle('visibilitychange', h.original.current);
      expect(question()).toBe('');
      expect(h.endpoints()).not.toContain('restore');
      await act(async () => useAuthStore.setState({ isLoading: false }));
      expect(authSessionOwner()).toBe(owner);
      expect(h.endpoints()).toEqual(['clock', 'visit', 'checkpoint', 'revalidate', 'restore']);
      expect(h.original.provider.snapshot().admission).not.toBe(previous);
      expect(previous.options.authorization(previous.options.scope, previous.credential)).toEqual({ status: 'unavailable' });
      expect(question()).toBe(independent);
      expect(h.snapshot()).toEqual(sealed);
      expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
      await lifecycle('pagehide', h.original.win);
      await act(async () => h.setAuthority('restore', 'active'));
      expect(h.endpoints().filter(value => value === 'restore')).toHaveLength(1);
      expect(h.original.provider.snapshot().admission).toBeUndefined();
      expect(h.authorityListeners.size).toBe(0);
    } finally { await h.close(); }
  });

  it.each(['foreign', 'inaccessible'] as const)('keeps the %s journal unresolved on replacement', async problem => {
    const h = httpListing({ withDocumentOwner: true });
    try {
      const view = await h.admit();
      const sealed = h.snapshot();
      h.setAuthority('prepare', 'active', false);
      await chooseHttpReturn('login');
      await lifecycle('pagehide', h.original.win);
      view.unmount();
      const raw = sessionStorage.getItem(LISTING_RETURN_JOURNAL)!;
      const journal = JSON.parse(raw);
      const foreign = JSON.stringify({ ...journal, scope: { ...journal.scope, visitId: 'ff'.repeat(32) } });
      const get = Storage.prototype.getItem;
      const blocked = problem === 'inaccessible' ? vi.spyOn(Storage.prototype, 'getItem')
        .mockImplementation(function (this: Storage, key) {
          if (key === LISTING_RETURN_JOURNAL) throw new Error('Journal is inaccessible');
          return get.call(this, key);
        }) : undefined;
      if (problem === 'foreign') sessionStorage.setItem(LISTING_RETURN_JOURNAL, foreign);
      const replacement = h.makeDocument();
      await act(async () => { render(h.listing(replacement)); });
      await act(async () => h.setAuthority('cancel', 'active'));
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare']);
      expect(h.endpoints()).not.toContain('restore');
      expect(question()).toBe('');
      expect(router.push).toHaveBeenCalledTimes(1);
      blocked?.mockRestore();
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(problem === 'foreign' ? foreign : raw);
      expect(h.snapshot()).toEqual(sealed);
      sessionStorage.setItem(LISTING_RETURN_JOURNAL, raw);
      await act(async () => h.setAuthority('cancel', 'active'));
      expect(h.returnRequests[1].init.body).toBe(h.returnRequests[0].init.body);
      expect(question()).toBe(first);
    } finally { await h.close(); }
  });

  it.each([true, false])('retires the exact journal on scope revocation with removal acknowledged=%s', async removed => {
    const h = httpListing({ withDocumentOwner: true });
    try {
      await h.admit();
      const sealed = h.snapshot();
      h.setAuthority('prepare', 'active', false);
      const lost = deferred<Response>();
      h.held.set('prepare', lost.promise);
      await chooseHttpReturn('register');
      const raw = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
      const remove = Storage.prototype.removeItem;
      const removeItem = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key) {
        if (key !== LISTING_RETURN_JOURNAL || removed) remove.call(this, key);
      });
      await act(async () => h.setAuthority('cancel', 'revoked'));
      expect(removeItem).toHaveBeenCalledExactlyOnceWith(LISTING_RETURN_JOURNAL);
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(removed ? null : raw);
      await act(async () => lost.resolve(h.receipt('prepare')));
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare']);
      expect(h.endpoints()).not.toContain('restore');
      expect(question()).toBe('');
      expect(h.snapshot()).toEqual(sealed);
      expect(router.push).not.toHaveBeenCalled();
      expect(h.original.provider.snapshot().admission).toBeUndefined();
    } finally { await h.close(); }
  });

  it('reconciles an older prepared receipt under a shortened cutoff without losing its cancellation identity', async () => {
    const h = httpListing({ withDocumentOwner: true });
    try {
      const view = await h.admit();
      h.setAuthority('prepare', 'active', false);
      await chooseHttpReturn('login');
      await lifecycle('pagehide', h.original.win);
      view.unmount();

      const expiresAt = 130_000;
      const discovery = JSON.parse(sessionStorage.getItem(LISTING_TAB_FENCE)!);
      sessionStorage.setItem(LISTING_TAB_FENCE, JSON.stringify({ ...discovery, expiresAt }));
      h.setCutoff(expiresAt);
      const replacement = h.makeDocument();
      await act(async () => { render(h.listing(replacement)); });
      await act(async () => h.setAuthority('cancel', 'active'));
      expect(h.returnRequests[1].init.body).toBe(h.returnRequests[0].init.body);
      expect(question()).toBe(first);
      expect(JSON.parse(sessionStorage.getItem(LISTING_RETURN_JOURNAL)!)).toMatchObject({
        phase: 'canceled', prepared: true, receipt: { attemptId: 'c1'.repeat(32), expiresAt: 160_000 },
      });

      h.clock.monotonic = h.clock.wall = expiresAt - 100_500;
      act(() => expect(replacement.provider.snapshot().admission?.options.authorizationTime?.()).toBeUndefined());
      await lifecycle('focus', replacement.win);
      await lifecycle('focus');
      const journal = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
      const fence = sessionStorage.getItem(LISTING_TAB_FENCE);
      const endpoints = h.endpoints();
      expect(journal).not.toBeNull();
      expect(question()).toBe('');

      h.clock.monotonic = h.clock.wall = expiresAt - 100_500 + 10;
      await lifecycle('focus', replacement.win);
      await lifecycle('focus');
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeNull();
      expect(sessionStorage.getItem(LISTING_TAB_FENCE)).toBe(fence);
      expect(question()).toBe(first);
      expect(h.endpoints()).toEqual(endpoints);
      expect(h.returnRequests).toHaveLength(2);
      expect(router.push).toHaveBeenCalledTimes(1);
    } finally { await h.close(); }
  });

  it('uses the replacement’s committed listing route for non-consuming restore and preserves a seal on opaque refusal', async () => {
    const h = httpListing({ withDocumentOwner: true });
    try {
      const view = await h.admit();
      edit(independent);
      const tabBefore = Object.entries(sessionStorage);
      await lifecycle('pagehide', h.original.win);
      view.unmount();

      route('/listings');
      const replacement = h.makeDocument();
      const replacementView = render(h.listing(replacement));
      expect(h.endpoints()).toEqual(['clock', 'visit', 'checkpoint', 'revalidate']);
      h.held.set('restore', Promise.resolve(h.response('restore', undefined, 403)));
      route(destination);
      await lifecycle('popstate', replacement.win);
      expect(h.endpoints()).not.toContain('restore');
      await act(async () => replacementView.rerender(h.listing(replacement)));
      expect(h.endpoints().at(-1)).toBe('restore');
      expect(question()).toBe('');
      expect(Object.entries(sessionStorage)).toEqual(tabBefore);
      await lifecycle('focus', replacement.win);
      expect(question()).toBe(independent);
      expect(Object.entries(sessionStorage)).toEqual(tabBefore);
      expect(h.returnRequests).toEqual([]);
      expect(h.abandon).not.toHaveBeenCalled();
      expect(h.turns()).toHaveLength(0);
    } finally { await h.close(); }
  });
});

describe('marketplace document owner BFCache restoration', () => {
  // The document owner listens on its own window. The page-local auth owner, the boundary and the widget listen on
  // the global window. A real browser dispatches both to one window, capture listeners first.
  const bfcache = (name: 'pagehide' | 'pageshow', win: EventTarget) => act(async () => {
    win.dispatchEvent(new PageTransitionEvent(name, { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent(name, { persisted: true }));
  });
  const restoreVisits = (h: ReturnType<typeof httpListing>) => h.decisions.mock.calls
    .filter(([decision]) => decision.action === 'restore').map(([decision]) => decision.routeVisit);
  const admitted = ['clock', 'visit', 'checkpoint', 'revalidate'];

  it('recovers the sealed question across repeated BFCache cycles only through a fresh generation', async () => {
    const h = httpListing({ withDocumentOwner: true });
    try {
      await h.admit();
      edit(independent);
      const { provider, win } = h.original;
      const initial = provider.snapshot().admission!;
      const slot = 'ai-market:continuity:' + h.scope.flowId;
      const sealed = sessionStorage.getItem(slot);
      expect(h.snapshot().draft.question).toBe(independent);
      expect(h.endpoints()).toEqual(admitted);
      expect(h.authorityListeners.size).toBe(1);
      const staleAuthority = [...h.authorityListeners][0];
      const previousVisits = new Set(restoreVisits(h));
      const owner = authSessionOwner();
      let expected = [...admitted];
      let previous = initial;

      for (const _cycle of [1, 2]) {
        await bfcache('pagehide', win);
        expect(question()).toBe('');
        expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
        expect(provider.snapshot().admission).toBeUndefined();
        expect(previous.key.every(byte => byte === 0)).toBe(true);
        expect(previous.options.authorization(h.scope, h.authorization.credential)).toEqual({ status: 'unavailable' });
        expect(h.authorityListeners.size).toBe(0);
        expect(sessionStorage.getItem(slot)).toBe(sealed);
        // A detached subscriber and focus while cached cannot reach the retired generation.
        act(() => staleAuthority());
        await lifecycle('focus', win);
        expect(h.endpoints()).toEqual(expected);

        await bfcache('pageshow', win);
        expected = [...expected, 'restore'];
        expect(h.endpoints()).toEqual(expected);
        expect(question()).toBe(independent);
        const recovered = provider.snapshot().admission!;
        expect(recovered).not.toBe(previous);
        expect(recovered.options.authorization(h.scope, h.authorization.credential).status).toBe('active');
        expect(previous.options.authorization(h.scope, h.authorization.credential)).toEqual({ status: 'unavailable' });
        expect(h.authorityListeners.size).toBe(1);
        expect(h.authorityListeners.has(staleAuthority)).toBe(false);
        const visit = restoreVisits(h).at(-1)!;
        expect(previousVisits.has(visit)).toBe(false);
        previousVisits.add(visit);
        // The restoration advanced the page-local auth owner. The recovered admission binds the new owner.
        expect(recovered.authOwner).toBe(authSessionOwner());
        expect(recovered.authOwner).not.toBe(owner);
        // Restored documents only recover existing sealed work.
        expect(provider.canEdit({ listingId: h.listingId, destination })).toBe(false);
        expect(h.decisions.mock.calls.some(([decision]) => decision.action === 'start' && previousVisits.has(decision.routeVisit)))
          .toBe(false);
        previous = recovered;
      }

      act(() => staleAuthority());
      expect(h.endpoints()).toEqual(expected);
      expect(question()).toBe(independent);
      expect(sessionStorage.getItem(slot)).toBe(sealed);
      expect(h.turns()).toHaveLength(0);
      expect(h.returnRequests).toEqual([]);
      expect(h.abandon).not.toHaveBeenCalled();
      expect(h.f.adapter.prepare).not.toHaveBeenCalled();
      expect(router.push).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });

  it('ignores a predecessor restore that settles after BFCache restoration', async () => {
    const h = httpListing({ withDocumentOwner: true });
    try {
      await h.admit();
      const { provider, win } = h.original;
      act(() => h.setAuthority('restore'));
      expect(question()).toBe('');
      const late = deferred<Response>();
      h.held.set('restore', late.promise);
      await act(async () => h.setAuthority('restore', 'active'));
      const signal = h.fetcher.mock.calls.at(-1)?.[1]?.signal;
      expect(h.endpoints()).toEqual([...admitted, 'restore']);
      await bfcache('pagehide', win);
      expect(signal?.aborted).toBe(true);
      await bfcache('pageshow', win);
      expect(h.endpoints()).toEqual([...admitted, 'restore', 'restore']);
      const recovered = provider.snapshot().admission!;
      expect(question()).toBe(first);
      await act(async () => late.resolve(h.restore()));
      expect(provider.snapshot().admission).toBe(recovered);
      expect(question()).toBe(first);
      expect(h.endpoints()).toEqual([...admitted, 'restore', 'restore']);
    } finally { await h.close(); }
  });

  it.each(['unavailable', 'revoked', 'account switch', 'owner loading', 'route change', 'extended deadline',
    'expired flow', 'terminal departure'] as const)(
    'withholds the sealed question after BFCache restoration with %s', async context => {
      const h = httpListing({ withDocumentOwner: true });
      try {
        await h.admit();
        edit(independent);
        const { provider, win } = h.original;
        const slot = 'ai-market:continuity:' + h.scope.flowId;
        const sealed = sessionStorage.getItem(slot);
        if (context === 'revoked') {
          await act(async () => h.setAuthority('restore', 'revoked'));
          expect(question()).toBe('');
        }
        if (context === 'terminal departure') await lifecycle('pagehide', win);
        else await bfcache('pagehide', win);
        if (context === 'unavailable') h.setAuthority('restore', undefined, false);
        if (context === 'account switch') act(() => auth(buyer));
        if (context === 'owner loading') act(() => useAuthStore.setState({ isLoading: true }));
        if (context === 'route change') route('/listings');
        if (context === 'extended deadline') h.setCutoff(200_000);
        if (context === 'expired flow') h.clock.monotonic = h.clock.wall = 60_000;
        await bfcache('pageshow', win);
        // A later affirmative notification still cannot override a final or mismatched context.
        await act(async () => h.setAuthority('restore', 'active'));
        const attempted = context === 'extended deadline' || context === 'expired flow';

        if (context === 'unavailable') {
          // Fresh authority published to the successor's own subscription can reopen the same sealed work.
          expect(h.endpoints()).toEqual([...admitted, 'restore']);
          expect(question()).toBe(independent);
        } else {
          // Trusted readback is attempted on restoration and on the fresh notification, and refused each time.
          expect(h.endpoints()).toEqual(attempted ? [...admitted, 'restore', 'restore'] : admitted);
          expect(provider.snapshot().admission).toBeUndefined();
          expect(question()).toBe('');
          expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
        }
        if (context === 'terminal departure') {
          expect(h.authorityListeners.size).toBe(0);
          expect(provider.canEdit({ listingId: h.listingId, destination })).toBe(false);
        }
        expect(sessionStorage.getItem(slot)).toBe(sealed);
        expect(h.turns()).toHaveLength(0);
        expect(h.returnRequests).toEqual([]);
        expect(h.abandon).not.toHaveBeenCalled();
        expect(router.push).not.toHaveBeenCalled();
        expect(router.replace).not.toHaveBeenCalled();
      } finally {
        await h.close();
        useAuthStore.setState({ isLoading: false });
      }
    },
  );

  it('keeps an unresolved departure fenced across BFCache until the successor resolves and cancels it', async () => {
    const h = httpListing({ withDocumentOwner: true });
    const prepare = deferred<Response>();
    const resolution = deferred<ListingNavigationResolution>();
    try {
      await h.admit();
      const { win } = h.original;
      const sealed = h.snapshot();
      h.setAuthority('prepare', 'active', false);
      h.setAuthority('cancel', 'active', false);
      h.held.set('prepare', prepare.promise);
      await chooseHttpReturn('login');
      const raw = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
      expect(raw && JSON.parse(raw).phase).toBe('pending');

      await bfcache('pagehide', win);
      await act(async () => prepare.resolve(h.receipt('prepare')));
      expect(router.push).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(raw);

      h.resolveNavigation.mockReturnValue(resolution.promise);
      await bfcache('pageshow', win);
      expect(h.resolveNavigation).toHaveBeenCalledOnce();
      const [request] = h.resolveNavigation.mock.calls[0];
      expect(request.operation).toEqual(JSON.parse(raw!).operation);
      expect(screen.getByRole('button', { name: copy.cancel })).toBeTruthy();
      expect(h.endpoints()).not.toContain('restore');
      expect(question()).toBe('');

      await act(async () => resolution.resolve('applied'));
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel']);
      expect(h.endpoints().filter(endpoint => endpoint === 'restore')).toHaveLength(1);
      expect(question()).toBe(first);
      expect(h.snapshot()).toEqual(sealed);
      expect(h.turns()).toHaveLength(0);
      expect(router.push).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });

  it.each(['owner window', 'auth owner window'] as const)(
    'restores exactly once under the advanced auth owner when microtasks run after the %s listener', async firstTarget => {
      const h = httpListing({ withDocumentOwner: true });
      try {
        await h.admit();
        const { provider, win } = h.original;
        let expected = [...admitted];
        for (const _cycle of [1, 2]) {
          await bfcache('pagehide', win);
          const hidden = authSessionOwner();
          const decided = h.decisions.mock.calls.length;
          const fetched = h.fetcher.mock.calls.length;
          await act(async () => {
            const [early, late] = firstTarget === 'owner window' ? [win, window] : [window, win];
            early.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
            // A native dispatch runs a microtask checkpoint between listeners.
            await Promise.resolve();
            await Promise.resolve();
            late.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
          });
          expected = [...expected, 'restore'];
          expect(h.endpoints()).toEqual(expected);
          expect(authSessionOwner()).toBe(hidden + 1);
          const restores = h.decisions.mock.calls.slice(decided).map(([decision]) => decision)
            .filter(decision => decision.action === 'restore');
          expect(restores.length).toBeGreaterThan(0);
          expect(restores.every(decision => decision.authOwner === authSessionOwner())).toBe(true);
          expect(new Set(restores.map(decision => decision.routeVisit)).size).toBe(1);
          expect(h.fetcher.mock.calls[fetched][1]?.signal?.aborted).toBe(false);
          expect(question()).toBe(first);
          expect(provider.snapshot().admission?.authOwner).toBe(authSessionOwner());
        }
        expect(h.authorityListeners.size).toBe(1);
      } finally { await h.close(); }
    },
  );

  it.each(['exact', 'wrong'] as const)(
    'rediscovers once when a conflicting lease is removed and the %s resource survives', async survivor => {
      const h = httpListing({ withDocumentOwner: true });
      try {
        const view = await h.admit();
        const { provider, win } = h.original;
        await bfcache('pagehide', win);
        const extra = provider.bindResource!(survivor === 'exact' ? { listingId: h.listingId, destination }
          : { listingId: '01234567-aaaa-bbbb-cccc-0123456789ac', destination });
        await bfcache('pageshow', win);
        // Two leases make the mounted resource ambiguous. Discovery settles without a read.
        expect(h.endpoints()).toEqual(admitted);
        expect(question()).toBe('');
        if (survivor === 'exact') await act(async () => extra());
        else view.unmount();
        const settled = survivor === 'exact' ? [...admitted, 'restore'] : admitted;
        expect(h.endpoints()).toEqual(settled);
        if (survivor === 'exact') {
          expect(question()).toBe(first);
          await act(async () => extra());
          expect(provider.snapshot().admission).toBeTruthy();
        }
        await lifecycle('pagehide', win);
        await act(async () => extra());
        expect(h.endpoints()).toEqual(settled);
        expect(h.decisions.mock.calls.some(([decision]) => decision.action === 'start' && decision.listingId !== h.listingId))
          .toBe(false);
      } finally { await h.close(); }
    },
  );

  it('keeps a confirmed expiry closed after cold journal retirement and a regressed clock in later generations', async () => {
    const h = httpListing({ withDocumentOwner: true });
    const prepare = deferred<Response>();
    const navigation = deferred<ListingNavigationResolution>();
    try {
      await h.admit();
      const { provider, win } = h.original;
      h.setAuthority('prepare', 'active', false);
      h.setAuthority('cancel', 'active', false);
      h.held.set('prepare', prepare.promise);
      await chooseHttpReturn('login');
      const slot = 'ai-market:continuity:' + h.scope.flowId;
      const sealed = sessionStorage.getItem(slot);
      const fence = sessionStorage.getItem(LISTING_TAB_FENCE);
      await bfcache('pagehide', win);
      h.clock.monotonic = h.clock.wall = 59_000;
      h.resolveNavigation.mockReturnValue(navigation.promise);
      await bfcache('pageshow', win);
      // Uncertainty before the lower bound reaches the cutoff keeps the departure held, not expired.
      expect(h.resolveNavigation).toHaveBeenCalledOnce();
      expect(screen.getByRole('button', { name: copy.cancel })).toBeTruthy();
      h.clock.monotonic = h.clock.wall = 60_000;
      await act(async () => navigation.resolve('unknown'));
      await act(async () => prepare.resolve(h.receipt('prepare')));
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeNull();
      expect(screen.queryByRole('button', { name: copy.cancel })).toBeNull();

      for (const _cycle of [1, 2]) {
        await bfcache('pagehide', win);
        // A fresh generation's first sample regresses to a time when the original grant is still active.
        h.clock.monotonic = h.clock.wall = 1_000;
        await bfcache('pageshow', win);
        await act(async () => h.setAuthority('restore', 'active'));
        await lifecycle('focus', win);
        expect(h.endpoints()).not.toContain('restore');
        expect(provider.snapshot().admission).toBeUndefined();
        expect(question()).toBe('');
        expect(screen.queryByRole('button', { name: copy.cancel })).toBeNull();
      }
      expect(sessionStorage.getItem(slot)).toBe(sealed);
      expect(sessionStorage.getItem(LISTING_TAB_FENCE)).toBe(fence);
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare']);
      expect(h.turns()).toHaveLength(0);
      expect(router.push).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });

  it.each((['pending', 'prepared', 'lost acknowledgement'] as const).flatMap(phase =>
    (['missing', 'unreadable', 'foreign', 'incompatible'] as const).map(journal => ({ phase, journal })),
  ))('holds a $phase departure across persisted cycles when its journal is $journal', async ({ phase, journal }) => {
    const h = httpListing({ withDocumentOwner: true });
    const prepare = deferred<Response>();
    const resolution = deferred<ListingNavigationResolution>();
    const spies: Array<{ mockRestore: () => void }> = [];
    try {
      await h.admit();
      const { provider, win } = h.original;
      const sealed = h.snapshot();
      const slot = 'ai-market:continuity:' + h.scope.flowId;
      const ciphertext = sessionStorage.getItem(slot);
      h.setAuthority('prepare', 'active', false);
      if (phase === 'pending') h.held.set('prepare', prepare.promise);
      const get = Storage.prototype.getItem;
      const set = Storage.prototype.setItem;
      let loseRead = false;
      if (phase === 'lost acknowledgement') {
        spies.push(vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name, value) {
          set.call(this, name, value);
          if (name === LISTING_RETURN_JOURNAL && JSON.parse(value).phase === 'prepared') loseRead = true;
        }), vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, name) {
          if (loseRead && name === LISTING_RETURN_JOURNAL) {
            loseRead = false;
            throw new Error('Journal acknowledgement lost');
          }
          return get.call(this, name);
        }));
      }
      const launch = vi.fn();
      await act(async () => {
        expect(provider.navigateReturn!(provider.snapshot().admission!, {
          scope: h.scope, revision: 1, selection: { kind: 'draft', draftRevision: 1 },
        }, 'login', launch)).toBe(true);
      });
      spies.splice(0).forEach(spy => spy.mockRestore());
      const launches = launch.mock.calls.length;
      expect(launches).toBe(phase === 'prepared' ? 1 : 0);
      const raw = sessionStorage.getItem(LISTING_RETURN_JOURNAL)!;
      expect(JSON.parse(raw).phase).toBe(phase === 'pending' ? 'pending' : 'prepared');
      expect(screen.getByRole('button', { name: copy.cancel })).toBeTruthy();

      await bfcache('pagehide', win);
      const stored = JSON.parse(raw);
      const foreign = journal === 'foreign'
        ? JSON.stringify({ ...stored, operation: { ...stored.operation, requestId: '01234567-abcd-4abc-8abc-0000000000ff' } })
        : '{"version":2}';
      if (journal === 'missing') sessionStorage.removeItem(LISTING_RETURN_JOURNAL);
      else if (journal === 'unreadable') {
        spies.push(vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, name) {
          if (name === LISTING_RETURN_JOURNAL) throw new Error('Journal unreadable');
          return get.call(this, name);
        }));
      } else sessionStorage.setItem(LISTING_RETURN_JOURNAL, foreign);
      h.setAuthority('cancel', 'active', false);
      h.resolveNavigation.mockReturnValue(resolution.promise);

      for (const cycle of [1, 2]) {
        if (cycle === 2) await bfcache('pagehide', win);
        await bfcache('pageshow', win);
        // A missing journal's known operation is already canceling under independent resolution.
        expect(screen.getByRole<HTMLButtonElement>('button', { name: copy.cancel }).disabled).toBe(journal === 'missing');
        expect(question()).toBe('');
        expect(provider.snapshot().admission).toBeUndefined();
        expect(provider.canEdit({ listingId: h.listingId, destination })).toBe(false);
        expect(h.endpoints()).not.toContain('restore');
        // Only a missing journal lets the known operation proceed to independent navigation resolution.
        expect(h.resolveNavigation).toHaveBeenCalledTimes(journal === 'missing' ? cycle : 0);
      }
      if (journal !== 'missing') await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
      if (journal === 'foreign' || journal === 'incompatible') {
        // Another operation's or an incompatible record is never overwritten or reconciled locally.
        expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(foreign);
        expect(h.resolveNavigation).not.toHaveBeenCalled();
        expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare']);
        expect(screen.getByRole<HTMLButtonElement>('button', { name: copy.cancel }).disabled).toBe(false);
        expect(h.endpoints()).not.toContain('restore');
        expect(question()).toBe('');
      } else {
        if (journal === 'unreadable') {
          // The retained control stays actionable once the journal is readable again.
          expect(h.resolveNavigation).not.toHaveBeenCalled();
          spies.splice(0).forEach(spy => spy.mockRestore());
          await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
        }
        expect(h.endpoints()).not.toContain('restore');
        await act(async () => resolution.resolve('applied'));
        const requests = h.returnRequests.map(({ endpoint }) => endpoint);
        expect(requests).toEqual(['prepare', 'cancel']);
        expect(h.returnRequests[1].init.body).toBe(h.returnRequests[0].init.body);
        expect(h.endpoints().filter(endpoint => endpoint === 'restore')).toHaveLength(1);
        expect(question()).toBe(first);
        expect(h.snapshot()).toEqual(sealed);
        const settled = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
        // A missing journal is settled in memory and never written back.
        if (journal === 'missing') expect(settled).toBeNull();
        else expect(JSON.parse(settled!)).toMatchObject({ phase: 'canceled', prepared: phase !== 'pending' });
      }
      await act(async () => prepare.resolve(h.receipt('prepare')));
      expect(launch).toHaveBeenCalledTimes(launches);
      expect(sessionStorage.getItem(slot)).toBe(ciphertext);
      expect(h.turns()).toHaveLength(0);
      expect(router.push).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
    } finally {
      spies.forEach(spy => spy.mockRestore());
      await h.close();
    }
  });

  it.each(['next generation', 'after an unread generation'] as const)(
    'keeps a validated revision floor observed under an ambiguous upper bound in the %s', async later => {
      const h = httpListing({ withDocumentOwner: true });
      try {
        await h.admit();
        const { provider, win } = h.original;
        const slot = 'ai-market:continuity:' + h.scope.flowId;
        const sealed = sessionStorage.getItem(slot);
        expect(h.snapshot().revision).toBe(1);
        await bfcache('pagehide', win);
        // A valid readback raises the floor. The upper estimate reaches the cutoff while the lower bound stays below it.
        h.setFloor(2);
        h.clock.monotonic = h.clock.wall = 59_498;
        await bfcache('pageshow', win);
        expect(h.endpoints()).toEqual([...admitted, 'restore']);
        expect(provider.snapshot().admission).toBeUndefined();
        expect(question()).toBe('');
        await bfcache('pagehide', win);
        if (later === 'after an unread generation') {
          h.setAuthority('restore', undefined, false);
          await bfcache('pageshow', win);
          expect(h.endpoints()).toEqual([...admitted, 'restore']);
          await bfcache('pagehide', win);
          h.setAuthority('restore', 'active', false);
        }
        // A later generation samples a regressed but qualified clock and receives the older floor.
        h.setFloor(1);
        h.clock.monotonic = h.clock.wall = 1_000;
        await bfcache('pageshow', win);
        await act(async () => h.setAuthority('restore', 'active'));
        expect(h.endpoints()).toEqual([...admitted, 'restore', 'restore', 'restore']);
        expect(provider.snapshot().admission).toBeUndefined();
        expect(question()).toBe('');
        expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
        expect(sessionStorage.getItem(slot)).toBe(sealed);
        expect(h.turns()).toHaveLength(0);
        expect(h.returnRequests).toEqual([]);
        expect(router.push).not.toHaveBeenCalled();
      } finally { await h.close(); }
    },
  );

  it.each((['immediately', 'after another persisted cycle'] as const).flatMap(timing =>
    (['login', 'register'] as const).map(entry => ({ timing, entry })),
  ))('chains an explicit $entry return $timing from a cancellation settled on a missing journal', async ({ timing, entry }) => {
    const h = httpListing({ withDocumentOwner: true });
    const prepare = deferred<Response>();
    try {
      await h.admit();
      const { provider, win } = h.original;
      h.setAuthority('prepare', 'active', false);
      h.setAuthority('cancel', 'active', false);
      h.held.set('prepare', prepare.promise);
      await chooseHttpReturn('login');
      const original = h.returnRequests[0].operation;
      await bfcache('pagehide', win);
      sessionStorage.removeItem(LISTING_RETURN_JOURNAL);
      await bfcache('pageshow', win);
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel']);
      expect(question()).toBe(first);
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeNull();
      if (timing === 'after another persisted cycle') {
        await bfcache('pagehide', win);
        await bfcache('pageshow', win);
        // The settled predecessor is carried in memory. Nothing is canceled again or written back.
        expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel']);
        expect(h.resolveNavigation).toHaveBeenCalledOnce();
        expect(h.endpoints().filter(endpoint => endpoint === 'restore')).toHaveLength(2);
        expect(question()).toBe(first);
        expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeNull();
      }
      await act(async () => prepare.resolve(h.receipt('prepare')));
      expect(router.push).not.toHaveBeenCalled();

      edit(independent);
      h.held.set('prepare', Promise.resolve(h.receipt('prepare', 'd2'.repeat(32))));
      await chooseHttpReturn(entry);
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel', 'prepare']);
      const next = h.returnRequests[2].operation;
      expect(next).toMatchObject({ previousAttemptId: 'c1'.repeat(32), entry, revision: 2 });
      expect(next.requestId).not.toBe(original.requestId);
      expect(JSON.parse(sessionStorage.getItem(LISTING_RETURN_JOURNAL)!)).toMatchObject({ phase: 'prepared', operation: next });
      expect(router.push).toHaveBeenCalledExactlyOnceWith(entry === 'login' ? authURL : registrationURL);

      // The missing-journal allowance ended with the inherited operation. A live departure stays held without cancel.
      const resolved = h.resolveNavigation.mock.calls.length;
      sessionStorage.removeItem(LISTING_RETURN_JOURNAL);
      await lifecycle('focus', win);
      await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
      expect(screen.getByRole('button', { name: copy.cancel })).toBeTruthy();
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel', 'prepare']);
      expect(h.resolveNavigation).toHaveBeenCalledTimes(resolved);
      expect(provider.snapshot().admission).toBeUndefined();
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeNull();
      expect(h.turns()).toHaveLength(0);
    } finally { await h.close(); }
  });

  it.each(['foreign journal', 'unresolved cancellation'] as const)(
    'refuses a new return from a missing-journal departure with a %s', async state => {
      const h = httpListing({ withDocumentOwner: true });
      const prepare = deferred<Response>();
      const resolution = deferred<ListingNavigationResolution>();
      try {
        await h.admit();
        const { provider, win } = h.original;
        h.setAuthority('prepare', 'active', false);
        h.setAuthority('cancel', 'active', false);
        h.held.set('prepare', prepare.promise);
        await chooseHttpReturn('login');
        const stored = JSON.parse(sessionStorage.getItem(LISTING_RETURN_JOURNAL)!);
        await bfcache('pagehide', win);
        sessionStorage.removeItem(LISTING_RETURN_JOURNAL);
        if (state === 'unresolved cancellation') h.resolveNavigation.mockReturnValue(resolution.promise);
        for (const _cycle of [1, 2]) {
          await bfcache('pageshow', win);
          if (state === 'foreign journal') break;
          await bfcache('pagehide', win);
        }
        const foreign = JSON.stringify({ ...stored, operation: { ...stored.operation, requestId: '01234567-abcd-4abc-8abc-0000000000ff' } });
        if (state === 'foreign journal') {
          expect(question()).toBe(first);
          await bfcache('pagehide', win);
          sessionStorage.setItem(LISTING_RETURN_JOURNAL, foreign);
          await bfcache('pageshow', win);
        } else await bfcache('pageshow', win);
        // Neither a replaced journal nor an unvalidated cancellation can serve as the chained predecessor.
        expect(provider.snapshot().admission).toBeUndefined();
        expect(question()).toBe('');
        expect(screen.queryByRole('button', { name: copy.sellerSignIn })).toBeNull();
        expect(screen.queryByRole('button', { name: copy.sellerSignUp })).toBeNull();
        expect(h.returnRequests.map(({ endpoint }) => endpoint))
          .toEqual(state === 'foreign journal' ? ['prepare', 'cancel'] : ['prepare']);
        expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(state === 'foreign journal' ? foreign : null);
        expect(router.push).not.toHaveBeenCalled();
      } finally { await h.close(); }
    },
  );
});

describe('HTTP listing return navigation', () => {
  it.each(['missing', 'refused'] as const)('shows unavailable auth actions for %s HTTP return authority', async authority => {
    const h = httpListing({ withReturnAuthority: authority !== 'missing' });
    try {
      await h.admit();
      if (authority === 'refused') {
        h.returnAuthority.mockReturnValue(undefined);
        await chooseHttpReturn('login');
      } else {
        fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
      }
      expect(screen.getByText(copy.sellerAuthUnavailable)).toBeTruthy();
      for (const name of [copy.sellerSignIn, copy.sellerSignUp]) {
        expect(Boolean(screen.queryByRole('button', { name }))).toBe(authority === 'refused');
        expect(screen.queryByRole('link', { name })).toBeNull();
      }
      expect(question()).toBe(first);
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeNull();
      expect(h.returnRequests).toHaveLength(0);
      expect(h.f.adapter.prepare).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });

  it.each([
    { event: 'expiry', during: 'journal write' },
    { event: 'clock loss', during: 'journal write' },
    { event: 'expiry', during: 'final sealed read' },
  ] as const)(
    'keeps the seal and allows cancellation after $event during the $during', async ({ event, during }) => {
      useAuthStore.setState({ isLoading: false });
      vi.useFakeTimers({ toFake: ['Date'] });
      const h = httpListing();
      const cutoff = event === 'expiry' ? 100_600 : 110_000;
      const slot = `ai-market:continuity:${h.scope.flowId}`;
      try {
        await h.admit();
        const sealed = sessionStorage.getItem(slot);
        expect(sealed).not.toBeNull();
        let prepared = false;
        let sealedReads = 0;
        const getItem = Storage.prototype.getItem;
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, name) {
          const value = getItem.call(this, name);
          if (prepared && name === slot && during === 'final sealed read' && ++sealedReads === 3) {
            // Restore reads once, then readback verifies the sealed revision before and after cloning.
            vi.setSystemTime(Date.now() + 200);
          }
          return value;
        });
        const setItem = Storage.prototype.setItem;
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name, value) {
          setItem.call(this, name, value);
          if (name === LISTING_RETURN_JOURNAL && JSON.parse(value).phase === 'prepared') {
            prepared = true;
            if (during !== 'journal write') return;
            if (event === 'clock loss') {
              const monotonic = h.original.win.performance.now();
              vi.spyOn(h.original.win.performance, 'now').mockReturnValueOnce(monotonic);
            }
            vi.setSystemTime(Date.now() + 200);
          }
        });
        h.setFloor(1);
        h.held.set('prepare', Promise.resolve(h.receipt('prepare', 'c1'.repeat(32), cutoff)));
        await chooseHttpReturn('login');
        if (during === 'final sealed read') expect(sealedReads).toBe(3);
        expect(router.push).not.toHaveBeenCalled();
        expect(sessionStorage.getItem(slot)).toBe(sealed);
        expect(JSON.parse(sessionStorage.getItem(LISTING_RETURN_JOURNAL)!)).toMatchObject({
          phase: 'prepared', receipt: { expiresAt: cutoff },
        });
        h.held.set('cancel', Promise.resolve(h.receipt('cancel', 'c1'.repeat(32), cutoff)));
        await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
        expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel']);
        expect(h.returnRequests[1].init.body).toBe(h.returnRequests[0].init.body);
        expect(question()).toBe(first);
        expect(sessionStorage.getItem(slot)).toBe(sealed);
        expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
        expect(router.push).not.toHaveBeenCalled();
      } finally {
        await h.close();
        vi.useRealTimers();
      }
    },
  );

  it('restores the hold and reconciles the identical operation when anonymous auth settles on the listing', async () => {
    const h = httpListing();
    const latePrepare = deferred<Response>();
    const lateCancel = deferred<Response>();
    try {
      await h.admit();
      h.held.set('prepare', latePrepare.promise);
      await chooseHttpReturn('login');
      expect(screen.getByRole('button', { name: copy.cancel })).toBeTruthy();
      await act(async () => useAuthStore.setState({ isLoading: true }));
      expect(h.returnRequests[0].init.signal?.aborted).toBe(true);
      expect(screen.queryByRole('button', { name: copy.cancel })).toBeNull();
      h.held.set('cancel', lateCancel.promise);
      await act(async () => useAuthStore.setState({ isLoading: false }));
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel']);
      expect(h.returnRequests[1].init.body).toBe(h.returnRequests[0].init.body);
      await act(async () => lateCancel.resolve(h.response('return/cancel', undefined, 503)));
      expect(screen.getByRole<HTMLButtonElement>('button', { name: copy.cancel }).disabled).toBe(false);
      await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
      expect(h.returnRequests[2].init.body).toBe(h.returnRequests[0].init.body);
      expect(question()).toBe(first);
      await act(async () => latePrepare.resolve(h.receipt('prepare')));
      expect(router.push).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });

  it.each(['login', 'register'] as const)('disarms %s immediately when cancellation authority is unavailable', async entry => {
    const h = httpListing();
    const prepare = deferred<Response>();
    const slot = `ai-market:continuity:${h.scope.flowId}`;
    try {
      await h.admit();
      const sealed = sessionStorage.getItem(slot);
      h.held.set('prepare', prepare.promise);
      await chooseHttpReturn(entry);
      const journal = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
      h.returnAuthority.mockImplementation((_origin, _scope, action) => action === 'prepare' ? 'active' : undefined);
      await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
      const abortedOnCancel = h.returnRequests[0].init.signal?.aborted;
      await act(async () => prepare.resolve(h.receipt('prepare')));
      expect(router.push).not.toHaveBeenCalled();
      expect(abortedOnCancel).toBe(true);
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare']);
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(journal);
      expect(sessionStorage.getItem(slot)).toBe(sealed);

      h.returnAuthority.mockReturnValue('active');
      await act(async () => h.original.invalidate());
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel']);
      expect(h.returnRequests[1].init.body).toBe(h.returnRequests[0].init.body);
      expect(question()).toBe(first);
      expect(sessionStorage.getItem(slot)).toBe(sealed);
      expect(router.push).not.toHaveBeenCalled();
      expect(writes.createInquiry).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });

  it.each(['prepare', 'cancel'] as const)('leaves a late %s receipt unresolved even when the abort timer has not run', async action => {
    // The fixture uses Date.now for both its wall clock and its elapsed time.
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const h = httpListing();
    const response = deferred<Response>();
    const slot = `ai-market:continuity:${h.scope.flowId}`;
    try {
      await h.admit();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const sealed = sessionStorage.getItem(slot);
      h.held.set(action, response.promise);
      await chooseHttpReturn('register');
      const body = questionStream();
      if (action === 'cancel') {
        // Deliver the headers on time and hold the body until after the deadline.
        const headers = h.response('return/cancel', body.body);
        headers.headers.set('Content-Type', 'application/json');
        response.resolve(headers);
        await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
        expect(body.body.locked).toBe(true);
      }
      const request = h.returnRequests.at(-1)!;
      expect(request.endpoint).toBe(action);
      const journal = sessionStorage.getItem(LISTING_RETURN_JOURNAL);
      // Move both qualified clock readings without delivering the abort timer.
      now.mockReturnValue(Date.now() + 10_001);
      expect(request.init.signal?.aborted).toBe(false);
      await act(async () => {
        if (action === 'prepare') response.resolve(h.receipt(action));
        else {
          body.chunk(JSON.stringify(await h.receipt(action).json()));
          body.close();
        }
      });
      expect(request.init.signal?.aborted).toBe(false);
      expect(router.push).toHaveBeenCalledTimes(action === 'cancel' ? 1 : 0);
      expect(h.endpoints()).not.toContain('restore');
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(journal);
      expect(sessionStorage.getItem(slot)).toBe(sealed);

      await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(action === 'cancel'
        ? ['prepare', 'cancel', 'cancel'] : ['prepare', 'cancel']);
      expect(h.returnRequests.at(-1)!.init.body).toBe(h.returnRequests[0].init.body);
      expect(h.endpoints().slice(-2)).toEqual(['cancel', 'restore']);
      expect(question()).toBe(first);
      expect(writes.createInquiry).not.toHaveBeenCalled();
    } finally {
      await h.close();
      vi.useRealTimers();
    }
  });

  it.each(['login', 'register'] as const)('waits for the durable prepare receipt before opening %s, then cancels on Back', async entry => {
    const h = httpListing();
    const prepare = deferred<Response>();
    const canceled = deferred<Response>();
    const restore = deferred<Response>();
    try {
      const view = await h.admit();
      h.held.set('prepare', prepare.promise);
      await chooseHttpReturn(entry);
      const [{ operation, init }] = h.returnRequests;
      expect(operation).toEqual({ flowId: h.scope.flowId, listingId: h.scope.resourceId, destination,
        requestId: expect.any(String), previousAttemptId: null, entry, revision: 1, selection: { kind: 'draft', draftRevision: 1 } });
      expect(init).toMatchObject({ method: 'POST', credentials: 'include', mode: 'cors', redirect: 'error',
        cache: 'no-store', referrerPolicy: 'no-referrer', headers: {
          'Content-Type': 'application/json', 'X-Listing-Flow-Grant': h.authorization.credential,
        } });
      const stored = sessionStorage.getItem(LISTING_RETURN_JOURNAL)!;
      expect(JSON.parse(stored)).toMatchObject({ phase: 'pending', operation, scope: h.scope, expiresAt: h.authorization.expiresAt });
      expect(stored).not.toContain(h.authorization.credential);
      expect(stored).not.toContain(first);
      expect(router.push).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Ask allAI' })).toBeNull();
      edit(independent);
      expect(h.snapshot().draft.question).toBe(first);
      h.setFloor(1);
      router.push.mockImplementationOnce(() => {
        expect(JSON.parse(sessionStorage.getItem(LISTING_RETURN_JOURNAL)!)).toMatchObject({
          phase: 'prepared', receipt: { attemptId: 'c1'.repeat(32), expiresAt: 160_000 },
        });
      });
      await act(async () => prepare.resolve(h.receipt('prepare')));
      const href = entry === 'login' ? authURL : registrationURL;
      expect(router.push).toHaveBeenCalledExactlyOnceWith(href);
      expect(h.f.adapter.prepare).not.toHaveBeenCalled();
      route(href);
      view.rerender(h.listing(h.original));
      expect(screen.getByRole('heading', { name: entry === 'login' ? 'Log in to ai.market' : 'Create your account' })).toBeTruthy();
      expect(h.returnRequests).toHaveLength(1);
      h.held.set('cancel', canceled.promise);
      h.held.set('restore', restore.promise);
      route(destination);
      await act(async () => view.rerender(h.listing(h.original)));
      expect(h.returnRequests[1].operation).toEqual(operation);
      expect(h.endpoints()).not.toContain('restore');
      expect(question()).toBe('');
      await act(async () => canceled.resolve(h.receipt('cancel')));
      expect(h.endpoints().slice(-2)).toEqual(['cancel', 'restore']);
      expect(question()).toBe('');
      await act(async () => restore.resolve(h.restore()));
      expect(question()).toBe(first);
      expect(screen.getByText(copy.sellerDraft)).toBeTruthy();
      expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
      expect(h.endpoints().filter(value => value === 'checkpoint')).toHaveLength(1);
      expect(h.turns()).toHaveLength(0);
      await lifecycle('focus', h.original.win);
      expect(h.endpoints().at(-1)).toBe('revalidate');
      expect(question()).toBe(first);
    } finally { await h.close(); }
  });

  it('cancels before preparation completes, ignores the late reply and uses the acknowledged predecessor for a fresh revision', async () => {
    const h = httpListing();
    const late = deferred<Response>();
    try {
      await h.admit();
      h.held.set('prepare', late.promise);
      await chooseHttpReturn('register');
      const old = h.returnRequests[0];
      await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
      expect(h.returnRequests[1].operation).toEqual(old.operation);
      expect(old.init.signal?.aborted).toBe(true);
      await act(async () => late.resolve(h.receipt('prepare')));
      expect(router.push).not.toHaveBeenCalled();
      expect(question()).toBe(first);
      edit(independent);
      h.held.set('prepare', Promise.resolve(h.receipt('prepare', 'd2'.repeat(32))));
      await chooseHttpReturn('login');
      expect(h.returnRequests[2].operation).toMatchObject({
        previousAttemptId: 'c1'.repeat(32), revision: 2, selection: { kind: 'draft', draftRevision: 2 }, entry: 'login',
      });
      expect(h.returnRequests[2].operation.requestId).not.toBe(old.operation.requestId);
      expect(router.push).toHaveBeenCalledExactlyOnceWith(authURL);
    } finally { await h.close(); }
  });

  it('replays an unresolved cancellation after reload and withholds a local seal below the server floor', async () => {
    const h = httpListing();
    const lateCancel = deferred<Response>();
    try {
      const view = await h.admit();
      await chooseHttpReturn('login');
      const original = h.returnRequests[0].operation;
      h.held.set('cancel', lateCancel.promise);
      await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
      await lifecycle('pagehide', h.original.win);
      h.setFloor(2);
      await reloadHttpListing(h, view);
      expect(h.returnRequests.map(({ endpoint, operation }) => [endpoint, operation])).toEqual([
        ['prepare', original], ['cancel', original], ['cancel', original],
      ]);
      expect(h.endpoints().slice(-2)).toEqual(['cancel', 'restore']);
      expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' }).readOnly).toBe(true);
      expect(question()).toBe('');
      expect(h.snapshot().draft.question).toBe(first);
      await act(async () => lateCancel.resolve(h.receipt('cancel')));
      expect(h.endpoints().filter(value => value === 'restore')).toHaveLength(1);
      expect(router.push).toHaveBeenCalledTimes(1);
    } finally { await h.close(); }
  });

  it('uses the server floor after a committed prepare whose receipt never reached the journal', async () => {
    const h = httpListing();
    try {
      await h.admit();
      const slot = 'ai-market:continuity:' + h.scope.flowId;
      const older = sessionStorage.getItem(slot)!;
      edit(independent);
      h.held.set('prepare', Promise.resolve(h.response('return/prepare', undefined, 503)));
      await chooseHttpReturn('login');
      h.setFloor(2);
      sessionStorage.setItem(slot, older);
      await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
      expect(h.returnRequests[1].init.body).toBe(h.returnRequests[0].init.body);
      expect(h.endpoints().slice(-2)).toEqual(['cancel', 'restore']);
      expect(JSON.parse(sessionStorage.getItem(LISTING_RETURN_JOURNAL)!)).toMatchObject({
        phase: 'canceled', prepared: false,
      });
      expect(h.original.provider.snapshot().admission).toBeUndefined();
      expect(question()).toBe('');
      expect(sessionStorage.getItem(slot)).toBe(older);
      expect(router.push).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });

  it('rejects a crossed cancellation ID and retries the identical request before restoring', async () => {
    const h = httpListing();
    try {
      await h.admit();
      await chooseHttpReturn('login');
      h.held.set('cancel', Promise.resolve(h.receipt('cancel', 'ff'.repeat(32))));
      await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
      expect(h.endpoints()).not.toContain('restore');
      expect(question()).toBe('');
      await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
      expect(h.returnRequests[2].operation).toEqual(h.returnRequests[1].operation);
      expect(question()).toBe(first);
    } finally { await h.close(); }
  });

  it('requires trusted completion for the prepared ID and a qualified deadline', async () => {
    const h = httpListing();
    try {
      const view = await h.admit();
      const cutoff = 110_000;
      h.setFloor(1);
      h.held.set('prepare', Promise.resolve(h.receipt('prepare', 'c1'.repeat(32), cutoff)));
      await chooseHttpReturn('register');
      route(registrationURL);
      h.f.at(registrationURL);
      view.rerender(h.listing(h.original));
      await act(async () => auth(buyer));
      const grant = { ...h.authorization, accountId: buyer, sessionGeneration: 'authenticated', minimumRevision: 1 };
      let authorizedTime = 100_501;
      const result: Completion = {
        status: 'completed', id: 'c1'.repeat(32), accountId: buyer, method: 'verified-email-sign-in',
        intent: { scope: h.scope, revision: 1, selection: { kind: 'draft', draftRevision: 1 } },
        admission: {
          ...h.f.start, operation: 'restore', authOwner: authSessionOwner(), credential: grant.credential, key: new Uint8Array(32).fill(11),
          options: { scope: h.scope, storage: sessionStorage, authorization: () => grant, authorizationTime: () => authorizedTime, now: () => authorizedTime },
        },
      };
      h.f.verdict({ ...result, id: 'ef'.repeat(32) });
      await act(async () => h.f.invalidation());
      expect(router.replace).not.toHaveBeenCalled();
      h.f.verdict(result);
      delete result.admission.options.authorizationTime;
      await act(async () => h.f.invalidation());
      expect(router.replace).not.toHaveBeenCalled();
      result.admission.options.authorizationTime = () => authorizedTime;
      authorizedTime = cutoff;
      await act(async () => h.f.invalidation());
      expect(router.replace).not.toHaveBeenCalled();
      authorizedTime = 100_502;
      await act(async () => h.f.invalidation());
      expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination);
      route(destination);
      await act(async () => view.rerender(h.listing(h.original)));
      expect(question()).toBe(first);
      expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
      expect(h.returnRequests).toHaveLength(1);
    } finally { await h.close(); }
  });

  it('reserves the exact sealed turn and restores it alongside the independent draft without replaying the turn', async () => {
    const h = httpListing();
    try {
      await h.admit();
      const completed = questionStream();
      h.held.set('stream', Promise.resolve(h.response('stream', completed.body)));
      await h.ask();
      await act(async () => {
        completed.chunk(completed.answer('Verified answer'));
        completed.chunk(completed.frame('done', { outcome: 'answer', elapsed_ms: 20 }));
        completed.close();
      });
      edit(independent);
      const before = h.snapshot();
      fireEvent.click(within(screen.getByRole('listitem')).getByRole('button', { name: copy.askSeller }));
      await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.sellerSignIn })));
      expect(h.returnRequests[0].operation).toMatchObject({
        revision: before.revision, selection: { kind: 'turn', ordinal: 1 },
      });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
      expect(question()).toBe(independent);
      expect(screen.getByText(copy.sellerDraft).parentElement?.textContent).toContain(first);
      expect(h.snapshot()).toEqual(before);
      expect(h.turns()).toHaveLength(1);
    } finally { await h.close(); }
  });

  it('requires independent replacement-document cancellation authority before sending any replay', async () => {
    const h = httpListing();
    const lost = deferred<Response>();
    try {
      const view = await h.admit();
      h.held.set('prepare', lost.promise);
      await chooseHttpReturn('register');
      await lifecycle('pagehide', h.original.win);
      h.returnAuthority.mockReturnValue(undefined);
      view.unmount();
      const replacement = h.makeDocument();
      await act(async () => { render(h.listing(replacement)); });
      expect(h.returnRequests).toHaveLength(1);
      expect(question()).toBe('');
      expect(h.endpoints()).not.toContain('restore');
      h.returnAuthority.mockReturnValue('active');
      await act(async () => replacement.invalidate());
      expect(h.returnRequests[1].operation).toEqual(h.returnRequests[0].operation);
      expect(question()).toBe(first);
      await act(async () => lost.resolve(h.receipt('prepare')));
      expect(router.push).not.toHaveBeenCalled();
      expect(h.endpoints().filter(value => value === 'checkpoint')).toHaveLength(1);
    } finally { await h.close(); }
  });

  it.each(['active', undefined] as const)('reconciles after a registration reload with initially %s cancellation authority', async authority => {
    const h = httpListing();
    try {
      const view = await h.admit();
      await chooseHttpReturn('register');
      route(registrationURL);
      view.rerender(h.listing(h.original));
      await lifecycle('pagehide', h.original.win);
      view.unmount();
      const replacement = h.makeDocument();
      const authView = render(h.listing(replacement));
      await screen.findByRole('heading', { name: 'Create your account' });
      expect(h.returnRequests).toHaveLength(1);
      h.returnAuthority.mockReturnValue(authority);
      route(destination);
      await act(async () => authView.rerender(h.listing(replacement)));
      if (!authority) {
        expect(h.returnRequests).toHaveLength(1);
        expect(h.endpoints()).not.toContain('restore');
        expect(question()).toBe('');
        h.returnAuthority.mockReturnValue('active');
        await act(async () => replacement.invalidate());
      }
      expect(h.returnRequests[1]?.init.body).toBe(h.returnRequests[0].init.body);
      expect(h.returnRequests.map(({ endpoint }) => endpoint)).toEqual(['prepare', 'cancel']);
      expect(h.endpoints().slice(-2)).toEqual(['cancel', 'restore']);
      expect(question()).toBe(first);
      expect(router.push).toHaveBeenCalledTimes(1);
      expect(writes.createInquiry).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });

  it('keeps the existing seal editable when the pending journal cannot be written', async () => {
    const h = httpListing();
    try {
      await h.admit();
      const setItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name, value) {
        if (name === LISTING_RETURN_JOURNAL) throw new Error('Storage unavailable');
        setItem.call(this, name, value);
      });
      await chooseHttpReturn('login');
      expect(h.returnRequests).toHaveLength(0);
      expect(router.push).not.toHaveBeenCalled();
      edit(independent);
      expect(h.snapshot().draft.question).toBe(independent);
    } finally { await h.close(); }
  });

  it.each(['malformed', 'extended deadline', 'timeout', 'body timeout', 'storage failure'] as const)(
    'keeps work sealed after a %s and allows only cancellation before retry', async failure => {
      const h = httpListing();
      try {
        await h.admit();
        const late = deferred<Response>();
        const cancelBody = vi.fn();
        if (failure === 'malformed') h.held.set('prepare', Promise.resolve(h.response('return/prepare', { attemptId: 'invalid' })));
        if (failure === 'extended deadline') h.held.set('prepare', Promise.resolve(h.receipt('prepare', 'c1'.repeat(32), 160_001)));
        if (failure === 'timeout' || failure === 'body timeout') {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          h.held.set('prepare', late.promise);
        }
        if (failure === 'body timeout') {
          const response = h.response('return/prepare', new ReadableStream({ cancel: cancelBody }));
          response.headers.set('content-type', 'application/json');
          late.resolve(response);
        }
        if (failure === 'storage failure') {
          const setItem = Storage.prototype.setItem;
          vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name, value) {
            if (name === LISTING_RETURN_JOURNAL && JSON.parse(value).phase === 'prepared') throw new Error('Storage unavailable');
            setItem.call(this, name, value);
          });
        }
        await chooseHttpReturn('login');
        if (failure === 'timeout' || failure === 'body timeout') {
          await act(async () => vi.advanceTimersByTimeAsync(10_000));
          expect(h.returnRequests[0].init.signal?.aborted).toBe(true);
          if (failure === 'body timeout') expect(cancelBody).toHaveBeenCalledOnce();
          else await act(async () => late.resolve(h.receipt('prepare')));
        }
        expect(router.push).not.toHaveBeenCalled();
        expect(question()).toBe('');
        expect(h.snapshot().draft.question).toBe(first);
        await act(async () => fireEvent.click(screen.getByRole('button', { name: copy.cancel })));
        expect(h.returnRequests[1].operation).toEqual(h.returnRequests[0].operation);
        expect(question()).toBe(first);
      } finally {
        await h.close();
        vi.useRealTimers();
      }
    },
  );

  it('cancels a hidden-tab prepare on foreground return and disregards its late response', async () => {
    const h = httpListing();
    const late = deferred<Response>();
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    try {
      await h.admit();
      h.held.set('prepare', late.promise);
      await chooseHttpReturn('register');
      visibility.mockReturnValue('hidden');
      await lifecycle('visibilitychange', h.original.current);
      expect(h.returnRequests[0].init.signal?.aborted).toBe(true);
      await act(async () => late.resolve(h.receipt('prepare')));
      expect(router.push).not.toHaveBeenCalled();
      expect(h.returnRequests).toHaveLength(1);
      visibility.mockReturnValue('visible');
      await lifecycle('visibilitychange', h.original.current);
      expect(h.returnRequests[1].operation).toEqual(h.returnRequests[0].operation);
      expect(question()).toBe(first);
    } finally { await h.close(); }
  });


});

it('round trips ordered HTTP turns and an independent draft across immediate disarmed reload', async () => {
  const h = httpListing();
  const pending = deferred<Response>();
  const replacement = h.makeDocument();
  try {
    const view = await h.admit();
    expect(h.turns()).toHaveLength(0);
    const completed = questionStream();
    h.held.set('stream', Promise.resolve(h.response('stream', completed.body)));
    await h.ask();
    const wire = new TextEncoder().encode(completed.answer('Verified answer 🧪'));
    const split = wire.indexOf(0xf0) + 1;
    await act(async () => {
      completed.chunk(completed.frame('progress', { type: 'progress', stage: 'working' }));
      completed.bytes(wire.slice(0, split));
      completed.bytes(wire.slice(split));
      completed.chunk(completed.frame('usage', { token_usage: { output_tokens: 8 } }));
    });
    expect(screen.queryByText('Verified answer 🧪')).toBeNull();
    await act(async () => {
      completed.chunk(completed.frame('done', { outcome: 'answer', elapsed_ms: 20 }));
      completed.close();
    });
    expect(screen.getByText('Verified answer 🧪')).toBeTruthy();
    expect(within(screen.getByRole('listitem')).getByRole<HTMLButtonElement>('button', { name: copy.askSeller }).disabled).toBe(false);

    edit(selected);
    const refused = questionStream();
    h.held.set('stream', Promise.resolve(h.response('stream', refused.body)));
    await h.ask();
    await act(async () => {
      refused.chunk(refused.frame('safe_failure', { type: 'safe_failure', outcome: 'answer_unverified',
        locale: 'en', text: 'Server copy', message: 'Server copy' }));
      refused.chunk(refused.frame('done', { outcome: 'answer_unverified' }));
      refused.close();
    });
    expect(screen.getByText(copy.noAnswer)).toBeTruthy();
    expect(within(screen.getAllByRole('listitem')[1]).getByRole<HTMLButtonElement>('button', { name: copy.askSeller }).disabled)
      .toBe(false);

    edit('Interrupt this third question');
    const crossed = deferred<Response>();
    h.held.set('stream', crossed.promise);
    await h.ask();
    edit(independent);
    const expectedHeaders = { 'Content-Type': 'application/json', 'X-Listing-Flow-Grant': h.authorization.credential };
    expect(h.turns()).toEqual([first, selected, 'Interrupt this third question'].map((question, index) => [
      h.apiOrigin + '/listing-continuity/stream', {
        method: 'POST', mode: 'cors', credentials: 'include', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: { ...expectedHeaders, 'Idempotency-Key': `01234567-abcd-4abc-8abc-${String(index + 2).padStart(12, '0')}` },
        signal: expect.any(AbortSignal),
        body: JSON.stringify({ flowId: h.scope.flowId, listingId: h.scope.resourceId, destination, question, locale: 'en' }),
      },
    ]));
    const oldSignal = h.turns()[2][1]!.signal!;
    view.unmount();
    expect(oldSignal.aborted).toBe(true);
    h.held.set('restore', pending.promise);
    render(h.listing(replacement));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    expect(textarea.value).toBe('');
    expect(textarea.readOnly).toBe(true);
    expect(h.endpoints()).toEqual([
      'clock', 'visit', 'checkpoint', 'revalidate', 'stream', 'stream', 'stream', 'restore',
    ]);
    await act(async () => { pending.resolve(h.restore()); });
    const late = questionStream();
    await act(async () => { crossed.resolve(h.response('stream', late.body)); });
    expect(late.cancel).toHaveBeenCalledOnce();
    expect(question()).toBe(independent);
    expect(textarea.readOnly).toBe(false);
    const items = within(screen.getByRole('list', { name: 'Private listing Q&A' })).getAllByRole('listitem');
    expect(items.map(item => item.querySelector('p')?.textContent)).toEqual([first, selected, 'Interrupt this third question']);
    expect(within(items[0]).getByText('Verified answer 🧪')).toBeTruthy();
    expect(within(items[1]).getByText(copy.noAnswer)).toBeTruthy();
    expect(within(items[2]).getByText('allAI did not finish answering this question.')).toBeTruthy();
    expect(within(items[0]).getByRole<HTMLButtonElement>('button', { name: copy.askSeller }).disabled).toBe(false);
    expect(within(items[1]).getByRole<HTMLButtonElement>('button', { name: copy.askSeller }).disabled).toBe(false);
    expect(within(items[2]).queryByRole('button', { name: copy.askSeller })).toBeNull();
    expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
    expect(h.turns()).toHaveLength(3);
    expect(h.f.adapter.prepare).not.toHaveBeenCalled();
  } finally {
    await h.close();
  }
});

it.each([
  ['typed 429', 429, { error: 'rate_limited' }, true],
  ['generic 403', 403, { error: 'unavailable' }, false],
  ['429 with extra fields', 429, { error: 'rate_limited', detail: 'Private refusal' }, false],
  ['429 at another URL', 429, { error: 'rate_limited' }, false],
  ['429 without no-store', 429, { error: 'rate_limited' }, false],
  ['redirected 429', 429, { error: 'rate_limited' }, false],
  ['unexpected 200 JSON', 200, { error: 'rate_limited' }, false],
] as const)('maps %s without a retry or server-copy disclosure', async (kind, status, value, typed) => {
  const h = httpListing();
  try {
    const view = await h.admit();
    const pending = deferred<Response>();
    const response = h.response(kind === '429 at another URL' ? 'restore' : 'stream', value, status);
    if (kind === '429 without no-store') response.headers.delete('cache-control');
    if (kind === 'redirected 429') Object.defineProperty(response, 'redirected', { value: true });
    h.held.set('stream', pending.promise);
    await h.ask();
    edit(independent);
    await act(async () => { pending.resolve(response); });
    expect(screen.getByText(typed ? anonymousAllAIResources('en').safeOutcomes.rate_limited
      : 'allAI did not finish answering this question.')).toBeTruthy();
    expect(screen.queryByText('Private refusal')).toBeNull();
    expect(h.turns()).toHaveLength(1);
    expect(response.body?.locked).toBe(false);
    if (typed) {
      expect(within(screen.getByRole('listitem')).getByRole<HTMLButtonElement>('button', { name: copy.askSeller }).disabled).toBe(false);
    } else {
      expectProtectedHttpTurn(h, 4);
      await reloadHttpListing(h, view);
      expectProtectedHttpTurn(h, 4);
    }
  } finally { await h.close(); }
});

it.each(['partial refusal', 'truncated answer', 'mismatched answer outcome', 'mismatched refusal outcome',
  'invalid JSON', 'trailing event', 'oversized'] as const)(
  'interrupts a %s stream without publishing its tentative result', async fault => {
    const h = httpListing();
    try {
      const view = await h.admit();
      const s = questionStream();
      h.held.set('stream', Promise.resolve(h.response('stream', s.body)));
      await h.ask();
      edit(independent);
      await act(async () => {
        if (fault === 'partial refusal' || fault === 'mismatched refusal outcome') {
          s.chunk(s.frame('safe_failure', { type: 'safe_failure', outcome: 'answer_unverified',
            locale: 'en', text: 'Tentative copy', message: 'Tentative copy' }));
          if (fault === 'mismatched refusal outcome') s.chunk(s.frame('done', { outcome: 'no_matches' }));
        } else if (fault === 'oversized') {
          s.bytes(new Uint8Array(256 * 1024 + 1));
        } else {
          s.chunk(s.answer('Tentative copy'));
          if (fault === 'invalid JSON') s.chunk('event: done\ndata: {\n\n');
          else if (fault !== 'truncated answer') {
            s.chunk(s.frame('done', { outcome: fault === 'mismatched answer outcome' ? 'no_matches' : 'answer' }));
          }
          if (fault === 'trailing event') s.chunk(s.frame('done', { outcome: 'answer' }));
        }
        s.close();
      });
      expect(screen.queryByText('Tentative copy')).toBeNull();
      expect(screen.queryByText(copy.noAnswer)).toBeNull();
      expectProtectedHttpTurn(h, 4);
      await reloadHttpListing(h, view);
      expectProtectedHttpTurn(h, 4);
    } finally { await h.close(); }
  },
);

it.each(['fetch', 200, 429] as const)('protects a stalled %s response at the turn deadline without retrying', async status => {
  const h = httpListing();
  try {
    const view = await h.admit();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = questionStream();
    const response = h.response('stream', s.body, status === 'fetch' ? 200 : status);
    if (status === 429) response.headers.set('content-type', 'application/json');
    const headers = deferred<Response>();
    h.held.set('stream', status === 'fetch' ? headers.promise : Promise.resolve(response));
    await h.ask();
    edit(independent);
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(h.turns()[0][1]?.signal?.aborted).toBe(true);
    if (status === 'fetch') await act(async () => { headers.resolve(response); });
    expect(s.cancel).toHaveBeenCalledOnce();
    expect(s.body.locked).toBe(false);
    expectProtectedHttpTurn(h, 4);
    await reloadHttpListing(h, view);
    expectProtectedHttpTurn(h, 4);
  } finally {
    vi.useRealTimers();
    await h.close();
  }
});

it('keeps a network failure protected after restoring the question for a new ask', async () => {
  const h = httpListing();
  try {
    const view = await h.admit();
    let reject!: (reason: Error) => void;
    h.held.set('stream', new Promise<Response>((_resolve, fail) => { reject = fail; }));
    await h.ask();
    edit(independent);
    await act(async () => { reject(new Error('Synthetic connection loss')); });
    expectProtectedHttpTurn(h, 4);
    await reloadHttpListing(h, view);
    expectProtectedHttpTurn(h, 4);

    fireEvent.click(screen.getByRole('button', { name: 'Use this question' }));
    expect(question()).toBe(first);
    edit(`  ${first}  `);
    expect(screen.queryByRole('button', { name: copy.askSeller })).toBeNull();
    const s = questionStream();
    s.chunk(s.answer('Confirmed retry answer'));
    s.chunk(s.frame('done', { outcome: 'answer' }));
    s.close();
    h.held.set('stream', Promise.resolve(h.response('stream', s.body)));
    await h.ask();
    expect(screen.getByText('Confirmed retry answer')).toBeTruthy();
    expect(screen.queryByRole('button', { name: copy.askSeller })).toBeNull();
    expect(h.f.adapter.prepare).not.toHaveBeenCalled();
    expect(writes.createInquiry).not.toHaveBeenCalled();
  } finally { await h.close(); }
});

it.each(['invalidation', 'hidden', 'route change', 'owner change'] as const)(
  'fences an in-flight HTTP body across %s', async fault => {
    const h = httpListing();
    try {
      const view = await h.admit();
      const s = questionStream();
      h.held.set('stream', Promise.resolve(h.response('stream', s.body)));
      await h.ask();
      edit(independent);
      await act(async () => { s.chunk(s.answer('Crossed answer')); });
      if (fault === 'invalidation') {
        await act(async () => h.original.invalidate());
        expect(question()).toBe(independent);
        expect(screen.getByText('allAI did not finish answering this question.')).toBeTruthy();
      } else if (fault === 'hidden') {
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        await lifecycle('visibilitychange', h.original.current);
        await lifecycle('visibilitychange', document);
        expect(question()).toBe('');
        expect(screen.queryByRole('listitem')).toBeNull();
        visibility.mockReturnValue('visible');
        await lifecycle('visibilitychange', h.original.current);
        await lifecycle('visibilitychange', document);
        expectProtectedHttpTurn(h, 3);
      } else if (fault === 'route change') {
        route('/listings/different');
        await act(async () => { view.rerender(h.listing(h.original)); });
        expect(question()).toBe('');
      } else {
        await act(async () => { advanceAuthSessionOwner(); });
        expect(question()).toBe('');
      }
      expect(s.cancel).toHaveBeenCalledOnce();
      expect(h.turns()[0][1]?.signal?.aborted).toBe(true);
      expect(screen.queryByText('Crossed answer')).toBeNull();
      expect(h.turns()).toHaveLength(1);
    } finally { await h.close(); }
  },
);

it('resamples an interrupted first clock read before bootstrap and keeps the original edit', async () => {
  const h = httpListing();
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  const pending = deferred<Response>();
  const stalled = questionStream();
  const response = h.response('clock', stalled.body);
  response.headers.set('content-type', 'application/json');
  h.held.set('clock', pending.promise);
  try {
    render(h.listing(h.original));
    edit(first);
    await act(async () => { pending.resolve(response); });
    expect(h.endpoints()).toEqual(['clock']);
    visibility.mockReturnValue('hidden');
    await lifecycle('visibilitychange', h.original.current);
    await lifecycle('visibilitychange', document);
    expect(stalled.cancel).toHaveBeenCalledOnce();
    expect(question()).toBe('');
    visibility.mockReturnValue('visible');
    await lifecycle('visibilitychange', h.original.current);
    await lifecycle('visibilitychange', document);
    expect(question()).toBe(first);
    expect(h.endpoints()).toEqual(['clock', 'clock', 'visit', 'checkpoint', 'revalidate']);
  } finally { await h.close(); }
});

it('leaves a lost bootstrap fenced for the external cleanup owner after replacement', async () => {
  const h = httpListing();
  const pending = deferred<Response>();
  h.held.set('visit', pending.promise);
  try {
    const view = render(h.listing(h.original));
    edit(first);
    await act(async () => {});
    expect(h.endpoints()).toEqual(['clock', 'visit']);
    await lifecycle('pagehide', h.original.win);
    view.unmount();
    render(h.listing(h.makeDocument()));
    await act(async () => { pending.resolve(h.response('visit')); });
    expect(h.abandonedBootstrap).toHaveBeenCalledOnce();
    expect(question()).toBe('');
    expect(localStorage.getItem('ai-market:listing-visit-bootstrap:v1')).toBe('pending');
    expect(h.endpoints()).toEqual(['clock', 'visit']);
  } finally {
    await h.close();
    localStorage.removeItem('ai-market:listing-visit-bootstrap:v1');
  }
});

function tree(f?: ReturnType<typeof fixture>, listingKey = 'initial', realLogin = false) {
  const slug = location.pathname.startsWith('/listings/') ? location.pathname.split('/')[2] : undefined;
  return <StrictMode><SupportPrivateBoundary listingReturnAdapter={f?.adapter}
    listingAdmission={f && !useAuthStore.getState().isAuthenticated ? f.start : undefined}>
    {slug
      ? <ListingInquiry key={listingKey} listingId={slug === 'alpha' ? 'listing-a' : 'listing-b'}
          listingSlug={slug} listingTitle="Fixture listing" showSample={false} schemaHref="#listing-schema" />
      : location.pathname === '/register'
        ? <TermsVersionProvider initialVersion="1.2"><RegisterForm /></TermsVersionProvider>
        : location.pathname === '/login' && realLogin ? <LoginForm /> : <main>{location.pathname}</main>}
  </SupportPrivateBoundary></StrictMode>;
}

async function prepare(f: ReturnType<typeof fixture>, entry: 'login' | 'register' = 'login') {
  const view = render(tree(f));
  await screen.findByRole('textbox', { name: 'Your question' });
  for (const text of [first, selected]) {
    edit(text);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' })); });
  }
  edit(independent);
  const historyList = screen.getByRole('list', { name: 'Private listing Q&A' });
  const second = within(historyList).getAllByRole('listitem')[1];
  fireEvent.click(within(second).getByRole('button', { name: copy.askSeller }));
  fireEvent.click(screen.getByRole('link', { name: entry === 'login' ? copy.sellerSignIn : copy.sellerSignUp }));
  expect(router.link).toHaveBeenCalledExactlyOnceWith(`/${entry}?redirect=%2Flistings%2Falpha`);
  expect(f.adapter.prepare).toHaveBeenCalledExactlyOnceWith({
    scope: f.start.options.scope, revision: 7, selection: { kind: 'turn', ordinal: 2 },
  }, entry, { document, pathname: destination });
  return view;
}

async function openRegistration(f: ReturnType<typeof fixture>) {
  const view = await prepare(f, 'register');
  const [href] = router.link.mock.calls[0];
  route(href);
  f.at(href);
  view.rerender(tree(f));
  expect(screen.getByRole('heading', { name: 'Create your account' })).toBeTruthy();
  return view;
}

function restored(draft = independent) {
  const historyList = screen.getByRole('list', { name: 'Private listing Q&A' });
  expect(within(historyList).getAllByRole('listitem').map(item => item.querySelector('p')?.textContent)).toEqual([first, selected]);
  expect(screen.getByText(copy.sellerDraft).parentElement?.textContent).toContain(selected);
  expect(question()).toBe(draft);
  expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
}

beforeEach(() => {
  route(destination);
  sessionStorage.clear();
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); }));
  auth(null);
  useAuthStore.setState({ pendingTwoFactor: null });
});

afterEach(() => {
  cleanup();
  expect(fetch).not.toHaveBeenCalled();
  for (const write of Object.values(writes)) expect(write).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('marketplace listing auth return', () => {
  it.each([
    { method: 'oauth', entry: 'login', returned: '/listings', event: 'focus' },
    { method: 'oauth', entry: 'register', returned: '/dashboard', event: 'focus' },
    { method: 'magic-link', entry: 'login', returned: '/dashboard', event: 'pageshow' },
    { method: 'verified-email-sign-in', entry: 'register', returned: destination, event: 'visibilitychange' },
  ] as const)('restores the originating listing through $method from $entry at $returned', async ({ method, entry, returned, event }) => {
    const f = fixture();
    let view = await prepare(f, entry);
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    route(entry === 'register' ? registrationURL : authURL);
    view.rerender(tree(f));

    if (method === 'verified-email-sign-in') {
      // Verification in the other document leaves the origin unsigned in.
      // An unverified account in the origin is still pending.
      await act(async () => f.invalidation());
      await act(async () => auth(buyer, false));
      expect(router.replace).not.toHaveBeenCalled();
    }

    if (method === 'oauth') {
      route('/auth/oauth/google/callback');
      f.at('/auth/oauth/google/callback');
      view.rerender(tree(f));
      await act(async () => auth(buyer));
      f.complete(method);
      await lifecycle('focus');
      expect(router.replace).not.toHaveBeenCalled();
    }

    view.unmount();
    route(returned);
    f.at(returned);
    visibility.mockReturnValue('hidden');
    advanceAuthSessionOwner(false);
    auth(buyer);
    f.complete(method);
    view = render(tree(f));
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();

    visibility.mockReturnValue('visible');
    await lifecycle(event, event === 'visibilitychange' ? document : window);
    if (returned !== destination) {
      expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination);
      await lifecycle('focus');
      view.unmount();
      view = render(tree(f));
      await act(async () => {});
      expect(router.replace).toHaveBeenCalledTimes(1);
      route(destination);
      view.rerender(tree(f));
      await act(async () => {});
    } else {
      expect(router.replace).not.toHaveBeenCalled();
    }
    restored();
    edit('A newer local edit');
    await lifecycle('pagehide');
    expect(question()).toBe('');
    await lifecycle('pageshow');
    restored('A newer local edit');
    view.rerender(tree(f, 'remounted'));
    restored('A newer local edit');
    fireEvent.click(screen.getByRole('button', { name: copy.cancel }));
    await lifecycle('focus');
    expect(screen.queryByText(copy.sellerDraft)).toBeNull();
    expect(question()).toBe('A newer local edit');
    expect(f.streamQuestion).toHaveBeenCalledTimes(2);
    expect([...Array(sessionStorage.length)].map((_, i) => sessionStorage.key(i))).toEqual(['ai-market:continuity:flow']);
    expect(sessionStorage.getItem('ai-market:continuity:flow')).not.toContain(independent);
    expect(location.href).not.toContain(selected);
  });

  it.each([
    ['direct signup', 'mounted'], ['login signup', 'mounted'],
    ['direct signup', 'replacement'], ['login signup', 'replacement'],
  ] as const)('resumes %s in the %s registration document after verified sign-in', async (entry, documentVisit) => {
    const f = fixture();
    let active = f;
    let view = entry === 'direct signup' ? await openRegistration(f) : await prepare(f);
    if (entry === 'login signup') {
      route(authURL);
      view.rerender(tree(f, 'initial', true));
      fireEvent.click(screen.getByRole('link', { name: 'Sign up' }));
      expect(router.link).toHaveBeenLastCalledWith(registrationURL);
      route(router.link.mock.lastCall![0]);
      f.at(registrationURL);
      view.rerender(tree(f));
    }
    const email = 'buyer@example.test';
    let formEmail = screen.getByLabelText('Email');
    const register = vi.spyOn(authApi, 'register').mockResolvedValue({ id: buyer, email, email_verified_at: null } as User);
    fireEvent.change(formEmail, { target: { value: email } });
    for (const label of ['Password', 'Confirm password']) {
      fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value: 'synthetic-password' } });
    }
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Create account' })));
    expect(register).toHaveBeenCalledOnce();
    expect(screen.getByText(/We sent a verification link/)).toBeTruthy();

    const replaced = documentVisit === 'replacement';
    if (replaced) {
      view.unmount();
      advanceAuthSessionOwner(false);
      active = fixture();
      active.at(registrationURL);
      view = render(tree(active));
      formEmail = await screen.findByLabelText('Email');
    }
    // Verification in another tab still leaves the originating attempt pending.
    await act(async () => active.invalidation());
    expect(router.replace).not.toHaveBeenCalled();
    await act(async () => auth(buyer, false));
    // The local session can lag behind the adapter's confirmed sign-in.
    const completion = f.complete('verified-email-sign-in');
    const authorized = { ...completion, registrationReplacement: true as const };
    active.verdict(replaced ? authorized : completion);
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await lifecycle('visibilitychange', document);
    await act(async () => auth(buyer));
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Email')).toBe(formEmail);
    expect(location.pathname + location.search).toBe(registrationURL);
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();

    visibility.mockReturnValue('visible');
    await lifecycle('visibilitychange', document);
    expect(location.pathname + location.search).toBe(registrationURL);
    expect(screen.getByLabelText('Email')).toBe(formEmail);
    await lifecycle('focus');
    await act(async () => active.invalidation());
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination);

    const [href] = router.replace.mock.calls[0];
    route(href);
    view.rerender(tree(active));
    await act(async () => {});
    restored();
    await lifecycle('focus');
    await lifecycle('pageshow');
    restored();
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination);
  });

  it.each(['login', 'register'] as const)('preserves anonymous work on Back from %s and fences the abandoned completion', async entry => {
    const f = fixture();
    const view = await prepare(f, entry);
    route(entry === 'login' ? authURL : registrationURL);
    view.rerender(tree(f, 'initial', true));
    const abandoned = f.complete('password');
    const stale = deferred<Decision>();
    f.adapter.reconcile.mockReturnValueOnce(stale.promise);
    await lifecycle('focus');
    const signal = f.adapter.reconcile.mock.lastCall![1];
    const sealed = sessionStorage.getItem('ai-market:continuity:flow');
    f.verdict({ status: entry === 'login' ? 'interrupted' : 'pending' });
    route(destination);
    await lifecycle('popstate');
    view.rerender(tree(f));
    expect(signal.aborted).toBe(true);
    restored();
    expect(sessionStorage.getItem('ai-market:continuity:flow')).toBe(sealed);

    // Retry the same selection and revision with a new attempt.
    fireEvent.click(screen.getByRole('link', { name: copy.sellerSignIn }));
    expect(f.adapter.prepare).toHaveBeenCalledTimes(2);
    expect(f.adapter.prepare.mock.lastCall![0]).toEqual(abandoned.intent);
    route(authURL);
    view.rerender(tree(f, 'initial', true));
    await act(async () => auth(buyer));
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination);
    route(destination);
    view.rerender(tree(f));
    f.verdict(abandoned);
    await act(async () => stale.resolve(abandoned));
    await lifecycle('focus');
    expect(question()).toBe('');
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
    expect(sessionStorage.getItem('ai-market:continuity:flow')).toBe(sealed);

    f.complete('password');
    await act(async () => f.invalidation());
    restored();
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination);
  });

  it.each(['password', 'password-2fa', 'provider fallback', 'signup Back to login'] as const)(
    'restores disarmed through real LoginForm after %s with a single login-owned redirect', async flow => {
      const f = fixture();
      const view = await prepare(f);
      route(authURL);
      f.at(authURL);
      view.rerender(tree(f, 'initial', true));
      if (flow === 'signup Back to login') {
        fireEvent.click(screen.getByRole('link', { name: 'Sign up' }));
        route(registrationURL);
        view.rerender(tree(f));
        expect(screen.getByRole('heading', { name: 'Create your account' })).toBeTruthy();
        route(authURL);
        await lifecycle('popstate');
        view.rerender(tree(f, 'initial', true));
      }
      if (flow === 'provider fallback') {
        route('/auth/oauth/google/callback');
        view.rerender(tree(f));
        f.verdict({ status: 'interrupted' });
        await act(async () => f.invalidation());
        route('/login?error=oauth_failed');
        f.at('/listings');
        view.rerender(tree(f, 'initial', true));
      }
      const session = { access_token: 'test', token_type: 'bearer' };
      vi.spyOn(authApi, 'getMe').mockResolvedValue({ id: buyer, email_verified_at: '2026-12-16T08:30:00Z' } as User);
      vi.spyOn(authApi, 'login').mockResolvedValue(flow === 'password-2fa'
        ? { requires_2fa: true, pre_auth_token: 'test', expires_in: 60 } : session);
      const verify = vi.spyOn(authApi, 'verify2FALogin').mockResolvedValue(session);
      fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'buyer@example.test' } });
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'synthetic-password' } });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Log in' })));
      if (flow === 'password-2fa') {
        expect(router.replace).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText('Verification code'), { target: { value: '123456' } });
        await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Verify and continue' })));
        expect(verify).toHaveBeenCalledOnce();
      }
      expect(router.replace).toHaveBeenCalledExactlyOnceWith(flow === 'provider fallback' ? '/listings' : destination);
      f.complete(flow === 'password-2fa' ? flow : 'password');
      await act(async () => f.invalidation());
      expect(router.replace).toHaveBeenCalledTimes(1);
      route(router.replace.mock.lastCall![0]);
      view.rerender(tree(f));
      await act(async () => {});
      if (flow === 'provider fallback') {
        expect(router.replace).toHaveBeenCalledTimes(2);
        expect(router.replace).toHaveBeenLastCalledWith(destination);
        route(destination);
        view.rerender(tree(f));
        await act(async () => {});
      }
      restored();
    },
  );

  it('keeps restored work through fallback anchors, same-listing history and revalidation', async () => {
    const f = fixture();
    const view = await prepare(f);
    await act(async () => auth(buyer));
    const completion = f.complete();
    await lifecycle('focus');
    restored();
    edit('Edit before following the fallback');
    const list = screen.getByRole('list', { name: 'Private listing Q&A' });
    const link = within(list).getAllByRole<HTMLAnchorElement>('link')
      .find(anchor => anchor.getAttribute('href') === '#listing-schema')!;
    expect(link).toBeTruthy();
    // Apply the native anchor's URL and lifecycle events without browser navigation.
    link.addEventListener('click', event => event.preventDefault(), { once: true });
    fireEvent.click(link, { button: 0 });
    route(link.href);
    await lifecycle('popstate');
    await lifecycle('hashchange');
    restored('Edit before following the fallback');
    expect(screen.getByRole('list', { name: 'Private listing Q&A' })).toBe(list);
    route(destination);
    await lifecycle('popstate');
    restored('Edit before following the fallback');
    route(`${destination}?section=schema#listing-schema`);
    view.rerender(tree(f));
    await lifecycle('popstate');
    restored('Edit before following the fallback');

    await lifecycle('pagehide');
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
    f.verdict({ status: 'pending' });
    await lifecycle('pageshow');
    expect(question()).toBe('');
    f.verdict(completion);
    await act(async () => f.invalidation());
    restored('Edit before following the fallback');

    route('/listings/beta');
    await lifecycle('popstate');
    view.rerender(tree(f));
    route(destination);
    await lifecycle('popstate');
    view.rerender(tree(f));
    await act(async () => {});
    expect(question()).toBe('');
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
  });

  it('can read the exact account-bound checkpoint through a fresh adapter after replacement', async () => {
    const f = fixture();
    const original = await prepare(f);
    await act(async () => auth(buyer));
    const completion = f.complete('password');
    await lifecycle('focus');
    restored();
    edit('Edit sealed after local account binding');
    original.unmount();

    advanceAuthSessionOwner(false);
    const replacement = fixture();
    const admission = { ...completion.admission, authOwner: authSessionOwner() };
    replacement.verdict({ ...completion, admission });
    await act(async () => render(tree(replacement)));
    expect(question()).toBe('');
    const readback = { ...completion, admission, readbackRevision: completion.intent.revision + 2 };
    replacement.verdict({ ...readback, readbackRevision: readback.readbackRevision - 1 });
    await act(async () => replacement.invalidation());
    expect(question()).toBe('');
    const sealed = sessionStorage.getItem('ai-market:continuity:flow');
    await act(async () => {
      replacement.verdict(readback);
      replacement.invalidation();
    });
    restored('Edit sealed after local account binding');
    expect(sessionStorage.getItem('ai-market:continuity:flow')).toBe(sealed);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it.each(['pending', 'protected terminal'] as const)('reads history and draft after a %s duplicate disqualifies the seller selection', async ending => {
    const f = fixture();
    const original = await prepare(f);
    await act(async () => auth(buyer));
    const completion = f.complete('password');
    await lifecycle('focus');
    restored();

    const answer = deferred<Awaited<ReturnType<ListingAdmission['streamQuestion']>>>();
    f.streamQuestion.mockReturnValueOnce(answer.promise);
    fireEvent.click(within(screen.getByRole('list', { name: 'Private listing Q&A' })).getAllByRole('button', { name: 'Use this question' })[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));
    const signal = f.streamQuestion.mock.lastCall![2];
    edit(independent);
    expect(screen.queryByText(copy.sellerDraft)).toBeNull();
    if (ending === 'protected terminal') {
      const body = new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(new TextEncoder().encode('event: ticket_status_cards\ndata: {"cards":[]}\n\nevent: done\ndata: {"outcome":"answer_unverified"}\n\n'));
        controller.close();
      } });
      await act(async () => answer.resolve({ body }));
      expect(screen.queryByText('Checking public information…')).toBeNull();
    }
    original.unmount();
    expect(signal.aborted).toBe(true);
    const sealed = sessionStorage.getItem('ai-market:continuity:flow');
    advanceAuthSessionOwner(false);
    const replacement = fixture();
    const admission = { ...completion.admission, authOwner: authSessionOwner() };
    const readback = { ...completion, admission, readbackRevision: completion.intent.revision + (ending === 'pending' ? 4 : 5) };
    replacement.verdict({ ...readback, intent: { ...readback.intent, selection: { kind: 'turn', ordinal: 99 } } });
    await act(async () => render(tree(replacement)));
    expect(question()).toBe('');
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();

    replacement.verdict(readback);
    await act(async () => replacement.invalidation());
    const historyList = screen.getByRole('list', { name: 'Private listing Q&A' });
    const turns = within(historyList).getAllByRole('listitem');
    expect(turns.map(item => item.querySelector('p')?.textContent)).toEqual([first, selected, selected]);
    if (ending === 'pending') expect(turns[2].textContent).toContain('allAI did not finish answering this question.');
    expect(question()).toBe(independent);
    expect(screen.queryByText(copy.sellerDraft)).toBeNull();
    expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
    await act(async () => answer.resolve({ outcome: 'retrieval_unavailable' }));
    expect(sessionStorage.getItem('ai-market:continuity:flow')).toBe(sealed);

    replacement.verdict({ status: 'unavailable' });
    await act(async () => replacement.invalidation());
    expect(question()).toBe('');
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
  });

  it('keeps an in-flight answer while focus confirms unchanged authority', async () => {
    const f = fixture();
    await prepare(f);
    await act(async () => auth(buyer));
    const completion = f.complete();
    await lifecycle('focus');
    const answer = deferred<{ outcome: 'retrieval_unavailable' }>();
    f.streamQuestion.mockReturnValueOnce(answer.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Ask allAI' }));
    const signal = f.streamQuestion.mock.lastCall![2];
    const refresh = deferred<Decision>();
    f.adapter.reconcile.mockReturnValueOnce(refresh.promise);
    await lifecycle('focus');
    expect(signal.aborted).toBe(false);
    expect(screen.getByText('Checking public information…')).toBeTruthy();
    await act(async () => refresh.resolve(completion));
    expect(signal.aborted).toBe(false);
    await act(async () => answer.resolve({ outcome: 'retrieval_unavailable' }));
    expect(within(screen.getByRole('list', { name: 'Private listing Q&A' })).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.queryByText('allAI did not finish answering this question.')).toBeNull();
  });

  it.each(['pending', 'interrupted', 'wrong-flow', 'account', 'revision', 'other flow intent', 'unconfirmed origin'] as const)(
    'leaves the original registration mounted for %s', async refusal => {
      const f = fixture();
      await openRegistration(f);
      await act(async () => auth(refusal === 'account' ? 'other-account' : buyer));
      const completion = f.complete('verified-email-sign-in');
      switch (refusal) {
        case 'pending': case 'interrupted': case 'wrong-flow': f.verdict({ status: refusal }); break;
        case 'revision': f.verdict({ ...completion, intent: { ...completion.intent, revision: completion.intent.revision + 1 } }); break;
        case 'other flow intent': f.verdict({ ...completion, intent: { ...completion.intent,
          scope: { ...completion.intent.scope, flowId: 'other-flow' } } }); break;
        case 'unconfirmed origin': f.deny(); break;
      }
      await lifecycle('focus');
      expect(location.pathname + location.search).toBe(registrationURL);
      expect(screen.getByRole('heading', { name: 'Create your account' })).toBeTruthy();
      expect(router.replace).not.toHaveBeenCalled();
      expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
    },
  );

  it.each(['skipped login', 'skipped signup link', 'changed destination', 'history traversal', 'detour from direct signup'] as const)(
    'rejects registration after %s', async refusal => {
      const f = fixture();
      const view = await prepare(f, refusal === 'detour from direct signup' ? 'register' : 'login');
      if (refusal !== 'skipped login') {
        route(authURL);
        view.rerender(tree(f, 'initial', true));
        if (refusal !== 'skipped signup link' && refusal !== 'detour from direct signup') {
          fireEvent.click(screen.getByRole('link', { name: 'Sign up' }));
          if (refusal === 'changed destination') {
            route('/register?redirect=%2Flistings%2Fbeta');
            view.rerender(tree(f));
          }
        }
      }
      route(registrationURL);
      if (refusal === 'history traversal') await lifecycle('popstate');
      f.at(registrationURL);
      view.rerender(tree(f));
      await act(async () => auth(buyer));
      f.complete('verified-email-sign-in');
      await lifecycle('focus');
      expect(router.replace).not.toHaveBeenCalled();
    },
  );

  it('rejects a matching registration URL in a document without the registration launch', async () => {
    const f = fixture();
    (await openRegistration(f)).unmount();
    const completion = f.complete('verified-email-sign-in');
    // A separate adapter instance models a document that never prepared registration.
    const other = fixture();
    other.at(registrationURL);
    other.verdict(completion);
    auth(buyer);
    render(tree(other));
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it.each(['wrong account', 'account switch', 'wrong revision', 'withdrawal', 'changed redirect', 'history traversal', 'later visit'] as const)(
    'withholds replacement registration return after %s', async refusal => {
      const f = fixture();
      (await openRegistration(f)).unmount();
      advanceAuthSessionOwner(false);
      const replacement = fixture();
      const completion = { ...f.complete('verified-email-sign-in'), registrationReplacement: true as const };
      route(refusal === 'later visit' ? '/login' : registrationURL);
      replacement.at(registrationURL);
      const view = render(tree(replacement));
      if (refusal === 'later visit') {
        route(registrationURL);
        view.rerender(tree(replacement));
      }
      await screen.findByRole('heading', { name: 'Create your account' });
      await act(async () => auth(buyer));
      if (refusal === 'wrong account') await act(async () => auth('other-account'));
      const delayed = deferred<Decision>();
      replacement.adapter.reconcile.mockReturnValueOnce(delayed.promise);
      await lifecycle('focus');
      const signal = replacement.adapter.reconcile.mock.lastCall![1];

      if (refusal === 'withdrawal') await act(async () => replacement.invalidation());
      if (refusal === 'account switch') {
        await act(async () => auth('other-account'));
        await act(async () => auth(buyer));
      }
      if (refusal === 'changed redirect') {
        route('/register?redirect=%2Flistings%2Fbeta');
        view.rerender(tree(replacement));
        route(registrationURL);
        view.rerender(tree(replacement));
      }
      if (refusal === 'history traversal') await lifecycle('popstate');
      const result = refusal === 'wrong revision' ? { ...completion, intent: { ...completion.intent, revision: completion.intent.revision - 1 } } : completion;
      if (refusal !== 'withdrawal') replacement.verdict(result);
      await act(async () => delayed.resolve(result));
      if (['withdrawal', 'account switch', 'changed redirect', 'history traversal'].includes(refusal)) expect(signal.aborted).toBe(true);
      await lifecycle('focus');
      expect(router.replace).not.toHaveBeenCalled();
      expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
    },
  );

  it('ignores a stale completion across a query-only registration redirect change', async () => {
    const f = fixture();
    const view = await openRegistration(f);
    const formEmail = screen.getByLabelText('Email');
    await act(async () => auth(buyer));
    const completion = f.complete('verified-email-sign-in');
    let resolve!: (decision: Decision) => void;
    f.adapter.reconcile.mockImplementationOnce(() => new Promise(value => { resolve = value; }));
    await lifecycle('focus');
    const signal = f.adapter.reconcile.mock.calls.at(-1)?.[1];
    route('/register?redirect=%2Flistings%2Fbeta');
    view.rerender(tree(f));
    expect(signal?.aborted).toBe(true);
    await act(async () => resolve(completion));
    await lifecycle('focus');
    expect(screen.getByLabelText('Email')).toBe(formEmail);
    expect(router.replace).not.toHaveBeenCalled();

    route(registrationURL);
    view.rerender(tree(f));
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
  });

  it('ignores an older completion when the adapter interrupts the mounted registration', async () => {
    const f = fixture();
    await openRegistration(f);
    await act(async () => auth(buyer));
    const completion = f.complete('verified-email-sign-in');
    let resolve!: (decision: Decision) => void;
    f.adapter.reconcile.mockImplementationOnce(() => new Promise(value => { resolve = value; }));
    await lifecycle('focus');
    const signal = f.adapter.reconcile.mock.calls.at(-1)?.[1];
    await act(async () => {
      f.verdict({ status: 'interrupted' });
      f.invalidation();
    });
    expect(signal?.aborted).toBe(true);
    await act(async () => resolve(completion));
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Create your account' })).toBeTruthy();
  });

  it('ignores completion on the verification route and on a later registration visit', async () => {
    const f = fixture();
    const view = await openRegistration(f);
    route('/auth/verify-email?token=synthetic');
    f.at(location.pathname);
    view.rerender(tree(f));
    await act(async () => auth(buyer));
    f.complete('verified-email-sign-in');
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();

    route(registrationURL);
    f.at(registrationURL);
    view.rerender(tree(f));
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
  });

  it('reconciles an authorized completion immediately on visible boot', async () => {
    const f = fixture();
    (await prepare(f)).unmount();
    route('/listings');
    f.at('/listings');
    auth(buyer);
    f.complete('magic-link');
    render(tree(f));
    await act(async () => {});
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(destination);
  });

  it('resolves a selected draft by its original draft revision', async () => {
    const f = fixture();
    render(tree(f));
    edit(selected);
    fireEvent.click(screen.getByRole('button', { name: copy.askSeller }));
    fireEvent.click(screen.getByRole('link', { name: copy.sellerSignIn }));
    expect(f.adapter.prepare.mock.calls[0]?.[0].selection).toEqual({ kind: 'draft', draftRevision: 1 });
    await act(async () => auth(buyer));
    f.complete();
    await lifecycle('focus');
    expect(question()).toBe(selected);
    expect(screen.getByText(copy.sellerDraft).parentElement?.textContent).toContain(selected);
    expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
    edit(independent);
    await lifecycle('focus');
    expect(question()).toBe(independent);
    expect(screen.queryByText(copy.sellerDraft)).toBeNull();
  });

  it('refuses a completion when the sealed revision changed after the auth launch', async () => {
    const f = fixture();
    const view = await prepare(f);
    edit('Edit after capturing the return intent');
    route('/listings');
    f.at('/listings');
    view.rerender(tree(f));
    await act(async () => auth(buyer));
    f.complete();
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
    route(destination);
    view.rerender(tree(f));
    await act(async () => {});
    expect(question()).toBe('');
  });

  it('withdraws a delivered view on loss of authority and retires it across account switches', async () => {
    const f = fixture();
    const view = await prepare(f);
    await act(async () => auth(buyer));
    const completed = f.complete();
    await lifecycle('focus');
    restored();
    await act(async () => {
      f.verdict({ status: 'pending' });
      f.invalidation();
    });
    expect(question()).toBe('');
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
    f.verdict(completed);
    await lifecycle('focus');
    restored();
    await act(async () => useAuthStore.setState({ user: null }));
    expect(question()).toBe('');
    await act(async () => auth(buyer));
    restored();
    await act(async () => auth('other-account'));
    expect(question()).toBe('');
    await act(async () => auth(buyer));
    view.rerender(tree(f, 'replacement'));
    await lifecycle('focus');
    expect(question()).toBe('');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('ignores a superseded response even when the adapter transport resolves after abort', async () => {
    const f = fixture();
    const view = await prepare(f);
    route('/listings');
    f.at('/listings');
    view.rerender(tree(f));
    await act(async () => auth(buyer));
    const response = f.complete();
    let resolve!: (decision: Decision) => void;
    f.adapter.reconcile.mockImplementationOnce(() => new Promise(value => { resolve = value; }));
    await lifecycle('focus');
    const signal = f.adapter.reconcile.mock.calls.at(-1)?.[1];
    f.adapter.reconcile.mockResolvedValueOnce({ status: 'pending' });
    await lifecycle('pageshow');
    expect(signal?.aborted).toBe(true);
    await act(async () => resolve(response));
    expect(router.replace).not.toHaveBeenCalled();

    f.adapter.reconcile.mockImplementationOnce(() => new Promise(value => { resolve = value; }));
    await lifecycle('focus');
    route('/listings/beta');
    view.rerender(tree(f));
    await act(async () => resolve(response));
    expect(router.replace).not.toHaveBeenCalled();
    expect(question()).toBe('');
  });

  it.each(['pending', 'interrupted', 'wrong-flow', 'expired', 'account', 'revision', 'destination', 'unsupported proof',
    'unconfirmed origin', 'invalid selection'] as const)('withholds navigation and private state for %s', async refusal => {
    const f = fixture();
    const view = await prepare(f);
    route('/dashboard');
    f.at('/dashboard');
    view.rerender(tree(f));
    await act(async () => auth(refusal === 'account' ? 'other-account' : buyer));
    const completion = f.complete();
    switch (refusal) {
      case 'pending': case 'interrupted': case 'wrong-flow':
        f.verdict({ status: refusal });
        break;
      case 'expired': f.expire(); break;
      case 'revision': f.verdict({ ...completion, intent: { ...completion.intent, revision: completion.intent.revision + 1 } }); break;
      case 'destination': f.verdict({ ...completion, intent: { ...completion.intent,
        scope: { ...completion.intent.scope, destination: '/listings/beta' } } }); break;
      case 'unsupported proof': f.verdict({ ...completion, method: 'email-verification' as Completion['method'] }); break;
      case 'unconfirmed origin': f.deny(); break;
      case 'invalid selection': f.verdict({ ...completion, intent: { ...completion.intent, selection: { kind: 'turn', ordinal: 99 } } }); break;
    }
    await lifecycle('focus');
    expect(router.replace).not.toHaveBeenCalled();
    route(destination);
    view.rerender(tree(f));
    await act(async () => {});
    expect(question()).toBe('');
    expect(screen.queryByRole('list', { name: 'Private listing Q&A' })).toBeNull();
  });

  it('retires the delivered completion on an unrelated visit even if the same listing opens again', async () => {
    const f = fixture();
    const view = await prepare(f);
    await act(async () => auth(buyer));
    f.complete();
    await lifecycle('focus');
    restored();
    route('/requests/new');
    view.rerender(tree(f));
    await lifecycle('focus');
    expect(screen.getByText('/requests/new')).toBeTruthy();
    route(destination);
    view.rerender(tree(f));
    await lifecycle('focus');
    expect(question()).toBe('');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('leaves the ordinary listing and login surfaces available without an adapter', () => {
    const view = render(tree());
    edit('Ordinary draft');
    expect(question()).toBe('Ordinary draft');
    route('/login');
    view.rerender(tree());
    expect(screen.getByText('/login')).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
  });
});
