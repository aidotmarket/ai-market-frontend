// Same-tab Enterprise Wire / Escrow.com attempt storage (S2195 I3 AC7).
// sessionStorage only (never localStorage), scoped to listing UUID and account,
// holding only the immutable non-contact intent and its key: no token, contact,
// receipt or case data. This module imports no store, so the auth lifecycle can
// call it without an import cycle. With the build switch off it never touches
// storage.
//
// Two entries per listing and account:
// - the record `{prefix}{listing}:{account}`: the exact attempt, written once into
//   an empty readable slot before the POST and never rewritten, only removed;
// - the retry permission `{prefix}retry:{listing}:{account}`: the attempt's key.
// Support only is the durable default. A record is written without a live
// permission, and the permission is verified disarmed (absent or withdrawn)
// immediately before every POST, first or retry. Only an ordinary ambiguous
// response (network loss, 401, 403, 404, 429, 503, unknown) positively restores
// the exact permission, verified by reading it back. So a known conflict, an
// interrupted flight or storage that refuses the restore always leaves the exact
// immutable record for authenticated support, never a retry or a fresh key.
// Every removal or overwrite compares the exact entry first, so a replacement is
// never removed or overwritten.
import {
  ENTERPRISE_IDEMPOTENCY_KEY, ENTERPRISE_REVIEW_REVISION, ENTERPRISE_STORAGE_PREFIX,
  enterpriseSettlementRequestsEnabled, isEnterpriseSettlementCents,
} from './enterprise-settlement';
import type { EnterpriseSettlementAttempt } from './api';

/**
 * `pending` may be retried with its key; `held` is support only. `unknown` is a
 * malformed record or an orphaned permission beside an empty record, and
 * `unavailable` an entry that cannot be read; neither is treated as absent. Only
 * `none` (both entries readable, the record empty and the permission disarmed)
 * admits a new attempt.
 */
export type StoredEnterpriseAttempt =
  | { kind: 'none' }
  | { kind: 'pending' | 'held'; attempt: EnterpriseSettlementAttempt }
  | { kind: 'unknown' }
  | { kind: 'unavailable' };

type Slot = { kind: 'empty' } | { kind: 'unknown' } | { kind: 'unavailable' } | { kind: 'record'; attempt: EnterpriseSettlementAttempt };

const RAILS = ['corporate_wire', 'escrow_com'];
const FIELDS = 'currency,idempotency_key,listing_id,price_cents,rail,review_revision,v';
// Never a valid key, so a permission holding it grants nothing.
const WITHDRAWN = 'withdrawn';

const recordKey = (listingId: string, userId: string) => `${ENTERPRISE_STORAGE_PREFIX}${listingId}:${userId}`;
const permissionKey = (listingId: string, userId: string) => `${ENTERPRISE_STORAGE_PREFIX}retry:${listingId}:${userId}`;

function storage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.sessionStorage; } catch { return null; }
}

function tryMutate(store: Storage | null, mutate: (store: Storage) => void) {
  try { if (store) mutate(store); } catch { /* Verified by reading back. */ }
}

export function sameEnterpriseAttempt(a: EnterpriseSettlementAttempt, b: EnterpriseSettlementAttempt) {
  return a.listing_id === b.listing_id && a.idempotency_key === b.idempotency_key && a.rail === b.rail
    && a.review_revision === b.review_revision && a.currency === b.currency && a.price_cents === b.price_cents;
}

function parse(raw: string, listingId: string): Slot {
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join() === FIELDS
        && value.v === 1 && value.listing_id === listingId
        && typeof value.idempotency_key === 'string' && ENTERPRISE_IDEMPOTENCY_KEY.test(value.idempotency_key)
        && RAILS.includes(value.rail)
        && typeof value.review_revision === 'string' && ENTERPRISE_REVIEW_REVISION.test(value.review_revision)
        && value.currency === 'USD' && isEnterpriseSettlementCents(value.price_cents)) {
      return { kind: 'record', attempt: {
        listing_id: value.listing_id, idempotency_key: value.idempotency_key, rail: value.rail,
        review_revision: value.review_revision, currency: 'USD', price_cents: value.price_cents,
      } };
    }
  } catch { /* malformed */ }
  return { kind: 'unknown' };
}

function readRecord(listingId: string, userId: string): Slot {
  const store = storage();
  if (!store) return { kind: 'unavailable' };
  let raw: string | null;
  try { raw = store.getItem(recordKey(listingId, userId)); } catch { return { kind: 'unavailable' }; }
  return raw === null ? { kind: 'empty' } : parse(raw, listingId);
}

/** The stored retry permission; `undefined` when it cannot be read. */
function readPermission(listingId: string, userId: string): string | null | undefined {
  const store = storage();
  if (!store) return undefined;
  try { return store.getItem(permissionKey(listingId, userId)); } catch { return undefined; }
}

function recordHolds(userId: string, target: EnterpriseSettlementAttempt) {
  const slot = readRecord(target.listing_id, userId);
  return slot.kind === 'record' && sameEnterpriseAttempt(slot.attempt, target);
}

/**
 * The single reader of both entries, used for initialization, confirmation,
 * retry and recovery.
 */
