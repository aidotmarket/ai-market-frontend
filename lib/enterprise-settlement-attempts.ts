// Same-tab Enterprise Wire / Escrow.com attempt storage (S2199 I3 AC7 prerequisite).
// sessionStorage only (never localStorage), scoped to listing UUID and account,
// holding only one committed confirmation's immutable non-contact intent and its
// key: no token, contact, form draft, receipt or case data. It is written only
// for an explicit confirmation immediately before its POST, never before
// authentication. It imports no store and installs no listener; the existing
// logout/account-switch lifecycle calls the cleanup helpers explicitly. With the
// build switch off nothing reads or writes storage.
//
// Two entries per listing and account:
// - the record `{prefix}{listing}:{account}`: the exact attempt, written once into
//   an empty readable slot before the POST and never rewritten, only removed;
// - the retry permission `{prefix}retry:{listing}:{account}`: the attempt's key.
// Support only is the durable default. A record is written without a live
// permission, and the permission is verified disarmed (absent or withdrawn)
// immediately before every POST, first or retry. Only an ordinary ambiguous
// response positively restores the exact permission, verified by reading it
// back. So a known conflict, an interrupted flight or storage that refuses the
// restore always leaves the exact immutable record for authenticated support,
// never a retry or a fresh key. Every removal or overwrite compares the exact
// entry first, so a replacement is never removed or overwritten.
import { ENTERPRISE_UUID, enterpriseSettlementRequestsEnabled } from './enterprise-settlement';
import { isEnterpriseSettlementAttempt, type EnterpriseSettlementAttempt } from './enterprise-settlement-api';

export const ENTERPRISE_STORAGE_PREFIX = 'aim.enterprise-settlement.v1:';

/**
 * `pending` may be retried with its key; `held` is support only. `unknown` is a
 * malformed record or an orphaned permission beside an empty record, and
 * `unavailable` an entry that cannot be read (or the switch is off); neither is
 * treated as absent. Only `none` (both entries readable, the record empty and
 * the permission disarmed) admits a new attempt.
 */
export type StoredEnterpriseAttempt =
  | { kind: 'none' }
  | { kind: 'pending' | 'held'; attempt: EnterpriseSettlementAttempt }
  | { kind: 'unknown' }
  | { kind: 'unavailable' };

type Slot = { kind: 'empty' } | { kind: 'unknown' } | { kind: 'unavailable' } | { kind: 'record'; attempt: EnterpriseSettlementAttempt };

const FIELDS = 'currency,idempotency_key,listing_id,price_cents,rail,review_revision,v';
// Never a valid key, so a permission holding it grants nothing.
const WITHDRAWN = 'withdrawn';

const recordKey = (listingId: string, accountId: string) => `${ENTERPRISE_STORAGE_PREFIX}${listingId}:${accountId}`;
const permissionKey = (listingId: string, accountId: string) => `${ENTERPRISE_STORAGE_PREFIX}retry:${listingId}:${accountId}`;

function storage(): Storage | null {
  if (!enterpriseSettlementRequestsEnabled()) return null;
  try { return typeof window === 'undefined' ? null : window.sessionStorage; } catch { return null; }
}

function tryMutate(mutate: (store: Storage) => void) {
  const store = storage();
  try { if (store) mutate(store); } catch { /* Verified by reading back. */ }
}

const validScope = (listingId: string, accountId: string) =>
  typeof listingId === 'string' && ENTERPRISE_UUID.test(listingId) && typeof accountId === 'string' && ENTERPRISE_UUID.test(accountId);

export function sameEnterpriseAttempt(a: EnterpriseSettlementAttempt, b: EnterpriseSettlementAttempt) {
  return a.listing_id === b.listing_id && a.idempotency_key === b.idempotency_key && a.rail === b.rail
    && a.review_revision === b.review_revision && a.currency === b.currency && a.price_cents === b.price_cents;
}

function parse(raw: string, listingId: string): Slot {
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join() === FIELDS
        && value.v === 1 && value.listing_id === listingId && isEnterpriseSettlementAttempt(value)) {
      return { kind: 'record', attempt: {
        listing_id: value.listing_id, idempotency_key: value.idempotency_key, rail: value.rail,
        review_revision: value.review_revision, currency: 'USD', price_cents: value.price_cents,
      } };
    }
  } catch { /* malformed */ }
  return { kind: 'unknown' };
}

function readRecord(listingId: string, accountId: string): Slot {
  const store = storage();
  if (!store) return { kind: 'unavailable' };
  let raw: string | null;
  try { raw = store.getItem(recordKey(listingId, accountId)); } catch { return { kind: 'unavailable' }; }
  return raw === null ? { kind: 'empty' } : parse(raw, listingId);
}

/** The stored retry permission; `undefined` when it cannot be read. */
function readPermission(listingId: string, accountId: string): string | null | undefined {
  const store = storage();
  if (!store) return undefined;
  try { return store.getItem(permissionKey(listingId, accountId)); } catch { return undefined; }
}

function recordHolds(accountId: string, target: EnterpriseSettlementAttempt) {
  const slot = readRecord(target.listing_id, accountId);
  return slot.kind === 'record' && sameEnterpriseAttempt(slot.attempt, target);
}

