// @vitest-environment jsdom
import React from 'react';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EnterpriseSettlementRequest, {
  ENTERPRISE_PREFERENCE_COPY, ENTERPRISE_REQUEST_LABEL,
} from '@/components/EnterpriseSettlementRequest';
import {
  ENTERPRISE_STORAGE_PREFIX, enterpriseSettlementCandidate, type EnterpriseSettlementCandidate,
} from '@/lib/enterprise-settlement';
import { clearEnterpriseAttempts, retireEnterpriseAttempts } from '@/lib/enterprise-settlement-attempts';
import ListingPurchasePanel from '@/components/ListingPurchasePanel';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import type { ListingVersion, User } from '@/types';

type AuthState = {
  user: { id: string; email?: string } | null; token: string | null;
  isAuthenticated: boolean; hydrated: boolean; isLoading: boolean;
};

const mocks = vi.hoisted(() => ({
  state: {} as AuthState,
  push: vi.fn(), getMyOrders: vi.fn(), getListingOwnership: vi.fn(), apiGet: vi.fn(), authLogout: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/store/auth', () => ({
  useAuthStore: Object.assign(() => mocks.state, { getState: () => mocks.state }),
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
const storedAttempt = (overrides: Record<string, unknown> = {}) => ({ v: 1, listing_id: LISTING,
  idempotency_key: '3f0e0d0c-0b0a-4908-8706-050403020100', rail: 'corporate_wire', review_revision: REVISION,
  currency: 'USD', price_cents: 1_234_567, ...overrides });
const calls = (method: 'GET' | 'POST') => fetchMock.mock.calls.filter(([, init]) => init.method === method);
const postKey = (index: number) => (calls('POST')[index][1].headers as Record<string, string>)['Idempotency-Key'];
const postBody = (index: number) => JSON.parse(calls('POST')[index][1].body as string);
const control = (listingId = LISTING) => <EnterpriseSettlementRequest listingId={listingId} slug="enterprise-dataset" />;

function signIn(id = BUYER, token = TOKEN) {
  Object.assign(mocks.state, { user: { id, email: 'buyer@example.test' }, token, isAuthenticated: true, hydrated: true, isLoading: false });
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
  vi.stubEnv(FLAG, 'true');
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
  });

  it('accepts exactly $10,000.00 one-time USD and rejects every boundary below or beside it', () => {
    expect(enterpriseSettlementCandidate(eligible, {})).toBe(true);
    expect(enterpriseSettlementCandidate({ ...eligible, pricing: { price: 12345.67, pricing_type: 'one_time', currency: 'USD' } }, {})).toBe(true);
    for (const price of [0, 9999.99, 9999.999, 10000.001, Number.NaN, Infinity, -10000, 1e13]) {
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
    [401, { detail: 'first_party_session_required' }, 'Sign in again to review this request.'],
  ])('reports review status %s accurately', async (status, body, message) => {
    server.get.push(json(status, body));
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(calls('POST')).toHaveLength(0);
  });

  it('refuses to use a credential issued to another account', async () => {
    const claims = btoa(JSON.stringify({ sub: OTHER_BUYER })).replace(/=+$/, '');
    signIn(BUYER, `header.${claims}.signature`);
    render(control());
    fireEvent.click(await screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL }));
    expect(await screen.findByText('Sign in again to review this request.')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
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
    expect(sessionStorage.length).toBe(1);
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

  it('keeps a session refusal for the same owner and offers a listing-local sign-in', async () => {
    server.get.push(json(200, REVIEW));
    server.post.push(json(401, { detail: 'first_party_session_required' }));
    render(control());
    await confirm();
    expect((await screen.findByRole('alert')).textContent).toBe('Sign in again to this account to check this request.');
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login?redirect=/listings/enterprise-dataset');
    expect(sessionStorage.getItem(storageKey())).not.toBeNull();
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

  async function expectSupportOnly() {
    expect((await screen.findByRole('alert')).textContent).toBe(UNCERTAIN);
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
    await expectSupportOnly();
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
    await expectSupportOnly();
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
    expect(screen.getByRole('button', { name: 'Retry the same request' })).toBeTruthy();
    expect(sessionStorage.getItem(storageKey())).toBe(existing);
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
