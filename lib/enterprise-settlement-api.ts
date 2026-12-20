// Explicit Enterprise Wire / Escrow.com transport (S2199 I3 AC7 prerequisite).
// Called only on demand with the caller's current account, bearer and scope.
// Uses native fetch, never the shared client: no interceptors, refresh, replay
// or redirect. A 401/403 or any other response is reported, never recovered.
// The enterprise routes carry the native first-party X-CSRF-Token. Nothing runs
// on import and nothing is stored here. With the build switch off every call
// returns `disabled` without network.
import { sessionCsrf } from './session-csrf';
import {
  ENTERPRISE_IDEMPOTENCY_KEY, ENTERPRISE_RAILS, ENTERPRISE_REVIEW_REVISION, ENTERPRISE_UUID,
  enterpriseSettlementRequestsEnabled, isEnterpriseSettlementCents, type EnterpriseSettlementRail,
} from './enterprise-settlement';

/**
 * The caller's current scope. `isCurrent` must report false once the account,
 * bearer, owner generation or listing changes, or the caller departs, and never
 * report true again: each generation gets a fresh scope with its own
 * `isCurrent` closure and `signal`. It is checked before every send and after
 * every await, and a fetched review is bound to that generation's identity.
 */
export interface EnterpriseScope {
  readonly accountId: string;
  readonly listingId: string;
  readonly token: string;
  readonly isCurrent: () => boolean;
  readonly signal?: AbortSignal;
}

export interface EnterpriseSettlementReview {
  listing_label: string;
  active_version_label: string | null;
  currency: 'USD';
  price_cents: number;
  review_revision: string;
}

export interface EnterpriseSettlementReceipt {
  request_id: string;
  reference: string;
  status: 'received';
}

/** The immutable, non-contact input of one deliberate confirmation. */
export interface EnterpriseSettlementAttempt {
  listing_id: string;
  idempotency_key: string;
  rail: EnterpriseSettlementRail;
  review_revision: string;
  currency: 'USD';
  price_cents: number;
}

export type EnterpriseFailure =
  // Local refusals, sent nothing.
  | 'disabled' | 'stale' | 'credential' | 'account_mismatch'
  // Server outcomes.
  | 'session' | 'refused' | 'not_found' | 'listing_ineligible' | 'listing_changed' | 'idempotency_conflict'
  | 'invalid' | 'throttled' | 'unavailable' | 'ambiguous';

export type EnterpriseResult<T> =
  | { ok: true; value: T }
  | { ok: false; failure: EnterpriseFailure; retryAfter?: number };

export type EnterpriseBuyerEligibility = 'eligible' | 'owner' | 'existing_order';

const RECEIPT_REFERENCE = /^ESR-[A-Z2-7]{16}$/;
const TIMEOUT_MS = 30_000;
const ORDER_PAGE_SIZE = 100;
const ORDER_MAX_PAGES = 20;
// Server check_existing_order ignores only these; navigation lists are advisory.
const NON_BLOCKING_ORDER_STATUSES = ['cancelled', 'refunded'];
const KNOWN_ORDER_STATUSES = [
  'created', 'paid', 'in_escrow', 'pending_delivery', 'delivered', 'completed', 'disputed', 'resolved',
  'delivery_failed', 'partially_refunded', 'refunded', 'cancelled', 'pending_fulfillment', 'fulfilled',
  'payment_failed',
];

function plainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype;
}

function apiBase(): string {
  return `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/v1`;
}

/**
 * Binds the bearer to the known account without trusting it. A readable token
 * for another subject is `account_mismatch`; an opaque, unreadable or expired
 * token is `credential`. Neither is ever sent.
 */
