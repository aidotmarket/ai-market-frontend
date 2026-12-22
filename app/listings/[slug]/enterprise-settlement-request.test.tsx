// @vitest-environment jsdom
// S2199 I3 AC7: the listing-only Enterprise Wire / Escrow.com control on the
// #549 library, with the real auth store lifecycle. Native fetch is stubbed; no
// network, browser or service is used.
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TokenResponse, User } from '@/types';
import EnterpriseSettlementRequest, {
  ENTERPRISE_REQUEST_LABEL, ENTERPRISE_REVIEW_COPY,
} from '@/components/EnterpriseSettlementRequest';
import { useAuthStore } from '@/store/auth';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import { ENTERPRISE_IDEMPOTENCY_KEY } from '@/lib/enterprise-settlement';
import { ENTERPRISE_STORAGE_PREFIX } from '@/lib/enterprise-settlement-attempts';

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  authApi: {
    getMe: vi.fn(), logout: vi.fn(), login: vi.fn(), register: vi.fn(), oauthCallback: vi.fn(),
    magicLinkVerify: vi.fn(), verify2FALogin: vi.fn(), isTwoFactorChallenge: vi.fn(() => false),
  },
  refreshAccessToken: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/api/auth', () => mocks.authApi);
vi.mock('@/api/client', () => ({ refreshAccessToken: mocks.refreshAccessToken }));

const FLAG = 'NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED';
const API = 'https://api.example.test';
const LISTING = '11111111-1111-4111-8111-111111111111';
const OTHER_LISTING = '44444444-4444-4444-8444-444444444444';
const A = '22222222-2222-4222-8222-222222222222';
const B = '33333333-3333-4333-8333-333333333333';
const REVISION = `v1.${'c'.repeat(64)}`;
const NEW_REVISION = `v1.${'d'.repeat(64)}`;
const SLUG = 'test-dataset';
const LOGIN_HREF = '/login?redirect=%2Flistings%2Ftest-dataset&continuation=listing';
// Only a deliberate "Sign in again" adds the explicit listing re-authentication marker.
const REAUTH_HREF = '/login?redirect=%2Flistings%2Ftest-dataset&continuation=listing&reauth=listing';
const RECEIPT = { request_id: '66666666-6666-4666-8666-666666666666', reference: 'ESR-ABCDEFGHIJKLMNOP', status: 'received' };
const REVIEW = { listing_label: 'Retail panel', active_version_label: 'Version 3', currency: 'USD', price_cents: 13_421_772_802, review_revision: REVISION };
const SHOWN = {
  listing_id: LISTING, idempotency_key: '55555555-5555-4555-8555-555555555555', rail: 'corporate_wire',
  review_revision: REVISION, currency: 'USD', price_cents: 1_250_000,
} as const;

const TEXT = {
  received: 'Request received',
  submitting: 'Submitting your request…',
  retryKey: 'Retry key (not a receipt):',
  uncertainPost: "We couldn't confirm whether your request was recorded. You can retry the same request; retrying it never creates a second request.",
  restoredPending: 'A request from this tab may not have been recorded. You can retry the same request; it is not sent again unless you choose to.',
  sessionPending: "Your session needs to be renewed, so we couldn't confirm whether your request was recorded. Its details are kept in this tab. Sign in again, then retry the same request; it is not sent again unless you choose to.",
  throttled: "Too many requests right now, so we couldn't confirm whether your request was recorded. Its details are kept in this tab. Wait a few minutes, then retry the same request.",
  unavailable: "The service is temporarily unavailable, so we couldn't confirm whether your request was recorded. Its details are kept in this tab. Try the same request again later.",
  held: "We can't confirm whether your request was recorded. Please don't submit it again.",
  conflict: "This request conflicts with one already recorded, so nothing new was sent. Please don't submit it again.",
  unreadable: "We can't read this tab's saved request details, so we can't tell whether a request was recorded. Please don't submit it again.",
  recent: 'Support can look up your recent requests from your account.',
  changed: "The listing's price or version changed before your request was recorded. Nothing was submitted. Review the current details to continue.",
  ineligible: 'This listing is no longer eligible for an enterprise request. Nothing was submitted.',
  owner: "You own this listing, so you can't request it.",
  existingOrder: 'You already have an order for this listing. You can find it in your orders.',
  orders: "We couldn't confirm your account's ownership and orders for this listing, so we can't offer this request right now. Please try again.",
  signIn: 'Your session needs to be renewed. Sign in again to continue.',
  unavailableListing: "Enterprise requests aren't available for this listing right now.",
  reviewThrottled: 'Too many requests right now. Please wait a few minutes and try again.',
  reviewUnavailable: 'This service is temporarily unavailable. Please try again later.',
  notSent: "Your request wasn't sent. Please try again.",
  unavailableStorage: "This tab's saved request details can't be read right now, so a request can't be started or checked here. Nothing was sent. If you already sent one from this tab, please don't submit it again.",
  missing: "This tab can no longer read this request's saved details, so it can't be retried here, and we can't confirm whether it was recorded. Please don't submit it again.",
  retryNotSent: "Your retry wasn't sent, and we still can't confirm whether your earlier request was recorded. Please don't submit it again.",
  sessionSupport: 'Your session also needs to be renewed. Sign in again before contacting support; nothing is sent again.',
};

function jwt(sub: string, { exp = Math.floor(Date.now() / 1000) + 3600, session = 'session-a' } = {}) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256' })}.${encode({ sub, session_id: session, exp, type: 'access' })}.signature`;
}

function reply(status: number, body?: unknown, headers: Record<string, string> = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
}

