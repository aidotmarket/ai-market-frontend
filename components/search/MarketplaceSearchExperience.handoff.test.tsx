// @vitest-environment jsdom

import { QueryClient, QueryClientProvider, dehydrate, onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import { api, refreshAccessToken } from '@/api/client';
import SearchPage from '@/app/search/page';
import { advanceAuthSessionOwner, authSessionOwner, installAuthSessionOwnerSignals } from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import { MarketplaceSearchExperience } from './MarketplaceSearchExperience';

const navigation = vi.hoisted(() => ({ params: new URLSearchParams(), push: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/search',
  useSearchParams: () => navigation.params,
  useRouter: () => ({ push: navigation.push, replace: navigation.replace }),
}));

const query = 'Historical seagrass hyperspectral gauges';
const otherQuery = 'Historical saltmarsh hyperspectral gauges';
const accepted = 'Synthetic accepted description for two licensed observation tables.';
const buyer = '00000000-0000-4000-8000-000000000001';
const otherBuyer = '00000000-0000-4000-8000-000000000002';
const draftId = '00000000-0000-4000-8000-000000000003';
const decision = '00000000-0000-4000-8000-000000000004';
const proof = 'synthetic_wire_proof_never_persist';
const version = 'buyer_request_handoff_v1';
const offerButton = () => screen.queryByRole('button', { name: 'Use search text in draft' });
const retryButton = () => screen.queryByRole('button', { name: 'Retry draft save' });
const requestFormLink = () => screen.getByRole('link', { name: 'Post a data request' }).getAttribute('href');
const listLink = () => screen.getByRole('link', { name: 'View my data requests' });

function token(id: string, sessionId = 'synthetic-session', lifetime = 3600) {
  const claims = { sub: id, session_id: sessionId, type: 'access',
    exp: Math.floor(Date.now() / 1000) + lifetime };
  return `fixture.${btoa(JSON.stringify(claims))}.unsigned`;
}

function signIn(id: string, value = token(id)) {
  useAuthStore.setState({ user: { id } as User, token: value, hydrated: true, isLoading: false, isAuthenticated: true });
}

class FixtureChannel {
  static open = new Set<FixtureChannel>();
  onmessage?: (message: { data: unknown }) => void;
  onmessageerror?: () => void;

  constructor(readonly name: string) { FixtureChannel.open.add(this); }
  postMessage(data: unknown) {
    for (const channel of FixtureChannel.open) {
      if (channel !== this && channel.name === this.name) channel.onmessage?.({ data });
    }
  }
  close() { FixtureChannel.open.delete(this); }
}

function zero(q = query) {
  return { query: q, results: [], total: 0, match_state: 'no_matches',
    has_more: false, fallback: null, fallback_reason: null, hint: 'no_results_try_other_words',
    facets: { categories: {}, price: { min: 0, max: 0, avg: 0 } } };
}
function qualified(q = query, expires_at = Math.floor(Date.now() / 1000) + 300) {
  return { ...zero(q), search_assessment: { version: 'confidence_v1', status: 'evaluated', confidence: 'none',
    reason: 'zero_results', page_state: 'empty_first', completion: 'complete', issues: [], filtered_scope: false },
    buyer_request_handoff: { version, decision_id: decision, proof, expires_at } };
}
function reviewOnlyHit(q: string) {
  return { ...zero(q), results: [{ id: draftId, slug: 'public-reviewed-dataset',
    presentation_version: 'seller-listing-review-v3-authority-vector-v1', public_fields: {},
    rendered_html: '<p>Synthetic reviewed listing</p>' }], total: 1, match_state: 'direct_matches' };
}
function saved(body = {}) {
  return Response.json({ id: draftId, buyer_id: buyer, status: 'draft', description: accepted, ...body }, { status: 201 });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function reportTransitions(scenario: string, counts: Record<string, number>) {
  if (process.env.BUYER_HANDOFF_FIXTURE_EVIDENCE === '1') console.info(scenario, JSON.stringify(counts));
}

let originalAdapter: typeof api.defaults.adapter;
let originalGlobalAdapter: typeof axios.defaults.adapter;
function mount(options: {
  ordinary?: (q: string) => unknown | Promise<unknown>;
  admitted?: (q: string) => unknown | Promise<unknown>;
  save?: (attempt: number) => Response | Promise<Response>;
  refresh?: () => Response | Promise<Response>;
  production?: Awaited<ReturnType<typeof SearchPage>>;
  initial?: URLSearchParams;
  retry?: number;
} = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: options.retry ?? false } } });
  const ordinary: Request[] = [];
  const opted: Array<{ url: URL; init?: RequestInit }> = [];
  const posts: Array<{ request: Request; body: string }> = [];
  const unexpected: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: Request | string, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.pathname === '/api/v1/search/facets') return Response.json({ categories: {} });
    if (url.pathname === '/api/v1/listings/') return Response.json([]);
    if (url.pathname === '/api/v1/auth/refresh' && options.refresh) return options.refresh();
    if (url.pathname === '/api/v1/auth/me') return Response.json({ id: buyer });
    if (url.pathname === '/api/v1/auth/logout') return new Response(null, { status: 204 });
    if (url.pathname === '/api/v1/search/listings') {
      const q = url.searchParams.get('q')!;
      if (url.searchParams.has('output_version')) {
        opted.push({ url, init });
        const result = await (options.admitted?.(q) ?? qualified(q));
        return result instanceof Response ? result : Response.json(result);
      }
      ordinary.push(input as Request);
      const result = await (options.ordinary?.(q) ?? zero(q));
      return result instanceof Response ? result : Response.json(result);
    }
    if (url.pathname === '/api/v1/data-requests' && typeof input !== 'string' && input.method === 'POST') {
      posts.push({ request: input, body: await input.text() });
      return options.save?.(posts.length) ?? saved();
    }
    unexpected.push(url.pathname);
    throw new Error('Unconfigured fixture route');
  }));
  navigation.params = options.initial ?? new URLSearchParams({ q: query });
  const element = () => (
    <QueryClientProvider client={client}>
      {options.production ?? <MarketplaceSearchExperience mode="search" handoffProfile="confidence_v1" />}
    </QueryClientProvider>
  );
  const view = render(element());
  function navigate(url: string) {
    const params = new URL(url, 'https://fixture.invalid').searchParams;
    if (params.toString() === navigation.params.toString()) return;
    navigation.params = params;
    view.rerender(element());
  }
  navigation.push.mockImplementation(navigate);
  navigation.replace.mockImplementation(navigate);
  return { client, ordinary, opted, posts, unexpected, navigate, view, element };
}

