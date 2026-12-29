import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  consumeEnterpriseReview, enterpriseCredentialBinding, enterpriseReviewBelongsTo, fetchEnterpriseSettlementReview, parseEnterpriseSettlementReceipt,
  postEnterpriseSettlementAttempt, readEnterpriseBuyerEligibility,
  type EnterpriseScope, type EnterpriseSettlementAttempt,
} from './enterprise-settlement-api';
import { sessionCsrf } from './session-csrf';

const API = 'https://api.example.test';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const OTHER_ACCOUNT = '33333333-3333-4333-8333-333333333333';
const LISTING = '11111111-1111-4111-8111-111111111111';
const OTHER_LISTING = '44444444-4444-4444-8444-444444444444';
const REVISION = `v1.${'a'.repeat(64)}`;
const KEY = '55555555-5555-4555-8555-555555555555';

function jwt(claims: Record<string, unknown>) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}.signature`;
}
const future = () => Math.floor(Date.now() / 1000) + 3600;
const TOKEN = jwt({ sub: ACCOUNT, session_id: 'session-a', exp: future(), type: 'access' });

const fetchMock = vi.fn();
let current = true;

function scope(overrides: Partial<EnterpriseScope> = {}): EnterpriseScope {
  return { accountId: ACCOUNT, listingId: LISTING, token: TOKEN, isCurrent: () => current, ...overrides };
}

function reply(status: number, body?: unknown, headers: Record<string, string> = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
}

const review = { listing_label: 'Dataset', active_version_label: 'v2', currency: 'USD', price_cents: 1_000_000, review_revision: REVISION };
const receipt = { request_id: '66666666-6666-4666-8666-666666666666', reference: 'ESR-ABCDEFGHIJKLMNOP', status: 'received' };
const attempt: EnterpriseSettlementAttempt = {
  listing_id: LISTING, idempotency_key: KEY, rail: 'escrow_com', review_revision: REVISION, currency: 'USD', price_cents: 1_000_000,
};

/** A realistic lowercase UUIDv4 order id, distinct per index. */
function orderId(index: number) {
  return `77777777-7777-4777-8777-${index.toString(16).padStart(12, '0')}`;
}

function orderRows(count: number, start = 0, listingId = OTHER_LISTING, status = 'paid') {
  return Array.from({ length: count }, (_, index) => ({ id: orderId(start + index), listing_id: listingId, status }));
}

beforeEach(() => {
  current = true;
  vi.stubEnv('NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED', 'true');
  vi.stubEnv('NEXT_PUBLIC_API_URL', API);
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe('enterprise settlement transport switch and credentials', () => {
  it('sends nothing with the switch off, even when called', async () => {
    vi.stubEnv('NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED', 'false');
    expect(await fetchEnterpriseSettlementReview(scope())).toEqual({ ok: false, failure: 'disabled' });
    expect(await postEnterpriseSettlementAttempt(scope(), attempt)).toEqual({ ok: false, failure: 'disabled' });
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: false, failure: 'disabled' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('distinguishes a known subject mismatch from an opaque, incomplete or expired credential and never sends either', async () => {
    expect(enterpriseCredentialBinding(ACCOUNT, TOKEN)).toBe('bound');
    expect(enterpriseCredentialBinding(OTHER_ACCOUNT, TOKEN)).toBe('account_mismatch');
    expect(enterpriseCredentialBinding(ACCOUNT, 'opaque-session-token')).toBe('credential');
    expect(enterpriseCredentialBinding(ACCOUNT, 'a.not-json.b')).toBe('credential');
    expect(enterpriseCredentialBinding(ACCOUNT, jwt({ sub: ACCOUNT, exp: future() }))).toBe('credential');
    expect(enterpriseCredentialBinding(ACCOUNT, jwt({ sub: ACCOUNT, session_id: 's', exp: 1 }))).toBe('credential');
    expect(enterpriseCredentialBinding('not-a-uuid', TOKEN)).toBe('credential');
    expect(enterpriseCredentialBinding(ACCOUNT, '')).toBe('credential');

    expect(await fetchEnterpriseSettlementReview(scope({ accountId: OTHER_ACCOUNT }))).toEqual({ ok: false, failure: 'account_mismatch' });
    expect(await fetchEnterpriseSettlementReview(scope({ token: 'opaque-session-token' }))).toEqual({ ok: false, failure: 'credential' });
    const expired = jwt({ sub: ACCOUNT, session_id: 's', exp: Math.floor(Date.now() / 1000) - 1 });
    expect(await postEnterpriseSettlementAttempt(scope({ token: expired }), attempt)).toEqual({ ok: false, failure: 'credential' });
    expect(await readEnterpriseBuyerEligibility(scope({ token: expired }))).toEqual({ ok: false, failure: 'credential' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends nothing for a scope that is no longer current or already aborted', async () => {
    current = false;
    expect(await fetchEnterpriseSettlementReview(scope())).toEqual({ ok: false, failure: 'stale' });
    current = true;
    const controller = new AbortController();
    controller.abort();
    expect(await readEnterpriseBuyerEligibility(scope({ signal: controller.signal }))).toEqual({ ok: false, failure: 'stale' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('enterprise settlement review', () => {
  it('GETs the native path with bearer and native CSRF, no cookies, no cache, no redirect', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, review));
    const result = await fetchEnterpriseSettlementReview(scope());
    expect(result).toEqual({ ok: true, value: review });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${API}/api/v1/listings/${LISTING}/enterprise-settlement-request`);
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    expect(init.headers).toEqual({ Accept: 'application/json', Authorization: `Bearer ${TOKEN}`, 'X-CSRF-Token': sessionCsrf(TOKEN) });
  });

  it('binds a fetched review to its listing, account and exact live scope generation only', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, review));
    const live = scope();
    const result = await fetchEnterpriseSettlementReview(live);
    if (!result.ok) throw new Error('expected review');
    expect(enterpriseReviewBelongsTo(result.value, live)).toBe(true);
    // The same generation rebuilt as a new object (same isCurrent and signal) still matches.
    expect(enterpriseReviewBelongsTo(result.value, { ...live })).toBe(true);
    expect(enterpriseReviewBelongsTo(result.value, { ...live, listingId: OTHER_LISTING })).toBe(false);
    expect(enterpriseReviewBelongsTo(result.value, { ...live, accountId: OTHER_ACCOUNT })).toBe(false);
    expect(enterpriseReviewBelongsTo({ ...result.value }, live)).toBe(false);
    // Same account and listing, another scope generation: never.
    expect(enterpriseReviewBelongsTo(result.value, scope())).toBe(false);
    expect(enterpriseReviewBelongsTo(result.value, { ...live, signal: new AbortController().signal })).toBe(false);
    expect(Object.isFrozen(result.value)).toBe(true);
    // No credential is attached to the review itself.
    expect(Object.keys(result.value).sort()).toEqual(Object.keys(review).sort());
  });

  it('a review whose scope retired or aborted stays unbound, even if that scope reads current again', async () => {
    let live = true;
    const retiring = scope({ isCurrent: () => live });
    fetchMock.mockResolvedValueOnce(reply(200, review));
    const retired = await fetchEnterpriseSettlementReview(retiring);
    if (!retired.ok) throw new Error('expected review');
    live = false;
    expect(enterpriseReviewBelongsTo(retired.value, retiring)).toBe(false);
    live = true;
    expect(enterpriseReviewBelongsTo(retired.value, retiring)).toBe(false);

    const controller = new AbortController();
    const departing = scope({ signal: controller.signal });
    fetchMock.mockResolvedValueOnce(reply(200, review));
    const aborted = await fetchEnterpriseSettlementReview(departing);
    if (!aborted.ok) throw new Error('expected review');
    expect(enterpriseReviewBelongsTo(aborted.value, departing)).toBe(true);
    controller.abort();
    expect(enterpriseReviewBelongsTo(aborted.value, departing)).toBe(false);
    expect(enterpriseReviewBelongsTo(aborted.value, { ...departing, signal: undefined })).toBe(false);
  });

  it('consumes a bound review exactly once and never one that does not belong', async () => {
    const live = scope();
    fetchMock.mockResolvedValueOnce(reply(200, review));
    const result = await fetchEnterpriseSettlementReview(live);
    if (!result.ok) throw new Error('expected review');
    // A non-matching scope or a copy neither consumes nor unbinds it.
    expect(consumeEnterpriseReview(result.value, { ...live, listingId: OTHER_LISTING })).toBe(false);
    expect(consumeEnterpriseReview({ ...result.value }, live)).toBe(false);
    expect(enterpriseReviewBelongsTo(result.value, live)).toBe(true);
    expect(consumeEnterpriseReview(result.value, live)).toBe(true);
    expect(consumeEnterpriseReview(result.value, live)).toBe(false);
    expect(enterpriseReviewBelongsTo(result.value, live)).toBe(false);
    expect(consumeEnterpriseReview(null, live)).toBe(false);
  });

  it('treats a malformed or extended review as ambiguous', async () => {
    for (const body of [
      { ...review, contact: 'x' },
      { ...review, review_revision: 'v1.abc' },
      { ...review, price_cents: 999_999 },
      { ...review, price_cents: 1_000_000.5 },
      { ...review, currency: 'EUR' },
      { ...review, listing_label: ' ' },
      [review],
      undefined,
    ]) {
      fetchMock.mockResolvedValueOnce(reply(200, body));
      expect(await fetchEnterpriseSettlementReview(scope())).toEqual({ ok: false, failure: 'ambiguous' });
    }
    fetchMock.mockResolvedValueOnce(reply(200, { ...review, active_version_label: undefined }));
    expect(await fetchEnterpriseSettlementReview(scope())).toMatchObject({ ok: true, value: { active_version_label: null } });
  });

  it('reports 401 and 403 once without refresh, replay or redirect', async () => {
    fetchMock.mockResolvedValueOnce(reply(401, { detail: 'first_party_session_required' }));
    expect(await fetchEnterpriseSettlementReview(scope())).toEqual({ ok: false, failure: 'session' });
    fetchMock.mockResolvedValueOnce(reply(403, { detail: 'review_forbidden' }));
    expect(await fetchEnterpriseSettlementReview(scope())).toEqual({ ok: false, failure: 'refused' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([url]) => String(url).endsWith('/enterprise-settlement-request'))).toBe(true);
  });

  it('ignores a response that arrives after the scope changed', async () => {
    fetchMock.mockImplementationOnce(async () => { current = false; return reply(200, review); });
    expect(await fetchEnterpriseSettlementReview(scope())).toEqual({ ok: false, failure: 'stale' });
  });
});

