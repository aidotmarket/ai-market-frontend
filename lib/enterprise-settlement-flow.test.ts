// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENTERPRISE_IDEMPOTENCY_KEY } from './enterprise-settlement';
import {
  fetchEnterpriseSettlementReview, type EnterpriseScope, type EnterpriseSettlementAttempt, type EnterpriseSettlementReview,
} from './enterprise-settlement-api';
import {
  ENTERPRISE_STORAGE_PREFIX, clearEnterpriseAttemptsOnLogout, readEnterpriseAttempt, retireEnterpriseAttemptsForAccount,
} from './enterprise-settlement-attempts';
import {
  restoreEnterpriseAttempt, retryEnterpriseSettlementRequest, submitEnterpriseSettlementRequest,
} from './enterprise-settlement-flow';

const API = 'https://api.example.test';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const OTHER_ACCOUNT = '33333333-3333-4333-8333-333333333333';
const LISTING = '11111111-1111-4111-8111-111111111111';
const OTHER_LISTING = '44444444-4444-4444-8444-444444444444';
const REVISION = `v1.${'c'.repeat(64)}`;
const NEW_REVISION = `v1.${'d'.repeat(64)}`;

function jwt(sub: string, exp = Math.floor(Date.now() / 1000) + 3600, session = 'session-a') {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256' })}.${encode({ sub, session_id: session, exp, type: 'access' })}.signature`;
}

const reviewBody = { listing_label: 'Dataset', active_version_label: null, currency: 'USD', price_cents: 1_250_000, review_revision: REVISION };
const receipt = { request_id: '66666666-6666-4666-8666-666666666666', reference: 'ESR-ABCDEFGHIJKLMNOP', status: 'received' };

function reply(status: number, body?: unknown, headers: Record<string, string> = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
}

type Post = { key: string; body: Record<string, unknown>; permissionAtSend: string | null; recordAtSend: string | null };
let current: boolean;
let token: string;
let review: unknown;
let ownership: unknown;
let orders: unknown;
let posts: Post[];
let postReplies: ((init: RequestInit) => Response | Promise<Response>)[];
const fetchMock = vi.fn();

const recordKey = (account = ACCOUNT) => `${ENTERPRISE_STORAGE_PREFIX}${LISTING}:${account}`;
const permissionKey = (account = ACCOUNT) => `${ENTERPRISE_STORAGE_PREFIX}retry:${LISTING}:${account}`;

function scope(overrides: Partial<EnterpriseScope> = {}): EnterpriseScope {
  return { accountId: ACCOUNT, listingId: LISTING, token, isCurrent: () => current, ...overrides };
}

async function freshReview(target: EnterpriseScope = scope()): Promise<EnterpriseSettlementReview> {
  const result = await fetchEnterpriseSettlementReview(target);
  if (!result.ok) throw new Error(`review failed: ${result.failure}`);
  return result.value;
}

async function submit(rail: 'corporate_wire' | 'escrow_com' = 'corporate_wire', target = scope()) {
  return submitEnterpriseSettlementRequest(target, { review: await freshReview(target), rail, confirmed: true });
}

/** A deliberate confirmation of one specific review object, which may already be spent. */
function confirmWith(target: EnterpriseScope, reviewed: unknown, rail: 'corporate_wire' | 'escrow_com' = 'corporate_wire') {
  return submitEnterpriseSettlementRequest(target, { review: reviewed, rail, confirmed: true });
}

/** The stored attempt as restore would show it to the user. */
function shown(): EnterpriseSettlementAttempt {
  const found = readEnterpriseAttempt(LISTING, ACCOUNT);
  if (found.kind !== 'pending' && found.kind !== 'held') throw new Error(`no attempt to show: ${found.kind}`);
  return found.attempt;
}

/** An explicit retry of the attempt shown (by default the one stored right now). */
async function retry(expected: EnterpriseSettlementAttempt = shown(), target = scope()) {
  return retryEnterpriseSettlementRequest(target, expected);
}

// An attempt shown to the user, never stored unless a test writes it.
const SHOWN: EnterpriseSettlementAttempt = {
  listing_id: LISTING, idempotency_key: '55555555-5555-4555-8555-555555555555', rail: 'corporate_wire',
  review_revision: REVISION, currency: 'USD', price_cents: 1_250_000,
};

function storeAttempt(attempt: EnterpriseSettlementAttempt, permission: string | null = attempt.idempotency_key) {
  sessionStorage.setItem(recordKey(), JSON.stringify({ v: 1, ...attempt }));
  if (permission === null) sessionStorage.removeItem(permissionKey());
  else sessionStorage.setItem(permissionKey(), permission);
}

