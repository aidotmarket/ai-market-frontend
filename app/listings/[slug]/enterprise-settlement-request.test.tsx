// @vitest-environment jsdom
import React from 'react';
import { createHash } from 'node:crypto';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ENTERPRISE_STORAGE_PREFIX, enterpriseSettlementCandidate, enterpriseSettlementPriceCents, type EnterpriseSettlementCandidate,
} from '@/lib/enterprise-settlement';
import { resumeAuthContinuation } from '@/lib/aim-data-continuation';
import ListingPurchasePanel from '@/components/ListingPurchasePanel';
import type { ListingVersion, User } from '@/types';

// The real auth store, shared refresh (api/client), page-session owner, attempt
// storage and sign-in pages run here. Only the network, the router and the two
// buyer lookups are replaced. Each test loads fresh application modules, so a
// second load is a real reload with fresh module state.
const mocks = vi.hoisted(() => {
  const push = vi.fn();
  const replace = vi.fn();
  return {
    push, replace, router: { push, replace }, params: new URLSearchParams(), provider: 'google',
    getMyOrders: vi.fn(), getListingOwnership: vi.fn(),
  };
});
vi.mock('next/navigation', () => ({
  useRouter: () => mocks.router,
  useSearchParams: () => mocks.params,
  usePathname: () => location.pathname,
  useParams: () => ({ provider: mocks.provider }),
}));
vi.mock('@/api/orders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/orders')>()), getMyOrders: mocks.getMyOrders,
}));
vi.mock('@/api/listings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/listings')>()), getListingOwnership: mocks.getListingOwnership,
}));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/legal/VersionedTermsCopy', () => ({ default: () => null }));
vi.mock('@/components/BuyButton', () => ({
  default: (props: { versionId?: string }) => <button type="button" data-version={props.versionId ?? ''}>Buy</button>,
}));

const FLAG = 'NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED';
const LISTING = 'a1b2c3d4-0000-4000-8000-000000000001';
const OTHER_LISTING = 'a1b2c3d4-0000-4000-8000-000000000002';
const BUYER = 'b0000000-0000-4000-8000-00000000000a';
const OTHER_BUYER = 'b0000000-0000-4000-8000-00000000000b';
const TOKEN = 'native-session';
const LISTING_PATH = '/listings/enterprise-dataset';
// The landed opt-in listing-local sign-in URL (lib/request-auth-return.ts).
const LISTING_LOGIN = `/login?redirect=${encodeURIComponent(LISTING_PATH)}&continuation=listing`;
const URL_FOR = (id: string) => `http://localhost:8000/api/v1/listings/${id}/enterprise-settlement-request`;
const REVISION = `v1.${'a'.repeat(64)}`;
const NEXT_REVISION = `v1.${'b'.repeat(64)}`;
const REVIEW = { listing_label: 'Enterprise Dataset', active_version_label: 'v3', currency: 'USD', price_cents: 1_234_567, review_revision: REVISION };
const RECEIPT = { request_id: '0f0e0d0c-0b0a-4908-8706-050403020100', reference: 'ESR-ABCDEFGHIJKLMNOP', status: 'received' };
const csrf = (token: string) => createHash('sha256').update(`aim.pending.csrf.v1\0${token}`).digest('hex');
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const LABEL = 'Request Enterprise Wire / Escrow.com';
const REFUSED = 'This account can’t send an Enterprise Wire / Escrow.com request right now.';
const INELIGIBLE = 'This listing isn’t available for an Enterprise Wire / Escrow.com request right now.';
const LOAD_ERROR = 'We couldn’t load the current details. Please try again.';
const SESSION_ERROR = 'We couldn’t confirm your session for this request. Please try again.';
const HELD = 'This tab can’t confirm this request, so it can’t be retried from here and nothing new can be sent.';
const CONFLICT = 'This request doesn’t match what we already have for it, so nothing new was sent.';
const UNCERTAIN = 'We can’t confirm whether this tab holds an earlier request for this listing, so nothing new can be sent from here.';
const UNREADABLE = 'This browser tab can’t read its saved requests right now, so nothing new can be sent from here.';
const RETAINED_RECEIPT = 'This tab couldn’t clear its saved copy of this request. If it appears again, support can confirm it was received.';
const RETAINED_STALE = 'This tab couldn’t clear the earlier attempt, so a new request can’t be started here.';
const CHANGED = 'This listing changed since you reviewed it. Nothing was recorded.';
const INVALID = 'We couldn’t submit this request. Nothing was recorded.';
const RESTORED = 'Your earlier request on this listing hasn’t been confirmed yet. Retrying sends the same request and won’t create a duplicate.';
const AMBIGUOUS = 'We couldn’t confirm whether your request was received. Retrying sends the same request and won’t create a duplicate.';
const SESSION_KEPT = 'We need to confirm your session before checking this request. Your request is kept in this tab.';
const RECOVERED = 'Your session is confirmed. Retry the same request to check it; it won’t create a duplicate.';
const SESSION_FAILED = 'We couldn’t confirm your session. Your request is kept in this tab; try again in a moment.';

type Reply = () => Promise<Response>;
const server = { get: [] as Reply[], post: [] as Reply[] };
const storageAtPost: (string | null)[] = [];
const permissionAtPost: (string | null)[] = [];
const lookupRequests: string[] = [];
// Test observation bypasses any storage refusal a case installs.
const realGetItem = Storage.prototype.getItem;
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

const json = (status: number, body?: unknown, headers: Record<string, string> = {}): Reply =>
  async () => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const networkError: Reply = async () => { throw new TypeError('Failed to fetch'); };
function held() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { reply: (() => promise) as Reply, resolve: (status: number, body: unknown) => resolve(new Response(JSON.stringify(body), { status })) };
}

const account = (id: string): User => ({
  id, email: 'buyer@example.test', first_name: 'Buyer', last_name: null, company_name: null, role: 'buyer', status: 'active',
  created_at: '2026-06-17T00:00:00Z', email_verified_at: '2026-06-17T00:00:00Z', totp_enabled: false,
  auth_methods: ['password'], primary_auth: 'password',
});
// `revocation`: holds the server's logout response (delayed revocation).
const fixture = { me: BUYER, twoFactor: false, revocation: null as Promise<void> | null };
// First-party auth endpoints on the shared Axios client.
const authAdapter = async (config: InternalAxiosRequestConfig) => {
  let data: unknown;
  switch (config.url?.split('?')[0]) {
    case '/auth/me': data = account(fixture.me); break;
    case '/auth/logout': await fixture.revocation; data = {}; break;
    case '/auth/magic-link/request': data = { message: 'Magic link requested' }; break;
    case '/auth/oauth/google/authorize':
    case '/auth/oauth/github/authorize':
      data = { nonce: 'browser-nonce', authorization_url: '#provider-redirect' }; break;
    case '/auth/magic-link/verify':
    case '/auth/oauth/google/callback':
    case '/auth/oauth/github/callback':
      data = fixture.twoFactor ? { requires_2fa: true, pre_auth_token: 'fixture-pre-auth', expires_in: 300 }
        : { access_token: 'fixture-token', token_type: 'bearer' }; break;
    case '/auth/2fa/verify': data = { access_token: 'fixture-token', token_type: 'bearer' }; break;
    case '/connector-oauth/status': data = { enabled: false }; break;
    default: throw new Error('Unexpected request ' + config.url);
  }
  return { data, status: 200, statusText: 'OK', headers: {}, config };
};

// The app-level owner signal of every loaded page (`AllAIProvider`), removed after each test.
const appSignalUninstalls: Array<() => void> = [];

async function loadModules() {
  vi.resetModules();
  const client = await import('@/api/client');
  client.api.defaults.adapter = authAdapter;
  const owner = await import('@/lib/auth-session-owner');
  // As in the application shell, the owner signal stays installed across
  // listing mounts (components/allai/AllAIContext.tsx).
  const uninstall = owner.installAuthSessionOwnerSignals();
  let installed = true;
  const uninstallAppSignals = () => { if (installed) { installed = false; uninstall(); } };
  appSignalUninstalls.push(uninstallAppSignals);
  const loaded = {
    uninstallAppSignals,
    client,
    axios: (await import('axios')).default,
    Control: (await import('@/components/EnterpriseSettlementRequest')).default,
    controlModule: await import('@/components/EnterpriseSettlementRequest'),
    useAuthStore: (await import('@/store/auth')).useAuthStore,
    owner,
    attempts: await import('@/lib/enterprise-settlement-attempts'),
    loginReturn: await import('@/lib/listing-login-return'),
  };
  vi.spyOn(loaded.loginReturn.loginNavigation, 'assign').mockImplementation(() => {});
  // No refresh reaches a network: by default the refresh endpoint is unavailable.
  if (!vi.isMockFunction(loaded.axios.post)) vi.spyOn(loaded.axios, 'post');
  vi.mocked(loaded.axios.post).mockRejectedValue(new Error('refresh unavailable'));
  return loaded;
}
let m: Awaited<ReturnType<typeof loadModules>>;

const storedEntries = () => Array.from({ length: sessionStorage.length }, (_, index) => {
  const key = sessionStorage.key(index) ?? '';
  return [key, sessionStorage.getItem(key)];
});
const storageKey = (listing = LISTING, user = BUYER) => `${ENTERPRISE_STORAGE_PREFIX}${listing}:${user}`;
const permissionKey = (listing = LISTING, user = BUYER) => `${ENTERPRISE_STORAGE_PREFIX}retry:${listing}:${user}`;
const isPermission = (key: string) => key.startsWith(`${ENTERPRISE_STORAGE_PREFIX}retry:`);
const storedAttempt = (overrides: Record<string, unknown> = {}) => ({ v: 1, listing_id: LISTING,
  idempotency_key: '3f0e0d0c-0b0a-4908-8706-050403020100', rail: 'corporate_wire', review_revision: REVISION,
  currency: 'USD', price_cents: 1_234_567, ...overrides });
const calls = (method: 'GET' | 'POST') => fetchMock.mock.calls.filter(([, init]) => init.method === method);
const postKey = (index: number) => (calls('POST')[index][1].headers as Record<string, string>)['Idempotency-Key'];
const postBody = (index: number) => JSON.parse(calls('POST')[index][1].body as string);
const control = (listingId = LISTING) => <m.Control listingId={listingId} slug="enterprise-dataset" />;
const refreshCalls = () => vi.mocked(m.axios.post).mock.calls.filter(([url]) => String(url).endsWith('/auth/refresh')).length;
const navigations = () => vi.mocked(m.loginReturn.loginNavigation.assign).mock.calls.map(([target]) => target);

function signIn(id = BUYER, token = TOKEN) {
  fixture.me = id;
  act(() => {
    m.useAuthStore.setState({ user: account(id), token, isAuthenticated: true, hydrated: true, isLoading: false, pendingTwoFactor: null });
  });
}

/**
 * A completed sign-in in this tab through the real auth store (the email-link
 * verification path), which establishes the account for its new owner
 * generation. `signIn` only installs a session state.
 */
async function completeSignIn(id = BUYER) {
  fixture.me = id;
  await act(async () => { await m.useAuthStore.getState().magicLinkVerify('link-token'); });
}

function signOut() {
  act(() => { m.useAuthStore.setState({ user: null, token: null, isAuthenticated: false, hydrated: true, isLoading: false }); });
}

/** The existing session recovery issues a new token for the same account. */
function renewSession(token = 'renewed-session') {
  vi.mocked(m.axios.post).mockResolvedValue({ data: { access_token: token } } as never);
}

const refusal = () => new AxiosError('refused', 'ERR_BAD_REQUEST', undefined, undefined,
  { status: 401, statusText: 'Unauthorized', headers: {}, config: {}, data: {} } as never);

/** The real refresh endpoint terminally refuses the session once `refuse` runs. */
function refusingRefresh() {
  let refuse!: () => void;
  const pending = new Promise<never>((_, reject) => { refuse = () => reject(refusal()); });
  pending.catch(() => {});
  vi.mocked(m.axios.post).mockReturnValue(pending);
  return {
    refuse: async () => {
      await act(async () => { refuse(); });
      // Later refreshes in the test are unavailable rather than refused again.
      vi.mocked(m.axios.post).mockRejectedValue(new Error('refresh unavailable'));
    },
  };
}

class SyntheticChannel {
  static current: SyntheticChannel | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  postMessage = vi.fn(); close = vi.fn();
  constructor() { SyntheticChannel.current = this; }
}

type OwnerSignal = 'same-tab' | 'cross-tab' | 'bfcache';
const OWNER_SIGNALS: OwnerSignal[] = ['same-tab', 'cross-tab', 'bfcache'];
function changeOwner(signal: OwnerSignal) {
  act(() => {
    if (signal === 'same-tab') m.owner.advanceAuthSessionOwner(false);
    else if (signal === 'cross-tab') SyntheticChannel.current?.onmessage?.({ data: { type: 'owner_changed' } });
    else window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
}

/** Make sessionStorage refuse some mutations; reads keep working. */
function refuseStorage({ set, remove }: { set?: (key: string) => boolean; remove?: (key: string) => boolean }) {
  const realSet = Storage.prototype.setItem;
  const realRemove = Storage.prototype.removeItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    if (set?.(key)) throw new Error('quota');
    return realSet.call(this, key, value);
  });
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key: string) {
    if (remove?.(key)) throw new Error('denied');
    return realRemove.call(this, key);
  });
}

/** Undo any storage refusal or read failure a case installed. */
function restoreStorage() {
  for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
    const fn = Storage.prototype[method];
    if (vi.isMockFunction(fn)) fn.mockRestore();
  }
}

async function openReview() {
  fireEvent.click(await screen.findByRole('button', { name: LABEL }));
  return screen.findByRole<HTMLFormElement>('form', { name: LABEL });
}

async function confirm(rail: 'Corporate wire' | 'Escrow.com' = 'Corporate wire') {
  const form = await openReview();
  fireEvent.click(within(form).getByLabelText(rail));
  fireEvent.click(within(form).getByRole('button', { name: 'Submit request' }));
}

async function expectSupportOnly(message: string) {
  expect((await screen.findByRole('alert')).textContent).toBe(message);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByRole('form')).toBeNull();
  expect(screen.getByRole('link', { name: 'contact support' }).getAttribute('href')).toBe('/support');
}