async function search(q = query) {
  const box = screen.getByRole('searchbox');
  if ((box as HTMLInputElement).value !== q) fireEvent.change(box, { target: { value: q } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
}
async function openDraft() {
  fireEvent.click(await screen.findByRole('button', { name: 'Use search text in draft' }));
  return screen.getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;
}
async function submitDraft() {
  const editor = await openDraft();
  fireEvent.change(editor, { target: { value: accepted } });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
}
const restored = () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));

beforeEach(() => {
  originalAdapter = api.defaults.adapter;
  originalGlobalAdapter = axios.defaults.adapter;
  api.defaults.adapter = 'fetch';
  axios.defaults.adapter = 'fetch';
  signIn(buyer);
  vi.stubGlobal('BroadcastChannel', FixtureChannel);
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  for (const channel of FixtureChannel.open) channel.close();
  api.defaults.adapter = originalAdapter;
  axios.defaults.adapter = originalGlobalAdapter;
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ['signed in', undefined],
  ['anonymous', undefined],
  ['signed in with F08', 'es'],
] as const)('keeps the real website route dark for %s visitors, with its exact fragment link', async (audience, language) => {
  if (audience === 'anonymous') useAuthStore.setState({ isAuthenticated: false, user: null, token: null });
  const uninstallSignals = installAuthSessionOwnerSignals();
  try {
    const params = { q: query, ...(language && { listing_language: language }) };
    const production = await SearchPage({ searchParams: Promise.resolve(params) });
    const fixture = mount({ production, ordinary: qualified, initial: new URLSearchParams(params) });
    await screen.findByRole('link', { name: 'Post a data request' });
    expect(requestFormLink()).toBe(`/requests/new#q=${encodeURIComponent(query)}`);
    await search();
    expect(fixture.opted).toHaveLength(0);
    expect(fixture.posts).toHaveLength(0);
    expect(offerButton()).toBeNull();
    for (const request of fixture.ordinary) {
      const requestParams = new URL(request.url).searchParams;
      const curationEnabled = process.env.NEXT_PUBLIC_CATALOG_CURATION_V2 === 'true';
      expect(requestParams.getAll('fulfillment_type')).toEqual(
        curationEnabled ? [] : ['ai_queryable', 'file_download', 'reference'],
      );
      expect(requestParams.get('pagination')).toBe(curationEnabled ? 'cursor_v2' : null);
      expect(requestParams.get('listing_language')).toBe(language ?? null);
      expect(request.cache).toBe('no-store');
    }
    const cache = JSON.stringify(dehydrate(fixture.client));
    for (const marker of ['buyer_request_handoff', 'search_assessment', proof, decision]) expect(cache).not.toContain(marker);
  } finally { uninstallSignals(); }
});

