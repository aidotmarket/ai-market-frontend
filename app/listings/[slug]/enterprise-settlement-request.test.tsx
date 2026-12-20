// @vitest-environment jsdom
import React from 'react';
import { createHash } from 'node:crypto';
import axios, { AxiosError } from 'axios';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EnterpriseSettlementRequest, {
  ENTERPRISE_PREFERENCE_COPY, ENTERPRISE_REQUEST_LABEL,
} from '@/components/EnterpriseSettlementRequest';
import {
  ENTERPRISE_STORAGE_PREFIX, enterpriseSettlementCandidate, enterpriseSettlementPriceCents, type EnterpriseSettlementCandidate,
} from '@/lib/enterprise-settlement';
import {
  clearEnterpriseAttempts, readEnterpriseAttempt, retireEnterpriseAttempts,
} from '@/lib/enterprise-settlement-attempts';
import { holdListingLoginReturn, loginNavigation } from '@/lib/enterprise-settlement-login-return';
import { resumeAuthContinuation } from '@/lib/aim-data-continuation';
import ListingPurchasePanel from '@/components/ListingPurchasePanel';
import { advanceAuthSessionOwner, authSessionOwner } from '@/lib/auth-session-owner';
import type { ListingVersion, User } from '@/types';

type AuthState = {
  user: { id: string; email?: string } | null; token: string | null;
  isAuthenticated: boolean; hydrated: boolean; isLoading: boolean; refreshAuth: () => Promise<void>;
};

const mocks = vi.hoisted(() => ({
  state: {} as AuthState,
  push: vi.fn(), getMyOrders: vi.fn(), getListingOwnership: vi.fn(), apiGet: vi.fn(), authLogout: vi.fn(),
  refreshAuth: vi.fn<() => Promise<void>>(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/store/auth', () => ({
  // setState lets the real shared refresh (api/client) clear a refused session.
  useAuthStore: Object.assign(() => mocks.state, {
    getState: () => mocks.state, setState: (patch: Partial<AuthState>) => { Object.assign(mocks.state, patch); },
  }),
  authSessionIdentity: (state: AuthState) => state.token ? state.user?.id ?? null : null,
}));
vi.mock('@/api/orders', () => ({ getMyOrders: mocks.getMyOrders }));
vi.mock('@/api/listings', () => ({ getListingOwnership: mocks.getListingOwnership }));
// The real listings API and auth store are exercised below through importActual.
vi.mock('@/api/client', () => ({ api: { get: mocks.apiGet } }));
vi.mock('@/api/auth', () => ({ logout: mocks.authLogout }));
vi.mock('@/components/BuyButton', () => ({
  default: (props: { versionId?: string }) => <button type="button" data-version={props.versionId ?? ''}>Buy</button>,
}));

// The real shared refresh, loaded once up front so it shares this file's module
// instances (owner generation, listing return) with the control.
const { refreshAccessToken } = await vi.importActual<typeof import('@/api/client')>('@/api/client');

const FLAG = 'NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED';
const LISTING = 'a1b2c3d4-0000-4000-8000-000000000001';
const OTHER_LISTING = 'a1b2c3d4-0000-4000-8000-000000000002';
const BUYER = 'b0000000-0000-4000-8000-00000000000a';
const OTHER_BUYER = 'b0000000-0000-4000-8000-00000000000b';
const TOKEN = 'native-session';
const URL_FOR = (id: string) => `http://localhost:8000/api/v1/listings/${id}/enterprise-settlement-request`;
const REVISION = `v1.${'a'.repeat(64)}`;
const NEXT_REVISION = `v1.${'b'.repeat(64)}`;
const REVIEW = { listing_label: 'Enterprise Dataset', active_version_label: 'v3', currency: 'USD', price_cents: 1_234_567, review_revision: REVISION };
const RECEIPT = { request_id: '0f0e0d0c-0b0a-4908-8706-050403020100', reference: 'ESR-ABCDEFGHIJKLMNOP', status: 'received' };
const csrf = (token: string) => createHash('sha256').update(`aim.pending.csrf.v1\0${token}`).digest('hex');
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Reply = () => Promise<Response>;
const server = { get: [] as Reply[], post: [] as Reply[] };
const storageAtPost: (string | null)[] = [];
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

const json = (status: number, body?: unknown, headers: Record<string, string> = {}): Reply =>
  async () => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const networkError: Reply = async () => { throw new TypeError('Failed to fetch'); };
function held() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { reply: (() => promise) as Reply, resolve: (status: number, body: unknown) => resolve(new Response(JSON.stringify(body), { status })) };
}

const storedEntries = () => Array.from({ length: sessionStorage.length }, (_, index) => {
  const key = sessionStorage.key(index) ?? '';
  return [key, sessionStorage.getItem(key)];
});
const storageKey = (listing = LISTING, account = BUYER) => `${ENTERPRISE_STORAGE_PREFIX}${listing}:${account}`;
const permissionKey = (listing = LISTING, account = BUYER) => `${ENTERPRISE_STORAGE_PREFIX}retry:${listing}:${account}`;
const isPermission = (key: string) => key.startsWith(`${ENTERPRISE_STORAGE_PREFIX}retry:`);
const storedAttempt = (overrides: Record<string, unknown> = {}) => ({ v: 1, listing_id: LISTING,
  idempotency_key: '3f0e0d0c-0b0a-4908-8706-050403020100', rail: 'corporate_wire', review_revision: REVISION,
  currency: 'USD', price_cents: 1_234_567, ...overrides });
const calls = (method: 'GET' | 'POST') => fetchMock.mock.calls.filter(([, init]) => init.method === method);
const postKey = (index: number) => (calls('POST')[index][1].headers as Record<string, string>)['Idempotency-Key'];
const postBody = (index: number) => JSON.parse(calls('POST')[index][1].body as string);
const control = (listingId = LISTING) => <EnterpriseSettlementRequest listingId={listingId} slug="enterprise-dataset" />;