/** The single reader of both entries, for restore, confirmation, retry and recovery. */
export function readEnterpriseAttempt(listingId: string, accountId: string): StoredEnterpriseAttempt {
  if (!validScope(listingId, accountId)) return { kind: 'unavailable' };
  const slot = readRecord(listingId, accountId);
  if (slot.kind === 'unavailable' || slot.kind === 'unknown') return slot;
  const permission = readPermission(listingId, accountId);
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
function withdrawRetry(accountId: string, target: EnterpriseSettlementAttempt) {
  const key = permissionKey(target.listing_id, accountId);
  const grants = () => readPermission(target.listing_id, accountId) === target.idempotency_key;
  if (grants()) tryMutate(store => store.removeItem(key));
  if (grants()) tryMutate(store => store.setItem(key, WITHDRAWN));
}

/**
 * Required immediately before every POST: the exact record is stored and its
 * permission is readable and no longer grants a retry (withdrawn here if it
 * did). False means the POST must not be sent.
 */
export function disarmEnterpriseRetry(accountId: string, target: EnterpriseSettlementAttempt): boolean {
  if (!validScope(target.listing_id, accountId)) return false;
  withdrawRetry(accountId, target);
  const permission = readPermission(target.listing_id, accountId);
  return permission !== undefined && permission !== target.idempotency_key && recordHolds(accountId, target);
}

/**
 * After an ordinary ambiguous response only: restore the exact retry permission
 * beside the exact record, never over another attempt's or an unreadable
 * permission. True only once both read back; otherwise the attempt stays
 * support only.
 */
export function armEnterpriseRetry(accountId: string, target: EnterpriseSettlementAttempt): boolean {
  if (!validScope(target.listing_id, accountId) || !recordHolds(accountId, target)) return false;
  const found = readPermission(target.listing_id, accountId);
  if (found !== target.idempotency_key) {
    if (found !== null && found !== WITHDRAWN) return false;
    tryMutate(store => store.setItem(permissionKey(target.listing_id, accountId), target.idempotency_key));
  }
  return readPermission(target.listing_id, accountId) === target.idempotency_key && recordHolds(accountId, target);
}

/**
 * Persist a fresh attempt only when both entries are readable and empty (or the
 * permission is withdrawn): the record alone, verified by reading it back. It
 * carries no live permission, so it is support only until a response proves an
 * ordinary ambiguity. Otherwise returns what was found.
 */
export function writeNewEnterpriseAttempt(
  accountId: string, target: EnterpriseSettlementAttempt,
): { ok: true } | { ok: false; stored: StoredEnterpriseAttempt } {
  if (!isEnterpriseSettlementAttempt(target)) return { ok: false, stored: { kind: 'unknown' } };
  const found = readEnterpriseAttempt(target.listing_id, accountId);
  if (found.kind !== 'none') return { ok: false, stored: found };
  const { listing_id, idempotency_key, rail, review_revision, currency, price_cents } = target;
  tryMutate(store => store.setItem(recordKey(listing_id, accountId),
    JSON.stringify({ v: 1, listing_id, idempotency_key, rail, review_revision, currency, price_cents })));
  return recordHolds(accountId, target) ? { ok: true } : { ok: false, stored: readEnterpriseAttempt(listing_id, accountId) };
}

/**
 * End this attempt after a valid receipt or a definitive stale response: withdraw
 * any permission it still holds, then remove its record, each only while it is
 * still exactly this attempt. Returns false while this tab still holds the
 * record (removal refused); without a permission it is support only.
 */
export function settleEnterpriseAttempt(accountId: string, target: EnterpriseSettlementAttempt): boolean {
  if (!validScope(target.listing_id, accountId)) return false;
  withdrawRetry(accountId, target);
  if (recordHolds(accountId, target)) tryMutate(store => store.removeItem(recordKey(target.listing_id, accountId)));
  const slot = readRecord(target.listing_id, accountId);
  return slot.kind === 'empty' || (slot.kind === 'record' && !sameEnterpriseAttempt(slot.attempt, target));
}

function clearAttempts(keep: (key: string) => boolean) {
  const store = storage();
  if (!store) return;
  const keys: string[] = [];
  try {
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key?.startsWith(ENTERPRISE_STORAGE_PREFIX) && !keep(key)) keys.push(key);
    }
  } catch { /* Tab storage can be unavailable; clear what was listed. */ }
  // A refused key never stops the others. A permission that cannot be removed is
  // withdrawn by overwrite, so a kept record is support only.
  for (const key of keys) {
    try { store.removeItem(key); } catch {
      if (key.startsWith(`${ENTERPRISE_STORAGE_PREFIX}retry:`)) tryMutate(s => s.setItem(key, WITHDRAWN));
    }
  }
}

/**
 * Lifecycle cleanup for explicit logout: remove every stored attempt in this
 * tab. To be called by the existing logout path; nothing here listens.
 */
export function clearEnterpriseAttemptsOnLogout() {
  clearAttempts(() => false);
}

/**
 * Lifecycle cleanup for a newly established account: drop every other account's
 * attempts. Same-account refresh, hydration and re-authentication after expiry
 * keep that account's exact attempt and key. A missing or invalid account clears
 * everything.
 */
export function retireEnterpriseAttemptsForAccount(accountId: string | null | undefined) {
  if (typeof accountId !== 'string' || !ENTERPRISE_UUID.test(accountId)) {
    clearEnterpriseAttemptsOnLogout();
    return;
  }
  clearAttempts(key => key.endsWith(`:${accountId}`));
}
