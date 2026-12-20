// Explicit Enterprise Wire / Escrow.com request and reconciliation steps
// (S2199 I3 AC7 prerequisite). Every function runs only when a caller invokes it
// for a deliberate user action with the current scope; nothing here submits
// automatically, retries on its own, refreshes, navigates or listens.
//
// - restore: reads this account's stored attempt for this listing (no network).
// - submit: a fresh confirmed server review → fresh buyer eligibility → new
//   UUIDv4 key → record persisted and disarm verified → POST.
// - retry: only the exact `pending` attempt the user was shown and chose, with
//   its exact key and input, re-read and compared immediately before the send.
//
// After a send, a stale scope ignores the response and leaves the record
// disarmed (support only). A validated receipt or a definitive stale listing
// response settles the record; an idempotency conflict or invalid input stays
// terminal for support; every other response is ambiguous and is offered as an
// explicit same-key retry only once its permission reads back armed.
import {
  ENTERPRISE_IDEMPOTENCY_KEY, ENTERPRISE_RAILS, type EnterpriseSettlementRail,
} from './enterprise-settlement';
import {
  enterpriseReviewBelongsTo, enterpriseScopeRefusal, isEnterpriseSettlementAttempt, parseEnterpriseSettlementReview,
  postEnterpriseSettlementAttempt, readEnterpriseBuyerEligibility,
  type EnterpriseFailure, type EnterpriseScope, type EnterpriseSettlementAttempt, type EnterpriseSettlementReceipt,
} from './enterprise-settlement-api';
import {
  armEnterpriseRetry, disarmEnterpriseRetry, readEnterpriseAttempt, sameEnterpriseAttempt, settleEnterpriseAttempt,
  writeNewEnterpriseAttempt, type StoredEnterpriseAttempt,
} from './enterprise-settlement-attempts';

export type EnterpriseOutcome =
  /** Nothing was sent. */
  | { kind: 'not_sent'; failure: EnterpriseFailure }
  /** Ownership or an existing order excludes a new request; nothing was sent. */
  | { kind: 'not_eligible'; reason: 'owner' | 'existing_order' }
  /** A stored attempt (or unreadable/uncertain storage) blocks a new key; nothing was sent. */
  | { kind: 'stored'; stored: StoredEnterpriseAttempt }
  /** The scope ended after sending; the response was ignored and the record stays support only. */
  | { kind: 'stale' }
  /** A validated committed receipt. `settled` is false if this tab could not remove the record. */
  | { kind: 'received'; receipt: EnterpriseSettlementReceipt; settled: boolean }
  /** Definitive: nothing was created. A new attempt needs a fresh review, reconfirmation and key, only once `cleared`. */
  | { kind: 'listing_changed' | 'listing_ineligible'; cleared: boolean }
  /** Terminal: authenticated support reconciliation only (idempotency conflict or invalid input). */
  | { kind: 'support'; failure: 'idempotency_conflict' | 'invalid' }
  /** Ambiguous: an explicit same-key retry is offered only when `retryable`; otherwise support. */
  | { kind: 'ambiguous'; failure: EnterpriseFailure; retryable: boolean; retryAfter?: number };

/** A stored attempt for the current, credential-bound scope. Reads no network. */
export function restoreEnterpriseAttempt(scope: EnterpriseScope): EnterpriseOutcome {
  const refusal = enterpriseScopeRefusal(scope);
  if (refusal) return { kind: 'not_sent', failure: refusal };
  return { kind: 'stored', stored: readEnterpriseAttempt(scope.listingId, scope.accountId) };
}

function newIdempotencyKey(): string | null {
  try {
    const key = globalThis.crypto?.randomUUID?.();
    return typeof key === 'string' && ENTERPRISE_IDEMPOTENCY_KEY.test(key) ? key : null;
  } catch {
    return null;
  }
}