describe('enterprise settlement submit transport', () => {
  it('POSTs the strict body with one UUIDv4 Idempotency-Key and accepts only a validated receipt', async () => {
    fetchMock.mockResolvedValueOnce(reply(201, receipt));
    expect(await postEnterpriseSettlementAttempt(scope(), attempt)).toEqual({ ok: true, value: receipt });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${API}/api/v1/listings/${LISTING}/enterprise-settlement-request`);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Accept: 'application/json', Authorization: `Bearer ${TOKEN}`, 'X-CSRF-Token': sessionCsrf(TOKEN),
      'Content-Type': 'application/json', 'Idempotency-Key': KEY,
    });
    expect(JSON.parse(init.body)).toEqual({ rail: 'escrow_com', review_revision: REVISION, currency: 'USD', price_cents: 1_000_000, confirmed: true });

    fetchMock.mockResolvedValueOnce(reply(200, receipt));
    expect(await postEnterpriseSettlementAttempt(scope(), attempt)).toEqual({ ok: true, value: receipt });
  });

  it('never accepts a malformed success as a receipt', async () => {
    for (const body of [{ ...receipt, ticket: 'T-1' }, { ...receipt, status: 'queued' }, { ...receipt, reference: 'T-123' },
      { ...receipt, request_id: 'x' }, undefined]) {
      fetchMock.mockResolvedValueOnce(reply(201, body));
      expect(await postEnterpriseSettlementAttempt(scope(), attempt)).toEqual({ ok: false, failure: 'ambiguous' });
    }
    fetchMock.mockResolvedValueOnce(reply(202, receipt));
    expect(await postEnterpriseSettlementAttempt(scope(), attempt)).toEqual({ ok: false, failure: 'ambiguous' });
    expect(parseEnterpriseSettlementReceipt(receipt)).toEqual(receipt);
  });

  it('maps the finite backend error contract', async () => {
    const cases: [number, unknown, Record<string, string>, unknown][] = [
      [401, { detail: 'first_party_session_required' }, {}, { ok: false, failure: 'session' }],
      [403, { detail: 'review_forbidden' }, {}, { ok: false, failure: 'refused' }],
      [404, { detail: 'Not Found' }, {}, { ok: false, failure: 'not_found' }],
      [409, { detail: 'listing_changed' }, {}, { ok: false, failure: 'listing_changed' }],
      [409, { detail: 'listing_ineligible' }, {}, { ok: false, failure: 'listing_ineligible' }],
      [409, { detail: 'idempotency_conflict' }, {}, { ok: false, failure: 'idempotency_conflict' }],
      [409, { detail: 'other' }, {}, { ok: false, failure: 'ambiguous' }],
      [422, { detail: 'invalid_request' }, {}, { ok: false, failure: 'invalid' }],
      [429, { detail: 'rate_limited' }, { 'Retry-After': '30' }, { ok: false, failure: 'throttled', retryAfter: 30 }],
      [429, { detail: 'rate_limited' }, { 'Retry-After': 'soon' }, { ok: false, failure: 'throttled' }],
      [503, { detail: 'intake_unavailable' }, { 'Retry-After': '5' }, { ok: false, failure: 'unavailable', retryAfter: 5 }],
      [500, undefined, {}, { ok: false, failure: 'ambiguous' }],
    ];
    for (const [status, body, headers, expected] of cases) {
      fetchMock.mockResolvedValueOnce(reply(status, body, headers));
      expect(await postEnterpriseSettlementAttempt(scope(), attempt)).toEqual(expected);
    }
    expect(fetchMock).toHaveBeenCalledTimes(cases.length);
  });

  it('reports network loss as ambiguous and caller abort as stale', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await postEnterpriseSettlementAttempt(scope(), attempt)).toEqual({ ok: false, failure: 'ambiguous' });
    const controller = new AbortController();
    fetchMock.mockImplementationOnce(async (_url: string, init: RequestInit) => {
      controller.abort();
      expect(init.signal?.aborted).toBe(true);
      throw new DOMException('Aborted', 'AbortError');
    });
    expect(await postEnterpriseSettlementAttempt(scope({ signal: controller.signal }), attempt)).toEqual({ ok: false, failure: 'stale' });
  });

  it('refuses an attempt for another listing or with an invalid key without sending', async () => {
    expect(await postEnterpriseSettlementAttempt(scope({ listingId: OTHER_LISTING }), attempt)).toEqual({ ok: false, failure: 'invalid' });
    expect(await postEnterpriseSettlementAttempt(scope(), { ...attempt, idempotency_key: KEY.replace('-4555-', '-1555-') }))
      .toEqual({ ok: false, failure: 'invalid' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('enterprise buyer eligibility reads', () => {
  it('reads strict ownership then complete buyer orders with bearer only', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
    fetchMock.mockResolvedValueOnce(reply(200, orderRows(3)));
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: true, value: 'eligible' });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${API}/api/v1/listings/${LISTING}/ownership`,
      `${API}/api/v1/orders/mine?limit=100&offset=0`,
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init.headers).toEqual({ Accept: 'application/json', Authorization: `Bearer ${TOKEN}` });
      expect(init).toMatchObject({ method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error' });
    }
  });

  it('reports ownership without reading orders and fails closed on non-boolean ownership', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { is_owner: true }));
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: true, value: 'owner' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const body of [{ is_owner: 'false' }, { is_owner: null }, {}, [false], undefined]) {
      fetchMock.mockResolvedValueOnce(reply(200, body));
      expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: false, failure: 'unavailable' });
    }
  });

  it('treats any order for this listing outside cancelled/refunded as existing, as the server does', async () => {
    for (const status of ['created', 'paid', 'pending_fulfillment', 'fulfilled', 'payment_failed', 'delivered']) {
      fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
      fetchMock.mockResolvedValueOnce(reply(200, [...orderRows(2), { id: orderId(900), listing_id: LISTING, status }]));
      expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: true, value: 'existing_order' });
    }
    // An upper-case serialisation of this listing's UUID is still this listing.
    fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
    fetchMock.mockResolvedValueOnce(reply(200, [{ id: orderId(901).toUpperCase(), listing_id: LISTING.toUpperCase(), status: 'paid' }]));
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: true, value: 'existing_order' });
    fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
    fetchMock.mockResolvedValueOnce(reply(200, [
      { id: orderId(902), listing_id: LISTING, status: 'cancelled' }, { id: orderId(903), listing_id: LISTING, status: 'refunded' },
    ]));
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: true, value: 'eligible' });
  });

  it('fails closed on malformed, foreign, duplicate or unknown order evidence', async () => {
    const id = orderId(1);
    for (const page of [
      [{ id, listing_id: LISTING, status: 'mystery' }],
      [{ id, listing_id: OTHER_LISTING }],
      [{ id: '', listing_id: OTHER_LISTING, status: 'paid' }],
      [{ id, listing_id: OTHER_LISTING, status: 'paid', buyer_id: OTHER_ACCOUNT }],
      [{ id, listing_id: OTHER_LISTING, status: 'paid' }, { id, listing_id: OTHER_LISTING, status: 'paid' }],
      [null],
      orderRows(101),
      { orders: [] },
    ]) {
      fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
      fetchMock.mockResolvedValueOnce(reply(200, page));
      expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: false, failure: 'unavailable' });
    }
  });

  it('never skips a malformed row as unrelated: every row is validated before eligibility', async () => {
    const id = orderId(2);
    const valid = { id, listing_id: OTHER_LISTING, status: 'paid' };
    for (const row of [
      { ...valid, listing_id: '' },
      { ...valid, listing_id: 'listing-1' },
      { ...valid, listing_id: OTHER_LISTING.slice(0, -1) },
      { ...valid, listing_id: null },
      { id, status: 'paid' },
      { ...valid, id: 'order-1' },
      { ...valid, id: 42 },
      { ...valid, status: 'mystery' },
      { ...valid, status: '' },
      { ...valid, status: 'PAID' },
      { ...valid, buyer_id: '' },
      { ...valid, buyer_id: null },
      [valid],
    ]) {
      fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
      fetchMock.mockResolvedValueOnce(reply(200, [...orderRows(3, 10), row]));
      expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: false, failure: 'unavailable' });
    }
    // A malformed row anywhere in the page fails closed, even beside a blocking order.
    fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
    fetchMock.mockResolvedValueOnce(reply(200, [{ ...valid, listing_id: '' }, { id: orderId(3), listing_id: LISTING, status: 'paid' }]));
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: false, failure: 'unavailable' });
  });

  it('treats case variants of one order id as duplicate evidence, within and across pages', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
    fetchMock.mockResolvedValueOnce(reply(200, [
      { id: orderId(0xabc), listing_id: OTHER_LISTING, status: 'paid' },
      { id: orderId(0xabc).toUpperCase(), listing_id: OTHER_LISTING, status: 'paid' },
    ]));
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: false, failure: 'unavailable' });

    fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
    fetchMock.mockResolvedValueOnce(reply(200, orderRows(100, 0xa00)));
    fetchMock.mockResolvedValueOnce(reply(200, [{ id: orderId(0xa05).toUpperCase(), listing_id: OTHER_LISTING, status: 'paid' }]));
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: false, failure: 'unavailable' });
  });

  it('a complete, valid, multi-page history of unrelated or non-blocking orders is eligible', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
    fetchMock.mockResolvedValueOnce(reply(200, orderRows(100, 0)));
    fetchMock.mockResolvedValueOnce(reply(200, [
      ...orderRows(30, 100, OTHER_LISTING, 'completed'),
      ...orderRows(5, 130, LISTING, 'cancelled'),
      { id: orderId(135), listing_id: LISTING, status: 'refunded', buyer_id: ACCOUNT },
      { id: orderId(136).toUpperCase(), listing_id: OTHER_LISTING.toUpperCase(), status: 'paid', buyer_id: ACCOUNT.toUpperCase() },
    ]));
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: true, value: 'eligible' });
    expect(fetchMock.mock.calls.slice(1).map(([url]) => new URL(url).searchParams.get('offset'))).toEqual(['0', '100']);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('pages to completion and fails closed at the bound', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
    fetchMock.mockResolvedValueOnce(reply(200, orderRows(100, 0)));
    fetchMock.mockResolvedValueOnce(reply(200, orderRows(100, 100)));
    fetchMock.mockResolvedValueOnce(reply(200, []));
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: true, value: 'eligible' });
    expect(fetchMock.mock.calls.slice(1).map(([url]) => new URL(url).searchParams.get('offset'))).toEqual(['0', '100', '200']);

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
    for (let page = 0; page < 20; page += 1) fetchMock.mockResolvedValueOnce(reply(200, orderRows(100, page * 100)));
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: false, failure: 'unavailable' });
    expect(fetchMock).toHaveBeenCalledTimes(21);
  });

  it('fails closed on lookup failure without recovery and stops when the scope changes', async () => {
    fetchMock.mockResolvedValueOnce(reply(401));
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: false, failure: 'session' });
    fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
    fetchMock.mockResolvedValueOnce(reply(500));
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: false, failure: 'unavailable' });
    fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: false, failure: 'unavailable' });
    fetchMock.mockResolvedValueOnce(reply(429, { detail: 'rate_limited' }, { 'Retry-After': '9' }));
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: false, failure: 'throttled', retryAfter: 9 });
    expect(fetchMock).toHaveBeenCalledTimes(6);

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(reply(200, { is_owner: false }));
    fetchMock.mockImplementationOnce(async () => { current = false; return reply(200, orderRows(100)); });
    expect(await readEnterpriseBuyerEligibility(scope())).toEqual({ ok: false, failure: 'stale' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