beforeEach(async () => {
  vi.resetAllMocks();
  fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
    if (!url.startsWith('http://localhost:8000/api/v1/listings/')) throw new Error(`unexpected fetch ${url}`);
    if (init.method === 'POST') {
      storageAtPost.push(realGetItem.call(sessionStorage, storageKey()));
      permissionAtPost.push(realGetItem.call(sessionStorage, permissionKey()));
    }
    const next = (init.method === 'POST' ? server.post : server.get).shift();
    if (!next) throw new Error(`unexpected ${init.method} ${url}`);
    return next();
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('BroadcastChannel', SyntheticChannel);
  SyntheticChannel.current = null;
  vi.stubEnv(FLAG, 'true');
  server.get.length = 0;
  server.post.length = 0;
  storageAtPost.length = 0;
  permissionAtPost.length = 0;
  lookupRequests.length = 0;
  fixture.me = BUYER;
  fixture.twoFactor = false;
  fixture.revocation = null;
  mocks.params = new URLSearchParams();
  mocks.provider = 'google';
  window.history.replaceState(null, '', LISTING_PATH);
  sessionStorage.clear();
  localStorage.clear();
  m = await loadModules();
  signIn();
  mocks.getListingOwnership.mockResolvedValue(false);
  mocks.getMyOrders.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  appSignalUninstalls.splice(0).forEach(uninstall => uninstall());
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
  // No identifier, key or credential ever travels in a URL.
  for (const [url] of fetchMock.mock.calls) expect(url).not.toMatch(/[?#]/);
});

describe('display gate', () => {
  // Production public listing shape (backend ListingPublicResponse): no pricing currency,
  // explicit booleans for approval and free access, licence status only with licences on.
  const eligible = {
    id: LISTING, pricing: { price: 10000, pricing_type: 'one_time', subscription_price_monthly: null }, purchasable: true,
    purchase_hold_reason: null, license_status: 'bound' as const, fulfillment_type: 'file_download',
    is_accessible_for_free: false, buyer_approval_required: false, free: false, public_reference: null,
  };

  it('is default-off: no candidate, no control, no lookups, no requests and no storage', async () => {
    // Without the application shell's signal, so the control is seen to open none.
    m.uninstallAppSignals();
    SyntheticChannel.current = null;
    for (const value of [undefined, 'false', '1', 'TRUE']) {
      vi.stubEnv(FLAG, value);
      expect(enterpriseSettlementCandidate(eligible, {})).toBe(false);
      sessionStorage.setItem(storageKey(), 'unrelated');
      const { container, unmount } = render(control());
      await act(async () => {});
      act(() => { m.owner.advanceAuthSessionOwner(false); });
      await act(async () => {});
      expect(container.innerHTML).toBe('');
      unmount();
      // The auth lifecycle hooks are inert while off.
      m.attempts.clearEnterpriseAttempts();
      m.attempts.retireEnterpriseAttempts(null, OTHER_BUYER);
      await act(async () => { await m.useAuthStore.getState().logout(); });
      signIn(OTHER_BUYER, 'other-session');
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.getListingOwnership).not.toHaveBeenCalled();
    expect(mocks.getMyOrders).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(storageKey())).toBe('unrelated');
    expect(SyntheticChannel.current).toBeNull();
    expect(refreshCalls()).toBe(0);
  });

  it('accepts exactly $10,000.00 one-time USD and rejects every boundary below or beside it', () => {
    expect(enterpriseSettlementCandidate(eligible, {})).toBe(true);
    expect(enterpriseSettlementCandidate({ ...eligible, pricing: { price: 12345.67, pricing_type: 'one_time', currency: 'USD' } }, {})).toBe(true);
    for (const price of [0, 9999.99, 9999.999, 10000.001, Number.NaN, Infinity, -10000, 1e13]) {
      expect(enterpriseSettlementCandidate({ ...eligible, pricing: { price, pricing_type: 'one_time' } }, {})).toBe(false);
    }
    // Whole cents at any valid size, through the upper bound, by exact cent round-trip.
    for (const [price, cents] of [[10000.01, 1_000_001], [134217728.02, 13_421_772_802], [21474836.47, 2_147_483_647],
      [9999999999.99, 999_999_999_999]] as const) {
      expect(enterpriseSettlementPriceCents(price)).toBe(cents);
      expect(enterpriseSettlementCandidate({ ...eligible, pricing: { price, pricing_type: 'one_time' } }, {})).toBe(true);
    }
    // Genuine sub-cent amounts at every size, and anything above the bound.
    for (const price of [10000.005, 134217728.025, 134217728.021, 9999999999.995, 10000000000, 10000000000.01]) {
      expect(enterpriseSettlementPriceCents(price)).toBeNull();
      expect(enterpriseSettlementCandidate({ ...eligible, pricing: { price, pricing_type: 'one_time' } }, {})).toBe(false);
    }
    for (const pricing_type of ['subscription', 'both', 'free', '']) {
      expect(enterpriseSettlementCandidate({ ...eligible, pricing: { price: 10000, pricing_type } }, {})).toBe(false);
    }
    expect(enterpriseSettlementCandidate({ ...eligible, pricing: { price: 10000, pricing_type: 'one_time', currency: 'EUR' } }, {})).toBe(false);
    expect(enterpriseSettlementCandidate({ ...eligible, pricing: null }, {})).toBe(false);
  });

  it('keeps hold parity with the purchase panel and excludes approval, covered, free, synthetic and reference inventory', () => {
    const excluded: Array<[Record<string, unknown>, { disabledReason?: string; syntheticTraffic?: boolean }]> = [
      [{ purchase_hold_reason: 'listing_publication_unavailable' }, {}],
      [{ purchase_hold_reason: 'workspace_sales_paused' }, {}],
      [{ license_status: 'pending_seller_terms' }, {}],
      [{ purchasable: false }, {}],
      [{ purchasable: undefined }, {}],
      [{ approved_presentation: { presentation_version: 'x' }, purchasable: false }, {}],
      [{}, { disabledReason: 'The current licence could not be verified.' }],
      [{}, { syntheticTraffic: true }],
      [{ public_fields: { price: '10000.00' } }, {}],
      [{ buyer_approval_required: true }, {}],
      [{ approval_required: true }, {}],
      [{ is_accessible_for_free: true }, {}],
      [{ fulfillment_type: 'reference' }, {}],
      [{ fulfillment_type: 'unknown_kind' }, {}],
      [{ public_reference: { url: 'https://example.test' } }, {}],
      [{ generated_sample: { label: 'SAMPLE', display_only: true }, purchase_hold_reason: 'generated_sample_display_only' }, {}],
      [{ id: 'listing-1' }, {}],
    ];
    for (const [overrides, context] of excluded) {
      expect(enterpriseSettlementCandidate({ ...eligible, ...overrides } as unknown as EnterpriseSettlementCandidate, context)).toBe(false);
    }
  });

  it('fails closed on missing or malformed production evidence and unsupported fulfilment', () => {
    const { license_status: _licence, ...licencesOff } = eligible;
    expect(enterpriseSettlementCandidate(licencesOff, {})).toBe(true);
    const excluded: Record<string, unknown>[] = [
      // The deployed admission accepts only file_download and ai_queryable.
      { fulfillment_type: 'pipeline_invocation' }, { fulfillment_type: 'model_access' }, { fulfillment_type: undefined },
      { pricing: { price: '10000', pricing_type: 'one_time' } }, { pricing: { price: 10000, pricing_type: 'one_time', currency: 'usd' } },
      { pricing: { pricing_type: 'one_time' } }, { pricing: 'one_time' },
      { buyer_approval_required: undefined }, { buyer_approval_required: 'false' }, { buyer_approval_required: null },
      { approval_required: false },
      { free: true }, { free: undefined }, { is_accessible_for_free: undefined }, { is_accessible_for_free: 'false' },
      { license_status: null }, { license_status: 'unbound' },
      { purchase_hold_reason: undefined }, { purchase_hold_reason: '' }, { purchasable: 'true' },
      { is_test: true }, { is_test: 'false' }, { seller_is_test: true },
    ];
    for (const overrides of excluded) {
      expect(enterpriseSettlementCandidate({ ...eligible, ...overrides } as unknown as EnterpriseSettlementCandidate, {})).toBe(false);
    }
    expect(enterpriseSettlementCandidate({ ...eligible, is_test: false } as EnterpriseSettlementCandidate, {})).toBe(true);
    expect(enterpriseSettlementCandidate({ ...eligible, fulfillment_type: 'ai_queryable' }, {})).toBe(true);
  });

  it('waits for auth hydration and the signed-in account before any lookup or control', async () => {
    act(() => { m.useAuthStore.setState({ hydrated: false }); });
    const { container } = render(control());
    act(() => { m.useAuthStore.setState({ hydrated: true, isLoading: true }); });
    // A session whose account has not loaded yet.
    act(() => { m.useAuthStore.setState({ isLoading: false, user: null }); });
    await act(async () => {});
    expect(container.innerHTML).toBe('');
    expect(mocks.getListingOwnership).not.toHaveBeenCalled();
    signIn();
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['the seller', () => mocks.getListingOwnership.mockResolvedValue(true)],
    ['a failed ownership lookup', () => mocks.getListingOwnership.mockRejectedValue(new Error('down'))],
    ['a failed order lookup', () => mocks.getMyOrders.mockRejectedValue(new Error('down'))],
    ['an active order', () => mocks.getMyOrders.mockResolvedValue([{ listing_id: LISTING, status: 'pending_fulfillment' }])],
    ['a legacy fulfilled order', () => mocks.getMyOrders.mockResolvedValue([{ listing_id: LISTING, status: 'fulfilled' }])],
    ['a payment_failed order', () => mocks.getMyOrders.mockResolvedValue([{ listing_id: LISTING.toUpperCase(), status: 'payment_failed' }])],
  ])('fails closed for %s', async (_name, arrange) => {
    arrange();
    const { container } = render(control());
    await act(async () => {});
    expect(container.innerHTML).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stays available beside cancelled and refunded orders', async () => {
    mocks.getMyOrders.mockResolvedValue([{ listing_id: LISTING, status: 'cancelled' }, { listing_id: LISTING, status: 'refunded' }]);
    render(control());
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    expect(mocks.getListingOwnership).toHaveBeenCalledExactlyOnceWith(LISTING, { strict: true });
    expect(mocks.getMyOrders).toHaveBeenCalledExactlyOnceWith({ limit: 100, offset: 0 });
  });

  const unrelatedPage = () => Array.from({ length: 100 }, () => ({ listing_id: OTHER_LISTING, status: 'completed' }));

  it('reads every order page before offering a request', async () => {
    mocks.getMyOrders.mockResolvedValueOnce(unrelatedPage()).mockResolvedValueOnce([{ listing_id: OTHER_LISTING, status: 'paid' }]);
    render(control());
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    expect(mocks.getMyOrders.mock.calls).toEqual([[{ limit: 100, offset: 0 }], [{ limit: 100, offset: 100 }]]);
  });

  it('fails closed for a blocking order on a later page', async () => {
    mocks.getMyOrders.mockResolvedValueOnce(unrelatedPage()).mockResolvedValueOnce([{ listing_id: LISTING, status: 'completed' }]);
    const { container } = render(control());
    await waitFor(() => expect(mocks.getMyOrders).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(container.innerHTML).toBe('');
  });

  it('fails closed when the order history exceeds the lookup bound', async () => {
    mocks.getMyOrders.mockImplementation(async () => unrelatedPage());
    const { container } = render(control());
    await waitFor(() => expect(mocks.getMyOrders).toHaveBeenCalledTimes(20));
    await act(async () => {});
    expect(mocks.getMyOrders).toHaveBeenCalledTimes(20);
    expect(container.innerHTML).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['a missing listing id', [{ status: 'cancelled' }]],
    ['a non-UUID listing id', [{ listing_id: 'listing-1', status: 'cancelled' }]],
    ['a missing status', [{ listing_id: OTHER_LISTING }]],
    ['a non-string status', [{ listing_id: OTHER_LISTING, status: 3 }]],
    ['a non-array reply', { items: [] }],
    ['an oversized page', [...Array.from({ length: 100 }, () => ({ listing_id: OTHER_LISTING, status: 'cancelled' })), { listing_id: OTHER_LISTING, status: 'cancelled' }]],
  ])('fails closed for malformed order evidence (%s)', async (_name, reply) => {
    mocks.getMyOrders.mockResolvedValue(reply);
    const { container } = render(control());
    await waitFor(() => expect(mocks.getMyOrders).toHaveBeenCalled());
    await act(async () => {});
    expect(container.innerHTML).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty object', {}], ['a string flag', { is_owner: 'false' }], ['a null flag', { is_owner: null }],
    ['a numeric flag', { is_owner: 0 }], ['a null payload', null], ['an array payload', [false]],
  ])('strict ownership rejects %s while default callers keep their contract', async (_name, data) => {
    const { getListingOwnership } = await vi.importActual<typeof import('@/api/listings')>('@/api/listings');
    const get = vi.spyOn(m.client.api, 'get').mockResolvedValue({ data } as never);
    await expect(getListingOwnership(LISTING, { strict: true })).rejects.toThrow('Malformed listing ownership response');
    await expect(getListingOwnership(LISTING)).resolves.toBe(false);
    expect(get).toHaveBeenCalledWith(`/listings/${LISTING}/ownership`, { adapter: 'fetch', fetchOptions: { cache: 'no-store' } });
  });

  it('strict ownership returns only an explicit boolean', async () => {
    const { getListingOwnership } = await vi.importActual<typeof import('@/api/listings')>('@/api/listings');
    vi.spyOn(m.client.api, 'get').mockResolvedValueOnce({ data: { is_owner: false } } as never)
      .mockResolvedValueOnce({ data: { is_owner: true } } as never);
    await expect(getListingOwnership(LISTING, { strict: true })).resolves.toBe(false);
    await expect(getListingOwnership(LISTING, { strict: true })).resolves.toBe(true);
  });

  it('hides the entry when the strict ownership lookup rejects a malformed reply', async () => {
    mocks.getListingOwnership.mockRejectedValue(new Error('Malformed listing ownership response'));
    const { container } = render(control());
    await waitFor(() => expect(mocks.getListingOwnership).toHaveBeenCalledWith(LISTING, { strict: true }));
    await act(async () => {});
    expect(container.innerHTML).toBe('');
    expect(mocks.getMyOrders).not.toHaveBeenCalled();
  });
});

describe('server boundary', () => {
  const read = (file: string) => readFileSync(file, 'utf8');
  const resolveModule = (from: string, specifier: string) => {
    const base = specifier.startsWith('@/') ? specifier.slice(2) : normalize(join(dirname(from), specifier));
    return [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find(candidate => existsSync(candidate));
  };

  it('lets the async page call the display gate only through a server-safe module with no client graph', () => {
    const page = read('app/listings/[slug]/page.tsx');
    const clientImports = [...page.matchAll(/^import\s+([^;\n]+?)\s+from\s+'@\/components\/EnterpriseSettlementRequest';$/gm)].map(match => match[1]);
    expect(clientImports).toEqual(['EnterpriseSettlementRequest']);
    expect(page).toMatch(/^import \{ enterpriseSettlementCandidate \} from '@\/lib\/enterprise-settlement';$/m);
    expect(Object.keys(m.controlModule).sort()).toEqual(['ENTERPRISE_PREFERENCE_COPY', 'ENTERPRISE_REQUEST_LABEL', 'default']);
    expect(m.controlModule.ENTERPRISE_REQUEST_LABEL).toBe(LABEL);

    // Walk every runtime import reachable from the gate; type-only imports are erased.
    const seen = new Set<string>();
    const packages = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = read(file);
      expect(source, file).not.toMatch(/^\s*['"]use client['"]/);
      for (const [, typeOnly, specifier] of source.matchAll(/^(?:import|export)\s+(type\s+)?[^;]*?\s+from\s+'([^']+)';?$/gm)) {
        if (typeOnly) continue;
        if (!specifier.startsWith('.') && !specifier.startsWith('@/')) { packages.add(specifier); continue; }
        const target = resolveModule(file, specifier);
        expect(target, `${file} -> ${specifier}`).toBeDefined();
        visit(target!);
      }
    };
    visit('lib/enterprise-settlement.ts');
    expect(packages).toEqual(new Set());
    expect([...seen].filter(file => /^(components|store|api|hooks)\//.test(file))).toEqual([]);
    expect(seen.has('lib/enterprise-settlement.ts') && seen.has('lib/listingAvailability.ts') && seen.has('lib/generatedSample.ts')).toBe(true);
  });
});

describe('review and confirmation', () => {
  it('sends a signed-out viewer to the landed listing-local sign-in and never submits after returning', async () => {
    signOut();
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: LABEL }));
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith(LISTING_LOGIN);
    expect(mocks.getListingOwnership).not.toHaveBeenCalled();
    signIn();
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it('reviews with the native session and posts only after an explicit preference and confirmation', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(201, RECEIPT));
    render(control());
    const form = await openReview();
    const [url, init] = calls('GET')[0];
    expect(url).toBe(URL_FOR(LISTING));
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store', credentials: 'include',
      headers: { Authorization: `Bearer ${TOKEN}`, 'X-CSRF-Token': csrf(TOKEN) } });
    expect(within(form).getByText('Enterprise Dataset')).toBeTruthy();
    expect(within(form).getByText('v3')).toBeTruthy();
    expect(within(form).getByText('$12,345.67 USD')).toBeTruthy();
    expect(within(form).getByText('Ask ai.market to review this payment preference. Submitting records your interest. ai.market will handle any follow-up through its mediated process.')).toBeTruthy();
    expect(within(form).getByLabelText('Corporate wire')).toBeTruthy();
    expect(within(form).queryByRole('textbox')).toBeNull();
    const submit = within(form).getByRole<HTMLButtonElement>('button', { name: 'Submit request' });
    expect(submit.disabled).toBe(true);
    fireEvent.click(within(form).getByLabelText('Escrow.com'));
    expect(calls('POST')).toHaveLength(0);
    fireEvent.click(submit);
    const status = await screen.findByText('Request received');
    expect(status.closest('[role="status"]')?.textContent).toBe('Request receivedReference: ESR-ABCDEFGHIJKLMNOP');
    expect(screen.queryByText(RECEIPT.request_id)).toBeNull();
    const [postUrl, postInit] = calls('POST')[0];
    expect(postUrl).toBe(URL_FOR(LISTING));
    expect(postInit).toMatchObject({ method: 'POST', cache: 'no-store', credentials: 'include', headers: {
      Authorization: `Bearer ${TOKEN}`, 'X-CSRF-Token': csrf(TOKEN), 'Content-Type': 'application/json',
    } });
    expect(postKey(0)).toMatch(UUID_V4);
    expect(postBody(0)).toEqual({ rail: 'escrow_com', review_revision: REVISION, currency: 'USD', price_cents: 1_234_567, confirmed: true });
    expect(sessionStorage.length).toBe(0);
    expect(refreshCalls()).toBe(0);
  });

  it('shows and posts exact cents for a high whole-cent price (134217728.02)', async () => {
    server.get.push(json(200, { ...REVIEW, active_version_label: undefined, price_cents: 13_421_772_802 }));
    server.post.push(json(201, RECEIPT));
    render(control());
    const form = await openReview();
    expect(within(form).getByText('$134,217,728.02 USD')).toBeTruthy();
    expect(within(form).queryByText('Current version')).toBeNull();
    fireEvent.click(within(form).getByLabelText('Corporate wire'));
    fireEvent.click(within(form).getByRole('button', { name: 'Submit request' }));
    await screen.findByText('Request received');
    expect(postBody(0).price_cents).toBe(13_421_772_802);
  });

  it('reviews the current active version from a historical deep link and after selector changes', async () => {
    const versions: ListingVersion[] = [
      { version_id: 'v3-id', version_label: 'v3', published_at: '2026-12-01T00:00:00Z', object_count: 1, total_size_bytes: 10, status: 'active' },
      { version_id: 'v2-id', version_label: 'v2', published_at: '2026-06-01T00:00:00Z', object_count: 1, total_size_bytes: 10, status: 'superseded' },
    ];
    server.get.push(json(200, REVIEW));
    server.post.push(json(201, RECEIPT));
    render(<>
      <ListingPurchasePanel listingId={LISTING} slug="enterprise-dataset" price={12345.67} pricingType="one_time"
        versions={versions} accessWindowDays={null} initialVersionId="v2-id" />
      {control()}
    </>);
    expect((screen.getByLabelText('Version') as HTMLSelectElement).value).toBe('v2-id');
    const form = await openReview();
    expect(within(form).getByText('Current version').nextElementSibling?.textContent).toBe('v3');
    fireEvent.change(screen.getByLabelText('Version'), { target: { value: 'v3-id' } });
    fireEvent.change(screen.getByLabelText('Version'), { target: { value: 'v2-id' } });
    expect(calls('GET')).toHaveLength(1);
    expect(calls('GET')[0][0]).toBe(URL_FOR(LISTING));
    fireEvent.click(within(form).getByLabelText('Corporate wire'));
    fireEvent.click(within(form).getByRole('button', { name: 'Submit request' }));
    await screen.findByText('Request received');
    expect(Object.keys(postBody(0)).sort()).toEqual(['confirmed', 'currency', 'price_cents', 'rail', 'review_revision']);
    expect(calls('POST')[0][0]).toBe(URL_FOR(LISTING));
  });

  it.each([
    ['extra field', { ...REVIEW, seller_email: 'x@example.test' }],
    ['non-USD', { ...REVIEW, currency: 'EUR' }],
    ['below threshold', { ...REVIEW, price_cents: 999_999 }],
    ['fractional cents', { ...REVIEW, price_cents: 1_000_000.5 }],
    ['bad revision', { ...REVIEW, review_revision: 'v2.abc' }],
    ['blank label', { ...REVIEW, listing_label: ' ' }],
  ])('refuses a malformed review (%s)', async (_name, body) => {
    server.get.push(json(200, body));
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: LABEL }));
    expect((await screen.findByRole('alert')).textContent).toBe(LOAD_ERROR);
    expect(screen.queryByRole('form')).toBeNull();
  });

  it.each([
    [404, undefined, INELIGIBLE],
    [409, { detail: 'listing_ineligible' }, INELIGIBLE],
    [401, { detail: 'first_party_session_required' }, SESSION_ERROR],
    [403, { detail: 'review_forbidden' }, REFUSED],
  ])('reports review status %s accurately', async (status, body, message) => {
    server.get.push(json(status, body));
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: LABEL }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(calls('POST')).toHaveLength(0);
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('refuses to use a credential issued to another account', async () => {
    const claims = btoa(JSON.stringify({ sub: OTHER_BUYER })).replace(/=+$/, '');
    signIn(BUYER, `header.${claims}.signature`);
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: LABEL }));
    expect(await screen.findByText(SESSION_ERROR)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    // One bounded recovery attempt that issued no new token grants nothing.
    expect(refreshCalls()).toBe(1);
  });

  it('persists the exact minimal attempt before one POST and guards rapid submits synchronously', async () => {
    const post = held();
    server.get.push(json(200, REVIEW));
    server.post.push(post.reply);
    render(control());
    const form = await openReview();
    fireEvent.click(within(form).getByLabelText('Corporate wire'));
    act(() => { form.requestSubmit(); form.requestSubmit(); form.requestSubmit(); });
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(screen.getByRole('status').textContent).toBe('Submitting request…');
    const stored = JSON.parse(storageAtPost[0] ?? 'null');
    expect(stored).toEqual({ v: 1, listing_id: LISTING, idempotency_key: postKey(0), rail: 'corporate_wire',
      review_revision: REVISION, currency: 'USD', price_cents: 1_234_567 });
    // Support only is the durable default in flight: no live retry permission.
    expect(permissionAtPost[0]).toBeNull();
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
    expect(sessionStorage.length).toBe(1);
    expect(JSON.stringify(storedEntries())).not.toMatch(/native-session|example\.test|Bearer|Enterprise Dataset/);
    expect(localStorage.length).toBe(0);
    await act(async () => post.resolve(201, RECEIPT));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(calls('POST')).toHaveLength(1);
    expect(sessionStorage.length).toBe(0);
  });

  it('sends nothing when the attempt cannot be persisted first', async () => {
    server.get.push(json(200, REVIEW));
    render(control());
    const form = await openReview();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    fireEvent.click(within(form).getByLabelText('Corporate wire'));
    fireEvent.click(within(form).getByRole('button', { name: 'Submit request' }));
    expect((await screen.findByRole('alert')).textContent).toContain('nothing was sent');
    expect(calls('POST')).toHaveLength(0);
  });
});