export function enterpriseCredentialBinding(accountId: string, token: string): 'bound' | 'credential' | 'account_mismatch' {
  if (typeof token !== 'string' || !token || typeof accountId !== 'string' || !ENTERPRISE_UUID.test(accountId)) return 'credential';
  let claims: unknown;
  try {
    const encoded = token.split('.')[1];
    if (!encoded) return 'credential';
    claims = JSON.parse(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')));
  } catch {
    return 'credential';
  }
  if (!plainRecord(claims) || typeof claims.sub !== 'string' || typeof claims.exp !== 'number'
      || typeof claims.session_id !== 'string') return 'credential';
  if (claims.sub.toLowerCase() !== accountId) return 'account_mismatch';
  return claims.exp * 1000 > Date.now() ? 'bound' : 'credential';
}

/** Local admission before any send; null means the scope may send now. */
export function enterpriseScopeRefusal(scope: EnterpriseScope): EnterpriseFailure | null {
  if (!enterpriseSettlementRequestsEnabled()) return 'disabled';
  if (scope.signal?.aborted || !scope.isCurrent()) return 'stale';
  if (typeof scope.listingId !== 'string' || !ENTERPRISE_UUID.test(scope.listingId)) return 'invalid';
  const binding = enterpriseCredentialBinding(scope.accountId, scope.token);
  return binding === 'bound' ? null : binding;
}

export function parseEnterpriseSettlementReview(value: unknown): EnterpriseSettlementReview | null {
  if (!plainRecord(value)) return null;
  const allowed = ['listing_label', 'active_version_label', 'currency', 'price_cents', 'review_revision'];
  if (Object.keys(value).some(key => !allowed.includes(key))) return null;
  const label = value.listing_label;
  const version = value.active_version_label ?? null;
  if (typeof label !== 'string' || !label.trim() || (version !== null && (typeof version !== 'string' || !version.trim()))
      || value.currency !== 'USD' || !isEnterpriseSettlementCents(value.price_cents)
      || typeof value.review_revision !== 'string' || !ENTERPRISE_REVIEW_REVISION.test(value.review_revision)) return null;
  return { listing_label: label, active_version_label: version, currency: 'USD',
    price_cents: value.price_cents, review_revision: value.review_revision };
}

/** Exactly `request_id`, an `ESR-` reference and `status: received`; anything else is not a receipt. */
export function parseEnterpriseSettlementReceipt(value: unknown): EnterpriseSettlementReceipt | null {
  if (!plainRecord(value) || Object.keys(value).sort().join() !== 'reference,request_id,status') return null;
  if (typeof value.request_id !== 'string' || !ENTERPRISE_UUID.test(value.request_id)
      || typeof value.reference !== 'string' || !RECEIPT_REFERENCE.test(value.reference)
      || value.status !== 'received') return null;
  return { request_id: value.request_id, reference: value.reference, status: 'received' };
}

export function isEnterpriseSettlementAttempt(value: unknown): value is EnterpriseSettlementAttempt {
  return plainRecord(value)
    && typeof value.listing_id === 'string' && ENTERPRISE_UUID.test(value.listing_id)
    && typeof value.idempotency_key === 'string' && ENTERPRISE_IDEMPOTENCY_KEY.test(value.idempotency_key)
    && (ENTERPRISE_RAILS as readonly unknown[]).includes(value.rail)
    && typeof value.review_revision === 'string' && ENTERPRISE_REVIEW_REVISION.test(value.review_revision)
    && value.currency === 'USD' && isEnterpriseSettlementCents(value.price_cents);
}

function failureFor(status: number, body: unknown): EnterpriseFailure {
  const detail = plainRecord(body) ? body.detail : undefined;
  if (status === 401) return 'session';
  if (status === 403) return 'refused';
  // Generic 404: intake shut down or the listing is no longer visible.
  if (status === 404) return 'not_found';
  if (status === 409) {
    return detail === 'listing_changed' || detail === 'idempotency_conflict' || detail === 'listing_ineligible'
      ? detail : 'ambiguous';
  }
  if (status === 422) return 'invalid';
  if (status === 429) return 'throttled';
  if (status === 503) return 'unavailable';
  return 'ambiguous';
}

function retryAfterSeconds(headers: Headers): number | undefined {
  const raw = headers.get('retry-after')?.trim();
  return raw && /^\d{1,9}$/.test(raw) ? Number(raw) : undefined;
}

type Reply = { status: number; body: unknown; retryAfter?: number };

/**
 * One native request. `stale` when the caller's scope ended at any point
 * (nothing further may be acted on); null for network loss or timeout.
 */
async function send(scope: EnterpriseScope, path: string, init: RequestInit): Promise<Reply | null | 'stale'> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  scope.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, TIMEOUT_MS);
  const current = () => !scope.signal?.aborted && scope.isCurrent();
  try {
    const response = await fetch(`${apiBase()}${path}`, {
      ...init, cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    if (!current()) return 'stale';
    let body: unknown;
    try { body = await response.json(); } catch { body = undefined; }
    if (!current()) return 'stale';
    return { status: response.status, body, retryAfter: retryAfterSeconds(response.headers) };
  } catch {
    return current() ? null : 'stale';
  } finally {
    clearTimeout(timer);
    scope.signal?.removeEventListener('abort', abort);
  }
}

function failed<T>(reply: Reply | null | 'stale'): EnterpriseResult<T> {
  if (reply === 'stale') return { ok: false, failure: 'stale' };
  if (!reply) return { ok: false, failure: 'ambiguous' };
  const failure = failureFor(reply.status, reply.body);
  return reply.retryAfter !== undefined && (failure === 'throttled' || failure === 'unavailable')
    ? { ok: false, failure, retryAfter: reply.retryAfter } : { ok: false, failure };
}

function enterprisePath(listingId: string) {
  return `/listings/${listingId}/enterprise-settlement-request`;
}

function sessionHeaders(token: string): Record<string, string> {
  return { Accept: 'application/json', Authorization: `Bearer ${token}`, 'X-CSRF-Token': sessionCsrf(token) };
}

// Reviews fetched here, bound in memory to the exact scope generation that
// fetched them: its listing, account and the identity of its `isCurrent` and
// `signal`. No bearer or other credential is kept, and nothing is stored.
type ReviewBinding = Pick<EnterpriseScope, 'listingId' | 'accountId' | 'isCurrent' | 'signal'>;
const reviewScopes = new WeakMap<object, ReviewBinding>();

/**
 * True only for a review object this module fetched under this same scope
 * generation (same listing, account, `isCurrent` and `signal`), while that
 * generation is still current and unaborted. Once its generation is seen
 * retired or aborted the review is unbound for good, so it can never authorize
 * a submission again, even if a later scope for the same account and listing
 * (A→B→A) is live. Callers must build a fresh scope (new `isCurrent` closure and
 * `AbortController`) for every generation and fetch a fresh review under it.
 */
export function enterpriseReviewBelongsTo(
  review: unknown, scope: Pick<EnterpriseScope, 'listingId' | 'accountId' | 'isCurrent' | 'signal'>,
): boolean {
  if (typeof review !== 'object' || review === null) return false;
  const bound = reviewScopes.get(review);
  if (!bound || bound.listingId !== scope.listingId || bound.accountId !== scope.accountId
      || bound.isCurrent !== scope.isCurrent || bound.signal !== scope.signal) return false;
  if (bound.signal?.aborted || !bound.isCurrent()) {
    reviewScopes.delete(review);
    return false;
  }
  return true;
}

/**
 * Single use: a review authorizes at most one submission. Returns true, and
 * unbinds the review for good, only if `enterpriseReviewBelongsTo` holds right
 * now. The submit flow calls this synchronously, after checking the deliberate
 * confirmation and that no attempt is stored, and before its first await, so
 * the same review can never authorize overlapping submissions, another
 * submission after a receipt, or another after a definitive stale response.
 * Any later separate intent needs a freshly fetched review.
 */
export function consumeEnterpriseReview(
  review: unknown, scope: Pick<EnterpriseScope, 'listingId' | 'accountId' | 'isCurrent' | 'signal'>,
): boolean {
  if (!enterpriseReviewBelongsTo(review, scope)) return false;
  reviewScopes.delete(review as object);
  return true;
}

/** GET the server review of the listing's current active version. Writes nothing. */
export async function fetchEnterpriseSettlementReview(scope: EnterpriseScope): Promise<EnterpriseResult<Readonly<EnterpriseSettlementReview>>> {
  const refusal = enterpriseScopeRefusal(scope);
  if (refusal) return { ok: false, failure: refusal };
  const reply = await send(scope, enterprisePath(scope.listingId), { method: 'GET', headers: sessionHeaders(scope.token) });
  if (reply === 'stale' || !reply || reply.status !== 200) return failed(reply);
  const parsed = parseEnterpriseSettlementReview(reply.body);
  if (!parsed) return { ok: false, failure: 'ambiguous' };
  const review = Object.freeze(parsed);
  reviewScopes.set(review, {
    listingId: scope.listingId, accountId: scope.accountId, isCurrent: scope.isCurrent, signal: scope.signal,
  });
  return { ok: true, value: review };
}

/**
 * POST one stored attempt. Callers must have persisted the attempt and verified
 * its retry permission disarmed first (see enterprise-settlement-flow). Only a
 * validated 200/201 receipt is success; a malformed success is `ambiguous`.
 */
export async function postEnterpriseSettlementAttempt(
  scope: EnterpriseScope, attempt: EnterpriseSettlementAttempt,
): Promise<EnterpriseResult<EnterpriseSettlementReceipt>> {
  const refusal = enterpriseScopeRefusal(scope);
  if (refusal) return { ok: false, failure: refusal };
  if (!isEnterpriseSettlementAttempt(attempt) || attempt.listing_id !== scope.listingId) return { ok: false, failure: 'invalid' };
  const reply = await send(scope, enterprisePath(attempt.listing_id), {
    method: 'POST',
    headers: { ...sessionHeaders(scope.token), 'Content-Type': 'application/json', 'Idempotency-Key': attempt.idempotency_key },
    body: JSON.stringify({
      rail: attempt.rail, review_revision: attempt.review_revision, currency: attempt.currency,
      price_cents: attempt.price_cents, confirmed: true,
    }),
  });
  if (reply === 'stale' || !reply || (reply.status !== 200 && reply.status !== 201)) return failed(reply);
  const receipt = parseEnterpriseSettlementReceipt(reply.body);
  return receipt ? { ok: true, value: receipt } : { ok: false, failure: 'ambiguous' };
}

function readHeaders(token: string): Record<string, string> {
  return { Accept: 'application/json', Authorization: `Bearer ${token}` };
}

type OrderEvidence = { id: string; listingId: string; status: string };

/** Canonical lowercase UUID, or null. Case variants of one UUID are one value. */
function canonicalUuid(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const lower = value.toLowerCase();
  return ENTERPRISE_UUID.test(lower) ? lower : null;
}

/**
 * One `/orders/mine` row as the backend `OrderListResponse` guarantees it: UUID
 * `id` and `listing_id` and a known status, and no buyer other than this
 * account. Anything else is malformed evidence (null), whichever listing it names.
 */
function orderEvidence(row: unknown, accountId: string): OrderEvidence | null {
  if (!plainRecord(row)) return null;
  const id = canonicalUuid(row.id);
  const listingId = canonicalUuid(row.listing_id);
  if (!id || !listingId || typeof row.status !== 'string' || !KNOWN_ORDER_STATUSES.includes(row.status)) return null;
  if (Object.hasOwn(row, 'buyer_id') && canonicalUuid(row.buyer_id) !== accountId) return null;
  return { id, listingId, status: row.status };
}

function eligibilityFailure<T>(reply: Reply | null | 'stale'): EnterpriseResult<T> {
  const result = failed<T>(reply);
  // A lookup never establishes eligibility on anything but a strict 200.
  return !result.ok && result.failure === 'ambiguous' ? { ok: false, failure: 'unavailable' } : result;
}

/**
 * Advisory buyer eligibility for display: strict boolean ownership, then the
 * complete bounded buyer order list. Any missing, malformed, partial or failed
 * evidence is a failure, never eligibility. A POST never relies on this alone:
 * the server review and write decide.
 */
export async function readEnterpriseBuyerEligibility(scope: EnterpriseScope): Promise<EnterpriseResult<EnterpriseBuyerEligibility>> {
  const refusal = enterpriseScopeRefusal(scope);
  if (refusal) return { ok: false, failure: refusal };
  const ownership = await send(scope, `/listings/${scope.listingId}/ownership`, { method: 'GET', headers: readHeaders(scope.token) });
  if (ownership === 'stale' || !ownership || ownership.status !== 200) return eligibilityFailure(ownership);
  if (!plainRecord(ownership.body) || typeof ownership.body.is_owner !== 'boolean') return { ok: false, failure: 'unavailable' };
  if (ownership.body.is_owner) return { ok: true, value: 'owner' };

  const seen = new Set<string>();
  for (let page = 0; page < ORDER_MAX_PAGES; page += 1) {
    const pageRefusal = enterpriseScopeRefusal(scope);
    if (pageRefusal) return { ok: false, failure: pageRefusal };
    const query = new URLSearchParams({ limit: String(ORDER_PAGE_SIZE), offset: String(page * ORDER_PAGE_SIZE) });
    const reply = await send(scope, `/orders/mine?${query}`, { method: 'GET', headers: readHeaders(scope.token) });
    if (reply === 'stale' || !reply || reply.status !== 200) return eligibilityFailure(reply);
    if (!Array.isArray(reply.body) || reply.body.length > ORDER_PAGE_SIZE) return { ok: false, failure: 'unavailable' };
    // Validate every row of the page before classifying any of them: an
    // unrelated row is skipped only once it is itself well-formed evidence.
    const rows: OrderEvidence[] = [];
    for (const row of reply.body) {
      const evidence = orderEvidence(row, scope.accountId);
      if (!evidence || seen.has(evidence.id)) return { ok: false, failure: 'unavailable' };
      seen.add(evidence.id);
      rows.push(evidence);
    }
    if (rows.some(row => row.listingId === scope.listingId && !NON_BLOCKING_ORDER_STATUSES.includes(row.status))) {
      return { ok: true, value: 'existing_order' };
    }
    if (reply.body.length < ORDER_PAGE_SIZE) return { ok: true, value: 'eligible' };
  }
  // The bound was reached without proving completeness.
  return { ok: false, failure: 'unavailable' };
}
