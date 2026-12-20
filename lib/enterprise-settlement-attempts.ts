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
// - the retry permission `{prefix}retry:{listing}:{account}`: the attempt's key,
//   written after the record and read back before the POST.
// A record is retryable only while its permission holds its key; any other
// record (interrupted write, settled or conflicting attempt whose removal was
// refused) is support only. Every removal or overwrite compares the exact entry
// first, so a replacement is never removed or overwritten.
import {
  ENTERPRISE_IDEMPOTENCY_KEY, ENTERPRISE_REVIEW_REVISION, ENTERPRISE_STORAGE_PREFIX,
  enterpriseSettlementRequestsEnabled, isEnterpriseSettlementCents,
} from './enterprise-settlement';
import type { EnterpriseSettlementAttempt } from './api';

/**
 * `pending` may be retried with its key; `held` is support only. `unknown` is a
 * malformed record and `unavailable` a slot that cannot be read; neither is
 * treated as absent. Only `none` (a readable, empty slot) admits a new attempt.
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

export function readEnterpriseAttempt(listingId: string, userId: string): StoredEnterpriseAttempt {
  const slot = readRecord(listingId, userId);
  if (slot.kind === 'empty') return { kind: 'none' };
  if (slot.kind !== 'record') return slot;
  // A missing, unreadable, withdrawn or different permission never grants a retry.
  return { kind: readPermission(listingId, userId) === slot.attempt.idempotency_key ? 'pending' : 'held', attempt: slot.attempt };
}

/**
 * End retry of this attempt: remove its permission, or else overwrite it with a
 * non-key marker, each only while it is still exactly this attempt's key. True
 * once storage no longer grants a retry of this attempt.
 */
export function withdrawEnterpriseRetry(userId: string, target: EnterpriseSettlementAttempt): boolean {
  const key = permissionKey(target.listing_id, userId);
  const grants = () => readPermission(target.listing_id, userId) === target.idempotency_key;
  if (grants()) tryMutate(storage(), store => store.removeItem(key));
  if (grants()) tryMutate(storage(), store => store.setItem(key, WITHDRAWN));
  const permission = readPermission(target.listing_id, userId);
  return permission !== undefined && permission !== target.idempotency_key;
}

/**
 * Persist a fresh attempt only into an empty, readable slot: the record, then
 * its retry permission, each verified by reading it back. If the permission
 * cannot be written the record is rolled back; a record that cannot be rolled
 * back stays support only. Otherwise returns the slot as found.
 */
export function writeNewEnterpriseAttempt(
  userId: string, target: EnterpriseSettlementAttempt,
): { ok: true } | { ok: false; stored: StoredEnterpriseAttempt } {
  const found = readEnterpriseAttempt(target.listing_id, userId);
  if (found.kind !== 'none') return { ok: false, stored: found };
  const store = storage();
  tryMutate(store, s => s.setItem(recordKey(target.listing_id, userId), JSON.stringify({ v: 1, ...target })));
  if (recordHolds(userId, target)) {
    tryMutate(store, s => s.setItem(permissionKey(target.listing_id, userId), target.idempotency_key));
    if (readPermission(target.listing_id, userId) === target.idempotency_key && recordHolds(userId, target)) return { ok: true };
    // Interrupted persistence: nothing is sent.
    withdrawEnterpriseRetry(userId, target);
    if (recordHolds(userId, target)) tryMutate(store, s => s.removeItem(recordKey(target.listing_id, userId)));
  }
  return { ok: false, stored: readEnterpriseAttempt(target.listing_id, userId) };
}

/**
 * End this attempt after a valid receipt or a definitive stale response: withdraw
 * its permission, then remove its record, each only while it is still exactly
 * this attempt. Returns false while this tab still holds the record (removal
 * refused); with the permission withdrawn it is support only after a reload.
 */
export function settleEnterpriseAttempt(userId: string, target: EnterpriseSettlementAttempt): boolean {
  withdrawEnterpriseRetry(userId, target);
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