describe('uncertain, stale and definitive outcomes', () => {
  it.each([
    ['extra field', { ...RECEIPT, ticket_reference: 'T-1' }],
    ['bad reference', { ...RECEIPT, reference: 'ESR-abc' }],
    ['wrong status', { ...RECEIPT, status: 'queued' }],
    ['missing id', { reference: RECEIPT.reference, status: 'received' }],
  ])('never shows received for a malformed 201 receipt (%s) and keeps the attempt', async (_name, body) => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(201, body));
    render(control());
    await confirm();
    expect((await screen.findByRole('alert')).textContent).toBe(AMBIGUOUS);
    expect(screen.queryByText('Request received')).toBeNull();
    expect(sessionStorage.getItem(storageKey())).not.toBeNull();
  });

  it('recovers an ambiguous network failure after a reload by explicit same-key retry only', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(networkError);
    render(control());
    await confirm('Escrow.com');
    expect((await screen.findByRole('alert')).textContent).toBe(AMBIGUOUS);
    const key = postKey(0);
    cleanup();

    // Reload: fresh application modules, the same tab storage and account.
    m = await loadModules();
    signIn();
    render(control());
    expect((await screen.findByRole('status')).textContent).toBe(RESTORED);
    expect(screen.getByText('Escrow.com · $12,345.67 USD')).toBeTruthy();
    expect(screen.queryByRole('button', { name: LABEL })).toBeNull();
    expect(screen.getByRole('link', { name: 'contact support' }).getAttribute('href')).toBe('/support');
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
    expect(calls('GET')).toHaveLength(1);

    server.post.push(json(200, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(postKey(1)).toBe(key);
    expect(postBody(1)).toEqual(postBody(0));
    expect(calls('GET')).toHaveLength(1);
    expect(sessionStorage.length).toBe(0);
  });

  it.each([
    [429, { detail: 'rate_limited' }, { 'Retry-After': '30' }, 'Too many attempts right now. Wait a moment, then retry the same request.'],
    [503, { detail: 'intake_unavailable' }, {}, 'Requests are temporarily unavailable. Your request is kept in this tab so you can retry the same request.'],
    // Generic 404: intake shut down or visibility lost. Unconfirmed, so kept.
    [404, { detail: 'Not Found' }, {}, 'Requests aren’t available right now. If you already submitted, support can check whether it was received.'],
    [500, undefined, {}, AMBIGUOUS],
    [409, { detail: 'something_new' }, {}, AMBIGUOUS],
  ])('preserves the attempt through status %s and retries the same key', async (status, body, headers, message) => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(status, body, headers));
    render(control());
    await confirm();
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(JSON.parse(sessionStorage.getItem(storageKey()) ?? 'null')?.idempotency_key).toBe(postKey(0));
    // Ordinary ambiguity positively restores the exact retry permission.
    expect(sessionStorage.getItem(permissionKey())).toBe(postKey(0));
    server.post.push(json(201, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(postKey(1)).toBe(postKey(0));
    // Disarmed again before the retry POST.
    expect(permissionAtPost).toEqual([null, null]);
  });

  it('requires fresh review, reconfirmation and a new key after listing_changed', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(409, { detail: 'listing_changed' }));
    render(control());
    await confirm();
    expect((await screen.findByRole('alert')).textContent).toBe(`${CHANGED} Review the current details and confirm again.`);
    expect(sessionStorage.length).toBe(0);
    const firstKey = postKey(0);

    server.get.push(json(200, { ...REVIEW, price_cents: 1_500_000, review_revision: NEXT_REVISION }));
    server.post.push(json(201, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Review current details' }));
    const form = await screen.findByRole('form', { name: LABEL });
    expect(within(form).getByText('$15,000.00 USD')).toBeTruthy();
    const submit = within(form).getByRole<HTMLButtonElement>('button', { name: 'Submit request' });
    expect(submit.disabled).toBe(true);
    expect(calls('POST')).toHaveLength(1);
    fireEvent.click(within(form).getByLabelText('Corporate wire'));
    fireEvent.click(submit);
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(postKey(1)).not.toBe(firstKey);
    expect(postBody(1)).toMatchObject({ review_revision: NEXT_REVISION, price_cents: 1_500_000 });
  });

  it.each([
    ['listing_changed', 'excluded', json(409, { detail: 'listing_changed' }), `${CHANGED} Review the current details and confirm again.`],
    ['listing_changed', 'admitted', json(409, { detail: 'listing_changed' }), `${CHANGED} Review the current details and confirm again.`],
    ['listing_ineligible', 'excluded', json(409, { detail: 'listing_ineligible' }), INELIGIBLE],
  ])('keeps a restored retry’s definitive %s outcome visible when the lookups end %s, offering review only to an admitted viewer', async (_failure, lookups, reply, message) => {
    const attempt = storedAttempt();
    sessionStorage.setItem(storageKey(), JSON.stringify(attempt));
    sessionStorage.setItem(permissionKey(), attempt.idempotency_key);
    let settleOwnership!: (owner: boolean) => void;
    mocks.getListingOwnership.mockImplementation(() => new Promise<boolean>((resolve, reject) => {
      settleOwnership = owner => (lookups === 'excluded' ? reject(new Error('ownership lookup failed')) : resolve(owner));
    }));
    render(control());
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(RESTORED));
    expect(mocks.getListingOwnership).not.toHaveBeenCalled();
    server.post.push(reply);
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    // Shown while the lookups for a fresh review are still outstanding, with no action yet.
    expect(await screen.findByText(message)).toBeTruthy();
    await waitFor(() => expect(mocks.getListingOwnership).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button')).toBeNull();
    await act(async () => settleOwnership(false));
    await act(async () => {});
    expect(screen.getByText(message)).toBeTruthy();
    if (lookups === 'admitted' && message !== INELIGIBLE) {
      expect(await screen.findByRole('button', { name: 'Review current details' })).toBeTruthy();
    } else {
      expect(screen.queryByRole('button')).toBeNull();
    }
    expect(calls('POST')).toHaveLength(1);
    expect(postKey(0)).toBe(attempt.idempotency_key);
    expect(sessionStorage.length).toBe(0);
  });

  it.each([
    [409, { detail: 'listing_ineligible' }, INELIGIBLE],
    [422, { detail: 'invalid_request' }, `${INVALID} Review the current details and confirm again.`],
  ])('clears a definitively refused first attempt (%s)', async (status, body, message) => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(status, body));
    render(control());
    await confirm();
    expect(await screen.findByText(message)).toBeTruthy();
    expect(sessionStorage.length).toBe(0);
  });

  it('stops on an idempotency conflict and offers reconciliation without a retry or new submission', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(409, { detail: 'idempotency_conflict' }));
    render(control());
    await confirm();
    await expectSupportOnly(CONFLICT);
    expect(screen.getByText('Corporate wire · $12,345.67 USD')).toBeTruthy();
    // The immutable record stays for reconciliation; its retry permission is gone.
    expect(JSON.parse(sessionStorage.getItem(storageKey()) ?? 'null')).toEqual(JSON.parse(storageAtPost[0] ?? 'null'));
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
  });

  it('keeps an idempotency conflict support only across remount and reload', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(409, { detail: 'idempotency_conflict' }));
    render(control());
    await confirm();
    await expectSupportOnly(CONFLICT);
    expect(JSON.stringify(storedEntries())).not.toMatch(/native-session|example\.test|Bearer|ESR-/);
    cleanup();
    render(control());
    await expectSupportOnly(HELD);
    cleanup();
    m = await loadModules();
    signIn();
    render(control());
    await expectSupportOnly(HELD);
    expect(screen.getByText('Corporate wire · $12,345.67 USD')).toBeTruthy();
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
    expect(calls('GET')).toHaveLength(1);
  });

  it('uses a fresh key for a separate confirmed intent after a receipt', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(201, RECEIPT));
    render(control());
    await confirm();
    await screen.findByText('Request received');
    cleanup();
    server.get.push(json(200, REVIEW));
    server.post.push(json(201, { ...RECEIPT, request_id: '1f0e0d0c-0b0a-4908-8706-050403020100', reference: 'ESR-QRSTUVWXYZ234567' }));
    render(control());
    await confirm();
    expect(await screen.findByText('ESR-QRSTUVWXYZ234567')).toBeTruthy();
    expect(postKey(1)).not.toBe(postKey(0));
  });
});