type Handler = (init: RequestInit) => Response | Promise<Response>;
type Call = { method: string; path: string; search: string; headers: Record<string, string>; body?: Record<string, unknown> };

let calls: Call[];
let ownership: Handler;
let orders: Handler;
let reviews: Handler[];
let postReplies: Handler[];
const fetchMock = vi.fn();

/** A response held until released; the caller's abort rejects it like a real fetch. */
function gate() {
  let release!: (response: Response) => void;
  const handler: Handler = init => new Promise<Response>((resolve, reject) => {
    release = resolve;
    init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });
  return { handler, release: (response: Response) => act(async () => { release(response); }) };
}

const posts = () => calls.filter(call => call.method === 'POST');
const reviewGets = () => calls.filter(call => call.method === 'GET' && call.path.endsWith('/enterprise-settlement-request'));
const recordKey = (account = A, listing = LISTING) => `${ENTERPRISE_STORAGE_PREFIX}${listing}:${account}`;
const permissionKey = (account = A, listing = LISTING) => `${ENTERPRISE_STORAGE_PREFIX}retry:${listing}:${account}`;

function enterpriseEntries() {
  return Object.fromEntries(Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index)!)
    .filter(key => key.startsWith(ENTERPRISE_STORAGE_PREFIX)).map(key => [key, sessionStorage.getItem(key)]));
}

function storeAttempt(attempt: Record<string, unknown> = SHOWN, permission: string | null = SHOWN.idempotency_key, account = A) {
  sessionStorage.setItem(recordKey(account), JSON.stringify({ v: 1, ...attempt }));
  if (permission !== null) sessionStorage.setItem(permissionKey(account), permission);
}

function authState(account: string | null, token = account ? jwt(account) : null) {
  return account
    ? { user: { id: account } as User, token, isAuthenticated: true, hydrated: true, isLoading: false, pendingTwoFactor: null }
    : { user: null, token: null, isAuthenticated: false, hydrated: true, isLoading: false, pendingTwoFactor: null };
}

function setAuth(account: string | null, token?: string) {
  act(() => { useAuthStore.setState(authState(account, token)); });
}

function renderControl(listingId = LISTING, slug = SLUG) {
  return render(<EnterpriseSettlementRequest listingId={listingId} slug={slug} />);
}

/** A notice by its exact text and live-region role (a transient progress status never matches). */
async function expectNotice(text: string, role: 'status' | 'alert') {
  expect((await screen.findByText(text)).getAttribute('role')).toBe(role);
}

const requestButton = () => screen.findByRole('button', { name: ENTERPRISE_REQUEST_LABEL });

async function openReview() {
  fireEvent.click(await requestButton());
  return screen.findByRole<HTMLButtonElement>('button', { name: 'Submit request' });
}

async function confirm(rail: 'Corporate wire' | 'Escrow.com' = 'Corporate wire') {
  const submit = await openReview();
  fireEvent.click(screen.getByRole('radio', { name: rail }));
  fireEvent.click(submit);
}

type Method = 'getItem' | 'setItem' | 'removeItem' | 'key';
function refuse(method: Method, when: (key: string) => boolean = key => key.startsWith(ENTERPRISE_STORAGE_PREFIX)) {
  const original = Storage.prototype[method] as unknown as (...args: unknown[]) => unknown;
  return vi.spyOn(Storage.prototype, method).mockImplementation(function (this: Storage, ...args: unknown[]) {
    if (when(String(args[0]))) throw new DOMException('denied', 'SecurityError');
    return original.apply(this, args);
  } as never);
}