async function sendStoredAttempt(scope: EnterpriseScope, attempt: EnterpriseSettlementAttempt): Promise<EnterpriseOutcome> {
  const refusal = enterpriseScopeRefusal(scope);
  if (refusal) return { kind: 'not_sent', failure: refusal };
  // Never send unless the exact record is stored and its permission reads back disarmed.
  if (!disarmEnterpriseRetry(scope.accountId, attempt)) return { kind: 'not_sent', failure: 'unavailable' };
  const result = await postEnterpriseSettlementAttempt(scope, attempt);
  if (!result.ok && result.failure === 'stale') return { kind: 'stale' };
  if (enterpriseScopeRefusal(scope) === 'stale') return { kind: 'stale' };
  if (result.ok) return { kind: 'received', receipt: result.value, settled: settleEnterpriseAttempt(scope.accountId, attempt) };
  switch (result.failure) {
    case 'listing_changed':
    case 'listing_ineligible':
      return { kind: result.failure, cleared: settleEnterpriseAttempt(scope.accountId, attempt) };
    case 'idempotency_conflict':
    case 'invalid':
      return { kind: 'support', failure: result.failure };
    case 'disabled':
    case 'credential':
    case 'account_mismatch':
      // Refused locally before sending; the record stays disarmed.
      return { kind: 'not_sent', failure: result.failure };
    default:
      return { kind: 'ambiguous', failure: result.failure, retryable: armEnterpriseRetry(scope.accountId, attempt),
        ...(result.retryAfter === undefined ? {} : { retryAfter: result.retryAfter }) };
  }
}

/**
 * Submit one deliberate confirmation of a server review. Requires the exact
 * review object `fetchEnterpriseSettlementReview` returned under this same,
 * still-current scope generation (see `enterpriseReviewBelongsTo`), a rail and
 * `confirmed: true`. A review from a retired, aborted or replaced scope is
 * `invalid`, even for the same account and listing. Never reuses
 * or replaces a stored attempt: any stored or uncertain state is returned
 * instead, and no key is generated.
 */
export async function submitEnterpriseSettlementRequest(
  scope: EnterpriseScope,
  confirmation: { review: unknown; rail: EnterpriseSettlementRail; confirmed: true },
): Promise<EnterpriseOutcome> {
  const refusal = enterpriseScopeRefusal(scope);
  if (refusal) {
    // Observing its own scope retired unbinds the review for good.
    if (refusal === 'stale') enterpriseReviewBelongsTo(confirmation?.review, scope);
    return { kind: 'not_sent', failure: refusal };
  }
  // Only a review fetched under this live scope generation, never one from a previous scope.
  const review = enterpriseReviewBelongsTo(confirmation?.review, scope)
    ? parseEnterpriseSettlementReview({ ...(confirmation.review as object) }) : null;
  if (!review || confirmation.confirmed !== true || !(ENTERPRISE_RAILS as readonly unknown[]).includes(confirmation.rail)) {
    return { kind: 'not_sent', failure: 'invalid' };
  }
  const stored = readEnterpriseAttempt(scope.listingId, scope.accountId);
  if (stored.kind !== 'none') return { kind: 'stored', stored };

  const eligibility = await readEnterpriseBuyerEligibility(scope);
  if (!eligibility.ok) return { kind: 'not_sent', failure: eligibility.failure };
  if (eligibility.value !== 'eligible') return { kind: 'not_eligible', reason: eligibility.value };
  const current = enterpriseScopeRefusal(scope);
  if (current) return { kind: 'not_sent', failure: current };

  const key = newIdempotencyKey();
  if (!key) return { kind: 'not_sent', failure: 'unavailable' };
  const attempt: EnterpriseSettlementAttempt = {
    listing_id: scope.listingId, idempotency_key: key, rail: confirmation.rail,
    review_revision: review.review_revision, currency: 'USD', price_cents: review.price_cents,
  };
  const written = writeNewEnterpriseAttempt(scope.accountId, attempt);
  if (!written.ok) {
    return written.stored.kind === 'none' ? { kind: 'not_sent', failure: 'unavailable' } : { kind: 'stored', stored: written.stored };
  }
  return sendStoredAttempt(scope, attempt);
}

/**
 * Explicit same-key retry of the exact `pending` attempt the user was shown and
 * chose to retry. `expected` is that attempt as returned by restore or a
 * previous outcome. It is compared field by field with the attempt read back
 * immediately before the send; a missing, unreadable, held, different-key or
 * changed-input attempt is returned as `stored` (the current state, for a fresh
 * display and a new deliberate choice) with nothing sent, cleared or rewritten.
 */
export async function retryEnterpriseSettlementRequest(
  scope: EnterpriseScope, expected: EnterpriseSettlementAttempt,
): Promise<EnterpriseOutcome> {
  const refusal = enterpriseScopeRefusal(scope);
  if (refusal) return { kind: 'not_sent', failure: refusal };
  if (!isEnterpriseSettlementAttempt(expected) || expected.listing_id !== scope.listingId) {
    return { kind: 'not_sent', failure: 'invalid' };
  }
  const stored = readEnterpriseAttempt(scope.listingId, scope.accountId);
  if (stored.kind !== 'pending' || !sameEnterpriseAttempt(stored.attempt, expected)) return { kind: 'stored', stored };
  return sendStoredAttempt(scope, stored.attempt);
}
