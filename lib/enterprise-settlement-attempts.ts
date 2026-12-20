// Same-tab Enterprise Wire / Escrow.com attempt storage (S2195 I3 AC7). Only the
// immutable non-contact intent, its key and a terminal conflict marker are kept,
// scoped to listing and account; no token, contact or receipt. This module
// imports no store, so the auth lifecycle can call it without an import cycle.
// With the build switch off it never touches storage.
import {
  ENTERPRISE_IDEMPOTENCY_KEY, ENTERPRISE_REVIEW_REVISION, ENTERPRISE_STORAGE_PREFIX,
  enterpriseSettlementRequestsEnabled, isEnterpriseSettlementCents,
} from './enterprise-settlement';
import type { EnterpriseSettlementAttempt } from './api';

/**
 * `unknown` is unreadable, unavailable or malformed state. It is kept and
 * never treated as absent, so uncertain intent cannot be silently replaced.
 */
export type StoredEnterpriseAttempt =
  | { kind: 'none' }
  | { kind: 'pending' | 'conflict'; attempt: EnterpriseSettlementAttempt }
  | { kind: 'unknown' };

const RAILS = ['corporate_wire', 'escrow_com'];
const FIELDS = 'currency,idempotency_key,listing_id,price_cents,rail,review_revision,v';
const CONFLICT_FIELDS = 'currency,idempotency_key,listing_id,price_cents,rail,review_revision,state,v';

function storageKey(listingId: string, userId: string) {
  return `${ENTERPRISE_STORAGE_PREFIX}${listingId}:${userId}`;
}

function storage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.sessionStorage; } catch { return null; }
}

export function sameEnterpriseAttempt(a: EnterpriseSettlementAttempt, b: EnterpriseSettlementAttempt) {
  return a.listing_id === b.listing_id && a.idempotency_key === b.idempotency_key && a.rail === b.rail
    && a.review_revision === b.review_revision && a.currency === b.currency && a.price_cents === b.price_cents;
}

function parse(raw: string, listingId: string): StoredEnterpriseAttempt {
  try {
    const value = JSON.parse(raw);
    const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort().join() : '';
    const conflict = keys === CONFLICT_FIELDS && value.state === 'conflict';
    if ((keys === FIELDS || conflict) && value.v === 1
        && value.listing_id === listingId && typeof value.idempotency_key === 'string'
        && ENTERPRISE_IDEMPOTENCY_KEY.test(value.idempotency_key) && RAILS.includes(value.rail)
        && typeof value.review_revision === 'string' && ENTERPRISE_REVIEW_REVISION.test(value.review_revision)
        && value.currency === 'USD' && isEnterpriseSettlementCents(value.price_cents)) {
      return { kind: conflict ? 'conflict' : 'pending', attempt: {
        listing_id: value.listing_id, idempotency_key: value.idempotency_key, rail: value.rail,
        review_revision: value.review_revision, currency: 'USD', price_cents: value.price_cents,
      } };
    }
  } catch { /* malformed */ }
  return { kind: 'unknown' };
}

export function readEnterpriseAttempt(listingId: string, userId: string): StoredEnterpriseAttempt {
  const store = storage();
  if (!store) return { kind: 'unknown' };
  let raw: string | null;
  try { raw = store.getItem(storageKey(listingId, userId)); } catch { return { kind: 'unknown' }; }
  return raw === null ? { kind: 'none' } : parse(raw, listingId);
}

function holds(stored: StoredEnterpriseAttempt, kind: 'pending' | 'conflict', attempt: EnterpriseSettlementAttempt) {
  return (stored.kind === 'pending' || stored.kind === 'conflict') && stored.kind === kind
    && sameEnterpriseAttempt(stored.attempt, attempt);
}

/**
 * Persist a fresh attempt only into an empty, readable slot and confirm the
 * exact write. Returns the slot as found when it is occupied or uncertain.
 */
export function writeNewEnterpriseAttempt(
  userId: string, attempt: EnterpriseSettlementAttempt,
): { ok: true } | { ok: false; stored: StoredEnterpriseAttempt } {
  const found = readEnterpriseAttempt(attempt.listing_id, userId);
  if (found.kind !== 'none') return { ok: false, stored: found };
  try {
    storage()?.setItem(storageKey(attempt.listing_id, userId), JSON.stringify({ v: 1, ...attempt }));
  } catch { /* verified below */ }
  const stored = readEnterpriseAttempt(attempt.listing_id, userId);
  return holds(stored, 'pending', attempt) ? { ok: true } : { ok: false, stored };
}

/** Make a conflict terminal for this exact stored attempt; never re-enables retry. */
export function markEnterpriseAttemptConflict(userId: string, attempt: EnterpriseSettlementAttempt): boolean {
  const found = readEnterpriseAttempt(attempt.listing_id, userId);
  if (holds(found, 'conflict', attempt)) return true;
  if (!holds(found, 'pending', attempt)) return false;
  try {
    storage()?.setItem(storageKey(attempt.listing_id, userId), JSON.stringify({ v: 1, ...attempt, state: 'conflict' }));
  } catch { /* verified below */ }
  return holds(readEnterpriseAttempt(attempt.listing_id, userId), 'conflict', attempt);
}

/** Remove the slot only while it still holds this exact pending attempt. */
export function removeEnterpriseAttempt(userId: string, attempt: EnterpriseSettlementAttempt): boolean {
  if (!holds(readEnterpriseAttempt(attempt.listing_id, userId), 'pending', attempt)) return false;
  try {
    storage()?.removeItem(storageKey(attempt.listing_id, userId));
  } catch { /* verified below */ }
  return readEnterpriseAttempt(attempt.listing_id, userId).kind === 'none';
}

/** Remove every stored attempt, or every one not owned by `keepUserId`. */
export function clearEnterpriseAttempts(keepUserId?: string) {
  if (!enterpriseSettlementRequestsEnabled()) return;
  const store = storage();
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key?.startsWith(ENTERPRISE_STORAGE_PREFIX) && (!keepUserId || !key.endsWith(`:${keepUserId}`))) keys.push(key);
    }
    keys.forEach(key => store.removeItem(key));
  } catch { /* Tab storage can be unavailable. */ }
}

/**
 * Auth lifecycle hook. A newly signed-in identity drops every other account's
 * attempts. Same-account refresh, hydration and re-authentication after expiry
 * keep that account's attempts; explicit logout clears all of them separately.
 */
export function retireEnterpriseAttempts(previousActor: string | null, actor: string | null) {
  if (!actor || previousActor === actor) return;
  clearEnterpriseAttempts(actor);
}