describe('account and listing scope', () => {
  it('ignores a stale review after a listing switch', async () => {
    const review = held();
    server.get.push(review.reply);
    const { rerender } = render(control());
    fireEvent.click(await screen.findByRole('button', { name: LABEL }));
    rerender(control(OTHER_LISTING));
    await act(async () => review.resolve(200, REVIEW));
    expect(screen.queryByRole('form')).toBeNull();
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
  });

  it('ignores a stale receipt after an account switch and clears the previous account’s attempt', async () => {
    const post = held();
    server.get.push(json(200, REVIEW));
    server.post.push(post.reply);
    render(control());
    await confirm();
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(sessionStorage.getItem(storageKey())).not.toBeNull();
    // The real auth lifecycle drops the previous account's attempts.
    signIn(OTHER_BUYER, 'other-session');
    expect(sessionStorage.length).toBe(0);
    await act(async () => post.resolve(201, RECEIPT));
    expect(screen.queryByText('Request received')).toBeNull();
    expect(screen.queryByText(RECEIPT.reference)).toBeNull();
    expect(sessionStorage.length).toBe(0);
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
  });

  it('ignores an in-flight receipt after the page session owner changes', async () => {
    const post = held();
    server.get.push(json(200, REVIEW));
    server.post.push(post.reply);
    render(control());
    await confirm();
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    changeOwner('same-tab');
    await act(async () => post.resolve(201, RECEIPT));
    expect(screen.queryByText('Request received')).toBeNull();
    expect(sessionStorage.getItem(storageKey())).not.toBeNull();
  });

  it('clears attempts on actual logout and never restores them for another account', async () => {
    sessionStorage.setItem(storageKey(), JSON.stringify(storedAttempt()));
    render(control());
    expect(await screen.findByText('Corporate wire · $12,345.67 USD')).toBeTruthy();
    await act(async () => { await m.useAuthStore.getState().logout(); });
    expect(sessionStorage.length).toBe(0);
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    // Logout changed the page-session owner, so the next account is established
    // by one refresh issuing a new credential for that account (OTHER_BUYER).
    const otherToken = `header.${btoa(JSON.stringify({ sub: OTHER_BUYER })).replace(/=+$/, '')}.signature`;
    renewSession(otherToken);
    signIn(OTHER_BUYER, 'other-session');
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    expect(m.useAuthStore.getState()).toMatchObject({ token: otherToken, user: { id: OTHER_BUYER } });
    expect(refreshCalls()).toBe(1);
    // The new account's lookups ran only after it was established.
    expect(mocks.getListingOwnership).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Corporate wire ·|Escrow\.com ·/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull();
    expect(sessionStorage.length).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps a neutral recovery, never the previous account’s attempt, when the account after logout cannot be established', async () => {
    sessionStorage.setItem(storageKey(), JSON.stringify(storedAttempt()));
    render(control());
    expect(await screen.findByText('Corporate wire · $12,345.67 USD')).toBeTruthy();
    await act(async () => { await m.useAuthStore.getState().logout(); });
    expect(sessionStorage.length).toBe(0);
    // The refresh stays unavailable: no credential is issued for the new account.
    signIn(OTHER_BUYER, 'other-session');
    expect((await screen.findByRole('alert')).textContent).toBe(SESSION_ERROR);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'contact support' }).getAttribute('href')).toBe('/support');
    expect(screen.queryByRole('button', { name: LABEL })).toBeNull();
    expect(screen.queryByRole('form')).toBeNull();
    expect(screen.queryByText(/Corporate wire ·|Escrow\.com ·/)).toBeNull();
    expect(refreshCalls()).toBe(1);
    expect(mocks.getListingOwnership).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
    expect(navigations()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never shows another account’s stored attempt and drops it when this account signs in', async () => {
    sessionStorage.setItem(storageKey(LISTING, OTHER_BUYER), JSON.stringify(storedAttempt({ rail: 'escrow_com' })));
    render(control());
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    expect(screen.queryByText(/Escrow\.com ·/)).toBeNull();
    signOut();
    signIn();
    expect(sessionStorage.length).toBe(0);
  });
});

describe('uncertain stored intent fails closed', () => {
  it.each([
    ['a tampered key with a contact field', JSON.stringify({ ...storedAttempt(), idempotency_key: 'not-a-key', email: 'x@example.test' })],
    ['an unknown version', JSON.stringify({ ...storedAttempt(), v: 2 })],
    ['an unknown extra state', JSON.stringify({ ...storedAttempt(), state: 'closed' })],
    ['another listing’s attempt', JSON.stringify(storedAttempt({ listing_id: OTHER_LISTING }))],
    ['unparseable JSON', '{"v":1,'],
  ])('keeps %s and offers support instead of a new request', async (_name, raw) => {
    sessionStorage.setItem(storageKey(), raw);
    render(control());
    await expectSupportOnly(UNCERTAIN);
    await act(async () => {});
    expect(sessionStorage.getItem(storageKey())).toBe(raw);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats an unreadable slot as uncertain without removing or overwriting it', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const removeItem = vi.spyOn(Storage.prototype, 'removeItem');
    render(control());
    await expectSupportOnly(UNREADABLE);
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses to persist or send a confirmation when the slot becomes unreadable after review', async () => {
    server.get.push(json(200, REVIEW));
    render(control());
    const form = await openReview();
    fireEvent.click(within(form).getByLabelText('Corporate wire'));
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('transient'); });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    fireEvent.click(within(form).getByRole('button', { name: 'Submit request' }));
    await expectSupportOnly(UNREADABLE);
    expect(setItem).not.toHaveBeenCalled();
    expect(calls('POST')).toHaveLength(0);
  });

  it('never overwrites an attempt that appeared after review', async () => {
    server.get.push(json(200, REVIEW));
    render(control());
    const form = await openReview();
    const existing = JSON.stringify(storedAttempt({ rail: 'escrow_com' }));
    sessionStorage.setItem(storageKey(), existing);
    fireEvent.click(within(form).getByLabelText('Corporate wire'));
    fireEvent.click(within(form).getByRole('button', { name: 'Submit request' }));
    // Without its retry permission the found record is support only.
    await expectSupportOnly(HELD);
    expect(screen.getByText('Escrow.com · $12,345.67 USD')).toBeTruthy();
    expect(sessionStorage.getItem(storageKey())).toBe(existing);
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
    expect(calls('POST')).toHaveLength(0);
  });

  it('restores a found record with its own retry permission for an explicit retry', async () => {
    server.get.push(json(200, REVIEW));
    render(control());
    const form = await openReview();
    const existing = storedAttempt({ rail: 'escrow_com' });
    sessionStorage.setItem(storageKey(), JSON.stringify(existing));
    sessionStorage.setItem(permissionKey(), existing.idempotency_key);
    fireEvent.click(within(form).getByLabelText('Corporate wire'));
    fireEvent.click(within(form).getByRole('button', { name: 'Submit request' }));
    expect(await screen.findByText('Escrow.com · $12,345.67 USD')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry the same request' })).toBeTruthy();
    expect(calls('POST')).toHaveLength(0);
  });

  it.each([
    ['unreadable', () => sessionStorage.setItem(storageKey(), 'garbage')],
    ['missing', () => sessionStorage.removeItem(storageKey())],
  ])('stops a retry when the stored attempt became %s', async (_name, corrupt) => {
    server.get.push(json(200, REVIEW));
    server.post.push(networkError);
    render(control());
    await confirm();
    await screen.findByRole('button', { name: 'Retry the same request' });
    corrupt();
    const before = sessionStorage.getItem(storageKey());
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    await expectSupportOnly(UNCERTAIN);
    expect(calls('POST')).toHaveLength(1);
    expect(sessionStorage.getItem(storageKey())).toBe(before);
  });

  it('never reviews or mints a fresh key after a reload with only the live permission of a lost response', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(networkError);
    render(control());
    await confirm();
    await screen.findByRole('button', { name: 'Retry the same request' });
    const key = postKey(0);
    expect(sessionStorage.getItem(permissionKey())).toBe(key);
    // Only the record is lost; its live permission survives.
    sessionStorage.removeItem(storageKey());
    cleanup();
    m = await loadModules();
    signIn();
    render(control());
    await expectSupportOnly(UNCERTAIN);
    await act(async () => {});
    // The orphaned key is preserved for support; nothing new is reviewed or sent.
    expect(sessionStorage.getItem(permissionKey())).toBe(key);
    expect(sessionStorage.getItem(storageKey())).toBeNull();
    expect(calls('GET')).toHaveLength(1);
    expect(calls('POST')).toHaveLength(1);
    expect(mocks.getListingOwnership).toHaveBeenCalledTimes(1);
  });

  it('never reviews or mints a fresh key while the permission is unreadable beside an empty record, even after a reload', async () => {
    const key = storedAttempt().idempotency_key;
    sessionStorage.setItem(permissionKey(), key);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, entry: string) {
      if (isPermission(entry)) throw new Error('denied');
      return realGetItem.call(this, entry);
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const removeItem = vi.spyOn(Storage.prototype, 'removeItem');
    render(control());
    await expectSupportOnly(UNREADABLE);
    cleanup();
    m = await loadModules();
    signIn();
    render(control());
    await expectSupportOnly(UNREADABLE);
    await act(async () => {});
    // Every Enterprise attempt or permission key is untouched. The fresh-module
    // sign-in may run unrelated features' own cleanup (inquiry reply checkpoints).
    const enterpriseKeys = (mutations: readonly (readonly unknown[])[]) =>
      mutations.map(([entry]) => String(entry)).filter(entry => entry.startsWith(ENTERPRISE_STORAGE_PREFIX));
    expect(enterpriseKeys(setItem.mock.calls)).toEqual([]);
    expect(enterpriseKeys(removeItem.mock.calls)).toEqual([]);
    // The explicit original permission is unchanged and no record or key was minted.
    const enterpriseEntries = Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index) ?? '')
      .filter(entry => entry.startsWith(ENTERPRISE_STORAGE_PREFIX))
      .map(entry => [entry, realGetItem.call(sessionStorage, entry)]);
    expect(enterpriseEntries).toEqual([[permissionKey(), key]]);
    expect(realGetItem.call(sessionStorage, storageKey())).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses to confirm, and keeps the permission, when an orphaned permission appeared after review', async () => {
    server.get.push(json(200, REVIEW));
    render(control());
    const form = await openReview();
    const orphan = storedAttempt().idempotency_key;
    sessionStorage.setItem(permissionKey(), orphan);
    fireEvent.click(within(form).getByLabelText('Corporate wire'));
    fireEvent.click(within(form).getByRole('button', { name: 'Submit request' }));
    await expectSupportOnly(UNCERTAIN);
    expect(sessionStorage.getItem(permissionKey())).toBe(orphan);
    expect(sessionStorage.getItem(storageKey())).toBeNull();
    expect(calls('POST')).toHaveLength(0);
  });

  it('removes a stored attempt after its receipt only while the slot still holds that exact attempt', async () => {
    const post = held();
    server.get.push(json(200, REVIEW));
    server.post.push(post.reply);
    render(control());
    await confirm();
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    const replacement = JSON.stringify(storedAttempt({ rail: 'escrow_com' }));
    sessionStorage.setItem(storageKey(), replacement);
    await act(async () => post.resolve(201, RECEIPT));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(sessionStorage.getItem(storageKey())).toBe(replacement);
  });
});