function storageSnapshot() {
  return Object.fromEntries(Array.from({ length: sessionStorage.length }, (_, index) => {
    const key = sessionStorage.key(index)!;
    return [key, sessionStorage.getItem(key)];
  }));
}

function queuePost(...replies: ((init: RequestInit) => Response | Promise<Response>)[]) {
  postReplies.push(...replies);
}

type Method = 'getItem' | 'setItem' | 'removeItem' | 'key';
function refuse(method: Method, when: (key: string) => boolean = () => true) {
  const original = Storage.prototype[method] as unknown as (...args: unknown[]) => unknown;
  return vi.spyOn(Storage.prototype, method).mockImplementation(function (this: Storage, ...args: unknown[]) {
    if (when(String(args[0]))) throw new DOMException('denied', 'SecurityError');
    return original.apply(this, args);
  } as never);
}

beforeEach(() => {
  current = true;
  token = jwt(ACCOUNT);
  review = reviewBody;
  ownership = { is_owner: false };
  orders = [];
  posts = [];
  postReplies = [];
  vi.stubEnv('NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED', 'true');
  vi.stubEnv('NEXT_PUBLIC_API_URL', API);
  sessionStorage.clear();
  fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === `/api/v1/listings/${LISTING}/ownership`) return reply(200, ownership);
    if (path === '/api/v1/orders/mine') return reply(200, orders);
    if (path.endsWith('/enterprise-settlement-request') && init.method === 'GET') return reply(200, review);
    if (path !== `/api/v1/listings/${LISTING}/enterprise-settlement-request`) return reply(599);
    const headers = init.headers as Record<string, string>;
    posts.push({
      key: headers['Idempotency-Key'], body: JSON.parse(String(init.body)),
      permissionAtSend: sessionStorage.getItem(permissionKey()), recordAtSend: sessionStorage.getItem(recordKey()),
    });
    const next = postReplies.shift();
    return next ? next(init) : reply(598);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  sessionStorage.clear();
});