it('requires a new search and explicit confirmation, then saves only editable accepted content and links to private review', async () => {
  const submitted = deferred<unknown>();
  const ordinary = vi.fn<(q: string) => unknown>(q => ({ ...qualified(q), suggested_action: { prefill_query: proof } }));
  const fixture = mount({ ordinary });
  await screen.findByRole('link', { name: 'Post a data request' });
  expect(offerButton()).toBeNull();
  expect(fixture.opted).toHaveLength(0);
  ordinary.mockReturnValueOnce(submitted.promise);
  await search();
  await waitFor(() => expect(fixture.ordinary).toHaveLength(2));
  expect(fixture.opted).toHaveLength(0);
  await act(async () => submitted.resolve({ ...qualified(), suggested_action: { prefill_query: proof } }));
  await screen.findByRole('button', { name: 'Use search text in draft' });
  expect(requestFormLink()).toBe(`/requests/new#q=${encodeURIComponent(query)}`);
  expect(fixture.posts).toHaveLength(0);
  const [{ url, init }] = fixture.opted;
  expect(Object.fromEntries(url.searchParams)).toEqual({ q: query, limit: '12', offset: '0', output_version: 'confidence_v1' });
  expect(init).toMatchObject({ cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error',
    headers: { Authorization: `Bearer ${useAuthStore.getState().token}` } });
  const editor = await openDraft();
  expect(editor.value).toBe(query);
  expect(fixture.posts).toHaveLength(0);
  fireEvent.change(editor, { target: { value: accepted } });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

  const review = await screen.findByRole('link', { name: 'Review your draft' });
  expect(review.getAttribute('href')).toBe(`/requests/${draftId}`);
  expect(review.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(fixture.posts).toHaveLength(1);
  expect(JSON.parse(fixture.posts[0].body)).toEqual({ version, decision_id: decision, proof, draft: { description: accepted } });
  expect(fixture.posts[0].request.cache).toBe('no-store');
  expect(fixture.posts[0].request.referrerPolicy).toBe('no-referrer');
  const sinks = [
    dehydrate(fixture.client), fixture.client.getMutationCache().getAll(),
    location.href, history.state, { ...localStorage }, { ...sessionStorage },
    navigation.push.mock.calls, navigation.replace.mock.calls, fixture.unexpected,
  ].map(value => JSON.stringify(value)).join(' ');
  for (const marker of [proof, decision, accepted, 'search_assessment', 'suggested_action']) expect(sinks).not.toContain(marker);
});

it('strips protected metadata from an unexpected ordinary search error before React Query retains it', async () => {
  const fixture = mount({
    ordinary: q => Response.json({ ...qualified(q), detail: 'Synthetic refusal' }, { status: 422 }),
  });
  await screen.findByText('Something went wrong');
  const failed = fixture.client.getQueryCache().findAll({ queryKey: ['marketplace-results'] })[0];
  const error = failed.state.error;
  if (!axios.isAxiosError(error) || !error.response) throw new Error('Expected an HTTP rejection');
  const stored = JSON.stringify(error.response.data);
  for (const marker of [proof, decision, 'buyer_request_handoff', 'search_assessment']) expect(stored).not.toContain(marker);
  expect(fixture.opted).toHaveLength(0);
});

it.each([
  ['reviewed-only hit', (q: string) => ({ ...qualified(q), ...reviewOnlyHit(q) })],
  ['unknown assessment', (q: string) => ({ ...qualified(q), search_assessment: { version: 'unknown' } })],
  ['ambiguous retrieval', (q: string) => ({ ...qualified(q), fallback: true })],
  ['suggestions', (q: string) => ({ ...qualified(q), suggested_query: 'synthetic correction' })],
  ['non-matching query', () => qualified(otherQuery)],
  ['unproved profile', zero],
  ['disabled endpoint', () => new Response(null, { status: 403 })],
  ['expired offer', (q: string) => qualified(q, Math.floor(Date.now() / 1000))],
] as const)('uses the fragment link for %s and submits nothing', async (_label, admitted) => {
  const fixture = mount({ admitted });
  await screen.findByRole('link', { name: 'Post a data request' });
  await search();
  await waitFor(() => expect(fixture.opted).toHaveLength(1));
  expect(requestFormLink()).toBe(`/requests/new#q=${encodeURIComponent(query)}`);
  expect(offerButton()).toBeNull();
  expect(fixture.posts).toHaveLength(0);
});

it('leaves deliberate none-fit on the fragment link when results are positive', async () => {
  const fixture = mount({ ordinary: q => ({ ...qualified(q), results: [{ id: draftId, slug: 'fixture-listing',
    title: 'Reviewed seagrass table', category: 'environment', price: 100 }], total: 1, match_state: 'direct_matches' }) });
  await screen.findByText('Reviewed seagrass table');
  await search();
  await waitFor(() => expect(fixture.ordinary).toHaveLength(2));
  expect(await screen.findByText('Not what you need?', { exact: false })).toBeTruthy();
  expect(requestFormLink()).toBe(`/requests/new#q=${encodeURIComponent(query)}`);
  expect(offerButton()).toBeNull();
  expect(fixture.opted).toHaveLength(0);
});

it.each(['guest', 'category', 'data_type', 'listing_language', 'unknown', 'channel unavailable'] as const)(
  'does not request a protected offer for %s', async mode => {
    const initial = new URLSearchParams({ q: query });
    if (mode === 'guest') useAuthStore.setState({ isAuthenticated: false, user: null, token: null });
    else if (mode === 'channel unavailable') vi.stubGlobal('BroadcastChannel', undefined);
    else initial.set(mode, mode === 'listing_language' ? 'es' : 'synthetic');
    const fixture = mount({ initial });
    await screen.findByRole('link', { name: 'Post a data request' });
    await search();
    expect(requestFormLink()).toBe(`/requests/new#q=${encodeURIComponent(query)}`);
    expect(fixture.opted).toHaveLength(0);
    expect(fixture.posts).toHaveLength(0);
  },
);

it('normalizes duplicate query parameters without qualifying the delayed ordinary background read', async () => {
  const background = deferred<unknown>();
  const ordinary = vi.fn<(q: string) => unknown>().mockImplementationOnce(zero).mockReturnValue(background.promise);
  const initial = new URLSearchParams([['q', query], ['q', otherQuery]]);
  const fixture = mount({ initial, ordinary });
  await screen.findByRole('link', { name: 'Post a data request' });
  await search();
  expect(navigation.params.getAll('q')).toEqual([query]);
  expect(fixture.ordinary).toHaveLength(1);

  let backgroundRead!: Promise<void>;
  act(() => { backgroundRead = fixture.client.refetchQueries({ queryKey: ['marketplace-results'], type: 'active' }); });
  await waitFor(() => expect(fixture.ordinary).toHaveLength(2));
  await act(async () => { background.resolve(zero()); await backgroundRead; });
  fixture.view.rerender(fixture.element());
  expect(requestFormLink()).toBe(`/requests/new#q=${encodeURIComponent(query)}`);
  expect(offerButton()).toBeNull();
  expect(fixture.opted).toHaveLength(0);
  expect(fixture.posts).toHaveLength(0);

  ordinary.mockImplementation(zero);
  await search();
  expect((await openDraft()).value).toBe(query);
  expect(fixture.opted).toHaveLength(1);
  expect(fixture.posts).toHaveLength(0);
});

it.each(['automatic retry', 'auth replay', 'replacement', 'cached cancellation', 'paused before request'] as const)(
  'retires the submitted attempt after %s and accepts a fresh explicit submit', async substitute => {
    const submitted = deferred<unknown>();
    const ordinary = vi.fn<(q: string) => unknown>(zero);
    // Match Providers' ordinary retry default and use TanStack's usual retry delay.
    const fixture = mount({ ordinary, retry: 1,
      refresh: () => Response.json({ access_token: token(buyer, 'synthetic-successor-session') }) });
    await screen.findByText(`No exact matches for "${query}"`);
    const filters = { queryKey: ['marketplace-results', 'semantic', query], type: 'active' as const };
    const cached = fixture.client.getQueriesData(filters)[0][1];

    if (substitute === 'paused before request') act(() => onlineManager.setOnline(false));
    else ordinary.mockReturnValueOnce(submitted.promise);
    await act(async () => search());
    expect(fixture.opted).toHaveLength(0);

    if (substitute === 'paused before request') {
      expect(fixture.client.getQueriesData(filters)[0][1]).toBe(cached);
      expect(fixture.ordinary).toHaveLength(1);
      await act(async () => { onlineManager.setOnline(true); });
      await waitFor(() => expect(fixture.ordinary).toHaveLength(2));
    } else {
      await waitFor(() => expect(fixture.ordinary).toHaveLength(2));
    }
    if (substitute === 'automatic retry' || substitute === 'auth replay') {
      const status = substitute === 'automatic retry' ? 503 : 401;
      await act(async () => submitted.resolve(new Response(null, { status })));
      await waitFor(() => expect(fixture.ordinary).toHaveLength(3), { timeout: 3_000 });
    } else if (substitute === 'replacement') {
      await act(async () => fixture.client.refetchQueries(filters));
      await act(async () => submitted.resolve(zero()));
      expect(fixture.ordinary).toHaveLength(3);
    } else if (substitute === 'cached cancellation') {
      await act(async () => fixture.client.cancelQueries(filters));
      await act(async () => submitted.resolve(zero()));
      expect(fixture.ordinary).toHaveLength(2);
    }

    await waitFor(() => expect(fixture.client.isFetching(filters)).toBe(0));
    const recovered = fixture.client.getQueriesData(filters)[0][1];
    if (substitute === 'cached cancellation') expect(recovered).toBe(cached);
    else expect(recovered).not.toBe(cached);
    expect(await screen.findByText(`No exact matches for "${query}"`)).toBeTruthy();
    expect(requestFormLink()).toBe(`/requests/new#q=${encodeURIComponent(query)}`);
    expect(offerButton()).toBeNull();
    expect(fixture.opted).toHaveLength(0);
    expect(fixture.posts).toHaveLength(0);
    reportTransitions(substitute, { ordinary: fixture.ordinary.length, offerRequests: fixture.opted.length,
      saves: fixture.posts.length });

    const before = fixture.ordinary.length;
    await search();
    expect((await openDraft()).value).toBe(query);
    expect(fixture.ordinary).toHaveLength(before + 1);
    expect(fixture.opted).toHaveLength(1);
    expect(fixture.posts).toHaveLength(0);
  },
);

it('retires a Search submit that waits for a same-owner refresh before ordinary dispatch', async () => {
  const pending = deferred<Response>();
  const refresh = vi.fn(() => pending.promise);
  const ordinary = vi.fn<(q: string) => unknown>(zero).mockImplementationOnce(q => ({
    ...zero(q), results: [{ id: draftId, slug: 'fixture-listing', title: 'Reviewed seagrass table',
      category: 'environment', price: 100 }], total: 1, match_state: 'direct_matches',
  }));
  const fixture = mount({ ordinary, refresh, retry: 1 });
  await screen.findByText('Reviewed seagrass table');
  expect(fixture.ordinary).toHaveLength(1);
  expect(screen.queryByText(`No exact matches for "${query}"`)).toBeNull();
  const owner = authSessionOwner();
  const rotatedToken = token(buyer, 'synthetic-successor-session');
  const flight = refreshAccessToken();
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());

  await act(async () => search());
  const filters = { queryKey: ['marketplace-results', 'semantic', query] };
  expect(fixture.client.isFetching(filters)).toBe(1);
  expect(fixture.ordinary).toHaveLength(1);
  expect(fixture.opted).toHaveLength(0);

  await act(async () => {
    pending.resolve(Response.json({ access_token: rotatedToken }));
    await flight;
  });
  await screen.findByText(`No exact matches for "${query}"`);
  expect(authSessionOwner()).toBe(owner);
  expect(fixture.ordinary).toHaveLength(2);
  expect(fixture.ordinary[1].headers.get('authorization')).toBe(`Bearer ${rotatedToken}`);
  expect(requestFormLink()).toBe(`/requests/new#q=${encodeURIComponent(query)}`);
  expect(offerButton()).toBeNull();
  expect(fixture.opted).toHaveLength(0);
  expect(fixture.posts).toHaveLength(0);
  reportTransitions('same-owner refresh before ordinary dispatch', { refreshes: refresh.mock.calls.length,
    ordinary: fixture.ordinary.length, offerRequests: fixture.opted.length, saves: fixture.posts.length });

  await search();
  expect((await openDraft()).value).toBe(query);
  expect(refresh).toHaveBeenCalledOnce();
  expect(fixture.ordinary).toHaveLength(3);
  expect(fixture.opted).toHaveLength(1);
  expect(fixture.posts).toHaveLength(0);
  expect(fixture.unexpected).toEqual([]);
  reportTransitions('fresh submit after same-owner refresh', { refreshes: refresh.mock.calls.length,
    ordinary: fixture.ordinary.length, offerRequests: fixture.opted.length, saves: fixture.posts.length });
});

