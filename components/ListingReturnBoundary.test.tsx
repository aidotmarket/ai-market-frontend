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
import type { CheckpointOptions } from '@/lib/continuity/checkpoint';
import { createHttpListingAdmissionProvider, createListingAdmissionProvider,
  type ListingAdmissionDependencies } from '@/lib/continuity/listing-admission';
import type { ListingAdmission, ListingReturnIntent } from '@/lib/continuity/listing';
import { anonymousAllAIResources } from '@/lib/i18n/anonymous-allai';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import type { ListingReturnAdapter } from './ListingReturnBoundary';
import { SupportPrivateBoundary } from './SupportPrivateBoundary';

const router = vi.hoisted(() => ({ replace: vi.fn(), link: vi.fn() }));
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

it('revalidates an immediate anonymous document replacement before the widget paints or accepts edits', async () => {
  const f = fixture();
  const listingId = '01234567-aaaa-bbbb-cccc-0123456789ab';
  const apiOrigin = 'https://api.example.test';
  const scope = { kind: 'listing', resourceId: listingId, destination, visitId: 'aa'.repeat(32), generation: '1',
    flowId: '01234567-abcd-4abc-8abc-0123456789ab' };
  const authorization = {
    status: 'active', scope, accountId: null, credential: 'bb'.repeat(32), sessionGeneration: '1',
    startedAt: 100_000, expiresAt: 160_000, minimumRevision: 0,
  };
  const key = Array(32).fill(11);
  const response = (endpoint: string, body?: object) => {
    const result = new Response(body ? JSON.stringify(body) : null, { status: body ? 200 : 204, headers: {
      'Cache-Control': 'no-store', ...(body && { 'Content-Type': 'application/json' }),
    } });
    Object.defineProperty(result, 'url', { value: apiOrigin + '/listing-continuity/' + endpoint });
    return result;
  };
  const pending = deferred<Response>();
  const stream = vi.fn<ListingAdmissionDependencies['stream']>();
  const started = performance.now();
  const serverTime = () => 100_500 + Math.ceil(performance.now() - started);
  const fetcher = vi.fn<(url: string) => Promise<Response>>(async url => {
    switch (url.split('/').at(-1)) {
      case 'clock': return response('clock', { serverTime: serverTime() });
      case 'visit': return response('visit');
      case 'checkpoint': return response('checkpoint', { operation: 'start', authorization, key });
      case 'revalidate': return response('revalidate', { authorization, serverTime: serverTime() });
      case 'restore': return pending.promise;
      default: throw new Error('Unexpected mocked route');
    }
  });
  const makeDocument = () => {
    const current = document.implementation.createHTMLDocument();
    const win = Object.assign(new EventTarget(), {
      document: current, location: window.location, fetch: fetcher, performance, Date, crypto, sessionStorage,
      localStorage, navigator: { locks: { request: (_name: string, work: () => Promise<unknown>) => work() } },
    });
    Object.defineProperties(current, { defaultView: { value: win }, visibilityState: { value: 'visible' } });
    const provider = createHttpListingAdmissionProvider(current, {
      deployment: { apiOrigin, marketplaceOrigin: location.origin, clock: {
        maxRoundTripMs: 2000, maxSampleAgeMs: 30_000, maxWallDivergenceMs: 20,
        maxElapsedErrorMs: 1, maxElapsedDriftPpm: 100, maxServerSkewMs: 2,
      } },
      canStart: () => true, canRestore: () => true, isCurrent: () => true, subscribe: () => () => {},
      abandon: async () => {}, stream,
    });
    return { win, provider };
  };
  const original = makeDocument();
  const replacement = makeDocument();
  const listing = ({ provider }: ReturnType<typeof makeDocument>) => <StrictMode>
    <SupportPrivateBoundary listingReturnAdapter={f.adapter} listingAdmissionProvider={provider}>
      <ListingInquiry listingId={listingId} listingSlug="alpha" listingTitle="Fixture" showSample={false} schemaHref="#listing-schema" />
    </SupportPrivateBoundary>
  </StrictMode>;
  try {
    const view = render(listing(original));
    await screen.findByRole('textbox', { name: 'Your question' });
    edit(first);
    await screen.findByRole('button', { name: 'Ask allAI' });
    edit(independent);
    view.unmount();
    render(listing(replacement));
    const textarea = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your question' });
    expect(textarea.value).toBe('');
    expect(textarea.readOnly).toBe(true);
    expect(fetcher.mock.calls.map(([url]) => url.split('/').at(-1))).toEqual([
      'clock', 'visit', 'checkpoint', 'revalidate', 'restore',
    ]);
    await act(async () => { pending.resolve(response('restore', { operation: 'restore', authorization, serverTime: serverTime(), key })); });
    expect(question()).toBe(independent);
    expect(textarea.readOnly).toBe(false);
    expect(screen.queryByRole('button', { name: copy.sendSeller })).toBeNull();
    expect(stream).not.toHaveBeenCalled();
    expect(f.adapter.prepare).not.toHaveBeenCalled();
  } finally {
    await lifecycle('pagehide', original.win);
    await lifecycle('pagehide', replacement.win);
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