function signIn(id = BUYER, token = TOKEN) {
  Object.assign(mocks.state, { user: { id, email: 'buyer@example.test' }, token, isAuthenticated: true, hydrated: true,
    isLoading: false, refreshAuth: mocks.refreshAuth });
}

/** The existing session recovery issues a new token for the same account. */
function renewSession(token = 'renewed-session') {
  mocks.refreshAuth.mockImplementation(async () => { mocks.state.token = token; });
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
    if (signal === 'same-tab') advanceAuthSessionOwner(false);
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

async function openReview() {
  fireEvent.click(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL }));
  return screen.findByRole<HTMLFormElement>('form', { name: ENTERPRISE_REQUEST_LABEL });
}

async function confirm(rail: 'Corporate wire' | 'Escrow.com' = 'Corporate wire') {
  const form = await openReview();
  fireEvent.click(within(form).getByLabelText(rail));
  fireEvent.click(within(form).getByRole('button', { name: 'Submit request' }));
}

beforeEach(() => {
  vi.resetAllMocks();
  fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
    if (init.method === 'POST') storageAtPost.push(sessionStorage.getItem(storageKey()));
    const next = (init.method === 'POST' ? server.post : server.get).shift();
    if (!next) throw new Error(`unexpected ${init.method} ${url}`);
    return next();
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('BroadcastChannel', SyntheticChannel);
  SyntheticChannel.current = null;
  vi.stubEnv(FLAG, 'true');
  // Also forgets this document's revoked attempts from earlier tests.
  clearEnterpriseAttempts();
  server.get.length = 0;
  server.post.length = 0;
  storageAtPost.length = 0;
  sessionStorage.clear();
  localStorage.clear();
  signIn();
  mocks.getListingOwnership.mockResolvedValue(false);
  mocks.getMyOrders.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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
    for (const value of [undefined, 'false', '1', 'TRUE']) {
      vi.stubEnv(FLAG, value);
      expect(enterpriseSettlementCandidate(eligible, {})).toBe(false);
      sessionStorage.setItem(storageKey(), 'unrelated');
      const { container, unmount } = render(control());
      await act(async () => {});
      advanceAuthSessionOwner(false);
      await act(async () => {});
      expect(container.innerHTML).toBe('');
      unmount();
      // The auth lifecycle hooks are inert while off.
      clearEnterpriseAttempts();
      retireEnterpriseAttempts(null, OTHER_BUYER);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.getListingOwnership).not.toHaveBeenCalled();
    expect(mocks.getMyOrders).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(storageKey())).toBe('unrelated');
    expect(SyntheticChannel.current).toBeNull();
    expect(mocks.refreshAuth).not.toHaveBeenCalled();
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
    Object.assign(mocks.state, { hydrated: false });
    const { container, rerender } = render(control());
    Object.assign(mocks.state, { hydrated: true, isLoading: true });
    rerender(control());
    Object.assign(mocks.state, { isLoading: false, user: null });
    rerender(control());
    await act(async () => {});
    expect(container.innerHTML).toBe('');
    expect(mocks.getListingOwnership).not.toHaveBeenCalled();
    signIn();
    rerender(control());
    expect(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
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
    expect(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
    expect(mocks.getListingOwnership).toHaveBeenCalledExactlyOnceWith(LISTING, { strict: true });
    expect(mocks.getMyOrders).toHaveBeenCalledExactlyOnceWith({ limit: 100, offset: 0 });
  });

  const unrelatedPage = () => Array.from({ length: 100 }, () => ({ listing_id: OTHER_LISTING, status: 'completed' }));

  it('reads every order page before offering a request', async () => {
    mocks.getMyOrders.mockResolvedValueOnce(unrelatedPage()).mockResolvedValueOnce([{ listing_id: OTHER_LISTING, status: 'paid' }]);
    render(control());
    expect(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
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
    mocks.apiGet.mockResolvedValue({ data });
    await expect(getListingOwnership(LISTING, { strict: true })).rejects.toThrow('Malformed listing ownership response');
    await expect(getListingOwnership(LISTING)).resolves.toBe(false);
    expect(mocks.apiGet).toHaveBeenCalledWith(`/listings/${LISTING}/ownership`, { adapter: 'fetch', fetchOptions: { cache: 'no-store' } });
  });

  it('strict ownership returns only an explicit boolean', async () => {
    const { getListingOwnership } = await vi.importActual<typeof import('@/api/listings')>('@/api/listings');
    mocks.apiGet.mockResolvedValueOnce({ data: { is_owner: false } }).mockResolvedValueOnce({ data: { is_owner: true } });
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

  it('lets the async page call the display gate only through a server-safe module with no client graph', async () => {
    const page = read('app/listings/[slug]/page.tsx');
    const clientImports = [...page.matchAll(/^import\s+([^;\n]+?)\s+from\s+'@\/components\/EnterpriseSettlementRequest';$/gm)].map(match => match[1]);
    expect(clientImports).toEqual(['EnterpriseSettlementRequest']);
    expect(page).toMatch(/^import \{ enterpriseSettlementCandidate \} from '@\/lib\/enterprise-settlement';$/m);
    expect(Object.keys(await import('@/components/EnterpriseSettlementRequest')).sort())
      .toEqual(['ENTERPRISE_PREFERENCE_COPY', 'ENTERPRISE_REQUEST_LABEL', 'default']);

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
  it('sends a signed-out viewer to a listing-local sign-in and never submits after returning', async () => {
    Object.assign(mocks.state, { user: null, token: null, isAuthenticated: false });
    const { rerender } = render(control());
    fireEvent.click(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL }));
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith('/login?redirect=/listings/enterprise-dataset');
    expect(mocks.getListingOwnership).not.toHaveBeenCalled();
    signIn();
    rerender(control());
    expect(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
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
    expect(within(form).getByText(ENTERPRISE_PREFERENCE_COPY)).toBeTruthy();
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
    fireEvent.click(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL }));
    expect((await screen.findByRole('alert')).textContent).toBe("We couldn't load the current details. Please try again.");
    expect(screen.queryByRole('form')).toBeNull();
  });

  it.each([
    [404, undefined, "This listing isn't available for an Enterprise Wire / Escrow.com request right now."],
    [409, { detail: 'listing_ineligible' }, "This listing isn't available for an Enterprise Wire / Escrow.com request right now."],
    [401, { detail: 'first_party_session_required' }, 'We couldn\'t confirm your session for this request. Please try again.'],
    [403, { detail: 'account_not_eligible' }, 'This account can’t send an Enterprise Wire / Escrow.com request right now.'],
  ])('reports review status %s accurately', async (status, body, message) => {
    server.get.push(json(status, body));
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(calls('POST')).toHaveLength(0);
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('refuses to use a credential issued to another account', async () => {
    const claims = btoa(JSON.stringify({ sub: OTHER_BUYER })).replace(/=+$/, '');
    signIn(BUYER, `header.${claims}.signature`);
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL }));
    expect(await screen.findByText('We couldn\'t confirm your session for this request. Please try again.')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    // One bounded recovery attempt that issued no new token grants nothing.
    expect(mocks.refreshAuth).toHaveBeenCalledTimes(1);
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
    // The separately removable retry permission holds only the key.
    expect(sessionStorage.getItem(permissionKey())).toBe(postKey(0));
    expect(sessionStorage.length).toBe(2);
    expect(JSON.stringify(storedEntries())).not.toMatch(/native-session|example\.test|Bearer/);
    expect(localStorage.length).toBe(0);
    await act(async () => post.resolve(201, RECEIPT));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(calls('POST')).toHaveLength(1);
    expect(sessionStorage.length).toBe(0);
  });

  it('sends nothing when the attempt cannot be persisted first', async () => {
    server.get.push(json(200, REVIEW));
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    render(control());
    await confirm();
    expect((await screen.findByRole('alert')).textContent).toContain('nothing was sent');
    expect(calls('POST')).toHaveLength(0);
    setItem.mockRestore();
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
    expect((await screen.findByRole('alert')).textContent).toBe('We couldn’t confirm whether your request was received. Retrying sends the same request and won’t create a duplicate.');
    expect(screen.queryByText('Request received')).toBeNull();
    expect(sessionStorage.getItem(storageKey())).not.toBeNull();
  });

  it('recovers an ambiguous network failure after reload by explicit same-key retry only', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(networkError);
    const first = render(control());
    await confirm('Escrow.com');
    expect((await screen.findByRole('alert')).textContent).toContain('couldn’t confirm whether your request was received');
    const key = postKey(0);
    first.unmount();

    render(control());
    expect((await screen.findByRole('status')).textContent).toBe('Your earlier request on this listing hasn’t been confirmed yet. Retrying sends the same request and won’t create a duplicate.');
    expect(screen.getByText('Escrow.com · $12,345.67 USD')).toBeTruthy();
    expect(screen.queryByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeNull();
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
    [404, { detail: 'Not Found' }, {}, 'Requests aren’t available right now. If you already submitted, support can check whether it was received.'],
    [500, undefined, {}, 'We couldn’t confirm whether your request was received. Retrying sends the same request and won’t create a duplicate.'],
    [409, { detail: 'something_new' }, {}, 'We couldn’t confirm whether your request was received. Retrying sends the same request and won’t create a duplicate.'],
  ])('preserves the attempt through status %s and retries the same key', async (status, body, headers, message) => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(status, body, headers));
    render(control());
    await confirm();
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    const stored = sessionStorage.getItem(storageKey());
    expect(JSON.parse(stored ?? 'null')?.idempotency_key).toBe(postKey(0));
    server.post.push(json(201, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(postKey(1)).toBe(postKey(0));
  });

  it('keeps a session refusal for the same owner and offers explicit recovery, not a futile sign-in', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(401, { detail: 'first_party_session_required' }));
    render(control());
    await confirm();
    expect((await screen.findByRole('alert')).textContent).toBe('We need to confirm your session before checking this request. Your request is kept in this tab.');
    expect(screen.getByRole('button', { name: 'Restore session' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    expect(sessionStorage.getItem(storageKey())).not.toBeNull();
    expect(mocks.refreshAuth).not.toHaveBeenCalled();
  });

  it('requires fresh review, reconfirmation and a new key after listing_changed', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(409, { detail: 'listing_changed' }));
    render(control());
    await confirm();
    expect((await screen.findByRole('alert')).textContent).toContain('This listing changed since you reviewed it.');
    expect(sessionStorage.length).toBe(0);
    const firstKey = postKey(0);

    server.get.push(json(200, { ...REVIEW, price_cents: 1_500_000, review_revision: NEXT_REVISION }));
    server.post.push(json(201, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Review current details' }));
    const form = await screen.findByRole('form', { name: ENTERPRISE_REQUEST_LABEL });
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
    [409, { detail: 'listing_ineligible' }, "This listing isn't available for an Enterprise Wire / Escrow.com request right now."],
    [422, { detail: 'invalid_request' }, "We couldn't submit this request. Nothing was recorded. Review the current details and try again."],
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
    expect((await screen.findByRole('alert')).textContent).toContain('nothing new was sent');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('link', { name: 'contact support' }).getAttribute('href')).toBe('/support');
    expect(sessionStorage.getItem(storageKey())).not.toBeNull();
  });

  it('keeps an idempotency conflict terminal across remount and reload without re-enabling retry', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(409, { detail: 'idempotency_conflict' }));
    const first = render(control());
    await confirm();
    await screen.findByText(/nothing new was sent/);
    const key = postKey(0);
    expect(JSON.parse(sessionStorage.getItem(storageKey()) ?? 'null')).toEqual({ v: 1, listing_id: LISTING, idempotency_key: key,
      rail: 'corporate_wire', review_revision: REVISION, currency: 'USD', price_cents: 1_234_567, state: 'conflict' });
    expect(JSON.stringify(storedEntries())).not.toMatch(/native-session|example\.test|Bearer|ESR-/);
    first.unmount();

    for (let reload = 0; reload < 2; reload += 1) {
      const view = render(control());
      expect((await screen.findByRole('alert')).textContent).toContain('nothing new was sent');
      expect(screen.getByText('Corporate wire · $12,345.67 USD')).toBeTruthy();
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.getByRole('link', { name: 'contact support' }).getAttribute('href')).toBe('/support');
      view.unmount();
    }
    expect(calls('POST')).toHaveLength(1);
    expect(calls('GET')).toHaveLength(1);
    expect(JSON.parse(sessionStorage.getItem(storageKey()) ?? 'null')?.state).toBe('conflict');
  });

  it('uses a fresh key for a separate confirmed intent after a receipt', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(201, RECEIPT));
    const first = render(control());
    await confirm();
    await screen.findByText('Request received');
    first.unmount();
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
    fireEvent.click(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL }));
    rerender(control(OTHER_LISTING));
    await act(async () => review.resolve(200, REVIEW));
    expect(screen.queryByRole('form')).toBeNull();
    expect(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
  });

  it('ignores a stale receipt after an account switch and clears the previous account’s attempt', async () => {
    const post = held();
    server.get.push(json(200, REVIEW));
    server.post.push(post.reply);
    const { rerender } = render(control());
    await confirm();
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(sessionStorage.getItem(storageKey())).not.toBeNull();
    signIn(OTHER_BUYER, 'other-session');
    // The real auth subscriber runs this on the identity change (covered under 'auth lifecycle').
    retireEnterpriseAttempts(null, OTHER_BUYER);
    rerender(control());
    await act(async () => post.resolve(201, RECEIPT));
    expect(screen.queryByText('Request received')).toBeNull();
    expect(screen.queryByText(RECEIPT.reference)).toBeNull();
    expect(sessionStorage.length).toBe(0);
    expect(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
  });

  it('ignores an in-flight receipt after the page session owner changes', async () => {
    const post = held();
    server.get.push(json(200, REVIEW));
    server.post.push(post.reply);
    render(control());
    await confirm();
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    act(() => { advanceAuthSessionOwner(false); });
    await act(async () => post.resolve(201, RECEIPT));
    expect(screen.queryByText('Request received')).toBeNull();
    expect(sessionStorage.getItem(storageKey())).not.toBeNull();
  });

  it('clears attempts on logout and never restores them for another account', async () => {
    sessionStorage.setItem(storageKey(), JSON.stringify(storedAttempt()));
    const { rerender } = render(control());
    expect(await screen.findByText('Corporate wire · $12,345.67 USD')).toBeTruthy();
    Object.assign(mocks.state, { user: null, token: null, isAuthenticated: false });
    // Explicit logout clears through the auth lifecycle (covered under 'auth lifecycle').
    clearEnterpriseAttempts();
    rerender(control());
    await act(async () => {});
    expect(sessionStorage.length).toBe(0);
    expect(screen.getByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
    signIn(OTHER_BUYER, 'other-session');
    rerender(control());
    expect(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
    expect(screen.queryByText(/Corporate wire ·/)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never shows another account’s stored attempt and drops it when this account signs in', async () => {
    sessionStorage.setItem(storageKey(LISTING, OTHER_BUYER), JSON.stringify(storedAttempt({ rail: 'escrow_com' })));
    render(control());
    expect(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
    expect(screen.queryByText(/Escrow\.com ·/)).toBeNull();
    retireEnterpriseAttempts(null, BUYER);
    expect(sessionStorage.length).toBe(0);
  });
});

describe('uncertain stored intent fails closed', () => {
  const UNCERTAIN = 'We can\'t confirm whether this tab holds an earlier request for this listing, so nothing new can be sent from here.';
  const UNREADABLE = 'This browser tab can\'t read its saved requests right now, so nothing new can be sent from here.';

  async function expectSupportOnly(message = UNCERTAIN) {
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('form')).toBeNull();
    expect(screen.getByRole('link', { name: 'contact support' }).getAttribute('href')).toBe('/support');
  }

  it.each([
    ['a tampered key with a contact field', JSON.stringify({ ...storedAttempt(), idempotency_key: 'not-a-key', email: 'x@example.test' })],
    ['an unknown version', JSON.stringify({ ...storedAttempt(), v: 2 })],
    ['an unknown terminal state', JSON.stringify({ ...storedAttempt(), state: 'closed' })],
    ['another listing’s attempt', JSON.stringify(storedAttempt({ listing_id: OTHER_LISTING }))],
    ['unparseable JSON', '{"v":1,'],
  ])('keeps %s and offers support instead of a new request', async (_name, raw) => {
    sessionStorage.setItem(storageKey(), raw);
    render(control());
    await expectSupportOnly();
    await act(async () => {});
    expect(sessionStorage.getItem(storageKey())).toBe(raw);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats an unreadable slot as uncertain without removing or overwriting it', async () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const removeItem = vi.spyOn(Storage.prototype, 'removeItem');
    render(control());
    await expectSupportOnly(UNREADABLE);
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    getItem.mockRestore();
  });

  it('refuses to persist or send a confirmation when the slot becomes unreadable after review', async () => {
    server.get.push(json(200, REVIEW));
    render(control());
    const form = await openReview();
    fireEvent.click(within(form).getByLabelText('Corporate wire'));
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('transient'); });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    fireEvent.click(within(form).getByRole('button', { name: 'Submit request' }));
    await expectSupportOnly(UNREADABLE);
    expect(setItem).not.toHaveBeenCalled();
    expect(calls('POST')).toHaveLength(0);
    getItem.mockRestore();
  });

  it('never overwrites an attempt that appeared after review', async () => {
    server.get.push(json(200, REVIEW));
    render(control());
    const form = await openReview();
    const existing = JSON.stringify(storedAttempt({ rail: 'escrow_com' }));
    sessionStorage.setItem(storageKey(), existing);
    fireEvent.click(within(form).getByLabelText('Corporate wire'));
    fireEvent.click(within(form).getByRole('button', { name: 'Submit request' }));
    expect(await screen.findByText('Escrow.com · $12,345.67 USD')).toBeTruthy();
    // Without its retry permission the found record is support only.
    expect(screen.queryByRole('button')).toBeNull();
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
    await expectSupportOnly();
    expect(calls('POST')).toHaveLength(1);
    expect(sessionStorage.getItem(storageKey())).toBe(before);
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
  const HELD = 'This tab can\'t confirm this request, so it can\'t be retried from here and nothing new can be sent.';
  const CONFLICT = 'This request doesn\'t match what we already have for it, so nothing new was sent.';

  async function expectHeldSupportOnly(message = HELD) {
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('form')).toBeNull();
    expect(screen.getByRole('link', { name: 'contact support' }).getAttribute('href')).toBe('/support');
  }

  async function conflictWithStorage(refuse: Parameters<typeof refuseStorage>[0]) {
    const post = held();
    server.get.push(json(200, REVIEW));
    server.post.push(post.reply);
    const view = render(control());
    await confirm();
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    const original = sessionStorage.getItem(storageKey());
    refuseStorage(refuse);
    await act(async () => post.resolve(409, { detail: 'idempotency_conflict' }));
    await expectHeldSupportOnly(CONFLICT);
    return { view, original, key: postKey(0) };
  }

  it('ends retry durably when the conflict marker cannot be written but the permission can be revoked', async () => {
    const { view, original } = await conflictWithStorage({ set: () => true });
    // The original record is still readable, unchanged; only its retry permission is gone.
    expect(sessionStorage.getItem(storageKey())).toBe(original);
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
    view.unmount();
    for (let remount = 0; remount < 2; remount += 1) {
      const next = render(control());
      await expectHeldSupportOnly(CONFLICT);
      await act(async () => {});
      next.unmount();
    }
    expect(calls('POST')).toHaveLength(1);
    expect(calls('GET')).toHaveLength(1);
  });

  it('keeps support only in this document when storage refuses every mutation after a conflict', async () => {
    const { view, original, key } = await conflictWithStorage({ set: () => true, remove: () => true });
    // Residual (documented): storage still holds the retryable pair for a reload.
    expect(sessionStorage.getItem(storageKey())).toBe(original);
    expect(sessionStorage.getItem(permissionKey())).toBe(key);
    view.unmount();
    render(control());
    await expectHeldSupportOnly(CONFLICT);
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
  });

  it('treats a record without its retry permission as support only after a reload', async () => {
    // An interrupted write, a revoked retry or a record from an earlier build.
    sessionStorage.setItem(storageKey(), JSON.stringify(storedAttempt()));
    render(control());
    expect(await screen.findByText('Corporate wire · $12,345.67 USD')).toBeTruthy();
    await expectHeldSupportOnly();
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
    await expectHeldSupportOnly();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops a retry whose permission was revoked', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(networkError);
    render(control());
    await confirm();
    await screen.findByRole('button', { name: 'Retry the same request' });
    sessionStorage.removeItem(permissionKey());
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    await expectHeldSupportOnly();
    expect(calls('POST')).toHaveLength(1);
  });

  it('sends nothing and rolls back when the retry permission cannot be written', async () => {
    server.get.push(json(200, REVIEW));
    refuseStorage({ set: isPermission });
    const view = render(control());
    await confirm();
    expect((await screen.findByRole('alert')).textContent).toContain('nothing was sent');
    expect(calls('POST')).toHaveLength(0);
    expect(sessionStorage.length).toBe(0);
    view.unmount();
    render(control());
    expect(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
  });

  it('keeps an interrupted write support only when its rollback is refused', async () => {
    server.get.push(json(200, REVIEW));
    refuseStorage({ set: isPermission, remove: () => true });
    const view = render(control());
    await confirm();
    await expectHeldSupportOnly();
    expect(calls('POST')).toHaveLength(0);
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
    view.unmount();
    render(control());
    await expectHeldSupportOnly();
    await act(async () => {});
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(0);
  });

  it('reports a receipt whose saved copy could not be removed and offers no retry after remount', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(201, RECEIPT));
    refuseStorage({ remove: () => true });
    const view = render(control());
    await confirm();
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(screen.getByText('This tab couldn’t clear its saved copy of this request. If it appears again, support can confirm it was received.')).toBeTruthy();
    view.unmount();
    render(control());
    await expectHeldSupportOnly();
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
  });

  it('reports a definitive stale response whose attempt could not be removed without offering a new review', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(409, { detail: 'listing_changed' }));
    refuseStorage({ remove: () => true });
    const view = render(control());
    await confirm();
    expect((await screen.findByRole('alert')).textContent).toBe('This listing changed since you reviewed it. Nothing was recorded. This tab couldn’t clear the earlier attempt, so a new request can’t be started here.');
    expect(screen.queryByRole('button')).toBeNull();
    view.unmount();
    render(control());
    await expectHeldSupportOnly();
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
    expect(calls('GET')).toHaveLength(1);
  });

  it.each([
    ['a committed receipt', json(201, RECEIPT), 'This tab couldn’t clear its saved copy of this request. If it appears again, support can confirm it was received.'],
    ['listing_changed', json(409, { detail: 'listing_changed' }), 'This listing changed since you reviewed it. Nothing was recorded. This tab couldn’t clear the earlier attempt, so a new request can’t be started here.'],
    ['listing_ineligible', json(409, { detail: 'listing_ineligible' }), "This listing isn't available for an Enterprise Wire / Escrow.com request right now."],
  ])('ends retry durably after %s when removal is refused but storage still reads and writes', async (_name, outcome, message) => {
    server.get.push(json(200, REVIEW));
    server.post.push(outcome);
    refuseStorage({ remove: () => true });
    const view = render(control());
    await confirm();
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    const key = postKey(0);
    // Storage itself records the end of retry: the exact permission is withdrawn
    // and the exact record carries the settled marker. Nothing else was written.
    expect(sessionStorage.getItem(permissionKey())).not.toBe(key);
    expect(sessionStorage.getItem(permissionKey())).toBe('withdrawn');
    expect(JSON.parse(sessionStorage.getItem(storageKey()) ?? 'null')).toEqual({ ...JSON.parse(storageAtPost[0] ?? 'null'), state: 'settled' });
    expect(storedEntries()).toHaveLength(2);
    // A reload loses this document's memory: a fresh module still finds support only.
    vi.resetModules();
    const fresh = await import('@/lib/enterprise-settlement-attempts');
    expect(fresh.readEnterpriseAttempt(LISTING, BUYER)).toMatchObject({ kind: 'held', attempt: { idempotency_key: key } });
    view.unmount();
    render(control());
    await expectHeldSupportOnly();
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

  it('documents the total-refusal residual: only this document remembers a settled attempt', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(201, RECEIPT));
    const view = render(control());
    refuseStorage({ set: key => key.startsWith(ENTERPRISE_STORAGE_PREFIX) && calls('POST').length > 0, remove: () => true });
    await confirm();
    expect(await screen.findByText('Request received')).toBeTruthy();
    const key = postKey(0);
    expect(sessionStorage.getItem(permissionKey())).toBe(key);
    view.unmount();
    render(control());
    await expectHeldSupportOnly();
    // A reload would find the retryable pair; a same-key retry replays the receipt (no new intake).
    vi.resetModules();
    const fresh = await import('@/lib/enterprise-settlement-attempts');
    expect(fresh.readEnterpriseAttempt(LISTING, BUYER).kind).toBe('pending');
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
  const SESSION_ERROR = 'We couldn\'t confirm your session for this request. Please try again.';
  const REFUSED = 'This account can’t send an Enterprise Wire / Escrow.com request right now.';

  it('refreshes once through the existing session recovery after a review 401 and repeats only the GET', async () => {
    renewSession('refreshed-session');
    server.get.push(json(401, { detail: 'first_party_session_required' }), json(200, REVIEW));
    render(control());
    await openReview();
    expect(mocks.refreshAuth).toHaveBeenCalledTimes(1);
    expect(calls('GET')).toHaveLength(2);
    expect(calls('GET')[1][1].headers).toMatchObject({ Authorization: 'Bearer refreshed-session', 'X-CSRF-Token': csrf('refreshed-session') });
    expect(calls('POST')).toHaveLength(0);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('bounds review recovery to one refresh and then offers an explicit retry on the listing', async () => {
    renewSession('refreshed-session');
    server.get.push(json(401, {}), json(401, {}));
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL }));
    expect((await screen.findByRole('alert')).textContent).toBe(SESSION_ERROR);
    expect(mocks.refreshAuth).toHaveBeenCalledTimes(1);
    expect(calls('GET')).toHaveLength(2);
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    server.get.push(json(200, REVIEW));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('form', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
    expect(calls('POST')).toHaveLength(0);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('reports a failed review recovery without sending the buyer to sign-in', async () => {
    mocks.refreshAuth.mockRejectedValue(new Error('refresh unavailable'));
    server.get.push(json(401, {}));
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL }));
    expect((await screen.findByRole('alert')).textContent).toBe(SESSION_ERROR);
    expect(calls('GET')).toHaveLength(1);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('answers a review 403 with neutral support and neither refresh nor sign-in', async () => {
    server.get.push(json(403, { detail: 'account_not_eligible' }));
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL }));
    expect((await screen.findByRole('alert')).textContent).toBe(REFUSED);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('link', { name: 'contact support' }).getAttribute('href')).toBe('/support');
    expect(mocks.refreshAuth).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(calls('GET')).toHaveLength(1);
  });

  it('recovers a submission 401 explicitly and needs an explicit same-key retry; the POST is never replayed', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(401, { detail: 'first_party_session_required' }));
    render(control());
    await confirm();
    const key = postKey(0);
    renewSession('renewed-session');
    fireEvent.click(await screen.findByRole('button', { name: 'Restore session' }));
    // 'Confirming your session…' is shown first; wait for the completed recovery state.
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Your session is confirmed. Retry the same request to check it; it won’t create a duplicate.'));
    expect(mocks.refreshAuth).toHaveBeenCalledTimes(1);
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
    mocks.refreshAuth.mockRejectedValue(new Error('refresh unavailable'));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore session' }));
    expect((await screen.findByRole('alert')).textContent).toBe('We couldn’t confirm your session. Your request is kept in this tab; try again in a moment.');
    expect(screen.getByRole('button', { name: 'Restore session' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull();
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
    expect(JSON.parse(sessionStorage.getItem(storageKey()) ?? 'null')?.idempotency_key).toBe(postKey(0));
  });

  // Terminal refusal through the real shared refresh: 'terminal session refusal' below.

  it('answers a submission 403 with neutral support, keeps the attempt and offers no sign-in or refresh', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(403, { detail: 'account_not_eligible' }));
    render(control());
    await confirm();
    expect((await screen.findByRole('alert')).textContent).toBe(`${REFUSED} Your request is kept in this tab.`);
    expect(screen.queryByRole('button', { name: 'Restore session' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    expect(screen.getByRole('link', { name: 'contact support' })).toBeTruthy();
    expect(mocks.refreshAuth).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(permissionKey())).toBe(postKey(0));
  });
});