it.each(['same query', 'changed query'] as const)(
  'requires the submitted read to succeed for a %s, even with cached and later ordinary zeros', async mode => {
    const target = mode === 'same query' ? query : otherQuery;
    const submitted = deferred<unknown>();
    const ordinary = vi.fn<(q: string) => unknown>(zero);
    const fixture = mount({ ordinary, initial: new URLSearchParams({ q: target }) });
    await screen.findByRole('link', { name: 'Post a data request' });
    if (mode === 'changed query') {
      act(() => fixture.navigate(`/search?${new URLSearchParams({ q: query })}`));
      await screen.findByRole('link', { name: 'Post a data request' });
    }
    ordinary.mockReturnValueOnce(submitted.promise);
    const before = fixture.ordinary.length;
    await search(target);
    await waitFor(() => expect(fixture.ordinary).toHaveLength(before + 1));
    expect(offerButton()).toBeNull();
    expect(fixture.opted).toHaveLength(0);
    await act(async () => submitted.resolve(new Response(null, { status: 422 })));
    await screen.findByText('Something went wrong');

    await act(async () => fixture.client.refetchQueries({ queryKey: ['marketplace-results'], type: 'active' }));
    expect(fixture.ordinary).toHaveLength(before + 2);
    await screen.findByRole('link', { name: 'Post a data request' });
    expect(offerButton()).toBeNull();
    expect(fixture.opted).toHaveLength(0);
    expect(fixture.posts).toHaveLength(0);

    await search(target);
    expect((await openDraft()).value).toBe(target);
    expect(fixture.opted).toHaveLength(1);
    expect(fixture.posts).toHaveLength(0);
  },
);