describe('persistence failures fail closed', () => {
  /** A remount and a fresh-module reload both stay support only with no request. */
  async function expectDurablySupportOnly(original: string | null) {
    const before = { get: calls('GET').length, post: calls('POST').length };
    cleanup();
    render(control());
    await expectSupportOnly(HELD);
    await act(async () => {});
    cleanup();
    // Storage recovers across the reload; the record alone still grants nothing.
    restoreStorage();
    m = await loadModules();
    signIn();
    render(control());
    await expectSupportOnly(HELD);
    expect(screen.getByText('Corporate wire · $12,345.67 USD')).toBeTruthy();
    await act(async () => {});
    expect(realGetItem.call(sessionStorage, storageKey())).toBe(original);
    expect(calls('POST')).toHaveLength(before.post);
    expect(calls('GET')).toHaveLength(before.get);
  }

  /** A first send lost to the network leaves the exact attempt retryable; the retry then meets a conflict. */
  async function conflictOnRetry({ beforeRetry, inFlight }: { beforeRetry?: () => void; inFlight?: () => void }) {
    server.get.push(json(200, REVIEW));
    server.post.push(networkError);
    render(control());
    await confirm();
    await screen.findByRole('button', { name: 'Retry the same request' });
    const key = postKey(0);
    const original = sessionStorage.getItem(storageKey());
    expect(sessionStorage.getItem(permissionKey())).toBe(key);
    const post = held();
    server.post.push(post.reply);
    beforeRetry?.();
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    await waitFor(() => expect(calls('POST')).toHaveLength(2));
    // Disarmed in storage before the retry POST left.
    expect(permissionAtPost[1]).not.toBe(key);
    expect(postKey(1)).toBe(key);
    inFlight?.();
    await act(async () => post.resolve(409, { detail: 'idempotency_conflict' }));
    await expectSupportOnly(CONFLICT);
    return { original, key };
  }

  it('keeps a first-send conflict support only when every later mutation is refused', async () => {
    const post = held();
    server.get.push(json(200, REVIEW));
    server.post.push(post.reply);
    render(control());
    await confirm();
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    const original = sessionStorage.getItem(storageKey());
    refuseStorage({ set: () => true, remove: () => true });
    await act(async () => post.resolve(409, { detail: 'idempotency_conflict' }));
    await expectSupportOnly(CONFLICT);
    expect(realGetItem.call(sessionStorage, permissionKey())).toBeNull();
    await expectDurablySupportOnly(original);
  });

  it.each([
    ['removal is refused (withdrawn by overwrite)', { remove: isPermission }, 'withdrawn'],
    ['overwrites are refused (removed)', { set: isPermission }, null],
  ] as const)('ends retry before a retried POST when %s and keeps the conflict support only', async (_name, refusal, left) => {
    const { original } = await conflictOnRetry({ beforeRetry: () => refuseStorage(refusal) });
    expect(realGetItem.call(sessionStorage, permissionKey())).toBe(left);
    await expectDurablySupportOnly(original);
  });

  it('keeps a retried conflict support only when storage refuses everything once the POST is in flight', async () => {
    const { original } = await conflictOnRetry({ inFlight: () => refuseStorage({ set: () => true, remove: () => true }) });
    expect(realGetItem.call(sessionStorage, permissionKey())).toBeNull();
    await expectDurablySupportOnly(original);
  });

  it('keeps a conflict support only through a temporary permission read failure', async () => {
    const { original } = await conflictOnRetry({});
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
      if (isPermission(key)) throw new Error('transient');
      return realGetItem.call(this, key);
    });
    cleanup();
    render(control());
    await expectSupportOnly(HELD);
    restoreStorage();
    await expectDurablySupportOnly(original);
  });

  it('never sends a retry whose permission cannot be disarmed (removal and overwrite refused)', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(networkError);
    render(control());
    await confirm();
    await screen.findByRole('button', { name: 'Retry the same request' });
    const key = postKey(0);
    refuseStorage({ set: () => true, remove: () => true });
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    await expectSupportOnly(HELD);
    expect(screen.getByText('Corporate wire · $12,345.67 USD')).toBeTruthy();
    // A remount may offer the stored retry again, but it still never sends.
    cleanup();
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: 'Retry the same request' }));
    await expectSupportOnly(HELD);
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
    expect(realGetItem.call(sessionStorage, permissionKey())).toBe(key);
  });

  it('treats a record without its retry permission as support only after a reload', async () => {
    // An interrupted write, a withdrawn retry or a record from an earlier build.
    sessionStorage.setItem(storageKey(), JSON.stringify(storedAttempt()));
    render(control());
    await expectSupportOnly(HELD);
    expect(screen.getByText('Corporate wire · $12,345.67 USD')).toBeTruthy();
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(storageKey())).toBe(JSON.stringify(storedAttempt()));
  });

  it('treats an unreadable retry permission as support only, never as permission', async () => {
    sessionStorage.setItem(storageKey(), JSON.stringify(storedAttempt()));
    sessionStorage.setItem(permissionKey(), storedAttempt().idempotency_key);
    const realGet = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
      if (isPermission(key)) throw new Error('denied');
      return realGet.call(this, key);
    });
    render(control());
    await expectSupportOnly(HELD);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops a retry whose permission was withdrawn', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(networkError);
    render(control());
    await confirm();
    await screen.findByRole('button', { name: 'Retry the same request' });
    sessionStorage.removeItem(permissionKey());
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    await expectSupportOnly(HELD);
    expect(calls('POST')).toHaveLength(1);
  });

  it('keeps an ambiguous attempt support only when its retry permission cannot be restored', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(networkError);
    refuseStorage({ set: isPermission });
    render(control());
    await confirm();
    await expectSupportOnly(HELD);
    expect(screen.getByText('Corporate wire · $12,345.67 USD')).toBeTruthy();
    // The exact record stays for support; no permission was ever live.
    expect(sessionStorage.getItem(storageKey())).toBe(storageAtPost[0]);
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
    await expectDurablySupportOnly(storageAtPost[0]);
    expect(calls('POST')).toHaveLength(1);
  });

  it('keeps an attempt interrupted mid-flight support only for the same account across a reload', async () => {
    const post = held();
    server.get.push(json(200, REVIEW));
    server.post.push(post.reply);
    render(control());
    await confirm();
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    // The page goes away while the POST is outstanding.
    cleanup();
    await act(async () => post.resolve(201, RECEIPT));
    expect(sessionStorage.getItem(storageKey())).toBe(storageAtPost[0]);
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
    await expectDurablySupportOnly(storageAtPost[0]);
    expect(calls('POST')).toHaveLength(1);
  });

  it.each([
    ['a committed receipt', json(201, RECEIPT), RETAINED_RECEIPT],
    ['listing_changed', json(409, { detail: 'listing_changed' }), `${CHANGED} ${RETAINED_STALE}`],
    ['listing_ineligible', json(409, { detail: 'listing_ineligible' }), INELIGIBLE],
  ])('ends retry durably after %s when removal is refused but storage still writes, across a fresh-module reload', async (_name, outcome, message) => {
    server.get.push(json(200, REVIEW));
    server.post.push(outcome);
    refuseStorage({ remove: () => true });
    render(control());
    await confirm();
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    const key = postKey(0);
    // No permission was live in flight, the exact record is untouched and
    // nothing else was written.
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
    expect(sessionStorage.getItem(storageKey())).toBe(storageAtPost[0]);
    expect(storedEntries()).toHaveLength(1);
    // A reload with fresh module state still finds support only.
    cleanup();
    m = await loadModules();
    expect(m.attempts.readEnterpriseAttempt(LISTING, BUYER)).toMatchObject({ kind: 'held', attempt: { idempotency_key: key } });
    signIn();
    render(control());
    await expectSupportOnly(HELD);
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
    expect(calls('GET')).toHaveLength(1);
  });

  it('never overwrites a replacement that appeared before a refused removal', async () => {
    const post = held();
    server.get.push(json(200, REVIEW));
    server.post.push(post.reply);
    render(control());
    await confirm();
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    const replacement = storedAttempt({ idempotency_key: '4f0e0d0c-0b0a-4908-8706-050403020100', rail: 'escrow_com' });
    sessionStorage.setItem(storageKey(), JSON.stringify(replacement));
    sessionStorage.setItem(permissionKey(), replacement.idempotency_key);
    refuseStorage({ remove: () => true });
    await act(async () => post.resolve(201, RECEIPT));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(sessionStorage.getItem(storageKey())).toBe(JSON.stringify(replacement));
    expect(sessionStorage.getItem(permissionKey())).toBe(replacement.idempotency_key);
  });

  it('keeps a receipt support only when storage refuses every mutation after the POST', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(201, RECEIPT));
    render(control());
    refuseStorage({ set: key => key.startsWith(ENTERPRISE_STORAGE_PREFIX) && calls('POST').length > 0, remove: () => true });
    await confirm();
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(screen.getByText(RETAINED_RECEIPT)).toBeTruthy();
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
    cleanup();
    m = await loadModules();
    expect(m.attempts.readEnterpriseAttempt(LISTING, BUYER).kind).toBe('held');
    signIn();
    render(control());
    await expectSupportOnly(HELD);
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
  });

  it('shows nothing to an excluded viewer when tab storage is unreadable', async () => {
    mocks.getListingOwnership.mockResolvedValue(true);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    const { container } = render(control());
    await waitFor(() => expect(mocks.getListingOwnership).toHaveBeenCalled());
    await act(async () => {});
    expect(container.innerHTML).toBe('');
  });
});

