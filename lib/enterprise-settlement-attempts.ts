// Same-tab Enterprise Wire / Escrow.com attempt storage (S2195 I3 AC7). Only the
// immutable non-contact intent, its key, a separate retry permission and a
// terminal conflict marker are kept, scoped to listing and account; no token,
// contact or receipt. This module imports no store, so the auth lifecycle can
// call it without an import cycle. With the build switch off it never touches
// storage.
//
// Two entries per listing and account:
// - the record `{prefix}{listing}:{account}`: the exact attempt, written once
//   into an empty readable slot before the POST and never rewritten except to
//   the terminal conflict marker;
// - the retry permission `{prefix}retry:{listing}:{account}`: the attempt's key,
//   written after the record and verified before the POST. Removing it is the
//   smallest transition that ends retry.
// A record is retryable only while its permission holds its key. A record
// without one (interrupted persistence, revoked retry or a record from an
// earlier build) is support only. Every removal or overwrite first compares the
// exact entry, so a replacement is never removed or overwritten. When a removal
// is refused but writes still work, the exact permission is overwritten with a
// non-key marker and the exact record with a terminal `settled` or `conflict`
// marker, so the end of retry survives a reload.
import {
  ENTERPRISE_IDEMPOTENCY_KEY, ENTERPRISE_REVIEW_REVISION, ENTERPRISE_STORAGE_PREFIX,
  enterpriseSettlementRequestsEnabled, isEnterpriseSettlementCents,
} from './enterprise-settlement';
import type { EnterpriseSettlementAttempt } from './api';

/**
 * `pending` may be retried with its key. `held` and `conflict` are support only.
 * `unknown` is a malformed or unrecognized record and `unavailable` is storage or
 * a slot that cannot be read. Neither is treated as absent, so uncertain intent
 * cannot be silently replaced. Only `none` (a readable, empty slot) admits a new
 * attempt.
 */
export type StoredEnterpriseAttempt =
  | { kind: 'none' }
  | { kind: 'pending' | 'held' | 'conflict'; attempt: EnterpriseSettlementAttempt }
  | { kind: 'unknown' }
  | { kind: 'unavailable' };

type Marker = 'conflict' | 'settled';
type SlotRecord =
  | { kind: 'empty' } | { kind: 'unknown' } | { kind: 'unavailable' }
  | { kind: 'pending' | Marker; attempt: EnterpriseSettlementAttempt };

const RAILS = ['corporate_wire', 'escrow_com'];
const FIELDS = 'currency,idempotency_key,listing_id,price_cents,rail,review_revision,v';
const MARKER_FIELDS = 'currency,idempotency_key,listing_id,price_cents,rail,review_revision,state,v';
// Never a valid key, so a permission holding it grants nothing.
const WITHDRAWN = 'withdrawn';

// In-document memory of attempts that must not be retried, for when storage
// refuses to record that. It survives remounts, not reloads.
const revoked = new Map<string, { userId: string; kind: 'held' | 'conflict' }>();

function recordKey(listingId: string, userId: string) {
  return `${ENTERPRISE_STORAGE_PREFIX}${listingId}:${userId}`;
}

function permissionKey(listingId: string, userId: string) {
  return `${ENTERPRISE_STORAGE_PREFIX}retry:${listingId}:${userId}`;
}

function memoryKey(userId: string, attempt: EnterpriseSettlementAttempt) {
  return `${attempt.listing_id}:${userId}:${attempt.idempotency_key}`;
}

function storage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.sessionStorage; } catch { return null; }
}

export function sameEnterpriseAttempt(a: EnterpriseSettlementAttempt, b: EnterpriseSettlementAttempt) {
  return a.listing_id === b.listing_id && a.idempotency_key === b.idempotency_key && a.rail === b.rail
    && a.review_revision === b.review_revision && a.currency === b.currency && a.price_cents === b.price_cents;
}