it('discards a late response from a superseded query and keeps the separate fresh offer bound to its own text', async () => {
  const late = deferred<unknown>();
  const fixture = mount({ admitted: q => q === query ? late.promise : qualified(q) });
  await screen.findByRole('link', { name: 'Post a data request' });
  await search();
  await waitFor(() => expect(fixture.opted).toHaveLength(1));
  await search(otherQuery);
  expect((await openDraft()).value).toBe(otherQuery);
  await act(async () => late.resolve(qualified()));
  expect((screen.getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement).value).toBe(otherQuery);
  expect(fixture.opted[0].init?.signal?.aborted).toBe(true);
  expect(fixture.posts).toHaveLength(0);
});

it('counts two distinct confirmations in the fixture, independent of rerenders and repeated clicks', async () => {
  const counts = { eligible: 0, offered: 0, selected: 0 };
  const fixture = mount({ admitted: q => {
    counts.eligible++;
    const result = qualified(q);
    if (q === otherQuery) result.buyer_request_handoff.decision_id = '00000000-0000-4000-8000-000000000005';
    return result;
  } });
  await screen.findByRole('link', { name: 'Post a data request' });
  for (const text of [query, otherQuery]) {
    await search(text);
    const button = await screen.findByRole('button', { name: 'Use search text in draft' });
    counts.offered += screen.getAllByRole('button', { name: 'Use search text in draft' }).length;
    fixture.view.rerender(fixture.element());
    fireEvent.click(button);
    fireEvent.click(button);
    const editors = screen.getAllByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement[];
    counts.selected += editors.length;
    expect(editors[0].value).toBe(text);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  }
  expect(counts).toEqual({ eligible: 2, offered: 2, selected: 2 });
  expect(fixture.ordinary.map(request => new URL(request.url).searchParams.get('q'))).toEqual([query, query, otherQuery]);
  expect(fixture.posts).toHaveLength(0);
  reportTransitions('explicit confirmations', { ...counts, saves: fixture.posts.length });
});