describe('page-session owner lifecycle (same account)', () => {
  it.each(OWNER_SIGNALS)('ends the review spinner on a %s owner change, ignores the late review and re-establishes before reviewing again', async signal => {
    const review = held();
    server.get.push(review.reply);
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL }));
    expect(screen.getByRole('status').textContent).toBe('Checking the current listing details…');
    changeOwner(signal);
    expect(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    // The scoped lookups ran again under the new owner.
    expect(mocks.getListingOwnership).toHaveBeenCalledTimes(2);
    await act(async () => review.resolve(200, REVIEW));
    expect(screen.queryByRole('form')).toBeNull();

    // The old token gains no new authority: the next review first refreshes.
    renewSession('renewed-session');
    server.get.push(json(200, REVIEW));
    await openReview();
    expect(mocks.refreshAuth).toHaveBeenCalledTimes(1);
    expect(calls('GET')[1][1].headers).toMatchObject({ Authorization: 'Bearer renewed-session' });
    expect(calls('POST')).toHaveLength(0);
  });

  it.each(OWNER_SIGNALS)('ends the submission spinner on a %s owner change, keeps the key and needs an explicit retry', async signal => {
    const post = held();
    server.get.push(json(200, REVIEW));
    server.post.push(post.reply);
    render(control());
    await confirm();
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    const key = postKey(0);
    changeOwner(signal);
    expect((await screen.findByRole('alert')).textContent).toBe('Your session changed before we could confirm this request. Retrying sends the same request and won’t create a duplicate.');
    expect(screen.queryByText('Submitting request…')).toBeNull();
    await act(async () => post.resolve(201, RECEIPT));
    expect(screen.queryByText('Request received')).toBeNull();
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
    expect(sessionStorage.getItem(permissionKey())).toBe(key);

    renewSession('renewed-session');
    server.post.push(json(200, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(postKey(1)).toBe(key);
    expect(calls('POST')[1][1].headers).toMatchObject({ Authorization: 'Bearer renewed-session' });
    expect(sessionStorage.length).toBe(0);
  });

  it('never sends a retry with a token that was not renewed after an owner change', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(networkError);
    render(control());
    await confirm();
    await screen.findByRole('button', { name: 'Retry the same request' });
    changeOwner('cross-tab');
    // The refresh is skipped or issues nothing new.
    mocks.refreshAuth.mockResolvedValue(undefined);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByRole('button', { name: 'Restore session' })).toBeTruthy();
    expect(calls('POST')).toHaveLength(1);
  });

  it('ignores an ownership lookup that resolves after an owner change', async () => {
    let resolveFirst!: (value: boolean) => void;
    mocks.getListingOwnership
      .mockImplementationOnce(() => new Promise<boolean>(done => { resolveFirst = done; }))
      .mockResolvedValue(false);
    render(control());
    await waitFor(() => expect(mocks.getListingOwnership).toHaveBeenCalledTimes(1));
    changeOwner('bfcache');
    expect(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
    await act(async () => resolveFirst(true));
    expect(screen.getByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('auth lifecycle', () => {
  const seed = () => {
    sessionStorage.setItem(storageKey(LISTING, BUYER), JSON.stringify(storedAttempt()));
    sessionStorage.setItem(storageKey(OTHER_LISTING, BUYER), JSON.stringify(storedAttempt({ listing_id: OTHER_LISTING })));
    sessionStorage.setItem(storageKey(LISTING, OTHER_BUYER), JSON.stringify(storedAttempt()));
  };
  const ours = () => storedEntries().map(([key]) => key).filter(key => key?.startsWith(ENTERPRISE_STORAGE_PREFIX)).sort();
  const realStore = async () => {
    const { useAuthStore } = await vi.importActual<typeof import('@/store/auth')>('@/store/auth');
    useAuthStore.setState({ user: null, token: null, isAuthenticated: false, hydrated: true, isLoading: false, pendingTwoFactor: null });
    sessionStorage.clear();
    return useAuthStore;
  };
  const account = (id: string) => ({ id, email: 'buyer@example.test' }) as unknown as User;

  it('keeps the same account’s attempts through hydration, refresh and re-authentication after expiry', async () => {
    const store = await realStore();
    seed();
    store.setState({ token: TOKEN, user: null, isAuthenticated: true });
    store.setState({ user: account(BUYER) });
    expect(ours()).toEqual([storageKey(LISTING, BUYER), storageKey(OTHER_LISTING, BUYER)].sort());
    store.setState({ token: 'rotated-session' });
    // Expiry clears the session without logout; the same account can sign back in and retry.
    store.setState({ token: null, user: null, isAuthenticated: false });
    store.setState({ token: 'renewed-session', user: account(BUYER), isAuthenticated: true });
    expect(ours()).toEqual([storageKey(LISTING, BUYER), storageKey(OTHER_LISTING, BUYER)].sort());
  });

  it('clears every attempt on logout even with no listing mounted', async () => {
    const store = await realStore();
    store.setState({ token: TOKEN, user: account(BUYER), isAuthenticated: true });
    seed();
    await store.getState().logout();
    expect(ours()).toEqual([]);
    expect(store.getState().token).toBeNull();
  });

  it('keeps clearing other keys on logout when one removal is refused and withdraws a refused retry permission', async () => {
    const store = await realStore();
    store.setState({ token: TOKEN, user: account(BUYER), isAuthenticated: true });
    seed();
    const key = storedAttempt().idempotency_key;
    sessionStorage.setItem(permissionKey(LISTING, BUYER), key);
    sessionStorage.setItem(permissionKey(OTHER_LISTING, BUYER), key);
    refuseStorage({ remove: entry => entry === storageKey(LISTING, BUYER) || entry === permissionKey(LISTING, BUYER) });
    await store.getState().logout();
    expect(ours()).toEqual([permissionKey(LISTING, BUYER), storageKey(LISTING, BUYER)].sort());
    expect(sessionStorage.getItem(permissionKey(LISTING, BUYER))).toBe('withdrawn');
    expect(readEnterpriseAttempt(LISTING, BUYER)).toMatchObject({ kind: 'held' });
  });

  it('drops the previous account’s attempts on an account switch', async () => {
    const store = await realStore();
    store.setState({ token: TOKEN, user: account(BUYER), isAuthenticated: true });
    seed();
    store.setState({ token: 'other-session', user: null });
    store.setState({ user: account(OTHER_BUYER) });
    expect(ours()).toEqual([storageKey(LISTING, OTHER_BUYER)]);
  });

  it('reads and clears nothing while the switch is off', async () => {
    const store = await realStore();
    vi.stubEnv(FLAG, 'false');
    seed();
    const before = ours();
    store.setState({ token: TOKEN, user: account(OTHER_BUYER), isAuthenticated: true });
    await store.getState().logout();
    expect(ours()).toEqual(before);
  });
});

describe('terminal session refusal', () => {
  const LISTING_PATH = '/listings/enterprise-dataset';
  const LISTING_LOGIN = `/login?redirect=${encodeURIComponent(LISTING_PATH)}`;
  const RESTORED = 'Your earlier request on this listing hasn’t been confirmed yet. Retrying sends the same request and won’t create a duplicate.';
  const refusal = () => new AxiosError('refused', 'ERR_BAD_REQUEST', undefined, undefined,
    { status: 401, statusText: 'Unauthorized', headers: {}, config: {}, data: {} } as never);
  const navigations = () => vi.mocked(loginNavigation.assign).mock.calls.map(([target]) => target);

  /** The real refresh endpoint terminally refuses the session once `refuse` runs. */
  function refusingRefresh() {
    let refuse!: () => void;
    const pending = new Promise<never>((_, reject) => { refuse = () => reject(refusal()); });
    pending.catch(() => {});
    vi.spyOn(axios, 'post').mockReturnValue(pending);
    return { refuse: () => act(async () => { refuse(); }) };
  }

  beforeEach(() => {
    window.history.replaceState(null, '', LISTING_PATH);
    vi.spyOn(loginNavigation, 'assign').mockImplementation(() => {});
    // The store's refreshAuth delegates to the real shared single-flight refresh,
    // which clears a refused session and performs the sign-in redirect.
    mocks.refreshAuth.mockImplementation(async () => { await refreshAccessToken(mocks.state.token); });
  });

  afterEach(() => { window.history.replaceState(null, '', '/'); });

  it('returns a refused submission recovery to this listing and restores the same account’s attempt only for an explicit retry', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(401, {}));
    const view = render(control());
    await confirm();
    const key = postKey(0);
    const body = postBody(0);
    const refresh = refusingRefresh();
    // Find the button outside act so React can commit the pending phase it needs.
    const restoreButton = await screen.findByRole('button', { name: 'Restore session' });
    await act(async () => { fireEvent.click(restoreButton); });
    await refresh.refuse();
    await waitFor(() => expect(navigations()).toEqual([LISTING_LOGIN]));
    // The shared refresh cleared the refused session; no client-side push.
    expect(mocks.state).toMatchObject({ user: null, token: null, isAuthenticated: false });
    expect(mocks.push).not.toHaveBeenCalled();
    // Sign-in resumes on this listing: only its path, no query, hash, key or token.
    const redirect = new URL(LISTING_LOGIN, 'https://ai.market').searchParams.get('redirect');
    expect(redirect).toBe(LISTING_PATH);
    expect(resumeAuthContinuation(redirect, '/listings')).toBe(LISTING_PATH);
    expect(LISTING_LOGIN).not.toContain(key);

    // The listing loads again after the same account signs in.
    view.unmount();
    signIn(BUYER, 'signed-in-again');
    render(control());
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(RESTORED));
    expect(screen.getByText('Corporate wire · $12,345.67 USD')).toBeTruthy();
    await act(async () => {});
    expect(calls('POST')).toHaveLength(1);
    expect(sessionStorage.getItem(permissionKey())).toBe(key);
    server.post.push(json(200, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry the same request' }));
    expect(await screen.findByText('Request received')).toBeTruthy();
    expect(postKey(1)).toBe(key);
    expect(postBody(1)).toEqual(body);
    expect(calls('POST')[1][1].headers).toMatchObject({ Authorization: 'Bearer signed-in-again' });
    expect(calls('POST')).toHaveLength(2);
  });

  it('returns a refused review recovery to this listing and needs a fresh explicit confirmation', async () => {
    server.get.push(json(401, {}));
    const view = render(control());
    const refresh = refusingRefresh();
    fireEvent.click(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL }));
    await waitFor(() => expect(mocks.refreshAuth).toHaveBeenCalledTimes(1));
    await refresh.refuse();
    await waitFor(() => expect(navigations()).toEqual([LISTING_LOGIN]));
    view.unmount();
    signIn();
    render(control());
    expect(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
    await act(async () => {});
    expect(calls('GET')).toHaveLength(1);
    expect(calls('POST')).toHaveLength(0);
    expect(sessionStorage.getItem(storageKey())).toBeNull();
  });

  it.each([
    ['another account signs in', () => { retireEnterpriseAttempts(null, OTHER_BUYER); signIn(OTHER_BUYER, 'other-session'); }],
    ['the buyer logs out', () => { clearEnterpriseAttempts(); signIn(); }],
  ])('drops the kept attempt when %s after the listing return', async (_name, next) => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(401, {}));
    const view = render(control());
    await confirm();
    const refresh = refusingRefresh();
    const restoreButton = await screen.findByRole('button', { name: 'Restore session' });
    await act(async () => { fireEvent.click(restoreButton); });
    await refresh.refuse();
    await waitFor(() => expect(navigations()).toEqual([LISTING_LOGIN]));
    view.unmount();
    next();
    render(control());
    expect(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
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

  it('keeps bare sign-in for unrelated callers, a stale owner or route, decorated paths and the switch off', async () => {
    vi.spyOn(axios, 'post').mockRejectedValue(refusal());
    // Any other caller of the shared refresh on this page, after a fresh sign-in.
    const unrelated = async () => { signIn(); await expect(refreshAccessToken(TOKEN)).rejects.toBeTruthy(); };
    const holding = async (path: string, change?: () => void) => {
      const release = holdListingLoginReturn(path, authSessionOwner());
      change?.();
      await unrelated();
      release();
    };
    await unrelated();
    await holding(LISTING_PATH, () => advanceAuthSessionOwner(false));
    await holding(LISTING_PATH, () => window.history.replaceState(null, '', '/listings/another-dataset'));
    window.history.replaceState(null, '', LISTING_PATH);
    for (const path of [`${LISTING_PATH}?version=1`, `${LISTING_PATH}#key`, `https://evil.test${LISTING_PATH}`, '/dashboard', `${LISTING_PATH}/x`]) {
      await holding(path);
    }
    vi.stubEnv(FLAG, 'false');
    await holding(LISTING_PATH);
    expect(navigations()).toEqual(Array(9).fill('/login'));
    // Control: the same owner on the exact listing page.
    vi.stubEnv(FLAG, 'true');
    await holding(LISTING_PATH);
    expect(navigations().at(-1)).toBe(LISTING_LOGIN);
    // A released return is gone.
    await unrelated();
    expect(navigations().at(-1)).toBe('/login');
  });
});