function parse(raw: string, listingId: string): SlotRecord {
  try {
    const value = JSON.parse(raw);
    const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort().join() : '';
    const marker: Marker | null = keys === MARKER_FIELDS && (value.state === 'conflict' || value.state === 'settled')
      ? value.state : null;
    if ((keys === FIELDS || marker) && value.v === 1
        && value.listing_id === listingId && typeof value.idempotency_key === 'string'
        && ENTERPRISE_IDEMPOTENCY_KEY.test(value.idempotency_key) && RAILS.includes(value.rail)
        && typeof value.review_revision === 'string' && ENTERPRISE_REVIEW_REVISION.test(value.review_revision)
        && value.currency === 'USD' && isEnterpriseSettlementCents(value.price_cents)) {
      return { kind: marker ?? 'pending', attempt: {
        listing_id: value.listing_id, idempotency_key: value.idempotency_key, rail: value.rail,
        review_revision: value.review_revision, currency: 'USD', price_cents: value.price_cents,
      } };
    }
  } catch { /* malformed */ }
  return { kind: 'unknown' };
}

function readRecord(listingId: string, userId: string): SlotRecord {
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

function recordHolds(userId: string, kind: 'pending' | Marker, attempt: EnterpriseSettlementAttempt) {
  const record = readRecord(attempt.listing_id, userId);
  return record.kind === kind && sameEnterpriseAttempt(record.attempt, attempt);
}

/** The slot as storage holds it, ignoring in-document revocations. */
function readDurable(listingId: string, userId: string): StoredEnterpriseAttempt {
  const record = readRecord(listingId, userId);
  if (record.kind === 'empty') return { kind: 'none' };
  if (record.kind === 'unknown' || record.kind === 'unavailable') return { kind: record.kind };
  if (record.kind === 'conflict') return { kind: 'conflict', attempt: record.attempt };
  // A receipt or definitive stale response whose record could not be removed.
  if (record.kind === 'settled') return { kind: 'held', attempt: record.attempt };
  // A missing, unreadable or different permission never grants a retry.
  return { kind: readPermission(listingId, userId) === record.attempt.idempotency_key ? 'pending' : 'held',
    attempt: record.attempt };
}

export function readEnterpriseAttempt(listingId: string, userId: string): StoredEnterpriseAttempt {
  const stored = readDurable(listingId, userId);
  if (stored.kind !== 'pending' && stored.kind !== 'held') return stored;
  const memory = revoked.get(memoryKey(userId, stored.attempt));
  return memory?.userId === userId ? { kind: memory.kind, attempt: stored.attempt } : stored;
}

/** Remove the record only while it is exactly this pending attempt; true once it is not held. */
function dropRecord(userId: string, attempt: EnterpriseSettlementAttempt): boolean {
  if (recordHolds(userId, 'pending', attempt)) {
    try { storage()?.removeItem(recordKey(attempt.listing_id, userId)); } catch { /* verified below */ }
  }
  const record = readRecord(attempt.listing_id, userId);
  return record.kind === 'empty' || ('attempt' in record && !sameEnterpriseAttempt(record.attempt, attempt));
}

/** Overwrite the record only while it is exactly this pending attempt; true once it holds the marker. */
function markRecord(userId: string, attempt: EnterpriseSettlementAttempt, state: Marker): boolean {
  if (recordHolds(userId, 'pending', attempt)) {
    try {
      storage()?.setItem(recordKey(attempt.listing_id, userId), JSON.stringify({ v: 1, ...attempt, state }));
    } catch { /* verified below */ }
  }
  return recordHolds(userId, state, attempt);
}

/** Remove the permission only while it is this attempt's; true once it no longer grants this attempt. */
function dropPermission(userId: string, attempt: EnterpriseSettlementAttempt): boolean {
  if (readPermission(attempt.listing_id, userId) === attempt.idempotency_key) {
    try { storage()?.removeItem(permissionKey(attempt.listing_id, userId)); } catch { /* verified below */ }
  }
  const permission = readPermission(attempt.listing_id, userId);
  return permission !== undefined && permission !== attempt.idempotency_key;
}

/**
 * End retry when the permission cannot be removed: remove it, or else overwrite
 * it with a non-key marker only while it is still exactly this attempt's key.
 * True once storage no longer grants this attempt.
 */
function withdrawPermission(userId: string, attempt: EnterpriseSettlementAttempt): boolean {
  if (dropPermission(userId, attempt)) return true;
  if (readPermission(attempt.listing_id, userId) === attempt.idempotency_key) {
    try { storage()?.setItem(permissionKey(attempt.listing_id, userId), WITHDRAWN); } catch { /* verified below */ }
  }
  const permission = readPermission(attempt.listing_id, userId);
  return permission !== undefined && permission !== attempt.idempotency_key;
}

/**
 * Persist a fresh attempt only into an empty, readable slot: the record, then
 * its retry permission, each verified by reading it back. If the permission
 * cannot be written, the record is rolled back while it is still exactly this
 * attempt; a record that cannot be rolled back stays support only. Returns the
 * slot as found when it is occupied, uncertain or could not be written.
 */
export function writeNewEnterpriseAttempt(
  userId: string, attempt: EnterpriseSettlementAttempt,
): { ok: true } | { ok: false; stored: StoredEnterpriseAttempt } {
  const found = readEnterpriseAttempt(attempt.listing_id, userId);
  if (found.kind !== 'none') return { ok: false, stored: found };
  const store = storage();
  try {
    store?.setItem(recordKey(attempt.listing_id, userId), JSON.stringify({ v: 1, ...attempt }));
  } catch { /* verified below */ }
  if (recordHolds(userId, 'pending', attempt)) {
    try {
      store?.setItem(permissionKey(attempt.listing_id, userId), attempt.idempotency_key);
    } catch { /* verified below */ }
    if (readPermission(attempt.listing_id, userId) === attempt.idempotency_key
        && recordHolds(userId, 'pending', attempt)) return { ok: true };
    // Interrupted persistence: nothing is sent.
    dropPermission(userId, attempt);
    dropRecord(userId, attempt);
  }
  return { ok: false, stored: readEnterpriseAttempt(attempt.listing_id, userId) };
}

/**
 * End this attempt after a valid receipt or a definitive stale response, which
 * leaves nothing to retry. Withdraws its permission and then removes its record,
 * each only while it still belongs to this attempt. Returns false when this tab
 * still holds the record (removal refused). That record is then support only:
 * durably, through the withdrawn permission or the `settled` marker, whichever
 * storage accepts, and in this document through memory. Only when storage
 * refuses every mutation can a reload offer the same-key retry again.
 */
export function settleEnterpriseAttempt(userId: string, attempt: EnterpriseSettlementAttempt): boolean {
  withdrawPermission(userId, attempt);
  if (dropRecord(userId, attempt)) return true;
  markRecord(userId, attempt, 'settled');
  revoked.set(memoryKey(userId, attempt), { userId, kind: 'held' });
  return false;
}

/**
 * Make an idempotency conflict terminal: overwrite this exact record with the
 * conflict marker and remove its retry permission, either of which ends retry.
 * The document also remembers it, so a remount shows support even when storage
 * refuses both. Returns whether storage itself recorded the end of retry; when
 * it refuses every mutation, a reload can offer the same-key retry again, which
 * the server answers with the same conflict and no new intake.
 */
export function revokeEnterpriseAttempt(userId: string, attempt: EnterpriseSettlementAttempt): boolean {
  revoked.set(memoryKey(userId, attempt), { userId, kind: 'conflict' });
  const marked = markRecord(userId, attempt, 'conflict');
  const withdrawn = withdrawPermission(userId, attempt);
  return marked || withdrawn;
}

/** Remove every stored attempt, or every one not owned by `keepUserId`. */
export function clearEnterpriseAttempts(keepUserId?: string) {
  if (!enterpriseSettlementRequestsEnabled()) return;
  revoked.forEach((entry, key) => { if (!keepUserId || entry.userId !== keepUserId) revoked.delete(key); });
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
  keys.forEach(key => {
    try { store.removeItem(key); } catch {
      if (key.startsWith(`${ENTERPRISE_STORAGE_PREFIX}retry:`)) {
        try { store.setItem(key, WITHDRAWN); } catch { /* Total refusal: documented residual. */ }
      }
    }
  });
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