it('supersedes the ordinary first page when search is submitted during the original read', async () => {
  const first = deferred<unknown>();
  const ordinary = vi.fn<(q: string) => unknown>().mockImplementationOnce(() => first.promise).mockImplementation(zero);
  const fixture = mount({ ordinary });
  await waitFor(() => expect(fixture.ordinary).toHaveLength(1));
  await search();
  await screen.findByRole('button', { name: 'Use search text in draft' });
  await act(async () => first.resolve(reviewOnlyHit(query)));
  expect(fixture.ordinary).toHaveLength(2);
  expect(fixture.opted).toHaveLength(1);
  expect(requestFormLink()).toBe(`/requests/new#q=${encodeURIComponent(query)}`);
  expect(offerButton()).toBeTruthy();
});

it('withholds the protected offer while an edited filter is waiting to reach the URL', async () => {
  const fixture = mount();
  await screen.findByRole('link', { name: 'Post a data request' });
  fireEvent.change(screen.getByPlaceholderText('Min'), { target: { value: '55' } });
  await search();
  await waitFor(() => expect(navigation.params.get('min_price')).toBe('55'));
  expect(fixture.opted).toHaveLength(0);
  expect(offerButton()).toBeNull();
});

it('retires the protected editor on F08 navigation and leaves restored results blank', async () => {
  const fixture = mount();
  await screen.findByRole('link', { name: 'Post a data request' });
  await search();
  expect((await openDraft()).value).toBe(query);

  const unfiltered = `/search?${new URLSearchParams({ q: query })}`;
  const filtered = `${unfiltered}&listing_language=es`;
  const language = screen.getByLabelText('Original listing language') as HTMLSelectElement;
  fireEvent.change(language, { target: { value: 'es' } });
  expect(navigation.push).toHaveBeenLastCalledWith(filtered);

  for (const [url, value] of [[unfiltered, ''], [filtered, 'es']]) {
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
      fixture.navigate(url);
    });
    await screen.findByRole('link', { name: 'Post a data request' });
    expect(language.value).toBe(value);
    expect(requestFormLink()).toBe(`/requests/new#q=${encodeURIComponent(query)}`);
    expect(screen.queryByRole('textbox', { name: 'Description' })).toBeNull();
    expect(offerButton()).toBeNull();
  }
  expect(fixture.opted).toHaveLength(1);
  expect(fixture.opted[0].init?.signal?.aborted).toBe(true);
  expect(fixture.posts).toHaveLength(0);
});

it.each(['owner ABA', 'store ABA', 'cross-tab logout', 'lost channel', 'restore', 'focus loss', 'edit filter'] as const)(
  'retires a late offer on %s and never reissues on restoration', async boundary => {
    const late = deferred<unknown>();
    const fixture = mount({ admitted: () => late.promise });
    await screen.findByRole('link', { name: 'Post a data request' });
    await search();
    await waitFor(() => expect(fixture.opted).toHaveLength(1));
    act(() => {
      if (boundary === 'owner ABA') { advanceAuthSessionOwner(); signIn(otherBuyer); advanceAuthSessionOwner(); signIn(buyer); }
      if (boundary === 'store ABA') { signIn(otherBuyer); signIn(buyer); }
      if (boundary === 'restore') restored();
      if (boundary === 'focus loss') window.dispatchEvent(new Event('blur'));
      if (boundary === 'cross-tab logout') {
        const otherTab = new FixtureChannel('ai-market-auth-owner');
        otherTab.postMessage({ type: 'owner_changed' });
      }
      if (boundary === 'lost channel') [...FixtureChannel.open][0].onmessageerror?.();
      if (boundary === 'edit filter') fireEvent.change(screen.getByPlaceholderText('Min'), { target: { value: '55' } });
    });
    await act(async () => late.resolve(qualified()));
    await screen.findByRole('link', { name: 'Post a data request' });
    expect(offerButton()).toBeNull();
    expect(fixture.opted).toHaveLength(1);
    expect(fixture.opted[0].init?.signal?.aborted).toBe(true);
    expect(fixture.posts).toHaveLength(0);
  },
);