beforeEach(() => {
  calls = [];
  ownership = () => reply(200, { is_owner: false });
  orders = () => reply(200, []);
  reviews = [];
  postReplies = [];
  vi.stubEnv(FLAG, 'true');
  vi.stubEnv('NEXT_PUBLIC_API_URL', API);
  sessionStorage.clear();
  localStorage.clear();
  mocks.push.mockReset();
  Object.values(mocks.authApi).forEach(mock => mock.mockReset());
  mocks.authApi.isTwoFactorChallenge.mockReturnValue(false);
  mocks.authApi.logout.mockResolvedValue(undefined);
  mocks.refreshAccessToken.mockReset();
  fetchMock.mockReset().mockImplementation(async (input: string, init: RequestInit) => {
    const url = new URL(input);
    calls.push({
      method: init.method ?? 'GET', path: url.pathname, search: url.search, headers: { ...(init.headers as Record<string, string>) },
      ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    if (url.pathname.endsWith('/ownership')) return ownership(init);
    if (url.pathname === '/api/v1/orders/mine') return orders(init);
    if (url.pathname === `/api/v1/listings/${LISTING}/enterprise-settlement-request` || url.pathname === `/api/v1/listings/${OTHER_LISTING}/enterprise-settlement-request`) {
      if (init.method === 'GET') return (reviews.shift() ?? (() => reply(200, REVIEW)))(init);
      return (postReplies.shift() ?? (() => reply(599)))(init);
    }
    return reply(599);
  });
  vi.stubGlobal('fetch', fetchMock);
  useAuthStore.setState(authState(A));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('disabled and neutral states', () => {
  it('is inert with the build switch off: no network, no storage and no sign-in redirect', async () => {
    vi.stubEnv(FLAG, 'false');
    storeAttempt();
    const before = enterpriseEntries();
    renderControl();
    fireEvent.click(await requestButton());
    await expectNotice(TEXT.unavailableListing, 'status');
    expect(screen.queryByText(SHOWN.idempotency_key, { exact: false })).toBeNull();
    cleanup();
    setAuth(null);
    const { container } = renderControl();
    expect(container.innerHTML).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(enterpriseEntries()).toEqual(before);
  });

  it.each<[string, Partial<ReturnType<typeof useAuthStore.getState>>]>([
    ['hydration', { hydrated: false }],
    ['loading', { isLoading: true }],
    ['a pending two-factor sign-in', { pendingTwoFactor: { preAuthToken: 'pre', expiresAt: Date.now() + 60_000 } }],
    ['an unconfirmed account', { user: null }],
  ])('stays neutral during %s without reading storage or the network', (_label, state) => {
    storeAttempt();
    const getItem = vi.spyOn(Storage.prototype, 'getItem');
    useAuthStore.setState(state);
    const { container } = renderControl();
    expect(container.innerHTML).toBe('');
    expect(getItem.mock.calls.filter(([key]) => String(key).startsWith(ENTERPRISE_STORAGE_PREFIX))).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends a signed-out buyer to listing-local sign-in only on a deliberate click, with no draft', async () => {
    setAuth(null);
    renderControl();
    expect(mocks.push).not.toHaveBeenCalled();
    fireEvent.click(await requestButton());
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith(LOGIN_HREF);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);
  });

  it('offers no sign-in path for a non-canonical listing path', () => {
    setAuth(null);
    const { container } = renderControl(LISTING, 'Test_Dataset');
    expect(container.innerHTML).toBe('');
  });

  it('mounts signed in without any request, then reviews only after a click', async () => {
    renderControl();
    expect(await requestButton()).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(enterpriseEntries()).toEqual({});
  });
});

describe('review', () => {
  it('reviews the current active version from the server with exact copy and an explicit rail choice', async () => {
    renderControl();
    const submit = await openReview();
    expect(calls.map(call => `${call.method} ${call.path}${call.search}`)).toEqual([
      `GET /api/v1/listings/${LISTING}/ownership`,
      'GET /api/v1/orders/mine?limit=100&offset=0',
      `GET /api/v1/listings/${LISTING}/enterprise-settlement-request`,
    ]);
    // The control carries no selected or deep-linked version: the server review names the active one.
    expect(reviewGets()[0].search).toBe('');
    expect(reviewGets()[0].headers.Authorization).toBe(`Bearer ${useAuthStore.getState().token}`);
    expect(reviewGets()[0].headers['X-CSRF-Token']).toMatch(/^[0-9a-f]{64}$/);
    const region = screen.getByRole('region', { name: 'Enterprise Wire / Escrow.com request' });
    expect(within(region).getByText('Retail panel')).toBeTruthy();
    expect(within(region).getByText('Active version')).toBeTruthy();
    expect(within(region).getByText('Version 3')).toBeTruthy();
    expect(within(region).getByText('$134,217,728.02 USD')).toBeTruthy();
    expect(within(region).getByText(ENTERPRISE_REVIEW_COPY)).toBeTruthy();
    expect(within(region).getByRole('group', { name: 'Payment preference' })).toBeTruthy();
    const wire = screen.getByRole<HTMLInputElement>('radio', { name: 'Corporate wire' });
    const escrow = screen.getByRole<HTMLInputElement>('radio', { name: 'Escrow.com' });
    expect([wire.checked, escrow.checked]).toEqual([false, false]);
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    // No form fields beyond the rail: no contact, notes, fee or attachments.
    expect(region.querySelectorAll('input:not([type=radio]), textarea, select')).toHaveLength(0);
    // Choosing a rail is not an attempt.
    fireEvent.click(escrow);
    expect(submit.disabled).toBe(false);
    expect(posts()).toHaveLength(0);
    expect(enterpriseEntries()).toEqual({});
  });

  it('omits the active version row for an unversioned listing', async () => {
    reviews.push(() => reply(200, { ...REVIEW, active_version_label: null, price_cents: 1_000_000 }));
    renderControl();
    await openReview();
    expect(screen.queryByText('Active version')).toBeNull();
    expect(screen.getByText('$10,000.00 USD')).toBeTruthy();
  });

  it.each<[string, () => void, 'status' | 'alert', string, number]>([
    ['the owner', () => { ownership = () => reply(200, { is_owner: true }); }, 'status', TEXT.owner, 1],
    ['an existing order', () => { orders = () => reply(200, [{ id: '77777777-7777-4777-8777-777777777777', listing_id: LISTING, status: 'pending_fulfillment' }]); }, 'status', TEXT.existingOrder, 2],
    ['a failed order lookup', () => { orders = () => reply(500); }, 'alert', TEXT.orders, 2],
    ['a malformed ownership answer', () => { ownership = () => reply(200, { is_owner: 'no' }); }, 'alert', TEXT.orders, 1],
    ['a network failure', () => { ownership = () => Promise.reject(new TypeError('offline')); }, 'alert', TEXT.orders, 1],
  ])('fails closed for %s before any review', async (_label, arrange, role, text, reads) => {
    arrange();
    renderControl();
    fireEvent.click(await requestButton());
    await expectNotice(text, role);
    expect(calls).toHaveLength(reads);
    expect(reviewGets()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Submit request' })).toBeNull();
    expect(enterpriseEntries()).toEqual({});
  });

  it.each<[number, 'status' | 'alert', string, unknown]>([
    [404, 'status', TEXT.unavailableListing, undefined],
    [409, 'status', TEXT.unavailableListing, { detail: 'listing_ineligible' }],
    [429, 'alert', TEXT.reviewThrottled, undefined],
    [503, 'alert', TEXT.reviewUnavailable, undefined],
    [401, 'alert', TEXT.signIn, undefined],
    [200, 'alert', "We couldn't load the request details. Please try again.", { ...REVIEW, contact: 'x' }],
  ])('shows a buyer-safe notice for a %s review and stores nothing', async (status, role, text, body) => {
    reviews.push(() => reply(status, body));
    renderControl();
    fireEvent.click(await requestButton());
    await expectNotice(text, role);
    expect(screen.queryByRole('button', { name: 'Submit request' })).toBeNull();
    expect(posts()).toHaveLength(0);
    expect(enterpriseEntries()).toEqual({});
  });

  it('asks an expired session to sign in again on click and keeps the stored attempt for the same buyer', async () => {
    storeAttempt();
    setAuth(A, jwt(A, { exp: Math.floor(Date.now() / 1000) - 60 }));
    renderControl();
    // An expired bearer stays neutral: no attempt shown and nothing sent.
    fireEvent.click(await requestButton());
    await expectNotice(TEXT.signIn, 'alert');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith(REAUTH_HREF);
    expect(fetchMock).not.toHaveBeenCalled();
    setAuth(A, jwt(A, { session: 'session-b' }));
    expect(await screen.findByText(TEXT.restoredPending)).toBeTruthy();
    expect(screen.getByText(SHOWN.idempotency_key)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('submit', () => {
  it('sends one confirmed request behind a synchronous guard and shows the committed receipt', async () => {
    const post = gate();
    postReplies.push(post.handler);
    renderControl();
    const submit = await openReview();
    fireEvent.click(screen.getByRole('radio', { name: 'Escrow.com' }));
    // Two activations before React can re-render: only the in-memory guard stops the second.
    await act(async () => { submit.click(); submit.click(); });
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(submit.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe(TEXT.submitting);
    expect(screen.getByRole('region', { name: 'Enterprise Wire / Escrow.com request' }).getAttribute('aria-busy')).toBe('true');
    const [sent] = posts();
    const key = sent.headers['Idempotency-Key'];
    expect(key).toMatch(ENTERPRISE_IDEMPOTENCY_KEY);
    expect(sent.body).toEqual({ rail: 'escrow_com', review_revision: REVISION, currency: 'USD', price_cents: REVIEW.price_cents, confirmed: true });
    // Persisted before the POST, disarmed, with no token, contact or receipt.
    expect(JSON.parse(sessionStorage.getItem(recordKey())!)).toEqual({
      v: 1, listing_id: LISTING, idempotency_key: key, rail: 'escrow_com', review_revision: REVISION, currency: 'USD', price_cents: REVIEW.price_cents,
    });
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
    expect(screen.queryByText(TEXT.received)).toBeNull();

    await post.release(reply(201, RECEIPT));
    const receipt = await screen.findByText(TEXT.received);
    expect(receipt.closest('[role=status]')?.textContent).toBe(`${TEXT.received}Reference: ${RECEIPT.reference}`);
    expect(screen.queryByText(TEXT.retryKey, { exact: false })).toBeNull();
    expect(posts()).toHaveLength(1);
    expect(enterpriseEntries()).toEqual({});
  });

  it.each<[string, Handler]>([
    ['network loss', () => Promise.reject(new TypeError('offline'))],
    ['a 500', () => reply(500)],
    ['a malformed success', () => reply(201, { ...RECEIPT, reference: 'not-a-reference' })],
  ])('after %s keeps the exact attempt and offers an explicit same-key retry, never a receipt', async (_label, failure) => {
    postReplies.push(failure, () => reply(200, RECEIPT));
    renderControl();
    await confirm();
    expect(await screen.findByText(TEXT.uncertainPost)).toBeTruthy();
    const key = posts()[0].headers['Idempotency-Key'];
    expect(screen.getByText(key)).toBeTruthy();
    expect(screen.getByText(TEXT.retryKey, { exact: false })).toBeTruthy();
    expect(screen.queryByText(TEXT.received)).toBeNull();
    expect(sessionStorage.getItem(permissionKey())).toBe(key);
    // Nothing is retried on its own.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(posts()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Retry same request' }));
    expect(await screen.findByText(TEXT.received)).toBeTruthy();
    expect(posts()).toHaveLength(2);
    expect(posts()[1].headers['Idempotency-Key']).toBe(key);
    expect(posts()[1].body).toEqual(posts()[0].body);
    expect(enterpriseEntries()).toEqual({});
  });

  it('after a 401 following the POST keeps the exact pending key and offers a deliberate sign-in, never an automatic send', async () => {
    postReplies.push(() => reply(401));
    renderControl();
    await confirm();
    expect(await screen.findByText(TEXT.sessionPending)).toBeTruthy();
    const key = posts()[0].headers['Idempotency-Key'];
    expect(screen.getByText(key)).toBeTruthy();
    expect(screen.queryByText(TEXT.received)).toBeNull();
    expect(sessionStorage.getItem(permissionKey())).toBe(key);
    expect(screen.getByRole('button', { name: 'Retry same request' })).toBeTruthy();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(posts()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith(REAUTH_HREF);
    expect(posts()).toHaveLength(1);

    // A fresh bearer for the same buyer: a new generation shows the same attempt, nothing sent.
    setAuth(A, jwt(A, { session: 'session-renewed' }));
    expect(await screen.findByText(TEXT.restoredPending)).toBeTruthy();
    expect(screen.getByText(key)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign in again' })).toBeNull();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(posts()).toHaveLength(1);

    postReplies.push(() => reply(200, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry same request' }));
    expect(await screen.findByText(TEXT.received)).toBeTruthy();
    expect(posts().map(call => call.headers['Idempotency-Key'])).toEqual([key, key]);
    expect(posts()[1].headers.Authorization).not.toBe(posts()[0].headers.Authorization);
    expect(enterpriseEntries()).toEqual({});
  });

  it('after a 401 following an explicit retry keeps the shown key and offers sign-in without resending', async () => {
    storeAttempt();
    postReplies.push(() => reply(401));
    renderControl();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry same request' }));
    expect(await screen.findByText(TEXT.sessionPending)).toBeTruthy();
    expect(posts().map(call => call.headers['Idempotency-Key'])).toEqual([SHOWN.idempotency_key]);
    expect(screen.getByText(SHOWN.idempotency_key)).toBeTruthy();
    expect(sessionStorage.getItem(permissionKey())).toBe(SHOWN.idempotency_key);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(posts()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith(REAUTH_HREF);
    expect(posts()).toHaveLength(1);
  });

  it('keeps the shown attempt and offers sign-in when the bearer expires before an explicit retry, sending nothing', async () => {
    storeAttempt();
    setAuth(A, jwt(A, { exp: Math.floor(Date.now() / 1000) + 60 }));
    renderControl();
    const retryButton = await screen.findByRole('button', { name: 'Retry same request' });
    const later = Date.now() + 120_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    fireEvent.click(retryButton);
    expect(await screen.findByText(TEXT.sessionPending)).toBeTruthy();
    expect(screen.getByText(SHOWN.idempotency_key)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(permissionKey())).toBe(SHOWN.idempotency_key);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith(REAUTH_HREF);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each<[number, string, Record<string, string>, string | null]>([
    [429, TEXT.throttled, { 'Retry-After': '30' }, 'The service asked to wait about 30 seconds.'],
    [429, TEXT.throttled, {}, null],
    [503, TEXT.unavailable, {}, null],
  ])('preserves the attempt through a %s without a countdown it cannot verify', async (status, copy, headers, wait) => {
    postReplies.push(() => reply(status, { detail: 'busy' }, headers));
    renderControl();
    await confirm();
    expect(await screen.findByText(copy)).toBeTruthy();
    expect(screen.queryByText(/asked to wait/) === null).toBe(wait === null);
    if (wait) expect(screen.getByText(wait)).toBeTruthy();
    const key = posts()[0].headers['Idempotency-Key'];
    expect(JSON.parse(sessionStorage.getItem(recordKey())!).idempotency_key).toBe(key);
    expect(screen.getByRole('button', { name: 'Retry same request' })).toBeTruthy();
  });

  it('restores the exact attempt after a reload for the same buyer and never sends it on its own', async () => {
    postReplies.push(() => Promise.reject(new TypeError('offline')));
    renderControl();
    await confirm();
    await screen.findByText(TEXT.uncertainPost);
    const key = posts()[0].headers['Idempotency-Key'];
    cleanup();
    calls = [];

    renderControl();
    expect(await screen.findByText(TEXT.restoredPending)).toBeTruthy();
    expect(screen.getByText(key)).toBeTruthy();
    expect(screen.getByText('Corporate wire · $134,217,728.02 USD', { exact: false })).toBeTruthy();
    expect(screen.queryByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeNull();
    expect(calls).toEqual([]);

    postReplies.push(() => reply(200, RECEIPT));
    fireEvent.click(screen.getByRole('button', { name: 'Retry same request' }));
    expect(await screen.findByText(TEXT.received)).toBeTruthy();
    expect(posts().map(call => call.headers['Idempotency-Key'])).toEqual([key]);
    expect(reviewGets()).toHaveLength(0);
  });

  it('turns a definitive listing change into a fresh review, a new rail choice and a new key', async () => {
    postReplies.push(() => reply(409, { detail: 'listing_changed' }), () => reply(201, RECEIPT));
    reviews.push(() => reply(200, REVIEW), () => reply(200, { ...REVIEW, price_cents: 1_500_000, review_revision: NEW_REVISION }));
    renderControl();
    await confirm('Escrow.com');
    await expectNotice(TEXT.changed, 'alert');
    expect(enterpriseEntries()).toEqual({});
    const first = posts()[0].headers['Idempotency-Key'];

    fireEvent.click(screen.getByRole('button', { name: 'Review current details' }));
    const submit = await screen.findByRole<HTMLButtonElement>('button', { name: 'Submit request' });
    expect(reviewGets()).toHaveLength(2);
    expect(screen.getByText('$15,000.00 USD')).toBeTruthy();
    // Affirmative reconfirmation: no rail carries over.
    expect(submit.disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Corporate wire' }));
    fireEvent.click(submit);
    expect(await screen.findByText(TEXT.received)).toBeTruthy();
    const second = posts()[1];
    expect(second.headers['Idempotency-Key']).not.toBe(first);
    expect(second.headers['Idempotency-Key']).toMatch(ENTERPRISE_IDEMPOTENCY_KEY);
    expect(second.body).toEqual({ rail: 'corporate_wire', review_revision: NEW_REVISION, currency: 'USD', price_cents: 1_500_000, confirmed: true });
  });

  it('reports a definitively ineligible listing and clears the attempt', async () => {
    postReplies.push(() => reply(409, { detail: 'listing_ineligible' }));
    renderControl();
    await confirm();
    expect(await screen.findByText(TEXT.ineligible)).toBeTruthy();
    expect(enterpriseEntries()).toEqual({});
    expect(screen.getByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeTruthy();
  });

  it.each<[string, number, string, string]>([
    ['an idempotency conflict', 409, 'idempotency_conflict', TEXT.conflict],
    ['invalid input', 422, 'invalid', TEXT.held],
  ])('stops after %s and offers authenticated support with the retry key', async (_label, status, detail, copy) => {
    postReplies.push(() => reply(status, { detail }));
    renderControl();
    await confirm();
    expect(await screen.findByText(copy)).toBeTruthy();
    const key = posts()[0].headers['Idempotency-Key'];
    expect(screen.getByText(key)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'ai.market support' }).getAttribute('href')).toBe('/support');
    expect(screen.queryByRole('button', { name: 'Retry same request' })).toBeNull();
    expect(screen.queryByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeNull();
    expect(JSON.parse(sessionStorage.getItem(recordKey())!).idempotency_key).toBe(key);
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
  });

  it('rechecks ownership at submit and sends nothing for a buyer who became the owner', async () => {
    renderControl();
    const submit = await openReview();
    ownership = () => reply(200, { is_owner: true });
    fireEvent.click(screen.getByRole('radio', { name: 'Corporate wire' }));
    fireEvent.click(submit);
    expect(await screen.findByText(TEXT.owner)).toBeTruthy();
    expect(posts()).toHaveLength(0);
    expect(enterpriseEntries()).toEqual({});
  });
});

describe('interrupted and unreadable storage', () => {
  it('restores an interrupted flight as support only, with its key and no retry', async () => {
    storeAttempt(SHOWN, null);
    renderControl();
    expect(await screen.findByText(TEXT.held)).toBeTruthy();
    expect(screen.getByText(SHOWN.idempotency_key)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry same request' })).toBeNull();
    expect(screen.queryByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    ['malformed', () => { sessionStorage.setItem(recordKey(), '{"v":1}'); }],
    ['an orphaned retry permission', () => { sessionStorage.setItem(permissionKey(), SHOWN.idempotency_key); }],
  ])('offers authenticated support by account and recent requests, without a key, when storage is %s', async (_label, arrange) => {
    arrange();
    renderControl();
    expect(await screen.findByText(TEXT.unreadable)).toBeTruthy();
    expect(screen.getByText(TEXT.recent, { exact: false })).toBeTruthy();
    expect(screen.queryByText(TEXT.retryKey, { exact: false })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry same request' })).toBeNull();
    expect(screen.queryByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each<[string, boolean, (key: string) => boolean]>([
    ['a stored attempt', true, key => key.startsWith(ENTERPRISE_STORAGE_PREFIX)],
    ['an empty record beside its retry permission', false, key => key === permissionKey()],
  ])('stays neutral on mount when %s cannot be read, then explains on click with no network', async (_label, stored, when) => {
    if (stored) storeAttempt();
    const denied = refuse('getItem', when);
    renderControl();
    // Neutral: the ordinary control, no warning, no key and nothing read from the network.
    const button = await requestButton();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(TEXT.unreadable)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(button);
    // The copy is a paragraph inside the uncertain-state alert container.
    expect(within(await screen.findByRole('alert')).getByText(TEXT.unavailableStorage)).toBeTruthy();
    expect(screen.getByText(TEXT.recent, { exact: false })).toBeTruthy();
    expect(screen.queryByText(TEXT.retryKey, { exact: false })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry same request' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit request' })).toBeNull();
    expect(screen.queryByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    denied.mockRestore();
    // Nothing was written, removed or minted.
    expect(enterpriseEntries()).toEqual(stored
      ? { [recordKey()]: JSON.stringify({ v: 1, ...SHOWN }), [permissionKey()]: SHOWN.idempotency_key } : {});
  });

  it('never sends when the attempt cannot be stored first', async () => {
    refuse('setItem');
    renderControl();
    await confirm();
    await expectNotice(TEXT.notSent, 'alert');
    expect(posts()).toHaveLength(0);
    // The spent review is not reused: the next try fetches a fresh one.
    fireEvent.click(screen.getByRole('button', { name: ENTERPRISE_REQUEST_LABEL }));
    await screen.findByRole('button', { name: 'Submit request' });
    expect(reviewGets()).toHaveLength(2);
  });
});

describe('a shown attempt is never lost (S2199 R1)', () => {
  /** Mutate storage only, as another script or a storage fault might. */
  const removeBoth = () => { sessionStorage.removeItem(recordKey()); sessionStorage.removeItem(permissionKey()); };
  const OTHER_KEY = '88888888-8888-4888-8888-888888888888';

  async function expectSupportOnly(key: string, copy: string, postCount: number) {
    expect(await screen.findByText(copy)).toBeTruthy();
    expect(screen.getByText(key)).toBeTruthy();
    expect(screen.getByText(TEXT.retryKey, { exact: false })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'ai.market support' }).getAttribute('href')).toBe('/support');
    expect(screen.queryByRole('button', { name: 'Retry same request' })).toBeNull();
    expect(screen.queryByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit request' })).toBeNull();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(posts()).toHaveLength(postCount);
  }

  it('keeps a displayed ambiguous attempt for support when both entries disappear before Retry', async () => {
    postReplies.push(() => reply(500));
    renderControl();
    await confirm();
    await screen.findByText(TEXT.uncertainPost);
    const key = posts()[0].headers['Idempotency-Key'];
    removeBoth();
    fireEvent.click(screen.getByRole('button', { name: 'Retry same request' }));
    await expectSupportOnly(key, TEXT.missing, 1);
    expect(reviewGets()).toHaveLength(1);
    // Nothing is written back or minted.
    expect(enterpriseEntries()).toEqual({});
  });

  it('keeps a restored attempt for support when both entries disappear before Retry', async () => {
    storeAttempt();
    renderControl();
    const retryButton = await screen.findByRole('button', { name: 'Retry same request' });
    removeBoth();
    fireEvent.click(retryButton);
    await expectSupportOnly(SHOWN.idempotency_key, TEXT.missing, 0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    ['replaced by a different attempt', () => { storeAttempt({ ...SHOWN, idempotency_key: OTHER_KEY }, OTHER_KEY); }],
    ['malformed', () => { sessionStorage.setItem(recordKey(), '{"v":1}'); }],
    ['unreadable', () => { refuse('getItem'); }],
  ])('never substitutes another attempt or a fresh start when the shown record is %s', async (_label, arrange) => {
    storeAttempt();
    renderControl();
    const retryButton = await screen.findByRole('button', { name: 'Retry same request' });
    arrange();
    fireEvent.click(retryButton);
    await expectSupportOnly(SHOWN.idempotency_key, TEXT.missing, 0);
    expect(screen.queryByText(OTHER_KEY)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a retry refused before sending honestly, keeping the earlier uncertainty and key', async () => {
    storeAttempt();
    renderControl();
    const retryButton = await screen.findByRole('button', { name: 'Retry same request' });
    // The permission can be neither removed nor withdrawn, so the retry is never sent.
    refuse('removeItem', key => key === permissionKey());
    refuse('setItem', key => key === permissionKey());
    fireEvent.click(retryButton);
    await expectSupportOnly(SHOWN.idempotency_key, TEXT.retryNotSent, 0);
    expect(screen.queryByText(TEXT.notSent)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leaves an ordinary empty mount unchanged', async () => {
    renderControl();
    expect(await requestButton()).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('401 sign-in without retry permission (S2199 R1)', () => {
  let unreadable: boolean;
  beforeEach(() => { unreadable = false; });

  /** The retry permission cannot be re-armed; optionally storage becomes unreadable once the POST is answered. */
  function deny(afterPost: 'held' | 'unreadable') {
    refuse('setItem', key => key === permissionKey());
    refuse('getItem', key => unreadable && key.startsWith(ENTERPRISE_STORAGE_PREFIX));
    postReplies.push(() => { unreadable = afterPost === 'unreadable'; return reply(401); });
  }

  async function expectSignInSupport(copy: string, key: string | null) {
    expect(await screen.findByText(copy)).toBeTruthy();
    expect(screen.getByText(TEXT.sessionSupport)).toBeTruthy();
    if (key) expect(screen.getByText(key)).toBeTruthy();
    else expect(screen.queryByText(TEXT.retryKey, { exact: false })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry same request' })).toBeNull();
    expect(screen.queryByRole('button', { name: ENTERPRISE_REQUEST_LABEL })).toBeNull();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(posts()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith(REAUTH_HREF);
    expect(posts()).toHaveLength(1);
    expect(reviewGets().length).toBeLessThanOrEqual(1);
  }

  it.each<['held' | 'unreadable', string, boolean]>([
    ['held', TEXT.held, true],
    ['unreadable', TEXT.unreadable, false],
  ])('after the POST, a %s outcome still offers the marked sign-in, support only', async (fault, copy, keyShown) => {
    deny(fault);
    renderControl();
    await confirm();
    await waitFor(() => expect(posts()).toHaveLength(1));
    const key = posts()[0].headers['Idempotency-Key'];
    await expectSignInSupport(copy, keyShown ? key : null);
    unreadable = false;
    // The exact record is kept and never re-armed; no fresh key was minted.
    expect(JSON.parse(sessionStorage.getItem(recordKey())!).idempotency_key).toBe(key);
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
  });

  it.each<['held' | 'unreadable', string]>([
    ['held', TEXT.held],
    ['unreadable', TEXT.missing],
  ])('after an explicit retry, a %s outcome still offers the marked sign-in and keeps the known key', async (fault, copy) => {
    storeAttempt();
    deny(fault);
    renderControl();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry same request' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].headers['Idempotency-Key']).toBe(SHOWN.idempotency_key);
    await expectSignInSupport(copy, SHOWN.idempotency_key);
    unreadable = false;
    expect(JSON.parse(sessionStorage.getItem(recordKey())!).idempotency_key).toBe(SHOWN.idempotency_key);
    expect(sessionStorage.getItem(permissionKey())).toBeNull();
  });

  it('renders no dead sign-in control for a non-canonical listing path', async () => {
    storeAttempt();
    deny('held');
    renderControl(LISTING, 'Test_Dataset');
    fireEvent.click(await screen.findByRole('button', { name: 'Retry same request' }));
    expect(await screen.findByText(TEXT.held)).toBeTruthy();
    expect(screen.getByText(SHOWN.idempotency_key)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign in again' })).toBeNull();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(posts()).toHaveLength(1);
  });
});

describe('scope races', () => {
  it('ignores a late receipt after an account switch and holds the attempt for the original buyer (A→B→A)', async () => {
    const post = gate();
    postReplies.push(post.handler);
    renderControl();
    await confirm();
    await waitFor(() => expect(posts()).toHaveLength(1));
    const key = posts()[0].headers['Idempotency-Key'];

    setAuth(B);
    await post.release(reply(201, RECEIPT));
    expect(await requestButton()).toBeTruthy();
    expect(screen.queryByText(TEXT.received)).toBeNull();
    expect(screen.queryByText(key)).toBeNull();

    setAuth(A);
    expect(await screen.findByText(TEXT.held)).toBeTruthy();
    expect(screen.getByText(key)).toBeTruthy();
    expect(screen.queryByText(TEXT.received)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry same request' })).toBeNull();
    expect(posts()).toHaveLength(1);
  });

  it('discards a review fetched before A→B→A; the new generation needs a fresh review', async () => {
    const review = gate();
    reviews.push(review.handler);
    renderControl();
    fireEvent.click(await requestButton());
    await waitFor(() => expect(reviewGets()).toHaveLength(1));
    setAuth(B);
    setAuth(A);
    await review.release(reply(200, REVIEW));
    expect(await requestButton()).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Submit request' })).toBeNull();
    fireEvent.click(await requestButton());
    await screen.findByRole('button', { name: 'Submit request' });
    expect(reviewGets()).toHaveLength(2);
    expect(posts()).toHaveLength(0);
  });

  it('keeps a visible control from a retired auth owner from acting', async () => {
    renderControl();
    const submit = await openReview();
    fireEvent.click(screen.getByRole('radio', { name: 'Corporate wire' }));
    const reads = calls.length;
    act(() => { advanceAuthSessionOwner(false); });
    fireEvent.click(submit);
    // The stale control only opens a fresh generation; nothing is read or sent.
    expect(await requestButton()).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Submit request' })).toBeNull();
    expect(calls).toHaveLength(reads);
    expect(enterpriseEntries()).toEqual({});
  });

  it('suppresses a late receipt after an owner change and keeps the attempt for support', async () => {
    const post = gate();
    postReplies.push(post.handler);
    renderControl();
    await confirm();
    await waitFor(() => expect(posts()).toHaveLength(1));
    const key = posts()[0].headers['Idempotency-Key'];
    act(() => { advanceAuthSessionOwner(false); });
    await post.release(reply(201, RECEIPT));
    expect(await screen.findByText(TEXT.held)).toBeTruthy();
    expect(screen.getByText(key)).toBeTruthy();
    expect(screen.queryByText(TEXT.received)).toBeNull();
    expect(posts()).toHaveLength(1);
  });

  it('retires the generation on bearer rotation and keeps the same buyer\'s attempt', async () => {
    const post = gate();
    postReplies.push(post.handler);
    renderControl();
    await confirm();
    await waitFor(() => expect(posts()).toHaveLength(1));
    const key = posts()[0].headers['Idempotency-Key'];
    setAuth(A, jwt(A, { session: 'session-rotated' }));
    await post.release(reply(201, RECEIPT));
    expect(await screen.findByText(TEXT.held)).toBeTruthy();
    expect(screen.getByText(key)).toBeTruthy();
    expect(screen.queryByText(TEXT.received)).toBeNull();
  });

  it('keys each generation by an opaque credential sequence, never the raw bearer, and never revives T1→T2→T1', async () => {
    const first = jwt(A, { session: 'session-one' });
    const second = jwt(A, { session: 'session-two' });
    setAuth(A, first);
    const review = gate();
    reviews.push(review.handler);
    const { container } = renderControl();
    fireEvent.click(await requestButton());
    await waitFor(() => expect(reviewGets()).toHaveLength(1));
    setAuth(A, second);
    setAuth(A, first);
    await review.release(reply(200, REVIEW));
    expect(await requestButton()).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Submit request' })).toBeNull();

    const node = container.querySelector('section')!;
    const fiberKey = Object.keys(node).find(name => name.startsWith('__reactFiber$'))!;
    const keys: string[] = [];
    for (let fiber = (node as unknown as Record<string, { key: string | null; return: unknown }>)[fiberKey];
      fiber; fiber = fiber.return as typeof fiber) {
      if (fiber.key !== null) keys.push(fiber.key);
    }
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(key).not.toContain(first);
      expect(key).not.toContain(first.split('.')[1]);
      expect(key).not.toContain(second);
    }
    expect(container.innerHTML).not.toContain(first.split('.')[1]);
    expect(posts()).toHaveLength(0);
  });

  it('ignores a review for a listing the page has left', async () => {
    const review = gate();
    reviews.push(review.handler);
    const view = renderControl();
    fireEvent.click(await requestButton());
    await waitFor(() => expect(reviewGets()).toHaveLength(1));
    view.rerender(<EnterpriseSettlementRequest listingId={OTHER_LISTING} slug="other-dataset" />);
    await review.release(reply(200, REVIEW));
    expect(await requestButton()).toBeTruthy();
    expect(screen.queryByText('Retail panel')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit request' })).toBeNull();
  });
});

describe('auth lifecycle cleanup', () => {
  it('clears this tab\'s attempts on explicit logout and stays neutral to the next buyer', async () => {
    postReplies.push(() => Promise.reject(new TypeError('offline')));
    renderControl();
    await confirm();
    await screen.findByText(TEXT.uncertainPost);
    storeAttempt(SHOWN, SHOWN.idempotency_key, B);
    await act(async () => { await useAuthStore.getState().logout(); });
    expect(enterpriseEntries()).toEqual({});
    expect(await requestButton()).toBeTruthy();
    expect(mocks.push).not.toHaveBeenCalled();
    setAuth(A);
    expect(await requestButton()).toBeTruthy();
    expect(screen.queryByText(TEXT.restoredPending)).toBeNull();
  });

  it('keeps the same buyer\'s attempt through re-authentication and retires it when another account is confirmed', async () => {
    storeAttempt();
    setAuth(null);
    renderControl();
    expect(await requestButton()).toBeTruthy();

    mocks.authApi.getMe.mockResolvedValueOnce({ id: A });
    await act(async () => { await useAuthStore.getState().completeSession({ access_token: jwt(A, { session: 'session-b' }), token_type: 'bearer' } as TokenResponse); });
    expect(await screen.findByText(TEXT.restoredPending)).toBeTruthy();
    expect(screen.getByText(SHOWN.idempotency_key)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();

    mocks.authApi.getMe.mockResolvedValueOnce({ id: B });
    await act(async () => { await useAuthStore.getState().completeSession({ access_token: jwt(B), token_type: 'bearer' } as TokenResponse); });
    expect(enterpriseEntries()).toEqual({});
    expect(await requestButton()).toBeTruthy();
    expect(screen.queryByText(SHOWN.idempotency_key)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