describe('enterprise settlement flow switch and scope', () => {
  it('with the switch off sends nothing and touches no storage, even when called', async () => {
    const live = scope();
    const reviewed = await freshReview(live);
    fetchMock.mockClear();
    vi.stubEnv('NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED', 'false');
    const get = vi.spyOn(Storage.prototype, 'getItem');
    const set = vi.spyOn(Storage.prototype, 'setItem');
    expect(restoreEnterpriseAttempt(live)).toEqual({ kind: 'not_sent', failure: 'disabled' });
    expect(await submitEnterpriseSettlementRequest(live, { review: reviewed, rail: 'escrow_com', confirmed: true }))
      .toEqual({ kind: 'not_sent', failure: 'disabled' });
    expect(await retry(SHOWN, live)).toEqual({ kind: 'not_sent', failure: 'disabled' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('refuses a known account mismatch and an expired credential before storage or network', async () => {
    const reviewed = await freshReview();
    fetchMock.mockClear();
    const mismatch = scope({ token: jwt(OTHER_ACCOUNT) });
    expect(restoreEnterpriseAttempt(mismatch)).toEqual({ kind: 'not_sent', failure: 'account_mismatch' });
    expect(await submitEnterpriseSettlementRequest(mismatch, { review: reviewed, rail: 'escrow_com', confirmed: true }))
      .toEqual({ kind: 'not_sent', failure: 'account_mismatch' });
    const expired = scope({ token: jwt(ACCOUNT, Math.floor(Date.now() / 1000) - 5) });
    expect(await submitEnterpriseSettlementRequest(expired, { review: reviewed, rail: 'escrow_com', confirmed: true }))
      .toEqual({ kind: 'not_sent', failure: 'credential' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it('requires an explicit confirmation of a review fetched for this listing and account', async () => {
    const live = scope();
    const reviewed = await freshReview(live);
    const otherListing = await fetchEnterpriseSettlementReview(scope({ listingId: OTHER_LISTING }));
    const otherGeneration = await freshReview(scope());
    fetchMock.mockClear();
    for (const confirmation of [
      { review: { ...reviewed }, rail: 'escrow_com', confirmed: true },
      { review: reviewBody, rail: 'escrow_com', confirmed: true },
      { review: reviewed, rail: 'escrow_com', confirmed: false },
      { review: reviewed, rail: 'swift', confirmed: true },
      { review: otherListing.ok ? otherListing.value : null, rail: 'escrow_com', confirmed: true },
      { review: otherGeneration, rail: 'escrow_com', confirmed: true },
    ]) {
      expect(await submitEnterpriseSettlementRequest(live, confirmation as never)).toEqual({ kind: 'not_sent', failure: 'invalid' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it('a review from a retired, aborted or A→B→A scope never authorizes a submission from a new live scope', async () => {
    // A caller that builds one scope per generation, as the integration requires.
    let generation = 0;
    let owner = ACCOUNT;
    const generationScope = (accountId = owner, signal?: AbortSignal): EnterpriseScope => {
      const mine = ++generation;
      return scope({ accountId, token: jwt(accountId), isCurrent: () => mine === generation && owner === accountId, signal });
    };
    const confirm = (target: EnterpriseScope, reviewed: unknown) =>
      submitEnterpriseSettlementRequest(target, { review: reviewed, rail: 'escrow_com', confirmed: true });

    // Retired: the same account and listing, a later generation.
    const a1 = generationScope();
    const fromA1 = await freshReview(a1);
    const a2 = generationScope();
    expect(a1.isCurrent()).toBe(false);
    // A→B→A: the account switches away and back; the first review is still void.
    owner = OTHER_ACCOUNT;
    generationScope(OTHER_ACCOUNT);
    owner = ACCOUNT;
    const a3 = generationScope();
    // Aborted: the page departed while its scope otherwise still reads current.
    const departure = new AbortController();
    const departing = generationScope(ACCOUNT, departure.signal);
    const fromDeparting = await freshReview(departing);
    departure.abort();
    expect(departing.isCurrent()).toBe(true);
    fetchMock.mockClear();
    expect(await confirm(departing, fromDeparting)).toEqual({ kind: 'not_sent', failure: 'stale' });
    expect(await confirm({ ...departing, signal: undefined }, fromDeparting)).toEqual({ kind: 'not_sent', failure: 'invalid' });
    const a4 = generationScope();
    expect([a1, a2, a3, departing].map(retired => retired.isCurrent())).toEqual([false, false, false, false]);
    expect(a4.isCurrent()).toBe(true);
    expect(await confirm(a1, fromA1)).toEqual({ kind: 'not_sent', failure: 'stale' });
    for (const retired of [fromA1, fromDeparting]) {
      expect(await confirm(a4, retired)).toEqual({ kind: 'not_sent', failure: 'invalid' });
    }

    // A non-latching isCurrent that reads current again does not revive a review once seen retired.
    let flapping = true;
    const flappingScope = scope({ isCurrent: () => flapping });
    const fromFlapping = await freshReview(flappingScope);
    fetchMock.mockClear();
    flapping = false;
    expect(await confirm(flappingScope, fromFlapping)).toEqual({ kind: 'not_sent', failure: 'stale' });
    expect(await confirm({ ...flappingScope, isCurrent: () => true }, fromFlapping)).toEqual({ kind: 'not_sent', failure: 'invalid' });
    flapping = true;
    expect(await confirm(flappingScope, fromFlapping)).toEqual({ kind: 'not_sent', failure: 'invalid' });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(posts).toHaveLength(0);
    expect(sessionStorage.length).toBe(0);

    // The same current owner's own fresh review is still an explicit confirmation.
    queuePost(() => reply(201, receipt));
    expect(await confirm(a4, await freshReview(a4))).toMatchObject({ kind: 'received' });
    expect(posts).toHaveLength(1);
  });
});

describe('enterprise settlement new submission', () => {
  it('persists the exact attempt, verifies it disarmed, POSTs once and settles on a verified receipt', async () => {
    queuePost(() => reply(201, receipt));
    const outcome = await submit('escrow_com');
    expect(outcome).toEqual({ kind: 'received', receipt, settled: true });
    expect(posts).toHaveLength(1);
    const [post] = posts;
    expect(post.key).toMatch(ENTERPRISE_IDEMPOTENCY_KEY);
    expect(post.body).toEqual({ rail: 'escrow_com', review_revision: REVISION, currency: 'USD', price_cents: 1_250_000, confirmed: true });
    expect(post.permissionAtSend).toBeNull();
    expect(JSON.parse(post.recordAtSend!)).toEqual({
      v: 1, listing_id: LISTING, idempotency_key: post.key, rail: 'escrow_com', review_revision: REVISION, currency: 'USD', price_cents: 1_250_000,
    });
    expect(restoreEnterpriseAttempt(scope())).toEqual({ kind: 'stored', stored: { kind: 'none' } });
    expect(fetchMock.mock.calls.map(([url, init]) => `${init.method} ${new URL(url).pathname}`)).toEqual([
      `GET /api/v1/listings/${LISTING}/enterprise-settlement-request`,
      `GET /api/v1/listings/${LISTING}/ownership`,
      'GET /api/v1/orders/mine',
      `POST /api/v1/listings/${LISTING}/enterprise-settlement-request`,
    ]);
  });

  it('a separate confirmed intent after a receipt needs a fresh review and uses a fresh key', async () => {
    queuePost(() => reply(201, receipt), () => reply(201, { ...receipt, request_id: '88888888-8888-4888-8888-888888888888' }));
    const live = scope();
    const first = await freshReview(live);
    expect(await confirmWith(live, first)).toMatchObject({ kind: 'received' });
    // The consumed review never authorizes another POST, even in the same live generation.
    expect(await confirmWith(live, first)).toEqual({ kind: 'not_sent', failure: 'invalid' });
    expect(posts).toHaveLength(1);
    expect(await confirmWith(live, await freshReview(live))).toMatchObject({ kind: 'received' });
    expect(posts).toHaveLength(2);
    expect(posts[0].key).not.toBe(posts[1].key);
  });

  it('one review authorizes at most one POST across overlapping confirmations', async () => {
    queuePost(() => reply(201, receipt), () => reply(201, { ...receipt, request_id: '88888888-8888-4888-8888-888888888888' }));
    const live = scope();
    const reviewed = await freshReview(live);
    fetchMock.mockClear();
    // Both start before either settles; the first completes before the second's eligibility read would.
    const first = confirmWith(live, reviewed);
    const second = confirmWith(live, reviewed);
    expect(await second).toEqual({ kind: 'not_sent', failure: 'invalid' });
    expect(await first).toEqual({ kind: 'received', receipt, settled: true });
    // After the receipt the same review is still spent.
    expect(await confirmWith(live, reviewed)).toEqual({ kind: 'not_sent', failure: 'invalid' });
    expect(posts).toHaveLength(1);
    expect(fetchMock.mock.calls.map(([url, init]) => `${init.method} ${new URL(url).pathname}`)).toEqual([
      `GET /api/v1/listings/${LISTING}/ownership`,
      'GET /api/v1/orders/mine',
      `POST /api/v1/listings/${LISTING}/enterprise-settlement-request`,
    ]);
    // A separately reviewed, reconfirmed intent succeeds with its own key.
    expect(await confirmWith(live, await freshReview(live))).toMatchObject({ kind: 'received' });
    expect(posts).toHaveLength(2);
    expect(posts[1].key).not.toBe(posts[0].key);
  });

  it('persists and POSTs only the rail and scope captured at confirmation, whatever the caller mutates during eligibility', async () => {
    const mutable = { ...scope() } as { -readonly [K in keyof EnterpriseScope]: EnterpriseScope[K] };
    const reviewed = await freshReview(mutable);
    const confirmation = { review: reviewed as unknown, rail: 'corporate_wire' as string, confirmed: true as boolean };
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const passthrough = fetchMock.getMockImplementation()!;
    fetchMock.mockClear();
    fetchMock.mockImplementationOnce(async (url: string, init: RequestInit) => { await gate; return passthrough(url, init); });
    queuePost(() => reply(201, receipt));

    const flight = submitEnterpriseSettlementRequest(mutable, confirmation as never);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // While ownership is outstanding the caller changes its confirmation and scope objects.
    confirmation.rail = 'escrow_com';
    confirmation.confirmed = false;
    confirmation.review = { ...reviewBody, review_revision: NEW_REVISION, price_cents: 1 };
    mutable.listingId = OTHER_LISTING;
    mutable.accountId = OTHER_ACCOUNT;
    mutable.token = jwt(OTHER_ACCOUNT);
    release();

    expect(await flight).toEqual({ kind: 'received', receipt, settled: true });
    expect(posts).toHaveLength(1);
    // Transmitted and persisted (the record as stored at send time) are the original confirmation.
    expect(posts[0].body).toEqual({ rail: 'corporate_wire', review_revision: REVISION, currency: 'USD', price_cents: 1_250_000, confirmed: true });
    expect(JSON.parse(posts[0].recordAtSend!)).toEqual({
      v: 1, listing_id: LISTING, idempotency_key: posts[0].key, rail: 'corporate_wire', review_revision: REVISION,
      currency: 'USD', price_cents: 1_250_000,
    });
    const last = fetchMock.mock.calls.at(-1)!;
    expect(new URL(last[0]).pathname).toBe(`/api/v1/listings/${LISTING}/enterprise-settlement-request`);
    expect((last[1].headers as Record<string, string>).Authorization).toBe(`Bearer ${token}`);
    expect(readEnterpriseAttempt(OTHER_LISTING, OTHER_ACCOUNT)).toEqual({ kind: 'none' });
  });

  it('fails closed on ownership, orders or lookup failure without storage or POST', async () => {
    const live = scope();
    const spent = await freshReview(live);
    ownership = { is_owner: true };
    expect(await confirmWith(live, spent)).toEqual({ kind: 'not_eligible', reason: 'owner' });
    // A review consumed by a confirmation that ended ineligible is spent too.
    ownership = { is_owner: false };
    expect(await confirmWith(live, spent)).toEqual({ kind: 'not_sent', failure: 'invalid' });
    ownership = { is_owner: true };
    expect(await submit()).toEqual({ kind: 'not_eligible', reason: 'owner' });
    ownership = { is_owner: false };
    orders = [{ id: '77777777-7777-4777-8777-000000000001', listing_id: LISTING, status: 'pending_fulfillment' }];
    expect(await submit()).toEqual({ kind: 'not_eligible', reason: 'existing_order' });
    orders = { detail: 'oops' };
    expect(await submit()).toEqual({ kind: 'not_sent', failure: 'unavailable' });
    ownership = { is_owner: 'no' };
    expect(await submit()).toEqual({ kind: 'not_sent', failure: 'unavailable' });
    expect(posts).toHaveLength(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('a stored attempt blocks a new key and is returned instead', async () => {
    queuePost(() => reply(503, { detail: 'intake_unavailable' }));
    await submit();
    const before = posts.length;
    const live = scope();
    const reviewed = await freshReview(live);
    const outcome = await confirmWith(live, reviewed, 'escrow_com');
    expect(outcome).toMatchObject({ kind: 'stored', stored: { kind: 'pending' } });
    expect(posts).toHaveLength(before);
    // A confirmation refused for stored intent does not consume its review.
    sessionStorage.clear();
    queuePost(() => reply(201, receipt));
    expect(await confirmWith(live, reviewed, 'escrow_com')).toMatchObject({ kind: 'received' });
    expect(posts).toHaveLength(before + 1);
  });

  it('refuses to send when the record cannot be persisted', async () => {
    refuse('setItem');
    expect(await submit()).toEqual({ kind: 'not_sent', failure: 'unavailable' });
    expect(posts).toHaveLength(0);
  });

  it('refuses to send under total storage refusal', async () => {
    const live = scope();
    const reviewed = await freshReview(live);
    (['getItem', 'setItem', 'removeItem', 'key'] as Method[]).forEach(method => refuse(method));
    expect(await submitEnterpriseSettlementRequest(live, { review: reviewed, rail: 'escrow_com', confirmed: true }))
      .toEqual({ kind: 'stored', stored: { kind: 'unavailable' } });
    expect(posts).toHaveLength(0);
  });
});

describe('enterprise settlement ambiguity, retry and reconciliation', () => {
  it('network loss is ambiguous; an explicit same-key retry replays the exact attempt to a verified receipt', async () => {
    queuePost(() => { throw new TypeError('Failed to fetch'); });
    expect(await submit('escrow_com')).toEqual({ kind: 'ambiguous', failure: 'ambiguous', retryable: true });
    const restored = restoreEnterpriseAttempt(scope());
    expect(restored).toMatchObject({ kind: 'stored', stored: { kind: 'pending' } });

    queuePost(() => reply(200, receipt));
    expect(await retry()).toEqual({ kind: 'received', receipt, settled: true });
    expect(posts).toHaveLength(2);
    expect(posts[1].key).toBe(posts[0].key);
    expect(posts[1].body).toEqual(posts[0].body);
    // Armed before the retry, disarmed (removed) before it was sent.
    expect(posts[1].permissionAtSend).toBeNull();
  });

  it('preserves the attempt through throttling and unavailability with Retry-After', async () => {
    queuePost(() => reply(429, { detail: 'rate_limited' }, { 'Retry-After': '42' }));
    expect(await submit()).toEqual({ kind: 'ambiguous', failure: 'throttled', retryable: true, retryAfter: 42 });
    queuePost(() => reply(503, { detail: 'intake_unavailable' }, { 'Retry-After': '7' }));
    expect(await retry()).toEqual({ kind: 'ambiguous', failure: 'unavailable', retryable: true, retryAfter: 7 });
    queuePost(() => reply(201, receipt));
    expect(await retry()).toMatchObject({ kind: 'received' });
    expect(new Set(posts.map(post => post.key)).size).toBe(1);
  });

  it('a 401 is reported once with no refresh or automatic resubmission; only an explicit retry with a new bearer resends', async () => {
    queuePost(() => reply(401, { detail: 'first_party_session_required' }));
    expect(await submit()).toEqual({ kind: 'ambiguous', failure: 'session', retryable: true });
    const callsAfter = fetchMock.mock.calls.length;
    token = jwt(ACCOUNT, Math.floor(Date.now() / 1000) + 7200, 'session-b');
    // Re-authentication of the same account keeps the exact attempt and sends nothing by itself.
    retireEnterpriseAttemptsForAccount(ACCOUNT);
    expect(restoreEnterpriseAttempt(scope())).toMatchObject({ kind: 'stored', stored: { kind: 'pending' } });
    expect(fetchMock.mock.calls.length).toBe(callsAfter);
    queuePost(() => reply(200, receipt));
    expect(await retry()).toMatchObject({ kind: 'received' });
    expect(posts.map(post => post.key)).toEqual([posts[0].key, posts[0].key]);
    expect((fetchMock.mock.calls.at(-1)![1].headers as Record<string, string>).Authorization).toBe(`Bearer ${token}`);
  });

  it('403 and 404 are ambiguous and keep the same key; a malformed success is never a receipt', async () => {
    queuePost(() => reply(403, { detail: 'review_forbidden' }));
    expect(await submit()).toMatchObject({ kind: 'ambiguous', failure: 'refused', retryable: true });
    queuePost(() => reply(404, { detail: 'Not Found' }));
    expect(await retry()).toMatchObject({ kind: 'ambiguous', failure: 'not_found', retryable: true });
    queuePost(() => reply(201, { ...receipt, ticket_ref: 'T-1' }));
    expect(await retry()).toMatchObject({ kind: 'ambiguous', failure: 'ambiguous', retryable: true });
    expect(new Set(posts.map(post => post.key)).size).toBe(1);
  });

  it('an idempotency conflict is terminal support only, even after total storage refusal and reload', async () => {
    queuePost(() => { throw new TypeError('offline'); });
    await submit();
    queuePost(() => reply(409, { detail: 'idempotency_conflict' }));
    expect(await retry()).toEqual({ kind: 'support', failure: 'idempotency_conflict' });
    expect(restoreEnterpriseAttempt(scope())).toMatchObject({ kind: 'stored', stored: { kind: 'held' } });
    expect(await retry()).toMatchObject({ kind: 'stored', stored: { kind: 'held' } });
    expect(await submit()).toMatchObject({ kind: 'stored', stored: { kind: 'held' } });

    // Storage refuses everything, then the tab reloads: nothing becomes retryable or new.
    const held = shown();
    const spies = (['getItem', 'setItem', 'removeItem', 'key'] as Method[]).map(method => refuse(method));
    expect(restoreEnterpriseAttempt(scope())).toEqual({ kind: 'stored', stored: { kind: 'unavailable' } });
    expect(await retry(held)).toEqual({ kind: 'stored', stored: { kind: 'unavailable' } });
    expect(await submit()).toEqual({ kind: 'stored', stored: { kind: 'unavailable' } });
    spies.forEach(spy => spy.mockRestore());
    expect(restoreEnterpriseAttempt(scope())).toMatchObject({ kind: 'stored', stored: { kind: 'held' } });
    expect(posts).toHaveLength(2);
  });

  it('when the restore of retry permission is refused, the attempt stays support only', async () => {
    refuse('setItem', key => key === permissionKey());
    queuePost(() => reply(503, { detail: 'intake_unavailable' }));
    expect(await submit()).toEqual({ kind: 'ambiguous', failure: 'unavailable', retryable: false });
    expect(await retry()).toMatchObject({ kind: 'stored', stored: { kind: 'held' } });
    expect(posts).toHaveLength(1);
  });

  it('never sends a retry whose permission cannot be disarmed', async () => {
    queuePost(() => reply(503));
    await submit();
    refuse('removeItem');
    refuse('setItem');
    expect(await retry()).toEqual({ kind: 'not_sent', failure: 'unavailable' });
    expect(posts).toHaveLength(1);
  });

  it('an interrupted flight reloads as support only, never a retry or a new key', async () => {
    const page = new AbortController();
    queuePost(init => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    const flight = submit('corporate_wire', scope({ signal: page.signal }));
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].permissionAtSend).toBeNull();
    // Reload in the same tab: the record is present and its permission disarmed.
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toMatchObject({ kind: 'held', attempt: { idempotency_key: posts[0].key } });
    expect(await retry()).toMatchObject({ kind: 'stored', stored: { kind: 'held' } });
    expect(await submit()).toMatchObject({ kind: 'stored', stored: { kind: 'held' } });
    expect(posts).toHaveLength(1);
    // The departed page's flight ends stale and changes nothing.
    page.abort();
    expect(await flight).toEqual({ kind: 'stale' });
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toMatchObject({ kind: 'held' });
  });

  it('retries only the exact attempt shown: a different attempt B now stored is returned, never sent or touched', async () => {
    queuePost(() => reply(503));
    await submit();
    const a = shown();
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'pending', attempt: a });
    const b: EnterpriseSettlementAttempt = { ...a, idempotency_key: '99999999-9999-4999-8999-999999999999', rail: 'escrow_com' };
    storeAttempt(b);
    const before = storageSnapshot();
    expect(await retry(a)).toEqual({ kind: 'stored', stored: { kind: 'pending', attempt: b } });
    expect(posts).toHaveLength(1);
    expect(storageSnapshot()).toEqual(before);
    // B is still B's own to retry, only once it is shown and chosen.
    queuePost(() => reply(201, receipt));
    expect(await retry(b)).toMatchObject({ kind: 'received', settled: true });
    expect(posts.map(post => post.key)).toEqual([a.idempotency_key, b.idempotency_key]);
  });

  it('refuses a retry when the same key now carries changed input, without sending, clearing or rewriting', async () => {
    queuePost(() => reply(503));
    await submit('corporate_wire');
    const a = shown();
    for (const changed of [
      { ...a, rail: 'escrow_com' as const },
      { ...a, review_revision: NEW_REVISION },
      { ...a, price_cents: a.price_cents + 1 },
    ]) {
      storeAttempt(changed);
      const before = storageSnapshot();
      expect(await retry(a)).toEqual({ kind: 'stored', stored: { kind: 'pending', attempt: changed } });
      expect(storageSnapshot()).toEqual(before);
    }
    expect(posts).toHaveLength(1);
  });

  it('refuses a retry of the shown attempt when it is now missing or unreadable, and never writes', async () => {
    queuePost(() => reply(503));
    await submit();
    const a = shown();
    const armed = storageSnapshot();

    const get = refuse('getItem');
    const set = vi.spyOn(Storage.prototype, 'setItem');
    const remove = vi.spyOn(Storage.prototype, 'removeItem');
    expect(await retry(a)).toEqual({ kind: 'stored', stored: { kind: 'unavailable' } });
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    get.mockRestore();
    expect(storageSnapshot()).toEqual(armed);

    sessionStorage.clear();
    expect(await retry(a)).toEqual({ kind: 'stored', stored: { kind: 'none' } });
    expect(sessionStorage.length).toBe(0);
    expect(posts).toHaveLength(1);
  });

  it('refuses a malformed or other-listing expected attempt before reading storage', async () => {
    queuePost(() => reply(503));
    await submit();
    const a = shown();
    const get = vi.spyOn(Storage.prototype, 'getItem');
    for (const expected of [
      { ...a, listing_id: OTHER_LISTING },
      { ...a, idempotency_key: 'not-a-key' },
      { ...a, rail: 'swift' },
      null,
    ]) {
      expect(await retry(expected as never)).toEqual({ kind: 'not_sent', failure: 'invalid' });
    }
    expect(get).not.toHaveBeenCalled();
    expect(posts).toHaveLength(1);
    // An equal copy of the shown attempt is the same attempt: the explicit retry proceeds.
    queuePost(() => reply(201, receipt));
    expect(await retry({ ...a })).toMatchObject({ kind: 'received' });
    expect(posts[1].key).toBe(a.idempotency_key);
  });

  it('invalid input is terminal for support', async () => {
    queuePost(() => reply(422, { detail: 'invalid_request' }));
    expect(await submit()).toEqual({ kind: 'support', failure: 'invalid' });
    expect(restoreEnterpriseAttempt(scope())).toMatchObject({ kind: 'stored', stored: { kind: 'held' } });
  });
});

describe('enterprise settlement definitive stale listing', () => {
  it('listing_changed clears the attempt; the old review is spent and only a fresh review and reconfirmation sends a new key', async () => {
    const live = scope();
    const old = await freshReview(live);
    queuePost(() => reply(409, { detail: 'listing_changed' }));
    expect(await confirmWith(live, old)).toEqual({ kind: 'listing_changed', cleared: true });
    expect(restoreEnterpriseAttempt(scope())).toEqual({ kind: 'stored', stored: { kind: 'none' } });
    // Nothing is stored now, yet the old review can never produce another POST.
    expect(await confirmWith(live, old, 'escrow_com')).toEqual({ kind: 'not_sent', failure: 'invalid' });
    expect(posts).toHaveLength(1);
    review = { ...reviewBody, review_revision: NEW_REVISION, price_cents: 1_300_000 };
    queuePost(() => reply(201, receipt));
    expect(await confirmWith(live, await freshReview(live))).toMatchObject({ kind: 'received' });
    expect(posts).toHaveLength(2);
    expect(posts[1].key).not.toBe(posts[0].key);
    expect(posts[1].body).toMatchObject({ review_revision: NEW_REVISION, price_cents: 1_300_000 });
  });

  it('listing_ineligible clears; the old review is spent; a refused clear keeps the record for support', async () => {
    const live = scope();
    const old = await freshReview(live);
    queuePost(() => reply(409, { detail: 'listing_ineligible' }));
    expect(await confirmWith(live, old)).toEqual({ kind: 'listing_ineligible', cleared: true });
    expect(await confirmWith(live, old)).toEqual({ kind: 'not_sent', failure: 'invalid' });
    expect(posts).toHaveLength(1);
    refuse('removeItem', key => key === recordKey());
    queuePost(() => reply(409, { detail: 'listing_changed' }));
    expect(await submit()).toEqual({ kind: 'listing_changed', cleared: false });
    expect(restoreEnterpriseAttempt(scope())).toMatchObject({ kind: 'stored', stored: { kind: 'held' } });
  });
});

describe('enterprise settlement stale results and lifecycle', () => {
  it('ignores a receipt arriving after the scope changed and leaves the attempt support only', async () => {
    queuePost(() => { current = false; return reply(201, receipt); });
    expect(await submit()).toEqual({ kind: 'stale' });
    current = true;
    expect(restoreEnterpriseAttempt(scope())).toMatchObject({ kind: 'stored', stored: { kind: 'held' } });
  });

  it('stops before writing or sending when the scope changes during eligibility reads', async () => {
    const live = scope();
    const reviewed = await freshReview(live);
    fetchMock.mockImplementationOnce(async () => { current = false; return reply(200, { is_owner: false }); });
    expect(await submitEnterpriseSettlementRequest(live, { review: reviewed, rail: 'escrow_com', confirmed: true }))
      .toEqual({ kind: 'not_sent', failure: 'stale' });
    expect(posts).toHaveLength(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('an aborted in-flight POST is stale and stays support only', async () => {
    const controller = new AbortController();
    queuePost(init => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      controller.abort();
    }));
    expect(await submit('corporate_wire', scope({ signal: controller.signal }))).toEqual({ kind: 'stale' });
    expect(restoreEnterpriseAttempt(scope())).toMatchObject({ kind: 'stored', stored: { kind: 'held' } });
  });

  it('logout and account switch retire attempts; another account never sees them', async () => {
    queuePost(() => reply(503));
    await submit();
    expect(readEnterpriseAttempt(LISTING, OTHER_ACCOUNT)).toEqual({ kind: 'none' });
    retireEnterpriseAttemptsForAccount(OTHER_ACCOUNT);
    expect(readEnterpriseAttempt(LISTING, ACCOUNT)).toEqual({ kind: 'none' });

    queuePost(() => reply(503));
    await submit();
    const beforeLogout = shown();
    clearEnterpriseAttemptsOnLogout();
    expect(sessionStorage.length).toBe(0);
    expect(await retry(beforeLogout)).toEqual({ kind: 'stored', stored: { kind: 'none' } });
  });

  it('expiry sends nothing and keeps the exact attempt for the same account', async () => {
    queuePost(() => reply(503));
    await submit();
    const key = posts[0].key;
    token = jwt(ACCOUNT, Math.floor(Date.now() / 1000) - 1);
    const calls = fetchMock.mock.calls.length;
    expect(await retry()).toEqual({ kind: 'not_sent', failure: 'credential' });
    expect(fetchMock.mock.calls.length).toBe(calls);
    token = jwt(ACCOUNT);
    expect(restoreEnterpriseAttempt(scope())).toMatchObject({ kind: 'stored', stored: { kind: 'pending', attempt: { idempotency_key: key } } });
  });
});