it('aborts and ignores a late offer after the actual frontend logout', async () => {
  const late = deferred<unknown>();
  const fixture = mount({ admitted: () => late.promise });
  const otherTab = new FixtureChannel('ai-market-auth-owner');
  const ownerChanged = vi.fn();
  otherTab.onmessage = ownerChanged;
  await screen.findByRole('link', { name: 'Post a data request' });
  await search();
  await waitFor(() => expect(fixture.opted).toHaveLength(1));
  await act(async () => useAuthStore.getState().logout());
  expect(useAuthStore.getState().isAuthenticated).toBe(false);
  expect(ownerChanged).toHaveBeenCalledExactlyOnceWith({ data: { type: 'owner_changed', reason: 'logout' } });
  expect(fixture.opted[0].init?.signal?.aborted).toBe(true);
  await act(async () => late.resolve(qualified()));
  await screen.findByRole('link', { name: 'Post a data request' });
  expect(requestFormLink()).toBe(`/requests/new#q=${encodeURIComponent(query)}`);
  expect(offerButton()).toBeNull();
  expect(fixture.opted).toHaveLength(1);
  expect(fixture.posts).toHaveLength(0);
  expect(fixture.unexpected).toEqual([]);
  reportTransitions('logout with late offer', { offerRequests: fixture.opted.length,
    ownerChanges: ownerChanged.mock.calls.length, visibleOffers: Number(Boolean(offerButton())), saves: fixture.posts.length });
});

it('clears confirmed content when expiry fences the editor before the timer callback', async () => {
  const clock = vi.spyOn(Date, 'now');
  const fixture = mount();
  await screen.findByRole('link', { name: 'Post a data request' });
  await search();
  const editor = await openDraft();
  fireEvent.change(editor, { target: { value: accepted } });
  clock.mockReturnValue(Date.now() + 601_000);
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(screen.queryByRole('textbox', { name: 'Description' })).toBeNull();
  expect(fixture.posts).toHaveLength(0);
});

function requestListNavigation() {
  return vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.getAttribute('href')).toBe('/dashboard/requests');
    expect(this.referrerPolicy).toBe('no-referrer');
  });
}

it('navigates once on persisted restoration after pagehide with a save acknowledgement still in flight', async () => {
  const acknowledgement = deferred<Response>();
  const fixture = mount({ save: () => acknowledgement.promise });
  const navigate = requestListNavigation();
  await screen.findByRole('link', { name: 'Post a data request' });
  await search();
  await submitDraft();
  await waitFor(() => expect(fixture.posts).toHaveLength(1));
  expect(screen.getByText('Saving draft…')).toBeTruthy();
  act(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  expect(listLink().getAttribute('href')).toBe('/dashboard/requests');
  act(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false })));
  expect(navigate).not.toHaveBeenCalled();
  act(restored);
  act(restored);
  expect(navigate).toHaveBeenCalledOnce();
  await act(async () => acknowledgement.resolve(saved()));
  await search(otherQuery);
  await waitFor(() => expect(fixture.ordinary.some(request => new URL(request.url).searchParams.get('q') === otherQuery)).toBe(true));
  await screen.findByRole('link', { name: 'Post a data request' });
  expect(screen.queryByRole('link', { name: 'Review your draft' })).toBeNull();
  expect(retryButton()).toBeNull();
  expect(fixture.posts).toHaveLength(1);
  expect(fixture.opted).toHaveLength(1);
  reportTransitions('restore with in-flight save', { offerRequests: fixture.opted.length,
    saves: fixture.posts.length, listNavigations: navigate.mock.calls.length });
});