describe('authenticated session refusal and recovery', () => {
  it('refreshes once through the existing session recovery after a review 401 and repeats only the GET', async () => {
    renewSession('refreshed-session');
    server.get.push(json(401, { detail: 'first_party_session_required' }), json(200, REVIEW));
    render(control());
    await openReview();
    expect(refreshCalls()).toBe(1);
    expect(calls('GET')).toHaveLength(2);
    expect(calls('GET')[1][1].headers).toMatchObject({ Authorization: 'Bearer refreshed-session', 'X-CSRF-Token': csrf('refreshed-session') });
    expect(calls('POST')).toHaveLength(0);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('bounds review recovery to one refresh and then offers an explicit retry on the listing', async () => {
    renewSession('refreshed-session');
    server.get.push(json(401, {}), json(401, {}));
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: LABEL }));
    expect((await screen.findByRole('alert')).textContent).toBe(SESSION_ERROR);
    expect(refreshCalls()).toBe(1);
    expect(calls('GET')).toHaveLength(2);
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    server.get.push(json(200, REVIEW));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('form', { name: LABEL })).toBeTruthy();
    expect(calls('POST')).toHaveLength(0);
    expect(mocks.push).not.toHaveBeenCalled();
    expect(navigations()).toEqual([]);
  });

  it('reports a failed review recovery without sending the buyer to sign-in', async () => {
    server.get.push(json(401, {}));
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: LABEL }));
    expect((await screen.findByRole('alert')).textContent).toBe(SESSION_ERROR);
    expect(calls('GET')).toHaveLength(1);
    expect(mocks.push).not.toHaveBeenCalled();
    expect(navigations()).toEqual([]);
  });

  it('answers a review 403 with an actionable support refusal and neither refresh nor sign-in', async () => {
    server.get.push(json(403, { detail: 'review_forbidden' }));
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: LABEL }));
    await expectSupportOnly(REFUSED);
    expect(refreshCalls()).toBe(0);
    expect(mocks.push).not.toHaveBeenCalled();
    expect(calls('GET')).toHaveLength(1);
  });

  it('retires an obsolete 403 refusal when the same account’s session generation changes', async () => {
    server.get.push(json(403, { detail: 'review_forbidden' }));
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: LABEL }));
    await expectSupportOnly(REFUSED);
    // A rotated credential for the same account UUID allows fresh use.
    act(() => { m.useAuthStore.setState({ token: 'rotated-session' }); });
    server.get.push(json(200, REVIEW));
    await openReview();
    expect(calls('GET')[1][1].headers).toMatchObject({ Authorization: 'Bearer rotated-session' });

    // So does a page-session owner change for the same account (after one refresh).
    server.get.push(json(403, { detail: 'review_forbidden' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(await screen.findByRole('button', { name: LABEL }));
    await expectSupportOnly(REFUSED);
    renewSession('renewed-session');
    changeOwner('same-tab');
    server.get.push(json(200, REVIEW));
    await openReview();
    expect(calls('GET')[3][1].headers).toMatchObject({ Authorization: 'Bearer renewed-session' });
    expect(calls('POST')).toHaveLength(0);
  });

  it('recovers a submission 401 explicitly and needs an explicit same-key retry; the POST is never replayed', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(401, { detail: 'first_party_session_required' }));
    render(control());
    await confirm();
    expect((await screen.findByRole('alert')).textContent).toBe(SESSION_KEPT);
    expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull();
    expect(refreshCalls()).toBe(0);
    const key = postKey(0);
    renewSession('renewed-session');
    fireEvent.click(screen.getByRole('button', { name: 'Restore session' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(RECOVERED));
    expect(refreshCalls()).toBe(1);
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
    server.post.push(json(200, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(postKey(1)).toBe(key);
    expect(postBody(1)).toEqual(postBody(0));
    expect(calls('POST')[1][1].headers).toMatchObject({ Authorization: 'Bearer renewed-session' });
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('keeps the attempt when submission recovery fails and still never submits', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(401, {}));
    render(control());
    await confirm();
    fireEvent.click(await screen.findByRole('button', { name: 'Restore session' }));
    expect((await screen.findByRole('alert')).textContent).toBe(SESSION_FAILED);
    expect(screen.getByRole('button', { name: 'Restore session' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull();
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
    expect(JSON.parse(sessionStorage.getItem(storageKey()) ?? 'null')?.idempotency_key).toBe(postKey(0));
  });

  it('answers a submission 403 with an actionable refusal, keeps the attempt and offers no sign-in or refresh', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(403, { detail: 'review_forbidden' }));
    render(control());
    await confirm();
    expect((await screen.findByRole('alert')).textContent).toBe(`${REFUSED} Your request is kept in this tab.`);
    expect(screen.queryByRole('button', { name: 'Restore session' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry the same request' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    expect(screen.getByRole('link', { name: 'contact support' })).toBeTruthy();
    expect(refreshCalls()).toBe(0);
    expect(sessionStorage.getItem(permissionKey())).toBe(postKey(0));
  });
});

const CONFIRMING = 'Confirming your session…';

/** The refresh endpoint stays pending until `issue` renews (or `refuse` refuses) the session. */
function pendingRefresh() {
  let settle!: (outcome: { data: { access_token: string } } | AxiosError) => void;
  const pending = new Promise((resolve, reject) => {
    settle = outcome => (outcome instanceof AxiosError ? reject(outcome) : resolve(outcome));
  });
  pending.catch(() => {});
  vi.mocked(m.axios.post).mockReturnValue(pending as never);
  return {
    issue: async (token: string) => { await act(async () => settle({ data: { access_token: token } })); },
    refuse: async () => {
      await act(async () => settle(refusal()));
      vi.mocked(m.axios.post).mockRejectedValue(new Error('refresh unavailable'));
    },
  };
}

/** Nothing account-specific is visible or requested while the account is unconfirmed. */
function expectNeutral() {
  expect(screen.queryByText(/Corporate wire ·|Escrow\.com ·/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Restore session' })).toBeNull();
  expect(screen.queryByRole('button', { name: LABEL })).toBeNull();
  expect(screen.queryByRole('form')).toBeNull();
}

/** A retryable attempt after a lost response; returns its key. */
async function retryableAttempt() {
  server.get.push(json(200, REVIEW));
  server.post.push(networkError);
  render(control());
  await confirm();
  await screen.findByRole('button', { name: 'Retry the same request' });
  return postKey(0);
}

describe('page-session owner lifecycle', () => {
  it.each(OWNER_SIGNALS)('retires the review spinner on a %s owner change, ignores the late review and confirms the account once before reviewing again', async signal => {
    const review = held();
    server.get.push(review.reply);
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: LABEL }));
    expect(screen.getByRole('status').textContent).toBe('Checking the current listing details…');
    renewSession('renewed-session');
    changeOwner(signal);
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    // The scoped lookups ran again only after the account was confirmed.
    expect(refreshCalls()).toBe(1);
    expect(mocks.getListingOwnership).toHaveBeenCalledTimes(2);
    await act(async () => review.resolve(200, REVIEW));
    expect(screen.queryByRole('form')).toBeNull();

    // The confirmed token is used without another refresh.
    server.get.push(json(200, REVIEW));
    await openReview();
    expect(refreshCalls()).toBe(1);
    expect(calls('GET')[1][1].headers).toMatchObject({ Authorization: 'Bearer renewed-session' });
    expect(calls('POST')).toHaveLength(0);
  });

  it.each(OWNER_SIGNALS)('retires the submission spinner on a %s owner change and keeps the interrupted attempt support only', async signal => {
    const post = held();
    server.get.push(json(200, REVIEW));
    server.post.push(post.reply);
    render(control());
    await confirm();
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    const record = sessionStorage.getItem(storageKey());
    const refresh = pendingRefresh();
    changeOwner(signal);
    expect((await screen.findByRole('status')).textContent).toBe(CONFIRMING);
    expect(screen.queryByText('Submitting request…')).toBeNull();
    expectNeutral();
    await act(async () => post.resolve(201, RECEIPT));
    expect(screen.queryByText('Request received')).toBeNull();
    await refresh.issue('renewed-session');
    // The same account keeps its exact record (and key) for support; no retry.
    await expectSupportOnly(HELD);
    expect(screen.getByText('Corporate wire · $12,345.67 USD')).toBeTruthy();
    expect(sessionStorage.getItem(storageKey())).toBe(record);
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
  });

  it.each(OWNER_SIGNALS)('withholds a retryable attempt on a %s owner change until the same account is confirmed, then keeps its key', async signal => {
    const key = await retryableAttempt();
    const ownershipCalls = mocks.getListingOwnership.mock.calls.length;
    const refresh = pendingRefresh();
    changeOwner(signal);
    expect((await screen.findByRole('status')).textContent).toBe(CONFIRMING);
    expectNeutral();
    expect(mocks.getListingOwnership).toHaveBeenCalledTimes(ownershipCalls);
    await refresh.issue('renewed-session');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(RESTORED));
    // A restored attempt needs no lookups.
    expect(mocks.getListingOwnership).toHaveBeenCalledTimes(ownershipCalls);
    server.post.push(json(200, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(postKey(1)).toBe(key);
    expect(calls('POST')[1][1].headers).toMatchObject({ Authorization: 'Bearer renewed-session' });
    expect(refreshCalls()).toBe(1);
  });

  it('retires the previous account’s attempt when a cross-tab replacement account is confirmed, without ever showing it', async () => {
    await retryableAttempt();
    const refresh = pendingRefresh();
    changeOwner('cross-tab');
    expect((await screen.findByRole('status')).textContent).toBe(CONFIRMING);
    expectNeutral();
    fixture.me = OTHER_BUYER;
    await refresh.issue('other-session');
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    expect(screen.queryByText(/Corporate wire ·/)).toBeNull();
    expect(m.useAuthStore.getState().user?.id).toBe(OTHER_BUYER);
    expect([sessionStorage.getItem(storageKey()), sessionStorage.getItem(permissionKey())]).toEqual([null, null]);
    // The replacement account is confirmed once; its lookups ran under it.
    expect(refreshCalls()).toBe(1);
    expect(calls('POST')).toHaveLength(1);
  });

  it('retires the previous account’s attempt when the renewed credential names another account', async () => {
    await retryableAttempt();
    const token = `h.${btoa(JSON.stringify({ sub: OTHER_BUYER }))}.s`;
    renewSession(token);
    // The account reload fails, so the store still names the previous account.
    const getMe = vi.spyOn(await import('@/api/auth'), 'getMe').mockRejectedValue(new Error('down'));
    changeOwner('cross-tab');
    expect((await screen.findByRole('alert')).textContent).toBe(SESSION_ERROR);
    expectNeutral();
    expect(getMe).toHaveBeenCalled();
    expect([sessionStorage.getItem(storageKey()), sessionStorage.getItem(permissionKey())]).toEqual([null, null]);
    expect(calls('POST')).toHaveLength(1);
  });

  it('keeps a neutral, actionable recovery when the account cannot be confirmed, and the same account keeps its key', async () => {
    const key = await retryableAttempt();
    // The refresh is unavailable, then issues nothing new.
    changeOwner('cross-tab');
    expect((await screen.findByRole('alert')).textContent).toBe(SESSION_ERROR);
    expectNeutral();
    expect(screen.getByRole('link', { name: 'contact support' }).getAttribute('href')).toBe('/support');
    renewSession(TOKEN);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect((await screen.findByRole('alert')).textContent).toBe(SESSION_ERROR);
    expectNeutral();
    expect(sessionStorage.getItem(permissionKey())).toBe(key);

    renewSession('renewed-session');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(RESTORED));
    server.post.push(json(200, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(postKey(1)).toBe(key);
    expect(navigations()).toEqual([]);
  });

  it('returns a cross-tab owner change ending in a refused refresh (expiry, no logout) to this listing, keeps the attempt and restores it only for the same account', async () => {
    const key = await retryableAttempt();
    const record = sessionStorage.getItem(storageKey());
    const refresh = pendingRefresh();
    changeOwner('cross-tab');
    expect((await screen.findByRole('status')).textContent).toBe(CONFIRMING);
    expectNeutral();
    await refresh.refuse();
    await waitFor(() => expect(navigations()).toEqual([LISTING_LOGIN]));
    expect(m.useAuthStore.getState()).toMatchObject({ user: null, token: null, isAuthenticated: false });
    // Signed out: only the sign-in entry, never the earlier attempt.
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    expect(screen.queryByText(/Corporate wire ·/)).toBeNull();
    expect(sessionStorage.getItem(storageKey())).toBe(record);
    expect(sessionStorage.getItem(permissionKey())).toBe(key);

    // The same account signs in again in this tab: confirmed once, then restored.
    renewSession('signed-in-again');
    signIn(BUYER, 'signed-in');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(RESTORED));
    server.post.push(json(200, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(postKey(1)).toBe(key);
    expect(calls('POST')).toHaveLength(2);
  });

  it('ignores an ownership lookup that resolves after an owner change', async () => {
    let resolveFirst!: (value: boolean) => void;
    mocks.getListingOwnership
      .mockImplementationOnce(() => new Promise<boolean>(done => { resolveFirst = done; }))
      .mockResolvedValue(false);
    render(control());
    await waitFor(() => expect(mocks.getListingOwnership).toHaveBeenCalledTimes(1));
    renewSession('renewed-session');
    changeOwner('bfcache');
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    await act(async () => resolveFirst(true));
    expect(screen.getByRole('button', { name: LABEL })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('auth lifecycle', () => {
  const seed = () => {
    sessionStorage.setItem(storageKey(LISTING, BUYER), JSON.stringify(storedAttempt()));
    sessionStorage.setItem(storageKey(OTHER_LISTING, BUYER), JSON.stringify(storedAttempt({ listing_id: OTHER_LISTING })));
    sessionStorage.setItem(storageKey(LISTING, OTHER_BUYER), JSON.stringify(storedAttempt()));
  };
  const ours = () => storedEntries().map(([key]) => key ?? '').filter(key => key.startsWith(ENTERPRISE_STORAGE_PREFIX)).sort();

  it('keeps the same account’s attempts through hydration, refresh and re-authentication after expiry', () => {
    signOut();
    seed();
    act(() => { m.useAuthStore.setState({ token: TOKEN, user: null, isAuthenticated: true }); });
    act(() => { m.useAuthStore.setState({ user: account(BUYER) }); });
    expect(ours()).toEqual([storageKey(LISTING, BUYER), storageKey(OTHER_LISTING, BUYER)].sort());
    act(() => { m.useAuthStore.setState({ token: 'rotated-session' }); });
    // Expiry clears the session without logout; the same account can sign back in and retry.
    act(() => { m.useAuthStore.setState({ token: null, user: null, isAuthenticated: false }); });
    act(() => { m.useAuthStore.setState({ token: 'renewed-session', user: account(BUYER), isAuthenticated: true }); });
    expect(ours()).toEqual([storageKey(LISTING, BUYER), storageKey(OTHER_LISTING, BUYER)].sort());
  });

  it('clears every attempt on logout even with no listing mounted', async () => {
    seed();
    await act(async () => { await m.useAuthStore.getState().logout(); });
    expect(ours()).toEqual([]);
    expect(m.useAuthStore.getState().token).toBeNull();
  });

  it('keeps clearing other keys on logout when one removal is refused and withdraws a refused retry permission', async () => {
    seed();
    const key = storedAttempt().idempotency_key;
    sessionStorage.setItem(permissionKey(LISTING, BUYER), key);
    sessionStorage.setItem(permissionKey(OTHER_LISTING, BUYER), key);
    refuseStorage({ remove: entry => entry === storageKey(LISTING, BUYER) || entry === permissionKey(LISTING, BUYER) });
    await act(async () => { await m.useAuthStore.getState().logout(); });
    expect(ours()).toEqual([permissionKey(LISTING, BUYER), storageKey(LISTING, BUYER)].sort());
    expect(sessionStorage.getItem(permissionKey(LISTING, BUYER))).toBe('withdrawn');
    expect(m.attempts.readEnterpriseAttempt(LISTING, BUYER)).toMatchObject({ kind: 'held' });
  });

  it('drops the previous account’s attempts on an account switch even with no listing mounted', () => {
    seed();
    act(() => { m.useAuthStore.setState({ token: 'other-session', user: null }); });
    act(() => { m.useAuthStore.setState({ user: account(OTHER_BUYER) }); });
    expect(ours()).toEqual([storageKey(LISTING, OTHER_BUYER)]);
  });

  it('reads and clears nothing while the switch is off', async () => {
    vi.stubEnv(FLAG, 'false');
    seed();
    const before = ours();
    signIn(OTHER_BUYER, 'other-session');
    await act(async () => { await m.useAuthStore.getState().logout(); });
    expect(ours()).toEqual(before);
  });
});

describe('session-level account establishment and explicit logout across tabs', () => {
  /**
   * BroadcastChannel between two page sessions with their own module state:
   * delivered only to the other instances of the same name, later, as a copy.
   */
  class TabChannel {
    static open = new Set<TabChannel>();
    static queued: Array<() => void> = [];
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onmessageerror: (() => void) | null = null;
    posted: unknown[] = [];
    readonly name: string;
    constructor(name: string) { this.name = name; TabChannel.open.add(this); }
    postMessage(data: unknown) {
      this.posted.push(data);
      const copy = JSON.parse(JSON.stringify(data));
      for (const peer of TabChannel.open) {
        if (peer !== this && peer.name === this.name) TabChannel.queued.push(() => peer.onmessage?.({ data: copy }));
      }
    }
    close() { TabChannel.open.delete(this); }
  }
  const deliver = async () => { await act(async () => { for (const send of TabChannel.queued.splice(0)) send(); }); };

  let other: Awaited<ReturnType<typeof loadModules>>;
  let otherChannel: TabChannel;
  let thisChannel: TabChannel;
  let revoke: () => void;
  let loggedOut: Promise<void> | null;

  /** The other tab has its own sessionStorage, so its enterprise mutations never reach this tab's. */
  async function inOtherTab(work: () => unknown) {
    const ours = (key: string) => key.startsWith(ENTERPRISE_STORAGE_PREFIX);
    refuseStorage({ set: ours, remove: ours });
    try { await act(async () => { await work(); }); } finally { restoreStorage(); }
  }

  /** Explicit logout in the other tab; its server revocation stays pending until `revoke`. */
  async function logoutElsewhere() {
    fixture.revocation = new Promise<void>(done => { revoke = done; });
    await inOtherTab(() => { loggedOut = other.useAuthStore.getState().logout(); });
  }

  const enterpriseEntries = () => storedEntries().filter(([key]) => key?.startsWith(ENTERPRISE_STORAGE_PREFIX));

  beforeEach(async () => {
    cleanup();
    vi.stubGlobal('BroadcastChannel', TabChannel);
    TabChannel.open.clear();
    TabChannel.queued.length = 0;
    loggedOut = null;
    // The other tab loads first; this tab loads last, so the application's
    // dynamic imports resolve to this tab's modules.
    other = await loadModules();
    [otherChannel] = TabChannel.open;
    m = await loadModules();
    [thisChannel] = [...TabChannel.open].filter(channel => channel !== otherChannel);
    signIn();
    await inOtherTab(() => other.useAuthStore.setState({
      user: account(BUYER), token: 'other-tab-session', isAuthenticated: true, hydrated: true, isLoading: false,
    }));
    mocks.getListingOwnership.mockResolvedValue(false);
  });

  afterEach(async () => {
    // Settle the other tab's revocation; its own clearing stays in its own storage.
    if (loggedOut) await inOtherTab(async () => { revoke(); await loggedOut; });
  });

  it('clears every attempt and retry permission here on another tab’s explicit logout with no listing mounted, before revocation', async () => {
    const attempt = storedAttempt();
    sessionStorage.setItem(storageKey(), JSON.stringify(attempt));
    sessionStorage.setItem(permissionKey(), attempt.idempotency_key);
    sessionStorage.setItem(storageKey(OTHER_LISTING), JSON.stringify(storedAttempt({ listing_id: OTHER_LISTING })));
    await logoutElsewhere();
    // Only the invalidation crosses tabs: the same message type, no identity, token, key or attempt.
    expect(otherChannel.posted).toEqual([{ type: 'owner_changed', reason: 'logout' }]);
    expect(m.attempts.readEnterpriseAttempt(LISTING, BUYER)).toMatchObject({ kind: 'pending' });
    await deliver();
    expect(enterpriseEntries()).toEqual([]);
    // Received changes are not rebroadcast.
    expect(thisChannel.posted).toEqual([]);

    // Back on the listing while the revocation is still pending: a refresh
    // still succeeds for the logged-out account, but establishes nothing.
    renewSession('stale-session');
    render(control());
    expect((await screen.findByRole('alert')).textContent).toBe(SESSION_ERROR);
    expectNeutral();
    expect(mocks.getListingOwnership).not.toHaveBeenCalled();
    expect(enterpriseEntries()).toEqual([]);

    // The same account signs in again in the other tab: confirmed here once,
    // with a fresh entry and no retry of the pre-logout attempt.
    await inOtherTab(async () => { revoke(); await loggedOut; });
    loggedOut = null;
    await inOtherTab(() => other.useAuthStore.getState().magicLinkVerify('link-token'));
    const signInSignals = otherChannel.posted.slice(1);
    expect(signInSignals.length).toBeGreaterThan(0);
    expect(signInSignals).toEqual(signInSignals.map(() => ({ type: 'owner_changed' })));
    renewSession('signed-in-again');
    await deliver();
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull();
    expect(screen.queryByText(/Corporate wire ·|Escrow\.com ·/)).toBeNull();
    expect(enterpriseEntries()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['renews', 'refuses'] as const)('clears a mounted retryable attempt on another tab’s explicit logout while a concurrent refresh %s', async outcome => {
    await retryableAttempt();
    // A refresh already in flight in this tab when the logout arrives.
    const refresh = pendingRefresh();
    let concurrent!: Promise<void>;
    act(() => { concurrent = m.useAuthStore.getState().refreshAuth().catch(() => {}); });
    await waitFor(() => expect(refreshCalls()).toBe(1));
    await logoutElsewhere();
    await deliver();
    expect([sessionStorage.getItem(storageKey()), sessionStorage.getItem(permissionKey())]).toEqual([null, null]);
    expect((await screen.findByRole('status')).textContent).toBe(CONFIRMING);
    expectNeutral();

    if (outcome === 'renews') await refresh.issue('stale-session');
    else await refresh.refuse();
    await act(async () => { await concurrent; });
    // Stale work recreates nothing, establishes no one and shows no earlier control.
    expect(enterpriseEntries()).toEqual([]);
    expect(screen.queryByText(/Corporate wire ·|Escrow\.com ·/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull();
    if (outcome === 'renews') {
      expect((await screen.findByRole('alert')).textContent).toBe(SESSION_ERROR);
      expectNeutral();
      expect(navigations()).toEqual([]);
    } else {
      await waitFor(() => expect(navigations()).toEqual([LISTING_LOGIN]));
      expect(m.useAuthStore.getState()).toMatchObject({ user: null, token: null, isAuthenticated: false });
      expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    }
    expect(mocks.getListingOwnership).toHaveBeenCalledTimes(1);
    expect(calls('POST')).toHaveLength(1);
  });

  it('lets no submission outstanding at another tab’s explicit logout recreate a cleared entry', async () => {
    await retryableAttempt();
    const post = held();
    server.post.push(post.reply);
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    await waitFor(() => expect(calls('POST')).toHaveLength(2));
    await logoutElsewhere();
    await deliver();
    expect(enterpriseEntries()).toEqual([]);
    // An ambiguous answer would ordinarily restore the retry permission.
    await act(async () => post.resolve(503, {}));
    expect(enterpriseEntries()).toEqual([]);
    expect(screen.queryByText(/Corporate wire ·|Escrow\.com ·/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull();
  });

  it('keeps the exact original key through genuine expiry: another tab’s owner change and a refused refresh, no logout', async () => {
    const key = await retryableAttempt();
    const record = sessionStorage.getItem(storageKey());
    const refresh = pendingRefresh();
    await inOtherTab(() => { other.owner.advanceAuthSessionOwner(); });
    expect(otherChannel.posted).toEqual([{ type: 'owner_changed' }]);
    await deliver();
    expect((await screen.findByRole('status')).textContent).toBe(CONFIRMING);
    expectNeutral();
    await refresh.refuse();
    await waitFor(() => expect(navigations()).toEqual([LISTING_LOGIN]));
    expect([sessionStorage.getItem(storageKey()), sessionStorage.getItem(permissionKey())]).toEqual([record, key]);

    renewSession('signed-in-again');
    signIn(BUYER, 'signed-in');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(RESTORED));
    server.post.push(json(200, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(postKey(1)).toBe(key);
  });

  it.each([
    ['another account', OTHER_BUYER],
    ['the same account', BUYER],
  ])('confirms %s on a remount after a cross-tab sign-in made while the listing was unmounted', async (_name, next) => {
    const key = await retryableAttempt();
    // Client navigation away: the listing unmounts, the application shell stays.
    cleanup();
    fixture.me = next;
    await inOtherTab(() => other.useAuthStore.getState().magicLinkVerify('link-token'));
    await deliver();
    const ownershipCalls = mocks.getListingOwnership.mock.calls.length;
    const refresh = pendingRefresh();
    // This tab's store still names the earlier account.
    expect(m.useAuthStore.getState().user?.id).toBe(BUYER);
    render(control());
    expect((await screen.findByRole('status')).textContent).toBe(CONFIRMING);
    expectNeutral();
    await act(async () => {});
    expect(mocks.getListingOwnership).toHaveBeenCalledTimes(ownershipCalls);
    expect(calls('POST')).toHaveLength(1);

    await refresh.issue(`${next}-session`);
    if (next === OTHER_BUYER) {
      expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
      expect(m.useAuthStore.getState().user?.id).toBe(OTHER_BUYER);
      expect(screen.queryByText(/Corporate wire ·/)).toBeNull();
      expect([sessionStorage.getItem(storageKey()), sessionStorage.getItem(permissionKey())]).toEqual([null, null]);
      expect(mocks.getListingOwnership).toHaveBeenCalledTimes(ownershipCalls + 1);
    } else {
      await waitFor(() => expect(screen.getByRole('status').textContent).toBe(RESTORED));
      server.post.push(json(200, RECEIPT));
      fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
      expect(await screen.findByText('Request received')).toBeTruthy();
      expect(postKey(1)).toBe(key);
    }
  });

  it('keeps confirming on a remount after navigating away from a failed renewal, then restores the same account’s key', async () => {
    const key = await retryableAttempt();
    await inOtherTab(() => { other.owner.advanceAuthSessionOwner(); });
    await deliver();
    // The refresh is unavailable: renewal fails.
    expect((await screen.findByRole('alert')).textContent).toBe(SESSION_ERROR);
    expectNeutral();
    cleanup();
    const ownershipCalls = mocks.getListingOwnership.mock.calls.length;
    const refresh = pendingRefresh();
    render(control());
    expect((await screen.findByRole('status')).textContent).toBe(CONFIRMING);
    expectNeutral();
    expect(mocks.getListingOwnership).toHaveBeenCalledTimes(ownershipCalls);
    await refresh.issue('renewed-session');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(RESTORED));
    server.post.push(json(200, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(postKey(1)).toBe(key);
    expect(calls('POST')[1][1].headers).toMatchObject({ Authorization: 'Bearer renewed-session' });
  });

  it('withdraws a shown attempt and confirms the account again when the cross-tab signal is lost', async () => {
    const key = await retryableAttempt();
    const refresh = pendingRefresh();
    act(() => { thisChannel.onmessageerror?.(); });
    expect((await screen.findByRole('status')).textContent).toBe(CONFIRMING);
    expectNeutral();
    await refresh.issue('renewed-session');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(RESTORED));
    expect(sessionStorage.getItem(permissionKey())).toBe(key);
  });
});

describe('terminal session refusal (real shared refresh)', () => {
  it('returns a refused submission recovery to this listing and restores the same account’s attempt only for an explicit retry', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(401, {}));
    render(control());
    await confirm();
    const key = postKey(0);
    const body = postBody(0);
    const refresh = refusingRefresh();
    const restoreButton = await screen.findByRole('button', { name: 'Restore session' });
    await act(async () => { fireEvent.click(restoreButton); });
    await refresh.refuse();
    await waitFor(() => expect(navigations()).toEqual([LISTING_LOGIN]));
    // The shared refresh cleared the refused session; no client-side push.
    expect(m.useAuthStore.getState()).toMatchObject({ user: null, token: null, isAuthenticated: false });
    expect(mocks.push).not.toHaveBeenCalled();
    // Sign-in resumes on this listing: only its path, no query, hash, key or token.
    const redirect = new URL(LISTING_LOGIN, 'https://ai.market').searchParams.get('redirect');
    expect(redirect).toBe(LISTING_PATH);
    expect(resumeAuthContinuation(redirect, '/listings')).toBe(LISTING_PATH);
    expect(LISTING_LOGIN).not.toContain(key);
    // Expiry is not logout: the attempt stays for the same account.
    expect(sessionStorage.getItem(permissionKey())).toBe(key);

    cleanup();
    await completeSignIn();
    render(control());
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(RESTORED));
    expect(screen.getByText('Corporate wire · $12,345.67 USD')).toBeTruthy();
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
    server.post.push(json(200, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(postKey(1)).toBe(key);
    expect(postBody(1)).toEqual(body);
    expect(calls('POST')[1][1].headers).toMatchObject({ Authorization: 'Bearer fixture-token' });
    expect(calls('POST')).toHaveLength(2);
  });

  it('returns a refused review recovery to this listing and needs a fresh explicit confirmation', async () => {
    server.get.push(json(401, {}));
    render(control());
    const refresh = refusingRefresh();
    fireEvent.click(await screen.findByRole('button', { name: LABEL }));
    await waitFor(() => expect(refreshCalls()).toBe(1));
    await refresh.refuse();
    await waitFor(() => expect(navigations()).toEqual([LISTING_LOGIN]));
    cleanup();
    await completeSignIn();
    render(control());
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
    await act(async () => {});
    expect(calls('GET')).toHaveLength(1);
    expect(calls('POST')).toHaveLength(0);
    expect(sessionStorage.getItem(storageKey())).toBeNull();
  });

  it.each([
    ['another account signs in', () => completeSignIn(OTHER_BUYER)],
    ['the buyer signs in and actually logs out', async () => {
      await completeSignIn();
      await act(async () => { await m.useAuthStore.getState().logout(); });
      await completeSignIn();
    }],
  ])('drops the kept attempt when %s after the listing return', async (_name, next) => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(401, {}));
    render(control());
    await confirm();
    const refresh = refusingRefresh();
    const restoreButton = await screen.findByRole('button', { name: 'Restore session' });
    await act(async () => { fireEvent.click(restoreButton); });
    await refresh.refuse();
    await waitFor(() => expect(navigations()).toEqual([LISTING_LOGIN]));
    cleanup();
    await next();
    render(control());
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    expect(screen.queryByText(/Corporate wire ·/)).toBeNull();
    await act(async () => {});
    expect(sessionStorage.getItem(storageKey())).toBeNull();
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
    expect(calls('POST')).toHaveLength(1);
  });

  it('falls back to bare sign-in when the listing is no longer the current page', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(401, {}));
    render(control());
    await confirm();
    const refresh = refusingRefresh();
    const restoreButton = await screen.findByRole('button', { name: 'Restore session' });
    await act(async () => { fireEvent.click(restoreButton); });
    window.history.replaceState(null, '', '/listings/another-dataset');
    await refresh.refuse();
    await waitFor(() => expect(navigations()).toEqual(['/login']));
    expect(calls('POST')).toHaveLength(1);
  });

  it('keeps bare sign-in for unrelated callers, a stale owner or route, non-canonical paths and the switch off', async () => {
    vi.mocked(m.axios.post).mockRejectedValue(refusal());
    // Any other caller of the shared refresh on this page, after a fresh sign-in.
    const unrelated = async () => { signIn(); await expect(m.client.refreshAccessToken(TOKEN)).rejects.toBeTruthy(); };
    const holding = async (path: string, change?: () => void) => {
      const release = m.loginReturn.holdListingLoginReturn(path, m.owner.authSessionOwner());
      change?.();
      await unrelated();
      release();
    };
    await unrelated();
    await holding(LISTING_PATH, () => m.owner.advanceAuthSessionOwner(false));
    await holding(LISTING_PATH, () => window.history.replaceState(null, '', '/listings/another-dataset'));
    window.history.replaceState(null, '', LISTING_PATH);
    for (const path of [`${LISTING_PATH}?version=1`, `${LISTING_PATH}#key`, `https://evil.test${LISTING_PATH}`, '/dashboard',
      `${LISTING_PATH}/x`, '/listings/Enterprise-Dataset']) {
      await holding(path);
    }
    vi.stubEnv(FLAG, 'false');
    await holding(LISTING_PATH);
    expect(navigations()).toEqual(Array(10).fill('/login'));
    // Control: the same owner on the exact listing page.
    vi.stubEnv(FLAG, 'true');
    await holding(LISTING_PATH);
    expect(navigations().at(-1)).toBe(LISTING_LOGIN);
    expect(m.loginReturn.refreshLoginTarget(m.owner.authSessionOwner(), LISTING_PATH)).toBe('/login');
    // A released return is gone.
    await unrelated();
    expect(navigations().at(-1)).toBe('/login');
  });

  describe('private lookups through the real shared client', () => {
    /** The real ownership and order helpers on the real shared client; only the transport answers. */
    async function realLookups({ ownership, orders }: { ownership: 200 | 401; orders: 200 | 401 }) {
      const listings = await vi.importActual<typeof import('@/api/listings')>('@/api/listings');
      const ordersApi = await vi.importActual<typeof import('@/api/orders')>('@/api/orders');
      mocks.getListingOwnership.mockImplementation(listings.getListingOwnership);
      mocks.getMyOrders.mockImplementation(ordersApi.getMyOrders);
      m.client.api.interceptors.request.use(config => {
        const url = config.url ?? '';
        const status = url === `/listings/${LISTING}/ownership` ? ownership : url === '/orders/mine' ? orders : null;
        if (status !== null) {
          config.adapter = async (request: InternalAxiosRequestConfig) => {
            lookupRequests.push(url);
            const response = { data: url === '/orders/mine' ? [] : { is_owner: false }, status, statusText: '', headers: {}, config: request };
            if (status === 401) throw new AxiosError('unauthorized', 'ERR_BAD_REQUEST', request, undefined, response as never);
            return response as never;
          };
        }
        return config;
      });
    }

    it.each([
      ['ownership', { ownership: 401, orders: 200 } as const, [`/listings/${LISTING}/ownership`]],
      ['orders', { ownership: 200, orders: 401 } as const, [`/listings/${LISTING}/ownership`, '/orders/mine']],
    ])('returns a refused refresh after a %s 401 to this listing, then the same account recovers without a submission', async (_name, replies, requested) => {
      await realLookups(replies);
      vi.mocked(m.axios.post).mockRejectedValue(refusal());
      render(control());
      await waitFor(() => expect(navigations()).toEqual([LISTING_LOGIN]));
      expect(lookupRequests).toEqual(requested);
      expect(refreshCalls()).toBe(1);
      expect(m.useAuthStore.getState()).toMatchObject({ user: null, token: null, isAuthenticated: false });
      expect(mocks.push).not.toHaveBeenCalled();

      // Back on the listing after sign-in: the lookups pass and nothing is sent.
      cleanup();
      m = await loadModules();
      await realLookups({ ownership: 200, orders: 200 });
      signIn();
      render(control());
      expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
      expect(lookupRequests.slice(requested.length)).toEqual([`/listings/${LISTING}/ownership`, '/orders/mine']);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(sessionStorage.length).toBe(0);
    });

    it.each([
      ['pending', true, RESTORED],
      ['support-only', false, HELD],
    ])('starts no private lookup or refresh for a restored %s attempt', async (_name, retryable, message) => {
      await realLookups({ ownership: 401, orders: 401 });
      vi.mocked(m.axios.post).mockRejectedValue(refusal());
      sessionStorage.setItem(storageKey(), JSON.stringify(storedAttempt()));
      if (retryable) sessionStorage.setItem(permissionKey(), storedAttempt().idempotency_key);
      render(control());
      await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
      await act(async () => {});
      expect(lookupRequests).toEqual([]);
      expect(refreshCalls()).toBe(0);
      expect(navigations()).toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('returns a lookup refusal to this listing once a restored attempt ends in a fresh review', async () => {
      await realLookups({ ownership: 401, orders: 200 });
      vi.mocked(m.axios.post).mockRejectedValue(refusal());
      const attempt = storedAttempt();
      sessionStorage.setItem(storageKey(), JSON.stringify(attempt));
      sessionStorage.setItem(permissionKey(), attempt.idempotency_key);
      render(control());
      await waitFor(() => expect(screen.getByRole('status').textContent).toBe(RESTORED));
      // Only an explicit retry sends; its definitive stale answer needs a fresh review, hence the lookups.
      server.post.push(json(409, { detail: 'listing_changed' }));
      fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
      await waitFor(() => expect(navigations()).toEqual([LISTING_LOGIN]));
      expect(lookupRequests).toEqual([`/listings/${LISTING}/ownership`]);
      expect(calls('POST')).toHaveLength(1);
      expect(postKey(0)).toBe(attempt.idempotency_key);
      expect(sessionStorage.length).toBe(0);
      expect(mocks.push).not.toHaveBeenCalled();
    });
  });
});

describe('listing-local sign-in through the real OAuth and email callbacks', () => {
  const KEY = 'request_auth_return';
  let pages: {
    LoginForm: React.ComponentType; OAuthCallbackPage: React.ComponentType; VerifyMagicLinkPage: React.ComponentType;
  };

  // Loaded from the same fresh module graph as the control, store and shared refresh.
  beforeEach(async () => {
    pages = {
      LoginForm: (await import('@/app/login/LoginForm')).default,
      OAuthCallbackPage: (await import('@/app/auth/oauth/[provider]/callback/page')).default,
      VerifyMagicLinkPage: (await import('@/app/auth/verify/page')).default,
    };
  });

  function mount(path: string, page: React.ReactElement) {
    cleanup();
    window.history.replaceState(null, '', path);
    mocks.params = new URLSearchParams(window.location.search);
    mocks.replace.mockClear();
    return render(page);
  }

  async function completeTwoFactor() {
    fireEvent.change(await screen.findByLabelText('Verification code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and continue' }));
  }

  async function viaProvider(provider: 'google' | 'github', loginHref: string, twoFactor: boolean) {
    mount(loginHref, <pages.LoginForm />);
    fireEvent.click(screen.getByRole('button', { name: provider === 'google' ? 'Continue with Google' : 'Continue with GitHub' }));
    await waitFor(() => expect(window.location.hash).toBe('#provider-redirect'));
    const saved = JSON.parse(sessionStorage.getItem(KEY)!);
    expect(Object.keys(saved).sort()).toEqual(['deadline', 'path', 'scope']);
    expect(saved).toMatchObject({ path: LISTING_PATH, scope: 'listing' });
    fixture.twoFactor = twoFactor;
    mocks.provider = provider;
    mount(`/auth/oauth/${provider}/callback?code=provider-code&state=provider-state`, <pages.OAuthCallbackPage />);
    if (twoFactor) await completeTwoFactor();
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith(LISTING_PATH));
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(KEY)).toBeNull();
  }

  async function requestEmailLink(loginHref: string) {
    mount(loginHref, <pages.LoginForm />);
    fireEvent.click(screen.getByRole('button', { name: 'Use an email link' }));
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'buyer@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send email link' }));
    await screen.findByText(/Email link requested for/);
    const saved = JSON.parse(localStorage.getItem(KEY)!);
    expect(saved).toMatchObject({ path: LISTING_PATH, scope: 'listing' });
    // The shared email slot carries only the listing path: no attempt, key or account.
    expect(Object.keys(saved).sort()).toEqual(['deadline', 'path', 'scope']);
    expect(Object.keys(localStorage).filter(key => key.startsWith(ENTERPRISE_STORAGE_PREFIX))).toEqual([]);
    expect(JSON.stringify(Object.values(localStorage))).not.toMatch(/idempotency|native-session|v1\.[0-9a-f]{64}/);
  }

  async function finishEmailInNewTab(twoFactor: boolean) {
    fixture.twoFactor = twoFactor;
    sessionStorage.clear(); // The email link opens in a fresh tab with its own session storage.
    mount('/auth/verify?token=magic-token', <pages.VerifyMagicLinkPage />);
    if (twoFactor) await completeTwoFactor();
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith(LISTING_PATH));
    expect(localStorage.getItem(KEY)).toBeNull();
  }

  const noAttemptAnywhere = () => {
    expect(Object.keys(sessionStorage).filter(key => key.startsWith(ENTERPRISE_STORAGE_PREFIX))).toEqual([]);
    expect(Object.keys(localStorage).filter(key => key.startsWith(ENTERPRISE_STORAGE_PREFIX))).toEqual([]);
  };

  it.each([['google', false], ['google', true], ['github', false], ['github', true]] as const)(
    'returns a signed-out buyer from %s OAuth (callback 2FA = %s) to the listing with no automatic request',
    async (provider, twoFactor) => {
      signOut();
      mount(LISTING_PATH, control());
      fireEvent.click(await screen.findByRole('button', { name: LABEL }));
      expect(mocks.push).toHaveBeenCalledExactlyOnceWith(LISTING_LOGIN);

      await viaProvider(provider, mocks.push.mock.calls[0][0], twoFactor);
      mount(LISTING_PATH, control());
      expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
      await act(async () => {});
      expect(fetchMock).not.toHaveBeenCalled();
      noAttemptAnywhere();

      // A fresh explicit review and confirmation with the signed-in session.
      server.get.push(json(200, REVIEW));
      server.post.push(json(201, RECEIPT));
      await confirm();
      expect(await screen.findByText('Request received')).toBeTruthy();
      expect(calls('POST')[0][1].headers).toMatchObject({ Authorization: 'Bearer fixture-token' });
    },
  );

  it.each(['google', 'github'] as const)(
    'returns a terminal refusal on submit through %s OAuth with callback 2FA and restores the same attempt only for an explicit retry',
    async provider => {
      server.get.push(json(200, REVIEW));
      server.post.push(json(401, {}));
      mount(LISTING_PATH, control());
      await confirm();
      const key = postKey(0);
      const refresh = refusingRefresh();
      const restoreButton = await screen.findByRole('button', { name: 'Restore session' });
      await act(async () => { fireEvent.click(restoreButton); });
      await refresh.refuse();
      await waitFor(() => expect(navigations()).toEqual([LISTING_LOGIN]));

      await viaProvider(provider, navigations()[0], true);
      mount(LISTING_PATH, control());
      await waitFor(() => expect(screen.getByRole('status').textContent).toBe(RESTORED));
      await act(async () => {});
      expect(calls('POST')).toHaveLength(1);
      server.post.push(json(200, RECEIPT));
      fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
      expect(await screen.findByText('Request received')).toBeTruthy();
      expect(postKey(1)).toBe(key);
      expect(calls('POST')[1][1].headers).toMatchObject({ Authorization: 'Bearer fixture-token' });
      expect(calls('GET')).toHaveLength(1);
    },
  );

  it('returns a terminal refusal on review through an email link in a new tab (2FA) and needs a fresh confirmation', async () => {
    server.get.push(json(401, {}));
    mount(LISTING_PATH, control());
    const refresh = refusingRefresh();
    fireEvent.click(await screen.findByRole('button', { name: LABEL }));
    await waitFor(() => expect(refreshCalls()).toBe(1));
    await refresh.refuse();
    await waitFor(() => expect(navigations()).toEqual([LISTING_LOGIN]));

    await requestEmailLink(navigations()[0]);
    await finishEmailInNewTab(true);
    mount(LISTING_PATH, control());
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
    await act(async () => {});
    expect(calls('GET')).toHaveLength(1);
    expect(calls('POST')).toHaveLength(0);
    noAttemptAnywhere();
  });

  it('never moves a submit attempt to the email tab; the original tab restores it for the same account', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(401, {}));
    mount(LISTING_PATH, control());
    await confirm();
    const key = postKey(0);
    const refresh = refusingRefresh();
    const restoreButton = await screen.findByRole('button', { name: 'Restore session' });
    await act(async () => { fireEvent.click(restoreButton); });
    await refresh.refuse();
    await waitFor(() => expect(navigations()).toEqual([LISTING_LOGIN]));

    await requestEmailLink(navigations()[0]);
    const originalTab = storedEntries().filter(([entry]) => entry?.startsWith(ENTERPRISE_STORAGE_PREFIX));
    expect(originalTab).toHaveLength(2);
    await finishEmailInNewTab(false);
    // The email tab signs in and lands on the listing without the attempt.
    mount(LISTING_PATH, control());
    expect(await screen.findByRole('button', { name: LABEL })).toBeTruthy();
    expect(screen.queryByText(/Corporate wire ·/)).toBeNull();
    noAttemptAnywhere();

    // The original tab, signed in again as the same account, still holds it.
    cleanup();
    for (const [entry, value] of originalTab) sessionStorage.setItem(entry!, value!);
    mount(LISTING_PATH, control());
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(RESTORED));
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
    server.post.push(json(200, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(postKey(1)).toBe(key);
  });
});