export function readEnterpriseAttempt(listingId: string, userId: string): StoredEnterpriseAttempt {
  const slot = readRecord(listingId, userId);
  if (slot.kind === 'unavailable' || slot.kind === 'unknown') return slot;
  const permission = readPermission(listingId, userId);
  if (slot.kind === 'empty') {
    // A lost record beside a live (or any unrecognised) permission is uncertain
    // intent, and an unreadable permission proves nothing: neither admits a new
    // attempt, and the permission is kept for support.
    if (permission === undefined) return { kind: 'unavailable' };
    return permission === null || permission === WITHDRAWN ? { kind: 'none' } : { kind: 'unknown' };
  }
  // A missing, unreadable, withdrawn or different permission never grants a retry.
  return { kind: permission === slot.attempt.idempotency_key ? 'pending' : 'held', attempt: slot.attempt };
}

/** Remove this attempt's permission, or else overwrite it with a non-key marker, each only while it is still exactly its key. */
function withdrawRetry(userId: string, target: EnterpriseSettlementAttempt) {
  const key = permissionKey(target.listing_id, userId);
  const grants = () => readPermission(target.listing_id, userId) === target.idempotency_key;
  if (grants()) tryMutate(storage(), store => store.removeItem(key));
  if (grants()) tryMutate(storage(), store => store.setItem(key, WITHDRAWN));
}

/**
 * Required immediately before every POST: the exact record is stored and its
 * permission is readable and no longer grants a retry (withdrawn here if it
 * did). False means the POST must not be sent.
 */
export function disarmEnterpriseRetry(userId: string, target: EnterpriseSettlementAttempt): boolean {
  withdrawRetry(userId, target);
  const permission = readPermission(target.listing_id, userId);
  return permission !== undefined && permission !== target.idempotency_key && recordHolds(userId, target);
}

/**
 * After an ordinary ambiguous response only: restore the exact retry permission
 * beside the exact record, never over another attempt's or an unreadable
 * permission. True only once both read back; otherwise the attempt stays
 * support only.
 */
export function armEnterpriseRetry(userId: string, target: EnterpriseSettlementAttempt): boolean {
  if (!recordHolds(userId, target)) return false;
  const found = readPermission(target.listing_id, userId);
  if (found !== target.idempotency_key) {
    if (found !== null && found !== WITHDRAWN) return false;
    tryMutate(storage(), store => store.setItem(permissionKey(target.listing_id, userId), target.idempotency_key));
  }
  return readPermission(target.listing_id, userId) === target.idempotency_key && recordHolds(userId, target);
}

/**
 * Persist a fresh attempt only when both entries are readable and empty (or the
 * permission is withdrawn): the record alone, verified by reading it back. It
 * carries no live permission, so it is support only until a response proves an
 * ordinary ambiguity. Otherwise returns what was found.
 */
export function writeNewEnterpriseAttempt(
  userId: string, target: EnterpriseSettlementAttempt,
): { ok: true } | { ok: false; stored: StoredEnterpriseAttempt } {
  const found = readEnterpriseAttempt(target.listing_id, userId);
  if (found.kind !== 'none') return { ok: false, stored: found };
  tryMutate(storage(), s => s.setItem(recordKey(target.listing_id, userId), JSON.stringify({ v: 1, ...target })));
  return recordHolds(userId, target) ? { ok: true } : { ok: false, stored: readEnterpriseAttempt(target.listing_id, userId) };
}

/**
 * End this attempt after a valid receipt or a definitive stale response: withdraw
 * any permission it still holds, then remove its record, each only while it is
 * still exactly this attempt. Returns false while this tab still holds the
 * record (removal refused); without a permission it is support only.
 */
export function settleEnterpriseAttempt(userId: string, target: EnterpriseSettlementAttempt): boolean {
  withdrawRetry(userId, target);
  if (recordHolds(userId, target)) tryMutate(storage(), store => store.removeItem(recordKey(target.listing_id, userId)));
  const slot = readRecord(target.listing_id, userId);
  return slot.kind === 'empty' || (slot.kind === 'record' && !sameEnterpriseAttempt(slot.attempt, target));
}

/** Remove every stored attempt, or every one not owned by `keepUserId`. */
export function clearEnterpriseAttempts(keepUserId?: string) {
  if (!enterpriseSettlementRequestsEnabled()) return;
  const store = storage();
  if (!store) return;
  const keys: string[] = [];
  try {
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key?.startsWith(ENTERPRISE_STORAGE_PREFIX) && (!keepUserId || !key.endsWith(`:${keepUserId}`))) keys.push(key);
    }
  } catch { /* Tab storage can be unavailable; clear what was listed. */ }
  // A refused key never stops the others. A permission that cannot be removed is
  // withdrawn by overwrite, so a kept record is support only.
  for (const key of keys) {
    try { store.removeItem(key); } catch {
      if (key.startsWith(`${ENTERPRISE_STORAGE_PREFIX}retry:`)) tryMutate(store, s => s.setItem(key, WITHDRAWN));
    }
  }
}

/**
 * Auth lifecycle hook. A newly signed-in identity drops every other account's
 * attempts. Same-account refresh, hydration and re-authentication after expiry
 * keep that account's attempts; explicit logout clears all of them.
 */
export function retireEnterpriseAttempts(previousActor: string | null, actor: string | null) {
  if (!actor || previousActor === actor) return;
  clearEnterpriseAttempts(actor);
}