it.each(['retry', 'recovery'] as const)('retires %s after the user follows the request list link and returns', async phase => {
  const fixture = mount({ save: () => new Response(null, { status: 503 }) });
  const navigate = requestListNavigation();
  await screen.findByRole('link', { name: 'Post a data request' });
  await search();
  await submitDraft();
  const retry = await screen.findByRole('button', { name: 'Retry draft save' });
  if (phase === 'recovery') {
    fireEvent.click(retry);
    await waitFor(() => expect(retryButton()).toBeNull());
  }
  const link = listLink();
  expect(link.getAttribute('href')).toBe('/dashboard/requests');
  expect(link.getAttribute('referrerpolicy')).toBe('no-referrer');
  document.addEventListener('click', event => event.preventDefault(), { once: true });
  fireEvent.click(link);
  act(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  act(restored);
  expect(navigate).not.toHaveBeenCalled();
  expect(screen.queryByRole('link', { name: 'View my data requests' })).toBeNull();
  expect(fixture.posts).toHaveLength(phase === 'recovery' ? 2 : 1);
  expect(fixture.opted).toHaveLength(1);
});

it('fences the save while pre-dispatch refresh is pending if the auth owner changes', async () => {
  const refresh = deferred<Response>();
  const refreshRequest = vi.fn(() => refresh.promise);
  signIn(buyer, token(buyer, 'synthetic-session', 35));
  const fixture = mount({ refresh: refreshRequest });
  await screen.findByRole('link', { name: 'Post a data request' });
  await search();
  await submitDraft();
  await waitFor(() => expect(refreshRequest).toHaveBeenCalledOnce());
  act(() => { advanceAuthSessionOwner(); signIn(otherBuyer); advanceAuthSessionOwner(); signIn(buyer); });
  await act(async () => refresh.resolve(Response.json({ access_token: token(buyer) })));
  expect(fixture.posts).toHaveLength(0);
  expect(screen.queryByRole('textbox', { name: 'Description' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'View my data requests' })).toBeNull();
  expect(offerButton()).toBeNull();
});

it('keeps the owner across normal refresh and sends one byte-identical retry with the rotated bearer', async () => {
  let committed = 0;
  let duplicate = 0;
  const initialToken = useAuthStore.getState().token;
  const rotatedToken = token(buyer, 'synthetic-successor-session');
  const refresh = vi.fn(() => Response.json({ access_token: rotatedToken }));
  const fixture = mount({ refresh, save: attempt => {
    if (attempt === 1) { committed++; return Promise.reject(new TypeError('Synthetic lost acknowledgement')); }
    duplicate++;
    return saved();
  } });
  await screen.findByRole('link', { name: 'Post a data request' });
  await search();
  await submitDraft();
  const retry = await screen.findByRole('button', { name: 'Retry draft save' });
  expect(screen.queryByRole('textbox', { name: 'Description' })).toBeNull();
  expect(fixture.posts).toHaveLength(1);
  expect(listLink().getAttribute('href')).toBe('/dashboard/requests');
  expect(fixture.posts[0].request.headers.get('authorization')).toBe(`Bearer ${initialToken}`);
  const owner = authSessionOwner();
  const otherTab = new FixtureChannel('ai-market-auth-owner');
  const ownerChanged = vi.fn();
  otherTab.onmessage = ownerChanged;
  await act(async () => useAuthStore.getState().refreshAuth());
  expect(refresh).toHaveBeenCalledOnce();
  expect(authSessionOwner()).toBe(owner);
  expect(ownerChanged).not.toHaveBeenCalled();
  expect(useAuthStore.getState().token).toBe(rotatedToken);
  fireEvent.click(retry);
  fireEvent.click(retry);
  await screen.findByRole('link', { name: 'Review your draft' });
  expect(fixture.posts).toHaveLength(2);
  expect(fixture.posts[1].request.headers.get('authorization')).toBe(`Bearer ${rotatedToken}`);
  expect(fixture.posts[0].body).toBe(fixture.posts[1].body);
  expect([committed, duplicate]).toEqual([1, 1]);
  expect(retryButton()).toBeNull();
  expect(fixture.opted).toHaveLength(1);
  expect(fixture.unexpected).toEqual([]);
  reportTransitions('explicit retry after refresh', { offerRequests: fixture.opted.length, refreshes: refresh.mock.calls.length,
    ownerChanges: ownerChanged.mock.calls.length, saves: fixture.posts.length });
});

it.each([401, 403, 409, 422])('classifies a %i as definitive without replay or reflecting private error data', async status => {
  const fixture = mount({ save: () => Response.json({ detail: accepted }, { status }) });
  await screen.findByRole('link', { name: 'Post a data request' });
  await search();
  await submitDraft();
  await screen.findByText(status === 409 ? /conflicts with an existing draft/ : /draft save was rejected/);
  if (status === 409) expect(listLink().getAttribute('href')).toBe('/dashboard/requests');
  expect(retryButton()).toBeNull();
  expect(fixture.posts).toHaveLength(1);
  expect(fixture.unexpected).toEqual([]);
  expect(document.body.textContent).not.toContain(accepted);
});

it.each(['exhausted', 'expired', 'retry refused'] as const)(
  'routes ambiguous save recovery to the owner list when %s', async boundary => {
    const fixture = mount({ save: attempt => Response.json({ detail: accepted }, {
      status: attempt === 2 && boundary === 'retry refused' ? 403 : 503,
    }) });
    await screen.findByRole('link', { name: 'Post a data request' });
    await search();
    await submitDraft();
    const retry = await screen.findByRole('button', { name: 'Retry draft save' });
    expect(fixture.posts).toHaveLength(1);
    if (boundary === 'expired') {
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + 601_000);
    }
    fireEvent.click(retry);
    await waitFor(() => expect(retryButton()).toBeNull());
    expect(listLink().getAttribute('href')).toBe('/dashboard/requests');
    expect(listLink().getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(fixture.posts).toHaveLength(boundary === 'exhausted' || boundary === 'retry refused' ? 2 : 1);
    if (fixture.posts.length === 2) expect(fixture.posts[0].body).toBe(fixture.posts[1].body);
    expect(fixture.opted).toHaveLength(1);
    expect(document.body.textContent).not.toContain(accepted);
  },
);

it.each(['same owner', 'owner lost'] as const)('handles persisted restoration from an ambiguous retry for %s', async boundary => {
  const fixture = mount({ save: () => new Response(null, { status: 503 }) });
  const navigate = requestListNavigation();
  await screen.findByRole('link', { name: 'Post a data request' });
  await search();
  await submitDraft();
  const retry = await screen.findByRole('button', { name: 'Retry draft save' });
  if (boundary === 'owner lost') {
    await act(async () => useAuthStore.getState().logout());
    act(() => signIn(otherBuyer));
  }
  act(restored);
  act(restored);
  fireEvent.click(retry);
  expect(navigate).toHaveBeenCalledTimes(boundary === 'same owner' ? 1 : 0);
  if (boundary === 'owner lost') expect(listLink().getAttribute('href')).toBe('/dashboard/requests');
  else expect(screen.queryByRole('link', { name: 'View my data requests' })).toBeNull();
  expect(retryButton()).toBeNull();
  expect(document.body.textContent).not.toContain(accepted);
  expect(fixture.posts).toHaveLength(1);
  expect(fixture.opted).toHaveLength(1);
});
